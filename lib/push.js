// Web push to the phones that turned notifications on (iPhone: app added to the home screen).
import * as webpush from "web-push";
import crypto from "node:crypto";

const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
let ready = false;
function init() {
  if (ready || !pub || !priv) return ready;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "https://wassmel.vercel.app", pub, priv);
  return (ready = true);
}
export const pushEnabled = () => !!(pub && priv);
export const publicKey = () => pub || null;
export const subId = (endpoint) => crypto.createHash("sha256").update(String(endpoint)).digest("base64url").slice(0, 40);

/** Sends to every saved subscription; forgets the ones the browser has revoked. Returns how many got it. */
export async function sendAll(store, payload) {
  if (!init()) return 0;
  const subs = (await store.all(["pushsubs"])).pushsubs || {};
  let sent = 0;
  await Promise.all(Object.entries(subs).map(async ([id, s]) => {
    try {
      await webpush.sendNotification(s.subscription, JSON.stringify(payload), { TTL: 60 * 60 * 24 });
      sent++;
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await store.del("pushsubs", id);
      else console.error("push:", e && (e.statusCode || e.message));
    }
  }));
  return sent;
}
