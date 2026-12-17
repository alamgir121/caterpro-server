import { Router } from "express";
import { auth, col, oid, text, fail } from "./lib.js";
const r = Router();

const clean = (b) => {
  const price = Number(b.price), minGuests = Number(b.minGuests);
  if (!(price > 0)) fail(400, "Price must be positive");
  if (!Number.isInteger(minGuests) || minGuests < 1) fail(400, "Invalid minimum guests");
  if (!Array.isArray(b.menu) || !b.menu.length) fail(400, "Add at least one menu item");
  return {
    name: text(b.name, "Name"), description: text(b.description, "Description"),
    category: text(b.category, "Category"), image: text(b.image, "Image"),
    images: Array.isArray(b.images) ? b.images.map((x) => String(x).trim()).filter(Boolean).slice(0, 5) : [],
    price, minGuests, info: String(b.info || ""), available: b.available !== false,
    menu: b.menu.map((m) => ({
      name: text(m?.name, "Item name"), description: text(m?.description, "Item description"),
      category: text(m?.category, "Food category"), image: String(m?.image || "")
    })),
  };
};

r.get("/packages", async (req, res) => {
  const q = req.query, filter = { available: true, deleted: { $ne: true } };
  if (q.search) filter.name = { $regex: String(q.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  if (q.category) filter.category = String(q.category);
  if (q.min || q.max) filter.price = { ...(Number(q.min) && { $gte: Number(q.min) }), ...(Number(q.max) && { $lte: Number(q.max) }) };
  const page = Math.max(1, parseInt(q.page) || 1), limit = Math.min(30, Math.max(1, parseInt(q.limit) || 9));
  const sort = q.sort === "price_asc" ? { price: 1, _id: 1 } : q.sort === "price_desc" ? { price: -1, _id: 1 } : { _id: -1 };
  const [items, total] = await Promise.all([
    col("packages").find(filter).sort(sort).skip((page - 1) * limit).limit(limit).toArray(),
    col("packages").countDocuments(filter)]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) });
});
r.get("/packages/:id", async (req, res) => {
  const p = await col("packages").findOne({ _id: oid(req.params.id), available: true, deleted: { $ne: true } });
  if (!p) fail(404, "Package not found");
  const manager = await col("user").findOne({ _id: oid(p.managerId) },
    { projection: { name: 1, businessName: 1, businessDescription: 1, phone: 1, address: 1, businessImage: 1 } });
  res.json({ ...p, manager });
});

const own = (req) => (req.user.role === "admin" ? {} : { managerId: req.user.id });
r.get("/manage/packages", auth("manager", "admin"), async (req, res) =>
  res.json(await col("packages").find({ ...own(req), deleted: { $ne: true } }).toArray()));
r.post("/manage/packages", auth("manager"), async (req, res) =>
  res.status(201).json(await col("packages").insertOne({ ...clean(req.body), managerId: req.user.id })));
r.put("/manage/packages/:id", auth("manager", "admin"), async (req, res) => {
  const x = await col("packages").updateOne({ _id: oid(req.params.id), ...own(req), deleted: { $ne: true } }, { $set: clean(req.body) });
  if (!x.matchedCount) fail(404, "Package not found");
  res.json({ ok: true });
});
r.delete("/manage/packages/:id", auth("manager", "admin"), async (req, res) => {
  const x = await col("packages").updateOne({ _id: oid(req.params.id), ...own(req) }, { $set: { deleted: true } });
  if (!x.matchedCount) fail(404, "Package not found");
  res.json({ ok: true });
});

r.get("/categories", async (req, res) => res.json(await col("categories").find().toArray()));
const category = (b) => ({ name: text(b.name, "Name"), description: text(b.description, "Description"), image: text(b.image, "Image") });
r.post("/categories", auth("admin"), async (req, res) => res.status(201).json(await col("categories").insertOne(category(req.body))));
r.put("/categories/:id", auth("admin"), async (req, res) => res.json(await col("categories").updateOne({ _id: oid(req.params.id) }, { $set: category(req.body) })));
r.delete("/categories/:id", auth("admin"), async (req, res) => res.json(await col("categories").deleteOne({ _id: oid(req.params.id) })));
export default r;
