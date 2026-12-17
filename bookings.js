import { Router } from "express";
import { auth, col, oid, text, fail } from "./lib.js";
const r = Router();
const scope = (u) => (u.role === "admin" ? {} : u.role === "manager" ? { managerId: u.id } : { customerId: u.id });

r.post("/bookings", auth("customer"), async (req, res) => {
  const b = req.body, guests = Number(b.guests), date = new Date(b.eventDate);
  const p = await col("packages").findOne({ _id: oid(b.packageId), available: true, deleted: { $ne: true } });
  if (!p) fail(404, "Package not available");
  if (!Number.isInteger(guests) || guests < p.minGuests) fail(400, `Minimum ${p.minGuests} guests`);
  if (!(date > new Date())) fail(400, "Event date must be in the future");
  const doc = {
    customerId: req.user.id, customerName: req.user.name, managerId: p.managerId,
    package: p, eventType: text(b.eventType, "Event type"), location: text(b.location, "Location"),
    eventDate: date, guests, notes: String(b.notes || ""), total: p.price * guests,
    status: "Pending", paymentStatus: "Pending", createdAt: new Date()
  };
  const { insertedId } = await col("bookings").insertOne(doc);
  res.status(201).json({ ...doc, _id: insertedId });
});
r.get("/bookings", auth(), async (req, res) => res.json(await col("bookings").find(scope(req.user)).sort({ createdAt: -1 }).toArray()));
r.get("/bookings/:id", auth(), async (req, res) => {
  const b = await col("bookings").findOne({ _id: oid(req.params.id), ...scope(req.user) });
  if (!b) fail(404, "Booking not found");
  res.json(b);
});

const flow = { // next status: [allowed current status, role]
  Cancelled: ["Pending", "customer"], Confirmed: ["Pending", "manager"], Rejected: ["Pending", "manager"],
  Preparation: ["Confirmed", "manager"], "In Progress": ["Preparation", "manager"], Completed: ["In Progress", "manager"],
};
r.patch("/bookings/:id/status", auth("customer", "manager"), async (req, res) => {
  const status = String(req.body.status), rule = Object.hasOwn(flow, status) && flow[status];
  if (!rule || rule[1] !== req.user.role) fail(403, "Status change not allowed");
  const x = await col("bookings").updateOne({ _id: oid(req.params.id), ...scope(req.user), status: rule[0] }, { $set: { status } });
  if (!x.modifiedCount) fail(409, `Booking must be ${rule[0]}`);
  res.json({ status });
});
r.post("/bookings/:id/review", auth("customer"), async (req, res) => {
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, "Rating must be 1-5");
  const x = await col("bookings").updateOne({ _id: oid(req.params.id), customerId: req.user.id, status: "Completed", review: null },
    { $set: { review: { rating, comment: text(req.body.comment, "Comment") } } });
  if (!x.modifiedCount) fail(409, "Review not allowed");
  res.json({ ok: true });
});

r.post("/bookings/:id/issue", auth("customer", "manager"), async (req, res) => {
  const issue = { text: text(req.body.text, "Issue").slice(0, 500), by: req.user.role, status: "Open" };
  const x = await col("bookings").updateOne({ _id: oid(req.params.id), ...scope(req.user), "issue.status": { $ne: "Open" } }, { $set: { issue } });
  if (!x.modifiedCount) fail(409, "An issue is already open");
  res.json({ ok: true });
});
r.patch("/bookings/:id/issue", auth("admin"), async (req, res) => {
  const fraud = req.body.action === "fraud", _id = oid(req.params.id);
  const b = await col("bookings").findOne({ _id });
  if (!b) fail(404, "Booking not found");
  await col("bookings").updateOne({ _id }, {
    $set: {
      issue: { ...b.issue, status: fraud ? "Fraud" : "Resolved" },
      ...(fraud && b.paymentStatus === "Pending" && { status: "Cancelled" })
    }
  });
  res.json({ ok: true });
});
export default r;
