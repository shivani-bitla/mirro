import express from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { wrap, HttpError, signToken, id, makeHandle } from '../lib.js';
import { enabledProviders, PROVIDERS } from '../betterAuth.js';

/** Rows in our own `users` table: Better Auth users (same id), eval users and the AI bot. */
export async function createUser(pool, { email, name, isBot = false, userId = null }) {
  const hash = null; // passwords live in Better Auth's auth_account table
  const base = makeHandle(name, email);
  for (let i = 0; i < 50; i++) {
    const handle = i === 0 ? base : `${base}${i + 1}`;
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (id, email, name, handle, password_hash, is_bot) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, email, name, handle',
        [userId || id('u'), email.toLowerCase(), name, handle, hash, isBot]);
      return rows[0];
    } catch (e) {
      if (e.code === '23505' && /handle/.test(e.constraint || e.detail || '')) continue;
      if (e.code === '23505') throw new HttpError(409, 'email_taken', 'An account with this email already exists');
      throw e;
    }
  }
  throw new HttpError(409, 'handle_taken');
}

export async function createWorkspace(pool, userId, name) {
  const wid = id('w');
  await pool.query('INSERT INTO workspaces (id, name, created_by, admin_id) VALUES ($1,$2,$3,$3)', [wid, name, userId]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'owner')", [wid, userId]);
  return wid;
}

/** Called by Better Auth right after it creates an identity: mirror it into `users`. */
export async function ensureMirroUser(pool, baUser) {
  const { rows } = await pool.query('SELECT id, email, name, handle FROM users WHERE id = $1', [baUser.id]);
  if (rows[0]) return rows[0];
  const user = await createUser(pool, { email: baUser.email, name: (baUser.name || baUser.email.split('@')[0]).slice(0, 60), userId: baUser.id });
  await createWorkspace(pool, user.id, `${user.name}'s workspace`);
  return user;
}

export default function authRoutes(pool, auth, authApi) {
  const r = express.Router();

  // Exchange the Better Auth session cookie for Mirro's bearer token.
  r.get('/token', wrap(async (req, res) => {
    const session = await authApi.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session?.user) throw new HttpError(401, 'unauthorized', 'Not signed in');
    const user = await ensureMirroUser(pool, session.user);
    res.json({ token: signToken(user), user });
  }));

  r.get('/providers', (_req, res) => {
    res.json({ providers: enabledProviders().map((k) => ({ id: k, label: PROVIDERS[k].label })) });
  });

  // JSON wrappers kept for scripts and tests: same Better Auth logic, but they
  // answer with a Mirro token instead of setting a cookie.
  r.post('/register', wrap(async (req, res) => {
    const { email, name, password } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email', 'A valid email is required');
    if (!password || password.length < 8) throw new HttpError(400, 'weak_password', 'Password must be at least 8 characters');
    let out;
    try {
      out = await authApi.signUpEmail({ body: { email, password, name: (name || email.split('@')[0]).slice(0, 60) } });
    } catch (e) {
      throw new HttpError(e.statusCode === 422 || /exist/i.test(e.message) ? 409 : 400, 'register_failed', e.body?.message || e.message);
    }
    const user = await ensureMirroUser(pool, out.user);
    res.status(201).json({ token: signToken(user), user });
  }));

  r.post('/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    let out;
    try {
      out = await authApi.signInEmail({ body: { email: email || '', password: password || '' } });
    } catch (e) {
      if (e.statusCode === 429) throw new HttpError(429, 'too_many_attempts', e.body?.message);
      throw new HttpError(401, 'invalid_credentials', 'Wrong email or password');
    }
    const user = await ensureMirroUser(pool, out.user);
    res.json({ token: signToken(user), user });
  }));

  r.get('/me', auth, (req, res) => res.json({ user: req.user }));
  return r;
}
