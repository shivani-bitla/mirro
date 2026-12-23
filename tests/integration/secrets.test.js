// Generated signing secrets, against real Postgres (skipped without DATABASE_URL).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureSecrets, SECRET_NAMES } from '@mirro/shared/node';

const d = process.env.DATABASE_URL ? describe : describe.skip;

d('generated secrets', () => {
  const schema = `secrets_test_${process.pid}`;
  let admin, pool;
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin?.end();
  });

  it('gives services that boot together the same random values', async () => {
    const envs = [{}, {}, {}, {}];
    await Promise.all(envs.map((env) => ensureSecrets(pool, env)));
    for (const name of SECRET_NAMES) {
      expect(envs[0][name]).toMatch(/^[0-9a-f]{64}$/);
      expect(new Set(envs.map((env) => env[name])).size).toBe(1);
    }
    expect(new Set(SECRET_NAMES.map((name) => envs[0][name])).size).toBe(SECRET_NAMES.length);
  });

  it('keeps a value set in the environment and does not store it', async () => {
    const env = { JWT_SECRET: 'mine' };
    await ensureSecrets(pool, env);
    expect(env.JWT_SECRET).toBe('mine');
    const { rows } = await pool.query('SELECT 1 FROM app_secrets WHERE value = $1', ['mine']);
    expect(rows).toHaveLength(0);
  });
});
