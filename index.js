import express from "express";
import cors from "cors";
import { auth, col, oid, fail, text } from "./lib.js";
import packages from "./packages.js";
import bookings from "./bookings.js";
import payments from "./payments.js";

const app = express();
app.use(express.urlencoded({ extended: false }), express.json({ verify: (req, res, buf) => { if (req.originalUrl.startsWith("/api/payments/webhook")) req.rawBody = buf; } })); // gateway posts come before CORS
app.use("/api", (req, res, next) => (req.path.startsWith("/payments/") && !req.path.startsWith("/payments/init")
  ? next() : cors({ origin: process.env.CLIENT_URL })(req, res, next)));
app.use("/api", packages, bookings, payments);

app.get("/api/stats", auth(), async (req, res) => {
  const { role, id } = req.user;
  const match = role === "admin" ? {} : role === "manager" ? { managerId: id } : { customerId: id };
  const paid = { $match: { paymentStatus: "Paid" } }, sum = { $sum: "$total" };
  const [stats] = await col("bookings").aggregate([{ $match: match }, {
    $facet: {
      total: [{ $count: "n" }],
      statuses: [{ $group: { _id: "$status", n: { $sum: 1 } } }],
      revenue: [paid, { $group: { _id: null, amount: sum, n: { $sum: 1 } } }],
      monthly: [paid, { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$eventDate" } }, amount: sum } }, { $sort: { _id: 1 } }],
      popular: [{ $group: { _id: "$package._id", name: { $first: "$package.name" }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 5 }],
      awaiting: [{ $match: { status: "Completed", paymentStatus: { $nin: ["Paid", "Refunded"] } } }],
      ...(role === "admin" && { byManager: [{ $group: { _id: "$managerId", n: { $sum: 1 } } }] }),
    }
  }]).toArray();
  if (role === "admin") stats.counts = await col("user").aggregate([{ $group: { _id: "$role", n: { $sum: 1 } } }]).toArray();
  if (role !== "customer") stats.packages = await col("packages").countDocuments({ ...match, deleted: { $ne: true } });
  res.json(stats);
});

app.get("/api/admin/users", auth("admin"), async (req, res) => res.json(await col("user").find().toArray()));
app.patch("/api/admin/users/:id", auth("admin"), async (req, res) => {
  if (req.params.id === req.user.id) fail(400, "You cannot change your own account");
  const { role, active } = req.body, set = {};
  if (["admin", "manager", "customer"].includes(role)) set.role = role;
  if (typeof active === "boolean") set.active = active;
  if (!Object.keys(set).length) fail(400, "Nothing to update");
  await col("user").updateOne({ _id: oid(req.params.id) }, { $set: set });
  res.json(set);
});
app.get("/api/manager/business", auth("manager"), (req, res) => {
  const { businessName, businessDescription, phone, address, businessImage } = req.user;
  res.json({ businessName, businessDescription, phone, address, businessImage });
});
app.patch("/api/manager/business", auth("manager"), async (req, res) => {
  const set = {};
  for (const k of ["businessName", "businessDescription", "phone", "address", "businessImage"]) set[k] = text(req.body[k], k);
  await col("user").updateOne({ _id: oid(req.user.id) }, { $set: set });
  res.json(set);
});

const FAST_MODEL = "gemini-flash-lite-latest";
const FALLBACK_MODEL = "gemini-3.1-flash-lite";
let assistantPackages = { at: 0, data: null };
async function availablePackages() {
  if (assistantPackages.data && Date.now() - assistantPackages.at < 5 * 60_000) return assistantPackages.data;
  const data = await col("packages").find({ available: true, deleted: { $ne: true } },
    { projection: { name: 1, category: 1, price: 1, minGuests: 1, "menu.name": 1 } }).limit(50).toArray();
  assistantPackages = { at: Date.now(), data };
  return data;
}

let assistantModelDownUntil = 0;
app.post("/api/assistant", async (req, res) => {
  const message = text(req.body.message, "Message").slice(0, 1000);
  const data = await availablePackages();
  const system = `You are CaterPro Assistant. Recommend only from this JSON; never invent prices or availability: ${JSON.stringify(data)}. Prices are in BDT. Total = price x guests. Booking: request, manager accepts, event, then full payment after completion. Reply in the user's language. Keep answers concise and helpful.`;
  const contents = [{ role: "user", parts: [{ text: message }] }];
  // Thinking models are far too slow for a live chat widget; this config disables thinking for lite models.
  const generationConfig = { temperature: 0.4, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } };
  const primaryModel = (process.env.GEMINI_MODEL || FAST_MODEL).trim();
  const fallbackModel = (process.env.GEMINI_FALLBACK_MODEL || FALLBACK_MODEL).trim();
  const primaryTimeoutMs = Number(process.env.GEMINI_PRIMARY_TIMEOUT_MS) || 3_500;
  const fallbackTimeoutMs = Number(process.env.GEMINI_TIMEOUT_MS) || 5_000;
  const call = (model, body, timeoutMs) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
  });
  const baseBody = { systemInstruction: { parts: [{ text: system }] }, contents };
  const models = [...new Set([primaryModel, fallbackModel].filter(Boolean))];
  if (assistantModelDownUntil > Date.now() && models.length > 1) models.reverse();
  let out = null, timedOut = false;
  for (const model of models) {
    const isPrimary = model === primaryModel && model !== fallbackModel;
    const timeoutMs = isPrimary ? primaryTimeoutMs : fallbackTimeoutMs;
    try {
      out = await call(model, { ...baseBody, generationConfig }, timeoutMs);
      // Some models reject thinkingBudget/generation config; retry without it once.
      if (out.status === 400) out = await call(model, baseBody, timeoutMs);
      if (out.ok) {
        if (isPrimary) assistantModelDownUntil = 0;
        break;
      }
      if (isPrimary) assistantModelDownUntil = Date.now() + 5 * 60_000;
    } catch (err) {
      if (err.name !== "TimeoutError" && err.name !== "AbortError") throw err;
      timedOut = true; out = null;
      if (isPrimary) assistantModelDownUntil = Date.now() + 5 * 60_000;
    }
  }
  if (!out?.ok) {
    if (timedOut) fail(504, "Assistant took too long, please try again");
    fail(502, "Assistant is busy, please try again");
  }
  const reply = (await out.json()).candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join("");
  res.json({ reply: reply || "Sorry, I could not answer that." });
});

