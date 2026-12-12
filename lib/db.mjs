// Vercel + Neon Postgres wiring. DATABASE_URL set in Vercel env (Neon pooled URL).
// Schema is ensured on first DB use per cold start (idempotent DDL from
// lib/schema-sql.mjs, generated from db/migrations/; seed runs once behind
// the _schema_seed marker), so a fresh Neon database works without anyone
// running scripts/migrate.mjs by hand. That manual step was the live 500
// on Bijli: every DB-backed endpoint hit missing tables while /health
// (no DB) was 200.
import pg from 'pg';
import { createPgStore } from './store-pg.mjs';
import { DDL_SQL, SEED_SQL } from './schema-sql.mjs';

export function connectionString(env = process.env) {
  // Neon/Vercel integrations have used several names; accept them all.
  return env.DATABASE_URL || env.POSTGRES_URL || env.POSTGRES_PRISMA_URL
    || env.NEON_DATABASE_URL || '';
}

// Idempotent: safe on an empty DB, on a hand-migrated DB, and on every
// cold start. Seed is exactly the package design seed (13 sourced
// reference figures + 3 EXAMPLE reports, excluded from stats);
// nothing is invented here. Salary seed tables have no unique
// constraint, so ON CONFLICT cannot dedupe a hand-migrated DB: if the
// sentinel table already exists before we run, the schema+seed are
// assumed already applied and only the marker is recorded.
export async function ensureSchema(query) {
  const { rows: existing } = await query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' AND table_name IN ('reference_figures','_schema_seed')`);
  const have = new Set(existing.map(r => r.table_name));
  if (!have.has('_schema_seed')) await query(`CREATE TABLE _schema_seed(
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await query(`SELECT name FROM _schema_seed WHERE name='init'`);
  const seeded = rows.length > 0;
  if (!have.has('reference_figures')) {
    await query(DDL_SQL);
    if (!seeded && SEED_SQL.trim()) await query(SEED_SQL);
  }
  if (!seeded) {
    await query(`INSERT INTO _schema_seed(name) VALUES('init') ON CONFLICT DO NOTHING`);
  }
}

let pool = null, store = null, ready = null;
function getPool() {
  if (!pool) {
    const url = connectionString();
    if (!url) throw new Error('DATABASE_URL not set');
    pool = new pg.Pool({
      connectionString: url, max: 3,
      connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000,
      ssl: url.includes('sslmode=disable') ? false : { rejectUnauthorized: false },
    });
    pool.on('error', (e) => console.error('pg pool error', e.code || e.message));
  }
  return pool;
}

// Run ensureSchema once per instance, under an advisory lock so concurrent
// cold starts on other instances cannot race the DDL/seed. A failure clears
// the cached promise so the next request retries instead of staying poisoned.
function ensureOnce() {
  if (!ready) {
    ready = (async () => {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(741852966)');
        await ensureSchema((t, p) => client.query(t, p));
        await client.query('COMMIT');
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch { /* already closed */ }
        throw e;
      } finally {
        client.release();
      }
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

async function query(text, params) {
  await ensureOnce();
  return getPool().query(text, params);
}

export function getStore() {
  if (!store) store = createPgStore(query);
  return store;
}
