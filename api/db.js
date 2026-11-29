import { Redis } from "@upstash/redis";
import seed from "../lib/seed.js";

// Vercel's Upstash integration sets KV_REST_API_*; a direct Upstash setup uses UPSTASH_REDIS_REST_*.
const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;

const COLS = ["trip", "goals", "stops", "posts", "savings"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BYTES = 64 * 1024;

const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
  return out;
}

async function ensureSeed() {
  // Only the first request ever gets "OK" here, so the seed is written once.
  if ((await redis.set("seeded", "1", { nx: true })) !== "OK") return;
  const p = redis.pipeline();
  for (const c of COLS) {
    const entries = Object.entries(seed[c] || {});
    if (entries.length) p.hset("c:" + c, Object.fromEntries(entries.map(([id, d]) => [id, JSON.stringify(d)])));
  }
  p.incr("rev");
  await p.exec();
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!redis) {
    return res.status(500).json({ code: "no_db", error: "La base Redis n'est pas branchée au projet Vercel." });
  }
  try {
    await ensureSeed();

    if (req.method === "GET") {
      const rev = Number(await redis.get("rev")) || 0;
      if (req.query.since !== undefined && String(rev) === String(req.query.since)) {
        return res.json({ rev, changed: false });
      }
      const p = redis.pipeline();
      COLS.forEach((c) => p.hgetall("c:" + c));
      const rows = await p.exec();
      const data = {};
      COLS.forEach((c, i) => {
        data[c] = {};
        for (const [id, v] of Object.entries(rows[i] || {})) data[c][id] = parse(v);
      });
      return res.json({ rev, data });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
      const { op, col, id, data } = body;
      if (!COLS.includes(col) || !ID.test(String(id || "")) || !["set", "update", "delete"].includes(op)) {
        return res.status(400).json({ code: "invalid_argument", error: "Requête invalide." });
      }
      const key = "c:" + col;
      if (op === "delete") {
        await redis.hdel(key, id);
      } else {
        if (!isObj(data)) return res.status(400).json({ code: "invalid_argument", error: "Données invalides." });
        let doc = data;
        if (op === "update") {
          const cur = await redis.hget(key, id);
          if (cur == null) return res.status(404).json({ code: "invalid_argument", error: "Élément introuvable." });
          doc = merge(parse(cur), data);
        }
        const json = JSON.stringify(doc);
        if (json.length > MAX_BYTES) return res.status(413).json({ code: "invalid_argument", error: "Trop volumineux." });
        await redis.hset(key, { [id]: json });
      }
      const rev = await redis.incr("rev");
      return res.json({ ok: true, rev });
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ code: "invalid_argument", error: "Méthode non autorisée." });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ code: "unavailable", error: "Erreur serveur." });
  }
}
