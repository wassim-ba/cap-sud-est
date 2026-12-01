// Storage backends. Whichever database Vercel has connected to the project is used:
// Supabase / Postgres (POSTGRES_URL…) first, otherwise Upstash Redis (KV_REST_API_… or UPSTASH_REDIS_REST_…).

const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);

function postgresUrl() {
  return (
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    null
  );
}

async function postgresStore(rawUrl) {
  const { default: postgres } = await import("postgres");
  // Vercel's Supabase URLs carry extras (sslmode, supa=…, pgbouncer=…) that the client would forward
  // to the server as startup parameters; drop them and set SSL explicitly below.
  const url = rawUrl.split("?")[0];
  // prepare:false is required behind Supabase's transaction pooler (port 6543).
  const sql = postgres(url, { prepare: false, max: 1, idle_timeout: 20, ssl: "require", onnotice: () => {} });
  let ready = false;
  async function init() {
    if (ready) return;
    // Two cold starts can race on "create table if not exists"; the loser simply retries once.
    try { await createTables(); } catch (e) { await createTables(); }
    ready = true;
  }
  async function createTables() {
    await sql`create table if not exists capse_docs (col text not null, id text not null, doc jsonb not null, primary key (col, id))`;
    await sql`create table if not exists capse_meta (k text primary key, v bigint not null)`;
    // Keep the tables away from Supabase's public REST API: only this server reads them.
    await sql`alter table capse_docs enable row level security`;
    await sql`alter table capse_meta enable row level security`;
    await sql`create table if not exists capse_blobs (id text primary key, mime text not null, data bytea not null, created_at timestamptz not null default now())`;
    await sql`alter table capse_blobs enable row level security`;
  }
  return {
    async ensureSeed(seed, cols) {
      await init();
      const won = await sql`insert into capse_meta (k, v) values ('seeded', 1) on conflict (k) do nothing returning k`;
      if (!won.length) return;
      for (const c of cols) {
        for (const [id, doc] of Object.entries(seed[c] || {})) {
          await sql`insert into capse_docs (col, id, doc) values (${c}, ${id}, ${sql.json(doc)}) on conflict (col, id) do nothing`;
        }
      }
      await this.bump();
    },
    async rev() {
      await init();
      const r = await sql`select v from capse_meta where k = 'rev'`;
      return r.length ? Number(r[0].v) : 0;
    },
    async bump() {
      await init();
      const r = await sql`insert into capse_meta (k, v) values ('rev', 1) on conflict (k) do update set v = capse_meta.v + 1 returning v`;
      return Number(r[0].v);
    },
    async all(cols) {
      await init();
      const rows = await sql`select col, id, doc from capse_docs`;
      const data = Object.fromEntries(cols.map((c) => [c, {}]));
      for (const r of rows) if (data[r.col]) data[r.col][r.id] = parse(r.doc);
      return data;
    },
    async get(col, id) {
      await init();
      const r = await sql`select doc from capse_docs where col = ${col} and id = ${id}`;
      return r.length ? parse(r[0].doc) : null;
    },
    async put(col, id, doc) {
      await init();
      await sql`insert into capse_docs (col, id, doc) values (${col}, ${id}, ${sql.json(doc)}) on conflict (col, id) do update set doc = excluded.doc`;
    },
    async del(col, id) {
      await init();
      await sql`delete from capse_docs where col = ${col} and id = ${id}`;
    },
    async putBlob(id, mime, buf) { await init(); await sql`insert into capse_blobs (id, mime, data) values (${id}, ${mime}, ${buf})`; },
    async getBlob(id) {
      await init();
      const r = await sql`select mime, data from capse_blobs where id = ${id}`;
      return r.length ? { mime: r[0].mime, data: Buffer.from(r[0].data) } : null;
    },
    async delBlob(id) { await init(); await sql`delete from capse_blobs where id = ${id}`; },
  };
}

async function redisStore(url, token) {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({ url, token });
  return {
    async ensureSeed(seed, cols) {
      if ((await redis.set("seeded", "1", { nx: true })) !== "OK") return;
      const p = redis.pipeline();
      for (const c of cols) {
        const entries = Object.entries(seed[c] || {});
        if (entries.length) p.hset("c:" + c, Object.fromEntries(entries.map(([id, d]) => [id, JSON.stringify(d)])));
      }
      p.incr("rev");
      await p.exec();
    },
    async rev() { return Number(await redis.get("rev")) || 0; },
    async bump() { return redis.incr("rev"); },
    async all(cols) {
      const p = redis.pipeline();
      cols.forEach((c) => p.hgetall("c:" + c));
      const rows = await p.exec();
      const data = {};
      cols.forEach((c, i) => {
        data[c] = {};
        for (const [id, v] of Object.entries(rows[i] || {})) data[c][id] = parse(v);
      });
      return data;
    },
    async get(col, id) { const v = await redis.hget("c:" + col, id); return v == null ? null : parse(v); },
    async put(col, id, doc) { await redis.hset("c:" + col, { [id]: JSON.stringify(doc) }); },
    async del(col, id) { await redis.hdel("c:" + col, id); },
    async putBlob(id, mime, buf) { await redis.hset("blob:" + id, { mime, data: buf.toString("base64") }); },
    async getBlob(id) {
      const v = await redis.hgetall("blob:" + id);
      return v && v.data ? { mime: v.mime, data: Buffer.from(String(v.data), "base64") } : null;
    },
    async delBlob(id) { await redis.del("blob:" + id); },
  };
}

let cached;
export async function getStore() {
  if (cached !== undefined) return cached;
  const pg = postgresUrl();
  const rUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const rTok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  cached = pg ? await postgresStore(pg) : rUrl && rTok ? await redisStore(rUrl, rTok) : null;
  return cached;
}
