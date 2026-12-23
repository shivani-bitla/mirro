import { newId } from '@mirro/shared';

const TOKEN_KEY = 'mirro.token';
const DEVICE_KEY = 'mirro.device';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set token(t) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); },
};

/** A random id kept in this browser, so the server can tell a user's devices apart. */
export function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) localStorage.setItem(DEVICE_KEY, id = newId('dev'));
  return id;
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    err.link = data.link; // the share link behind it, when one ended
    throw err;
  }
  return data;
}

/**
 * The live-editing WebSocket. It is on the page's own address, unless the client is
 * hosted apart from the backend (Vercel), where it goes straight to the backend.
 */
export function syncUrl() {
  return `${(import.meta.env.BACKEND_ORIGIN || location.origin).replace(/^http/, 'ws')}/sync`;
}

/** Call a Better Auth endpoint (cookie session). */
export async function ba(path, body, method = 'POST') {
  const res = await fetch(`/api/ba${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.code || `HTTP ${res.status}`);
  return data;
}

/** Start an OAuth redirect (sign-in or linking) and come back to `back`. */
export async function startSocial(endpoint, provider, back, errorBack = '/#/auth/error') {
  const origin = location.origin;
  const r = await ba(endpoint, { provider, callbackURL: origin + back, errorCallbackURL: origin + errorBack });
  if (r.url) location.href = r.url;
}
