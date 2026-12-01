import crypto from "node:crypto";
import { getStore } from "../lib/store.js";
import { sendAll } from "../lib/push.js";
import { scanTravelpayouts, checkGoogle, tpEnabled, serpEnabled, SERP_MONTHLY_CAP } from "../lib/flights.js";

const COLS = ["trip", "watches", "fares", "alerts"];
const COOLDOWN_MS = 3 * 24 * 3600 * 1000;
const COUNTRY_FR = { TH: "Thaïlande", VN: "Vietnam", KH: "Cambodge", LA: "Laos", ID: "Indonésie", MY: "Malaisie", SG: "Singapour", PH: "Philippines", MM: "Myanmar", BN: "Brunei", TL: "Timor oriental" };

const AIRPORTS_FR = { BKK: "Bangkok", DMK: "Bangkok", HKT: "Phuket", CNX: "Chiang Mai", KBV: "Krabi", USM: "Koh Samui", SGN: "Hô Chi Minh-Ville", HAN: "Hanoï", DAD: "Da Nang", PQC: "Phú Quốc", PNH: "Phnom Penh", SAI: "Siem Reap", VTE: "Vientiane", LPQ: "Luang Prabang", DPS: "Bali", JKT: "Jakarta", CGK: "Jakarta", KUL: "Kuala Lumpur", PEN: "Penang", SIN: "Singapour", MNL: "Manille", CEB: "Cebu", RGN: "Yangon", BWN: "Bandar Seri Begawan", DIL: "Dili" };

function sameSecret(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return !!b && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// GET without credentials: which price sources are configured.
// Vercel's daily cron (Authorization: Bearer CRON_SECRET) or the app (key = SHARE_KEY): runs the checks.
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const body = req.method === "POST" ? (typeof req.body === "string" ? safeJson(req.body) : req.body || {}) : {};
  const field = (k) => String(body[k] ?? req.query[k] ?? "").trim();
  const isCron = sameSecret((req.headers.authorization || "").replace(/^Bearer /, ""), process.env.CRON_SECRET);
  const isApp = sameSecret(field("key"), process.env.SHARE_KEY);

  const store = await getStore();
  if (!store) return res.status(500).json({ ok: false, message: "Aucune base de données n'est branchée." });

  if (!isCron && !isApp) {
    if (field("key")) return res.status(401).json({ ok: false, message: "Clé de partage incorrecte." });
    return res.json({ ok: true, aviasales: tpEnabled(), google: serpEnabled(), googleUsed: await serpUsed(store), googleCap: SERP_MONTHLY_CAP });
  }
  if (!tpEnabled() && !serpEnabled()) {
    return res.status(503).json({ ok: false, message: "Aucune source de prix : ajoute TRAVELPAYOUTS_TOKEN et/ou SERPAPI_KEY dans Vercel." });
  }

  const trace = field("debug") === "1" ? [] : null;
  const log = (m) => { if (trace) trace.push(m); };
  try {
    const results = await runChecks(store, { watchId: field("watch") || null, useGoogle: field("google") !== "0", log });
    return res.json({ ok: true, results, googleUsed: await serpUsed(store), ...(trace ? { trace } : {}) });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, message: "La vérification des prix a échoué." });
  }
}

const monthKey = () => new Date().toISOString().slice(0, 7);
async function serpUsed(store) { return ((await store.get("meta", "serp-" + monthKey())) || {}).count || 0; }
async function serpCount(store) { const n = (await serpUsed(store)) + 1; await store.put("meta", "serp-" + monthKey(), { count: n }); return n; }