app.get("/api/reviews", async (req, res) =>
  res.json(await col("bookings").find({ review: { $ne: null } }, { projection: { customerName: 1, review: 1 } })
    .sort({ createdAt: -1 }).limit(6).toArray()));

    
app.get("/api/wishlist", auth("customer"), async (req, res) =>
  res.json(await col("packages").find({ _id: { $in: (req.user.wishlist || []).map(oid) }, available: true, deleted: { $ne: true } }).toArray()));
app.post("/api/wishlist/:id", auth("customer"), async (req, res) => {
  const id = String(oid(req.params.id)), saved = (req.user.wishlist || []).includes(id);
  await col("user").updateOne({ _id: oid(req.user.id) }, saved ? { $pull: { wishlist: id } } : { $addToSet: { wishlist: id } });
  res.json({ saved: !saved });
});


app.get("/", (req, res) => res.send("CaterPro API running"));
app.use((req, res) => res.status(404).json({ message: "Route not found" }));
app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ message: err.status ? err.message : "Something went wrong" });
});
if (!process.env.VERCEL) {
  const port = process.env.PORT || 5000;
  const server = app.listen(port, () => console.log(`CaterPro API running on port ${port}`));
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. Free it first:\n  Get-NetTCPConnection -LocalPort ${port} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`);
      process.exit(1);
    }
    throw err;
  });
}
export default app;
