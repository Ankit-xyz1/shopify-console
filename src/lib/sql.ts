/**
 * Database connection. Server-side only.
 *  - DATABASE_URL set (Supabase in production): node-postgres pool. Use Supabase's transaction pooler URL
 *    (port 6543) on Vercel. Locks are Postgres advisory locks, so they hold across every serverless instance.
 *  - DATABASE_URL empty (local development and tests): embedded Postgres (PGlite) in var/pgdata, created from
 *    db/schema.sql on first use. Same SQL, no setup. It's single-process, so locks are in-process.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";

export interface Db {
  kind: "postgres" | "embedded";
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  /** Run fn while holding an exclusive lock on `key` (e.g. one case at a time per order). Not reentrant. */
  lock<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

const g = globalThis as unknown as { __db?: Promise<Db> };

export function db(): Promise<Db> {
  return (g.__db ||= (process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL) : embedded())
    .then(async d => { await seedHistory(d); return d; })
    .catch(e => {
      g.__db = undefined; // let the next request try again
      throw e;
    }));
}

/**
 * The claims history drives duplicate, repeat-claimer and refund-cap checks, so it must never be missing.
 * Load data/claims_history.csv once if the table has no history rows yet (db/seed.sql does the same by hand).
 */
async function seedHistory(d: Db) {
  let n: number;
  try {
    const [r] = await d.query(`select count(*)::int as n from claims where source = 'history'`);
    n = Number(r.n);
  } catch (e: any) {
    if (e?.code === "42P01") { console.warn("[db] tables missing: run db/schema.sql (or npm run db:setup)"); return; }
    throw e;
  }
  if (n > 0) return;
  const { historyClaims } = await import("./seed");
  for (const c of historyClaims()) {
    await d.query(
      `insert into claims (order_ref, phone, email, claim_type, items, amount_paise, status, claim_date, source)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'history') on conflict do nothing`,
      [c.orderRef, c.phone, c.email, c.claimType, JSON.stringify(c.items), c.amount, c.status, c.date],
    );
  }
}

async function postgres(url: string): Promise<Db> {
  const pg = await import("pg");
  const { Pool, types } = (pg as any).default || pg;
  types.setTypeParser(20, (v: string) => Number(v)); // bigint paise -> number (safe far beyond any order value)
  types.setTypeParser(1082, (v: string) => v); // date stays 'YYYY-MM-DD'
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: Number(process.env.DB_POOL_MAX || 3), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  pool.on("error", (e: Error) => console.error("[db] idle client error", e.message));
  // Inside a lock, every query runs on the connection that holds the lock: one request never needs more
  // than one pooled connection, so bursts of webhooks can't exhaust the pool and deadlock.
  const held = new AsyncLocalStorage<any>();
  return {
    kind: "postgres",
    async query(text, params) {
      return (await (held.getStore() ?? pool).query(text, params)).rows;
    },
    async lock(key, fn) {
      const inner = held.getStore();
      if (inner) {
        // already inside a lock: take this one on the same connection (advisory locks are per session)
        await inner.query("select pg_advisory_xact_lock(hashtext($1))", [key]);
        return fn();
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock(hashtext($1))", [key]);
        return await held.run(client, fn);
      } finally {
        await client.query("commit").catch(() => {});
        client.release();
      }
    },
  };
}

async function embedded(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR || path.join(process.cwd(), "var", "pgdata");
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const lite = new PGlite(dir);
  await lite.exec(fs.readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8"));
  const locks = new Map<string, Promise<unknown>>();
  return {
    kind: "embedded",
    async query(text, params) {
      return (await lite.query(text, params as any[])).rows as any[];
    },
    async lock(key, fn) {
      const prev = locks.get(key) || Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>(r => (release = r));
      const chained = prev.then(() => mine);
      locks.set(key, chained);
      await prev.catch(() => {});
      try {
        return await fn();
      } finally {
        release();
        if (locks.get(key) === chained) locks.delete(key);
      }
    },
  };
}
