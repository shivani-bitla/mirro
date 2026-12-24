import { newId } from '@mirro/shared';

const TOKEN_KEY = 'mirro.token';
const DEVICE_KEY = 'mirro.device';

/**
 * Who this tab acts as. Signing in is shared by every tab of the browser, but a ?token=
 * link counts only in the tab it was opened in: it can't replace someone's own sign-in,
 * and several people's links can be open side by side. If nobody is signed in, new tabs
 * use the first link too, so a visitor with only a link can open more of them.
 */
export const auth = {
  get token() { return this.linkToken || localStorage.getItem(TOKEN_KEY); },
  get linkToken() { return sessionStorage.getItem(TOKEN_KEY); },
  useLink(token) {
    sessionStorage.setItem(TOKEN_KEY, token);
    if (!localStorage.getItem(TOKEN_KEY)) localStorage.setItem(TOKEN_KEY, token);
  },
  signIn(token) {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(TOKEN_KEY, token);
  },
  /** Forget the token in use: the link's if there is one, which uncovers the person's own. */
  drop() {
    const { token } = this;
    for (const store of [sessionStorage, localStorage]) if (store.getItem(TOKEN_KEY) === token) store.removeItem(TOKEN_KEY);
  },
};

/** A random id kept in this browser, so the server can tell a user's devices apart. */
export function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) localStorage.setItem(DEVICE_KEY, id = newId('dev'));
  return id;
}

const early = new Map(); // path -> { token, answer }

/** Ask now for something a page is about to need. The next api() call for it gets this answer. */
export function prefetch(path) {
  const answer = api(path);
  early.set(path, { token: auth.token, answer });
  // the page may come much later, so if this fails before then, let it ask again
  answer.catch(() => { if (early.get(path)?.answer === answer) early.delete(path); });
  return answer;
}

export async function api(path, { method = 'GET', body } = {}) {
  const asked = method === 'GET' && early.get(path);
  if (asked) {
    early.delete(path);
    if (asked.token === auth.token) return asked.answer;
  }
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
export async function ba(path, body, method = 'POST', headers = {}) {
  const res = await fetch(`/api/ba${path}`, {
    method,
    credentials: 'include',
    headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || data.code || `HTTP ${res.status}`), { queue: data.queue });
  return data;
}

/**
 * Create an account. When many people on one network join at once, the api puts the rest in
 * line: this keeps asking with the ticket it was given, and reports the place in line.
 * Resolves to null if `left()` says the person stopped waiting.
 */
export async function signUp(body, { onPlace, left }) {
  let ticket;
  for (;;) {
    try {
      return await ba('/sign-up/email', body, 'POST', ticket && { 'x-queue-ticket': ticket });
    } catch (e) {
      if (!e.queue) throw e;
      ticket = e.queue.ticket;
      if (!left()) onPlace(e.queue.place);
      await new Promise((r) => setTimeout(r, e.queue.wait));
      if (left()) return null;
    }
  }
}

/** Start an OAuth redirect (sign-in or linking) and come back to `back`. */
export async function startSocial(endpoint, provider, back, errorBack = '/#/auth/error') {
  const origin = location.origin;
  const r = await ba(endpoint, { provider, callbackURL: origin + back, errorCallbackURL: origin + errorBack });
  if (r.url) location.href = r.url;
}
