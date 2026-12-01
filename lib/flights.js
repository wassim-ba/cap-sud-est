// Flight price tracking.
// - Travelpayouts (Aviasales Data API): cheapest price per departure day, found by Aviasales users
//   in the last 48 h. Free, so it scans every airport of the chosen country and every day of the window.
// - SerpApi (Google Flights): live price for the best candidate + Google's "low / typical / high" verdict.
//   250 free searches a month, so it is only used once per watch per check, with a monthly cap.

const TP = "https://api.travelpayouts.com/aviasales/v3/";
const SERP = "https://serpapi.com/search";
export const SERP_MONTHLY_CAP = 220;

/** Main airports (Travelpayouts accepts city codes) per country. */
export const COUNTRY_AIRPORTS = {
  TH: ["BKK", "HKT", "CNX", "KBV", "USM"],
  VN: ["SGN", "HAN", "DAD", "PQC"],
  KH: ["PNH", "SAI"],
  LA: ["VTE", "LPQ"],
  ID: ["DPS", "JKT"],
  MY: ["KUL", "PEN"],
  SG: ["SIN"],
  PH: ["MNL", "CEB"],
  MM: ["RGN"],
  BN: ["BWN"],
  TL: ["DIL"],
};
/** City code -> airport codes Google Flights understands. */
const GOOGLE_AIRPORTS = { PAR: "CDG,ORY", BKK: "BKK,DMK", JKT: "CGK", LON: "LHR,LGW" };
const googleCode = (c) => GOOGLE_AIRPORTS[c] || c;

const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
function monthsBetween(from, to) {
  const out = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const ey = +to.slice(0, 4), em = +to.slice(5, 7);
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } if (out.length > 12) break; }
  return out;
}

