import { getStore } from "../lib/store.js";
import { pushEnabled, publicKey, subId, sendAll } from "../lib/push.js";

// GET: the public key the browser needs. POST: save this phone's subscription. DELETE: forget it.
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.json({ enabled: pushEnabled(), publicKey: publicKey() });
  const store = await getStore();
  if (!store) return res.status(500).json({ ok: false, message: "Aucune base de données n'est branchée." });
  const body = typeof req.body === "string" ? safeJson(req.body) : req.body || {};
  const sub = body.subscription;
  if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint)) {
    return res.status(400).json({ ok: false, message: "Abonnement invalide." });
  }
  const id = subId(sub.endpoint);
  if (req.method === "DELETE") { await store.del("pushsubs", id); return res.json({ ok: true }); }
  if (req.method === "POST") {
    await store.put("pushsubs", id, {
      subscription: { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys?.p256dh || ""), auth: String(sub.keys?.auth || "") } },
      who: ["t0", "t1"].includes(body.who) ? body.who : null,
      createdAt: Date.now(),
    });
    if (body.test) await sendAll(store, { title: "Cap Sud-Est", body: "Les notifications de prix sont activées sur ce téléphone.", url: "/#vols" });
    return res.json({ ok: true });
  }
  res.setHeader("Allow", "GET, POST, DELETE");
  return res.status(405).end();
}
function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }
