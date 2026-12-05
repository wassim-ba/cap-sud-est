// Client for /api/db with the same small surface the page was written against
// (doc / collection / onSnapshot / set / update / delete / add). Polls for changes.
window.CapDB = (() => {
  const COLS = ["trip", "goals", "stops", "posts", "savings", "photos", "wishes", "comments", "deposits", "watches", "fares", "alerts", "notes", "packing"];
  const state = { rev: -1, data: Object.fromEntries(COLS.map((c) => [c, {}])) };
  const listeners = new Set();
  let loaded = false;
  const errorFns = new Set();

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const merge = (a, b) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
    return out;
  };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const snapDoc = (col, id) => {
    const d = state.data[col] && state.data[col][id];
    return { id, exists: !!d, data: () => d, metadata: { fromCache: false, hasPendingWrites: false } };
  };
  const deliver = (l) => {
    if (l.kind === "doc") l.fn(snapDoc(l.col, l.id));
    else {
      const docs = Object.keys(state.data[l.col] || {}).map((id) => snapDoc(l.col, id));
      l.fn({ docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } });
    }
  };
  const emit = () => listeners.forEach(deliver);

  let pulling = null, again = false;
  async function pull() {
    // A write that lands while a pull is in flight needs a fresh pull afterwards.
    if (pulling) { again = true; return pulling; }
    pulling = (async () => {
      try {
        const r = await fetch("/api/db?since=" + state.rev, { cache: "no-store" });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw { code: j.code || "unavailable", message: j.error || "" };
        if (j.changed !== false) { state.rev = j.rev; state.data = { ...state.data, ...j.data }; emit(); }
        else if (!loaded) emit();
        loaded = true;
      } catch (e) {
        errorFns.forEach((fn) => fn(e && e.code ? e : { code: "unavailable", message: String(e) }));
      } finally {
        pulling = null;
        if (again) { again = false; pull(); }
      }
    })();
    return pulling;
  }

  async function send(body, applyLocal) {
    const before = clone(state.data);
    applyLocal(); emit();
    try {
      const r = await fetch("/api/db", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { code: j.code || "unavailable", message: j.error || "" };
    } catch (e) {
      state.data = before; emit();
      throw e && e.code ? e : { code: "unavailable", message: String(e) };
    }
    pull();
  }

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function docRef(col, id) {
    return {
      id, path: col + "/" + id,
      async get() { if (!loaded) await pull(); return snapDoc(col, id); },
      set(data) { return send({ op: "set", col, id, data }, () => { state.data[col][id] = clone(data); }); },
      update(data) {
        if (!state.data[col][id]) return Promise.reject({ code: "invalid_argument", message: "Élément introuvable." });
        return send({ op: "update", col, id, data }, () => { state.data[col][id] = merge(state.data[col][id], clone(data)); });
      },
      delete() { return send({ op: "delete", col, id }, () => { delete state.data[col][id]; }); },
      onSnapshot(fn, err) { return subscribe({ kind: "doc", col, id, fn }, err); },
    };
  }
  function subscribe(l, err) {
    listeners.add(l);
    if (err) errorFns.add(err);
    if (loaded) setTimeout(() => deliver(l), 0); else pull();
    return () => { listeners.delete(l); if (err) errorFns.delete(err); };
  }
  function check(col) { if (!COLS.includes(col)) throw new TypeError("Collection inconnue : " + col); }

  setInterval(() => { if (document.visibilityState === "visible") pull(); }, 4000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });

  return {
    doc(path) { const [col, id] = path.split("/"); check(col); return docRef(col, id); },
    collection(col) {
      check(col);
      return {
        doc: (id) => docRef(col, id || newId()),
        async add(data) { const ref = docRef(col, newId()); await ref.set(data); return ref; },
        onSnapshot(fn, err) { return subscribe({ kind: "col", col, fn }, err); },
      };
    },
  };
})();
