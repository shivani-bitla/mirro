import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(here, '../../../db/schema.sql');

export async function migrate(pool) {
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
