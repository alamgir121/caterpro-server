import { Router } from "express";
import { randomUUID } from "crypto";
import Stripe from "stripe";
import { auth, col, oid, fail } from "./lib.js";

const r = Router();
const settled = ["Paid", "Refunded"];

/* ==================== SSLCommerz (kept for reference) ====================
const host = process.env.SSL_LIVE === "true" ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com";
const store = () => ({ store_id: process.env.SSL_STORE_ID, store_passwd: process.env.SSL_STORE_PASS });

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
==================== End SSLCommerz ==================== */

const go = (res, s) => res.redirect(303, `${process.env.CLIENT_URL}/dashboard/customer/bookings?payment=${s}`);

let stripeClient;
const stripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) fail(500, "Stripe is not configured");
  return (stripeClient ||= new Stripe(process.env.STRIPE_SECRET_KEY));
};
const stripeCurrency = (process.env.STRIPE_CURRENCY || "bdt").toLowerCase();
const toMinor = (amount) => Math.round(Number(amount) * 100);

r.post("/payments/init/:id", auth("customer"), async (req, res) => {
  // atomic 15 minute lock blocks parallel payment sessions
  const b = await col("bookings").findOneAndUpdate(
    {
      _id: oid(req.params.id), customerId: req.user.id, status: "Completed", paymentStatus: { $nin: settled },
      $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }]
    },
    { $set: { lockUntil: new Date(Date.now() + 9e5) } }, { returnDocument: "after" });
  if (!b) fail(409, "Payment not available right now");

  const tranId = randomUUID();
  await col("transactions").insertOne({
    tranId, bookingId: b._id, customerId: b.customerId, customerName: b.customerName,
    managerId: b.managerId, amount: b.total, method: "Stripe", status: "Pending", createdAt: new Date()
  });

  let session;
  try {
    session = await stripe().checkout.sessions.create({
      mode: "payment",
      allowed_payment_method_types: ["card"],
      customer_email: req.user.email,
      client_reference_id: tranId,
      metadata: { tranId, bookingId: String(b._id) },
      line_items: [{
        quantity: 1,
        price_data: {
          currency: stripeCurrency,
          unit_amount: toMinor(b.total),
          product_data: { name: b.package?.name || "CaterPro Booking" }
        }
      }],
      success_url: `${process.env.SERVER_URL}/api/payments/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.SERVER_URL}/api/payments/fail?tran_id=${tranId}`
    });
  } catch (e) {
    await col("bookings").updateOne({ _id: b._id }, { $unset: { lockUntil: "" } });
    await col("transactions").updateOne({ tranId }, { $set: { status: "Failed", note: "Stripe session creation failed" } });
    console.error("Stripe checkout error:", e.message);
    fail(502, "Payment gateway error");
  }

  await col("transactions").updateOne({ tranId }, { $set: { stripeSessionId: session.id } });
  res.json({ url: session.url });
});

async function fulfill(session) {
  const tranId = session.metadata?.tranId || session.client_reference_id;
  if (!tranId) return false;
  const t = await col("transactions").findOne({ tranId: String(tranId) });
  if (!t || settled.includes(t.status)) return !!t;
  if (session.payment_status !== "paid") return false;
  if (session.amount_total !== toMinor(t.amount) || (session.currency || "").toLowerCase() !== stripeCurrency) return false;

  const x = await col("bookings").updateOne({ _id: t.bookingId, paymentStatus: { $nin: settled } },
    { $set: { paymentStatus: "Paid", paidTranId: t.tranId }, $unset: { lockUntil: "" } });
  const b = await col("bookings").findOne({ _id: t.bookingId });
  const mine = x.modifiedCount || b.paidTranId === t.tranId;
  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || null;
  await col("transactions").updateOne({ _id: t._id, status: { $ne: "Refunded" } },
    { $set: {
      status: mine ? "Paid" : "Failed", stripeSessionId: session.id, stripePaymentIntent: paymentIntent,
      ...(!mine && { note: "Duplicate: refund required" })
    } });
  return true;
}

r.get("/payments/success", async (req, res) => {
  let ok = false;
  try {
    if (req.query.session_id) ok = await fulfill(await stripe().checkout.sessions.retrieve(String(req.query.session_id)));
  } catch (e) {
    console.error("Stripe verify error:", e.message);
  }
  go(res, ok ? "success" : "failed");
});

r.get("/payments/fail", async (req, res) => {
  const t = await col("transactions").findOneAndUpdate({ tranId: String(req.query.tran_id), status: "Pending" }, { $set: { status: "Failed" } });
  if (t) await col("bookings").updateOne({ _id: t.bookingId }, { $unset: { lockUntil: "" } });
  go(res, "failed");
});

r.post("/payments/webhook", async (req, res) => {
  // webhook is optional; without STRIPE_WEBHOOK_SECRET, success-url verification still confirms payments
  if (!process.env.STRIPE_WEBHOOK_SECRET) return res.json({ received: true, skipped: true });

  let event;
  try {
    event = stripe().webhooks.constructEvent(req.rawBody, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    return res.status(400).json({ message: `Webhook Error: ${e.message}` });
  }

  const session = event.data.object;
  if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
    await fulfill(session);
  } else if (["checkout.session.async_payment_failed", "checkout.session.expired"].includes(event.type)) {
    const tranId = session.metadata?.tranId || session.client_reference_id;
    const t = await col("transactions").findOneAndUpdate({ tranId: String(tranId), status: "Pending" }, { $set: { status: "Failed" } });
    if (t) await col("bookings").updateOne({ _id: t.bookingId }, { $unset: { lockUntil: "" } });
  }
  res.json({ received: true });
});

r.get("/transactions", auth(), async (req, res) => {
  const { role, id } = req.user;
  const filter = role === "admin" ? {} : role === "manager" ? { managerId: id } : { customerId: id };
  res.json(await col("transactions").find(filter).sort({ createdAt: -1 }).toArray());
});

r.patch("/transactions/:id/refund", auth("admin"), async (req, res) => {
  const t = await col("transactions").findOneAndUpdate({ _id: oid(req.params.id), status: "Paid" }, { $set: { status: "Refunded" } });
  if (!t) fail(409, "Only paid transactions can be refunded");
  if (t.stripePaymentIntent) {
    try {
      await stripe().refunds.create({ payment_intent: t.stripePaymentIntent });
    } catch (e) {
      await col("transactions").updateOne({ _id: t._id, status: "Refunded" }, { $set: { status: "Paid" } });
      console.error("Stripe refund error:", e.message);
      fail(502, "Refund failed at payment gateway");
    }
  }
  await col("bookings").updateOne({ _id: t.bookingId }, { $set: { paymentStatus: "Refunded" } });
  res.json({ ok: true });
});

export default r;
