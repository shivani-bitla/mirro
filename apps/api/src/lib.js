import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { resolveRole, roleAtLeast, syncOrder } from '@mirro/shared';

export const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
export const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || 'dev-internal-token';
// One or more sync instances; requests are spread across them (any instance can
// serve any board because instances share updates over Redis).
export const SYNC_URLS = (process.env.SYNC_INTERNAL_URLS || process.env.SYNC_INTERNAL_URL || 'http://localhost:4001')
  .split(',').map((s) => s.trim()).filter(Boolean);

export const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function signToken(user, ttl = '30d') {
  return jwt.sign({ sub: user.id, name: user.name }, JWT_SECRET, { expiresIn: ttl });
}

export function authMiddleware(pool) {
  return wrap(async (req, _res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) throw new HttpError(401, 'unauthorized', 'Missing bearer token');
    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch {
      throw new HttpError(401, 'unauthorized', 'Invalid or expired token');
    }
    const { rows } = await pool.query('SELECT id, email, name, handle FROM users WHERE id = $1', [payload.sub]);
    if (!rows[0]) throw new HttpError(401, 'unauthorized', 'Unknown user');
    req.user = rows[0];
    req.token = token;
    next();
  });
}

/** Load the caller's role on :boardId and reject if below `needed`. Sets req.role. */
export function requireBoardRole(pool, needed) {
  return wrap(async (req, _res, next) => {
    const role = await resolveRole(pool, req.params.boardId, req.user.id);
    if (!role) throw new HttpError(404, 'not_found', 'Board not found');
    if (!roleAtLeast(role, needed)) throw new HttpError(403, 'forbidden', `Requires ${needed} role (you are ${role})`);
    req.role = role;
    next();
  });
}

export async function sync(method, path, body, { raw = false } = {}) {
  let lastErr;
  const boardId = path.split('/')[3] || '';
  for (const base of syncOrder(SYNC_URLS, boardId)) {
    try {
      const res = await fetch(base + path, {
        method,
        headers: { 'x-internal-token': INTERNAL_TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (raw) {
        if (!res.ok) throw new HttpError(res.status, 'sync_error');
        return new Uint8Array(await res.arrayBuffer());
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new HttpError(res.status, data.error || 'sync_error', data.error);
      return data;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      lastErr = e; // connection error: try the next instance
    }
  }
  throw new HttpError(503, 'sync_unavailable', lastErr?.message);
}

/** Unlike sync(), this calls every instance: a user's browser may be connected to any of them. */
function syncAll(path, body) {
  return Promise.allSettled(SYNC_URLS.map((base) => fetch(base + path, {
    method: 'POST',
    headers: { 'x-internal-token': INTERNAL_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })));
}

/**
 * Close all of a user's sockets after their access changed. They reconnect at once with
 * their new rights, or are refused.
 */
export const disconnectUser = (userId) => syncAll('/internal/kick', { userId });

/**
 * Tell open browsers to fetch again: everyone on this board its comments, and these users
 * their notifications. Not awaited by the routes: what changed is already saved.
 */
export const announce = ({ boardId, userIds }) => syncAll('/internal/notify', { boardId, userIds });

export function makeHandle(name, email) {
  const base = (name || email.split('@')[0]).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'user';
  return base;
}
