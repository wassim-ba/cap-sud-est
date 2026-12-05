import crypto from "node:crypto";
import seed from "../lib/seed.js";
import { getStore } from "../lib/store.js";
import { extractUrl, fetchPreview, analyze, analysisEnabled } from "../lib/share.js";

const DEFAULT_KINDS = ["Idée", "Spot", "Bouffe", "Lien", "Vidéo", "Logement"];
const COLS = ["trip", "goals", "stops", "posts", "savings", "photos", "wishes", "comments", "deposits", "watches", "fares", "alerts", "notes", "packing"];

function sameKey(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Accepts POST (JSON or form) and GET, so the iPhone Shortcut, the Android app and the
// installed web app can all send here. Fields: url, text, title, note, who, key.
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, message: "Méthode non autorisée." });
  }
  const body = req.method === "POST" ? (typeof req.body === "string" ? safeJson(req.body) : req.body || {}) : {};
  const field = (k) => String(body[k] ?? req.query[k] ?? "").trim();

  const shareKey = process.env.SHARE_KEY;
  if (!shareKey) {
    return res.status(503).json({ ok: false, message: "Le partage n'est pas activé : ajoute la variable SHARE_KEY dans Vercel." });
  }
  if (!sameKey(field("key"), shareKey)) {
    return res.status(401).json({ ok: false, message: "Clé de partage incorrecte." });
  }

  const store = await getStore();
  if (!store) return res.status(500).json({ ok: false, message: "Aucune base de données n'est branchée." });

  const text = [field("title"), field("text")].filter(Boolean).join("\n").slice(0, 2000);
  let url = extractUrl(field("url")) || extractUrl(text);
  if (field("debug") === "1" && url) {
    const trace = [];
    const preview = await fetchPreview(url, trace);
    return res.json({ ok: true, preview, trace });
  }
  let note = (url ? text.replace(url, "") : text).trim().slice(0, 500);
  if (!url && !note && !field("reanalyze")) return res.status(400).json({ ok: false, message: "Rien à partager : envoie un lien ou un texte." });

  try {
    await store.ensureSeed(seed, COLS);
    const all = await store.all(COLS);

    // "Réanalyser": redo the preview and the analysis of a post already on the wall.
    const redoId = field("reanalyze");
    const redo = redoId && all.posts[redoId] ? all.posts[redoId] : null;
    if (redoId && !redo) return res.status(404).json({ ok: false, message: "Ce post n'existe plus." });
    if (redo) {
      url = url || redo.url || null;
      note = note || redo.note || (redo.ai ? "" : redo.url ? "" : redo.text) || "";
    }

    if (url && !redo) {
      const dup = Object.entries(all.posts).find(([, p]) => p.url === url);
      if (dup) return res.json({ ok: true, duplicate: true, id: dup[0], message: `Déjà sur le mur : ${dup[1].title || dup[1].text}` });
    }

    const trip = all.trip.main || {};
    const kinds = Array.isArray(trip.postKinds) && trip.postKinds.length ? trip.postKinds : DEFAULT_KINDS;
    const travelers = Array.isArray(trip.travelers) ? trip.travelers : ["Wass", "Mélina"];
    const whoRaw = field("who").toLowerCase();
    const owner = whoRaw === "t0" || whoRaw === "t1" ? whoRaw
      : travelers.findIndex((n) => String(n).toLowerCase() === whoRaw) >= 0 ? "t" + travelers.findIndex((n) => String(n).toLowerCase() === whoRaw)
      : null;
    // The installed app sends its device id; the dashboard knows which of the two it belongs to.
    const member = trip.members && trip.members[field("device")];
    const ownerFinal = owner || (member === 0 || member === 1 ? "t" + member : null);

    const preview = url ? await fetchPreview(url) : { url: "", site: "", title: "", description: "", image: "", author: "" };
    const ai = await analyze({ preview, note, kinds, countries: Array.isArray(trip.countries) ? trip.countries : [] });

    const fallbackKind = kinds.includes("Lien") ? "Lien" : kinds[0];
    const post = {
      text: ai?.summary || note || preview.description || preview.title || url,
      title: ai?.title || preview.title || "",
      url: url || null,
      image: /^https:\/\//i.test(preview.image) ? preview.image : null,
      site: preview.site || null,
      kind: ai?.kind || fallbackKind,
      place: ai?.place || "",
      city: ai?.city || "",
      activities: ai?.activities || [],
      when: ai?.when || "",
      confidence: ai?.confidence || null,
      cc: ai?.cc || null,
      lat: ai?.lat ?? null,
      lon: ai?.lon ?? null,
      tags: [],
      note: note && ai ? note : "",
      ai: !!ai,
      owner: ownerFinal,
      by: null,
      likes: [],
      source: "share",
      createdAt: Date.now(),
    };
    if (redo) {
      // keep who shared it, when, and the reactions
      Object.assign(post, { owner: redo.owner ?? post.owner, by: redo.by ?? null, likes: redo.likes || [], createdAt: redo.createdAt || post.createdAt, source: redo.source || post.source });
      if (!note && redo.note) post.note = redo.note;
    }
    const id = redo ? redoId : Date.now().toString(36) + crypto.randomBytes(4).toString("hex");
    await store.put("posts", id, post);
    await store.bump();

    const where = [post.place, post.city, post.cc].filter(Boolean).join(", ");
    const message = `Ajouté au mur : ${post.title || post.kind}${where ? " (" + where + ")" : ""}`;
    if (field("ui") === "1") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(page(message));
    }
    return res.json({ ok: true, id, kind: post.kind, title: post.title, summary: post.text, place: post.place, city: post.city, country: post.cc, activities: post.activities, when: post.when, confidence: post.confidence, analysed: post.ai, message });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, message: "Erreur serveur, réessaie dans un instant." });
  }
}

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function page(message) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Partagé</title></head><body style="font-family:system-ui,sans-serif;background:#f7f6fb;color:#0f0d14;display:flex;align-items:center;justify-content:center;min-height:90vh;padding:24px;text-align:center">
<div><p style="font-size:1.2rem;font-weight:600">${esc(message)}</p><p><a href="/#partages" style="color:#6d3fe0;font-weight:700">Ouvrir le mur</a></p></div></body></html>`;
}
