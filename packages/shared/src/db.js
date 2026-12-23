import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(here, '../../../db/schema.sql');

/**
 * A connection pool that survives Postgres restarting. pg reports a dropped connection as an
 * 'error' event, which stops the whole process when nobody listens. Listening is enough: the
 * query that was running fails by itself, and the pool opens a new connection for the next.
 */
export function openPool(options) {
  const pool = new pg.Pool({ ...poolConfig(), ...options });
  pool.on('connect', (client) => client.on('error', () => {})); // while a query or transaction uses it
  pool.on('error', (e) => console.warn('[pg] lost a connection:', e.message)); // while it is idle
  return pool;
}

const WRONG_SETTINGS = ['28P01', '28000', '3D000']; // password, user or database name: waiting won't help

/**
 * Wait for Postgres when a service starts. Exiting instead would use up the few restarts a
 * host allows (Railway: 10) quickly, and leave Mirro down even after Postgres is back.
 */
export async function waitForDatabase(pool, { forMs = 5 * 60_000, everyMs = 2000 } = {}) {
  const giveUp = Date.now() + forMs;
  for (;;) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      if (WRONG_SETTINGS.includes(e.code) || Date.now() > giveUp) throw e;
      console.warn('[pg] waiting for Postgres:', e.message || e.code);
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }
}

export async function migrate(pool) {
  await waitForDatabase(pool);
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  // serialise concurrent boots of several services
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(424242)');
    await client.query(sql);
  } finally {
    await client.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    client.release();
  }
}

export function poolConfig() {
  const url = process.env.DATABASE_URL || 'postgres://mirro:mirro@localhost:5432/mirro';
  const ssl = /sslmode=require/.test(url) || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined;
  // without a timeout, a service that boots while Postgres is moving hangs instead of restarting
  return { connectionString: url, ssl, max: Number(process.env.PG_POOL_MAX || 10), connectionTimeoutMillis: 10_000 };
}
