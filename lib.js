import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";

export const db = new MongoClient(process.env.MONGODB_URI).db(process.env.DB_NAME);
export const col = (n) => db.collection(n);
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const oid = (v) => (ObjectId.isValid(v) ? new ObjectId(v) : fail(400, "Invalid id"));
export const text = (v, name) => (typeof v === "string" && v.trim() ? v.trim() : fail(400, `${name} is required`));

const jwks = createRemoteJWKSet(new URL(`${process.env.CLIENT_URL}/api/auth/jwks`));
export const auth = (...roles) => async (req, res, next) => {
  let payload;
  try {
    const token = req.headers.authorization?.split(" ")[1];
    ({ payload } = await jwtVerify(token, jwks, { issuer: process.env.CLIENT_URL, audience: process.env.CLIENT_URL }));
  } catch { return res.status(401).json({ message: "Unauthorized" }); }
  // role is read from DB so demotion/deactivation works immediately
  const user = await col("user").findOne({ _id: oid(payload.sub) });
  if (!user || user.active === false) return res.status(403).json({ message: "Account unavailable" });
  if (roles.length && !roles.includes(user.role)) return res.status(403).json({ message: "Forbidden" });
  req.user = { ...user, id: String(user._id) };
  next();
};
