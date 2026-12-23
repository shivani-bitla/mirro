import crypto from 'node:crypto';

export const SECRET_NAMES = ['JWT_SECRET', 'INTERNAL_TOKEN', 'BETTER_AUTH_SECRET'];

/**
 * Fills in any signing secret the environment does not set. Values are random,
 * created once and kept in Postgres, so every service and every restart gets
 * the same ones and nobody has to generate or paste them. A value set in the
 * environment always wins, and is never written to the database.
 */
export async function ensureSecrets(pool, env = process.env) {
  const missing = SECRET_NAMES.filter((name) => !env[name]);
  if (!missing.length) return missing;
  const client = await pool.connect();
  try {
    // services boot at the same time; let one of them create the values
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(424243)');
    await client.query('CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for (const name of missing) {
      await client.query('INSERT INTO app_secrets (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [name, crypto.randomBytes(32).toString('hex')]);
    }
    const { rows } = await client.query('SELECT name, value FROM app_secrets WHERE name = ANY($1)', [missing]);
    await client.query('COMMIT');
    for (const { name, value } of rows) env[name] = value;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return missing;
}
