import express from 'express';
import bcrypt from 'bcryptjs';
import { wrap, HttpError, signToken, id, makeHandle } from '../lib.js';

export async function createUser(pool, { email, name, password, isBot = false }) {
  const hash = password ? await bcrypt.hash(password, 10) : null;
  const base = makeHandle(name, email);
  for (let i = 0; i < 50; i++) {
    const handle = i === 0 ? base : `${base}${i + 1}`;
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (id, email, name, handle, password_hash, is_bot) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, email, name, handle',
        [id('u'), email.toLowerCase(), name, handle, hash, isBot]);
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
  await pool.query('INSERT INTO workspaces (id, name, created_by) VALUES ($1,$2,$3)', [wid, name, userId]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'owner')", [wid, userId]);
  return wid;
}

export default function authRoutes(pool, auth) {
  const r = express.Router();

  r.post('/register', wrap(async (req, res) => {
    const { email, name, password } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email', 'A valid email is required');
    if (!password || password.length < 6) throw new HttpError(400, 'weak_password', 'Password must be at least 6 characters');
    const user = await createUser(pool, { email, name: (name || email.split('@')[0]).slice(0, 60), password });
    await createWorkspace(pool, user.id, `${user.name}'s workspace`);
    res.status(201).json({ token: signToken(user), user });
  }));

  r.post('/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1 AND is_bot = FALSE', [(email || '').toLowerCase()]);
    const u = rows[0];
    if (!u || !u.password_hash || !(await bcrypt.compare(password || '', u.password_hash))) {
      throw new HttpError(401, 'invalid_credentials', 'Wrong email or password');
    }
    const user = { id: u.id, email: u.email, name: u.name, handle: u.handle };
    res.json({ token: signToken(user), user });
  }));

  r.get('/me', auth, (req, res) => res.json({ user: req.user }));
  return r;
}