function label(watch) {
  const to = String(watch.to || "").toUpperCase();
  return watch.toLabel || COUNTRY_FR[to] || AIRPORTS_FR[to] || to;
}
const fmtDay = (s) => s ? new Date(s + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" }) : "";

async function runChecks(store, { watchId, useGoogle, log }) {
  const all = await store.all(COLS);
  const watches = Object.entries(all.watches || {}).filter(([id, w]) => (watchId ? id === watchId : w.enabled !== false));
  const out = [];
  for (const [id, w] of watches) {
    if (!w.dateFrom || !w.dateTo || !w.to) { out.push({ id, skipped: "incomplet" }); continue; }
    const prev = all.fares[id] || {};
    const scan = await scanTravelpayouts(w, log);
    const ranked = Object.values(scan.days).sort((a, b) => a.price - b.price);
    const errors = [...scan.errors];

    // Google Flights: the best Aviasales day, or, when Aviasales knows few days, up to 3 dates spread over the window.
    let live = null; const googleDays = [];
    if (useGoogle && serpEnabled()) {
      const dates = ranked.length >= 5 ? [ranked[0]] : spreadDates(w.dateFrom, w.dateTo, ranked[0], await googleAllowance(store, watches.length));
      for (const cand of dates) {
        if ((await serpUsed(store)) >= SERP_MONTHLY_CAP) { errors.push("Quota Google Flights du mois atteint"); break; }
        try {
          await serpCount(store);
          const g = await checkGoogle(w, cand, log);
          if (g && g.price) { googleDays.push(g); if (!live || g.price < live.price) live = g; }
          else if (g && !live) live = g;
        } catch (e) { errors.push("Google Flights : " + e.message); log("google failed: " + e.message); }
      }
    }
    const candidates = [ranked[0], live && live.price ? live : null].filter(Boolean).sort((a, b) => a.price - b.price);
    const best = candidates[0] || null;
    const now = Date.now();
    const history = [...(prev.history || [])];
    if (best) history.push({ t: now, p: best.price });
    while (history.length > 120) history.shift();
    const lowest = best ? Math.min(best.price, prev.lowest ?? Infinity) : prev.lowest ?? null;

    const calendar = {};
    for (const [day, f] of Object.entries(scan.days)) calendar[day] = { p: f.price, d: f.destination, s: f.transfers };
    for (const g of googleDays) if (!calendar[g.departAt] || g.price < calendar[g.departAt].p) calendar[g.departAt] = { p: g.price, d: g.destAirport, s: g.stops, g: 1 };
    await store.put("fares", id, {
      watchId: id, checkedAt: now, best, live, lowest: Number.isFinite(lowest) ? lowest : null,
      top: ranked.slice(0, 6), calendar, history, errors: errors.slice(0, 5),
    });

    // A price worth telling them about: under their threshold, a clear new low, or Google says "low".
    let reason = null;
    if (best && w.maxPrice && best.price <= w.maxPrice) reason = `sous ton seuil de ${w.maxPrice} €`;
    else if (best && prev.lowest && best.price <= prev.lowest * 0.95) reason = `nouveau prix le plus bas (avant ${prev.lowest} €)`;
    else if (live && live.price && live.level === "low") reason = "Google Flights le classe « prix bas »";
    if (reason) {
      const recent = Object.values(all.alerts || {}).some((a) => a.watchId === id && now - a.createdAt < COOLDOWN_MS && a.price <= best.price);
      if (!recent) {
        const code = best.destAirport || best.destination || "";
        const where = AIRPORTS_FR[code] || code;
        const stops = best.stops ?? best.transfers;
        const title = `${best.price} € · Paris → ${label(w)}`;
        const text = `${fmtDay(best.departAt)}${best.returnAt ? " → " + fmtDay(best.returnAt) : ""}${where ? " · " + where : ""}${stops != null ? " · " + (stops ? stops + " escale" + (stops > 1 ? "s" : "") : "direct") : ""} — ${reason}`;
        const alertId = now.toString(36) + crypto.randomBytes(3).toString("hex");
        await store.put("alerts", alertId, { watchId: id, title, body: text, price: best.price, departAt: best.departAt, url: best.url || null, createdAt: now });
        await sendAll(store, { title: "✈️ " + title, body: text, url: "/#vols", tag: "vol-" + id });
        log("alert: " + title);
      }
    }
    out.push({ id, google: googleDays.map((g) => `${g.departAt}: ${g.price} €`), best: best ? { price: best.price, departAt: best.departAt, source: best.source } : null, live: live ? { price: live.price, level: live.level } : null, days: ranked.length, alerted: !!reason, errors });
  }
  if (out.length) await store.bump();
  return out;
}

/** How many Google searches one watch may use now: 3 while the month's quota is on pace, else 1. */
async function googleAllowance(store, nWatches) {
  const used = await serpUsed(store), d = new Date();
  const daysInMonth = new Date(d.getUTCFullYear(), d.getUTCMonth() + 1, 0).getDate();
  const onPace = (SERP_MONTHLY_CAP * d.getUTCDate()) / daysInMonth;
  return used + 3 * Math.max(1, nWatches) <= onPace + 3 * Math.max(1, nWatches) ? 3 : 1;
}
/** n departure dates for Google: the best known day first, then dates spread over the window. */
function spreadDates(from, to, best, n) {
  const out = best ? [best] : [];
  const a = new Date(from + "T12:00:00Z").getTime(), b = new Date(to + "T12:00:00Z").getTime();
  const picks = n <= 1 ? [0.5] : [0, 0.5, 1];
  for (const f of picks) {
    if (out.length >= n) break;
    const day = new Date(a + (b - a) * f).toISOString().slice(0, 10);
    if (!out.some((c) => c.departAt === day)) out.push({ departAt: day });
  }
  return out.slice(0, n);
}

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }
