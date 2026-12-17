import { Router } from "express";
import { randomUUID } from "crypto";
import { auth, col, oid, fail } from "./lib.js";

const r = Router();
const host = process.env.SSL_LIVE === "true" ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com";
const store = () => ({ store_id: process.env.SSL_STORE_ID, store_passwd: process.env.SSL_STORE_PASS });
const settled = ["Paid", "Refunded"];

r.post("/payments/init/:id", auth("customer"), async (req, res) => {
  // atomic 15 minute lock blocks parallel payment sessions
  const b = await col("bookings").findOneAndUpdate(
    {
      _id: oid(req.params.id), customerId: req.user.id, status: "Completed", paymentStatus: { $nin: settled },
      $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }]
    },
    { $set: { lockUntil: new Date(Date.now() + 9e5) } }, { returnDocument: "after" });
  if (!b) fail(409, "Payment not available right now");

  const tranId = randomUUID(), back = (s) => `${process.env.SERVER_URL}/api/payments/${s}`;
  await col("transactions").insertOne({
    tranId, bookingId: b._id, customerId: b.customerId, customerName: b.customerName,
    managerId: b.managerId, amount: b.total, method: "SSLCommerz", status: "Pending", createdAt: new Date()
  });

  const body = new URLSearchParams({
    ...store(), total_amount: b.total, currency: "BDT", tran_id: tranId,
    success_url: back("success"), fail_url: back("fail"), cancel_url: back("fail"), ipn_url: back("ipn"),
    cus_name: req.user.name, cus_email: req.user.email, cus_phone: req.user.phone || "01700000000",
    cus_add1: b.location, cus_city: "Dhaka", cus_country: "Bangladesh",
    shipping_method: "NO", product_name: b.package.name, product_category: "Catering", product_profile: "general"
  });

  const data = await (await fetch(`${host}/gwprocess/v4/api.php`, { method: "POST", body })).json();
  if (!data.GatewayPageURL) {
    await col("bookings").updateOne({ _id: b._id }, { $unset: { lockUntil: "" } });
    fail(502, "Payment gateway error");
  }
  res.json({ url: data.GatewayPageURL });
});

async function verify({ tran_id, val_id }) {
  const t = await col("transactions").findOne({ tranId: String(tran_id) });
  if (!t || !val_id) return false;
  if (settled.includes(t.status)) return true;

  const qs = new URLSearchParams({ ...store(), val_id, format: "json" });
  const v = await (await fetch(`${host}/validator/api/validationserverAPI.php?${qs}`)).json();
  if (!["VALID", "VALIDATED"].includes(v.status) || v.tran_id !== t.tranId || v.currency_type !== "BDT" || Number(v.currency_amount) !== t.amount) return false;

  const x = await col("bookings").updateOne({ _id: t.bookingId, paymentStatus: { $nin: settled } },
    { $set: { paymentStatus: "Paid", paidTranId: t.tranId } });
  const b = await col("bookings").findOne({ _id: t.bookingId });
  const mine = x.modifiedCount || b.paidTranId === t.tranId;
  await col("transactions").updateOne({ _id: t._id, status: { $ne: "Refunded" } },
    { $set: { status: mine ? "Paid" : "Failed", valId: val_id, ...(!mine && { note: "Duplicate: refund required" }) } });
  return true;
}

const go = (res, s) => res.redirect(303, `${process.env.CLIENT_URL}/dashboard/customer/bookings?payment=${s}`);
r.post("/payments/success", async (req, res) => go(res, (await verify(req.body)) ? "success" : "failed"));
r.post("/payments/ipn", async (req, res) => res.sendStatus((await verify(req.body)) ? 200 : 400));
r.post("/payments/fail", async (req, res) => {
  const t = await col("transactions").findOneAndUpdate({ tranId: String(req.body.tran_id), status: "Pending" }, { $set: { status: "Failed" } });
  if (t) await col("bookings").updateOne({ _id: t.bookingId }, { $unset: { lockUntil: "" } });
  go(res, "failed");
});

r.get("/transactions", auth(), async (req, res) => {
  const { role, id } = req.user;
  const filter = role === "admin" ? {} : role === "manager" ? { managerId: id } : { customerId: id };
  res.json(await col("transactions").find(filter).sort({ createdAt: -1 }).toArray());
});

r.patch("/transactions/:id/refund", auth("admin"), async (req, res) => {
  const t = await col("transactions").findOneAndUpdate({ _id: oid(req.params.id), status: "Paid" }, { $set: { status: "Refunded" } });
  if (!t) fail(409, "Only paid transactions can be refunded");
  await col("bookings").updateOne({ _id: t.bookingId }, { $set: { paymentStatus: "Refunded" } });
  res.json({ ok: true });
});

export default r;