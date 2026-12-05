import seed from "../lib/seed.js";
import { getStore } from "../lib/store.js";

const COLS = ["trip", "goals", "stops", "posts", "savings", "photos", "wishes", "comments", "deposits", "watches", "fares", "alerts", "notes", "packing"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BYTES = 64 * 1024;

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
  return out;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const store = await getStore();
  if (!store) {
    return res.status(500).json({ code: "no_db", error: "Aucune base de données n'est branchée au projet Vercel." });
  }
  try {
    await store.ensureSeed(seed, COLS);

    if (req.method === "GET") {
      const rev = await store.rev();
      if (req.query.since !== undefined && String(rev) === String(req.query.since)) {
        return res.json({ rev, changed: false });
      }
      return res.json({ rev, data: await store.all(COLS) });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
      const { op, col, id, data } = body;
      if (!COLS.includes(col) || !ID.test(String(id || "")) || !["set", "update", "delete"].includes(op)) {
        return res.status(400).json({ code: "invalid_argument", error: "Requête invalide." });
      }
      if (op === "delete") {
        await store.del(col, id);
      } else {
        if (!isObj(data)) return res.status(400).json({ code: "invalid_argument", error: "Données invalides." });
        let doc = data;
        if (op === "update") {
          const cur = await store.get(col, id);
          if (cur == null) return res.status(404).json({ code: "invalid_argument", error: "Élément introuvable." });
          doc = merge(cur, data);
        }
        if (JSON.stringify(doc).length > MAX_BYTES) {
          return res.status(413).json({ code: "invalid_argument", error: "Trop volumineux." });
        }
        await store.put(col, id, doc);
      }
      return res.json({ ok: true, rev: await store.bump() });
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ code: "invalid_argument", error: "Méthode non autorisée." });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ code: "unavailable", error: "Erreur serveur." });
  }
}