async function getJson(url, headers = {}, ms = 12000) {
  const r = await fetch(url, { headers: { "Accept-Encoding": "gzip, deflate", ...headers }, signal: AbortSignal.timeout(ms) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`HTTP ${r.status}${j && (j.error || j.message) ? ": " + (j.error || j.message) : ""}`);
  return j;
}

export const tpEnabled = () => !!process.env.TRAVELPAYOUTS_TOKEN;
export const serpEnabled = () => !!process.env.SERPAPI_KEY;

/** Destinations to scan for a watch: a country code expands to its airports. */
export function destinationsOf(watch) {
  const to = String(watch.to || "").toUpperCase();
  return COUNTRY_AIRPORTS[to] ? COUNTRY_AIRPORTS[to] : to ? [to] : [];
}

function normalizeTp(t, currency) {
  return {
    price: Math.round(t.price),
    currency,
    origin: t.origin_airport || t.origin,
    destination: t.destination,
    destAirport: t.destination_airport || t.destination,
    departAt: t.departure_at ? t.departure_at.slice(0, 10) : null,
    returnAt: t.return_at ? t.return_at.slice(0, 10) : null,
    airline: t.airline || "",
    transfers: typeof t.transfers === "number" ? t.transfers : null,
    returnTransfers: typeof t.return_transfers === "number" ? t.return_transfers : null,
    duration: t.duration || t.duration_to || null,
    url: t.link ? "https://www.aviasales.com" + t.link : null,
    source: "aviasales",
  };
}

/**
 * Cheapest price per departure day, over every destination airport and every month of the window.
 * Returns { days: {YYYY-MM-DD: fare}, errors: [] }.
 */
export async function scanTravelpayouts(watch, log = () => {}) {
  const token = process.env.TRAVELPAYOUTS_TOKEN;
  const currency = "eur";
  const days = {}; const errors = [];
  if (!token) return { days, errors: ["TRAVELPAYOUTS_TOKEN manquant"] };
  const roundTrip = watch.tripType === "rt";
  const months = monthsBetween(watch.dateFrom, watch.dateTo);
  const jobs = [];
  for (const dest of destinationsOf(watch)) {
    for (const month of months) {
      const q = new URLSearchParams({ origin: watch.from || "PAR", destination: dest, departure_at: month, group_by: "departure_at", currency, market: "fr" });
      if (roundTrip) { q.set("min_trip_duration", String(watch.stayMin || 7)); q.set("max_trip_duration", String(watch.stayMax || watch.stayMin || 30)); }
      if (watch.maxStops === "0") q.set("direct", "true");
      jobs.push(getJson(TP + "grouped_prices?" + q, { "X-Access-Token": token })
        .then((j) => {
          const data = j && j.data && typeof j.data === "object" ? j.data : {};
          const sample = Object.values(data)[0];
          log(`tp ${dest} ${month}: ${Object.keys(data).length} jours` + (sample ? ` (ex. ${String(sample.departure_at).slice(0, 10)} → ${sample.return_at ? String(sample.return_at).slice(0, 10) : "aller simple"}, ${sample.price})` : ""));
          for (const t of Object.values(data)) {
            const f = normalizeTp(t, currency);
            if (!f.departAt || f.departAt < watch.dateFrom || f.departAt > watch.dateTo) continue;
            if (!roundTrip && f.returnAt) continue;
            if (roundTrip && !f.returnAt) continue;
            if (watch.maxStops === "1" && (f.transfers > 1 || (roundTrip && f.returnTransfers > 1))) continue;
            if (!days[f.departAt] || f.price < days[f.departAt].price) days[f.departAt] = f;
          }
        })
        .catch((e) => { errors.push(`${dest} ${month}: ${e.message}`); log(`tp ${dest} ${month} failed: ${e.message}`); }));
    }
  }
  await Promise.all(jobs);
  return { days, errors };
}

/** Live Google Flights price for one candidate (or for the window's first day when Aviasales found nothing). */
export async function checkGoogle(watch, candidate, log = () => {}) {
  const key = process.env.SERPAPI_KEY;
  if (!key) return null;
  const roundTrip = watch.tripType === "rt";
  const outbound = candidate?.departAt || watch.dateFrom;
  const dests = candidate?.destination ? [candidate.destination] : destinationsOf(watch);
  const q = new URLSearchParams({
    engine: "google_flights",
    departure_id: googleCode(watch.from || "PAR"),
    arrival_id: dests.map(googleCode).join(","),
    outbound_date: outbound,
    type: roundTrip ? "1" : "2",
    currency: "EUR", hl: "fr", gl: "fr",
    stops: watch.maxStops === "0" ? "1" : watch.maxStops === "1" ? "2" : "0",
    api_key: key,
  });
  if (roundTrip) q.set("return_date", candidate?.returnAt || addDays(outbound, watch.stayMin || 14));
  const j = await getJson(SERP + "?" + q, {}, 25000);
  if (j.error) throw new Error(j.error);
  const options = [...(j.best_flights || []), ...(j.other_flights || [])].filter((o) => typeof o.price === "number");
  options.sort((a, b) => a.price - b.price);
  const best = options[0];
  const pi = j.price_insights || {};
  log(`google ${outbound}: ${best ? best.price : "rien"} (${pi.price_level || "?"})`);
  if (!best) return { price: null, level: pi.price_level || null, typical: pi.typical_price_range || null, url: j.search_metadata?.google_flights_url || null, departAt: outbound };
  const legs = best.flights || [];
  return {
    price: Math.round(best.price),
    currency: "EUR",
    level: pi.price_level || null,                     // "low" | "typical" | "high"
    typical: Array.isArray(pi.typical_price_range) ? pi.typical_price_range : null,
    airline: [...new Set(legs.map((l) => l.airline).filter(Boolean))].join(", "),
    stops: Math.max(0, legs.length - 1),
    duration: best.total_duration || null,
    origin: legs[0]?.departure_airport?.id || null,
    destAirport: legs[legs.length - 1]?.arrival_airport?.id || null,
    departAt: outbound,
    returnAt: roundTrip ? q.get("return_date") : null,
    url: j.search_metadata?.google_flights_url || null,
    source: "google",
  };
}
