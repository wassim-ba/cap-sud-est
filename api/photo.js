import crypto from "node:crypto";
import { getStore } from "../lib/store.js";

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 3 * 1024 * 1024;

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

export default async function handler(req, res) {
  const store = await getStore();
  if (!store) return res.status(500).json({ code: "no_db", error: "Aucune base de données n'est branchée." });
  try {
    if (req.method === "GET") {
      const id = String(req.query.id || "");
      if (!ID.test(id)) return res.status(400).end();
      const blob = await store.getBlob(id);
      if (!blob) return res.status(404).end();
      res.setHeader("Content-Type", blob.mime);
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.end(blob.data);
    }
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
      const mime = String(body.mime || "");
      if (!TYPES.has(mime) || typeof body.data !== "string") {
        return res.status(400).json({ code: "invalid_argument", error: "Format d'image non pris en charge." });
      }
      const buf = Buffer.from(body.data, "base64");
      if (!buf.length || buf.length > MAX_BYTES) {
        return res.status(413).json({ code: "invalid_argument", error: "Image trop lourde (3 Mo max)." });
      }
      const id = crypto.randomBytes(12).toString("base64url");
      await store.putBlob(id, mime, buf);
      return res.json({ id });
    }
    if (req.method === "DELETE") {
      const id = String(req.query.id || "");
      if (ID.test(id)) await store.delBlob(id);
      return res.json({ ok: true });
    }
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).end();
  } catch (e) {
    console.error(e);
    return res.status(500).json({ code: "unavailable", error: "Erreur serveur." });
  }
}
