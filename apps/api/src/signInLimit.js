// A limit on password guessing per account. Better Auth already limits attempts per
// visitor address, but an address can be forged by anyone who reaches the api without
// going through our proxy. The account being guessed can't be.
import { APIError, createAuthMiddleware } from 'better-auth/api';

const MAX = 20;
const WINDOW_MS = 15 * 60_000;

/** Better Auth hooks. They also cover our own /api/auth/login, which calls the same endpoint. */
export function signInLimitHooks({ now = Date.now } = {}) {
  const attempts = new Map(); // email -> { count, until }
  const emailOf = (ctx) => (ctx.path === '/sign-in/email' ? String(ctx.body?.email || '').trim().toLowerCase() : '');
  return {
    before: createAuthMiddleware(async (ctx) => {
      const email = emailOf(ctx);
      if (!email) return;
      const t = now();
      if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until <= t) attempts.delete(k);
      let a = attempts.get(email);
      if (!a || a.until <= t) attempts.set(email, a = { count: 0, until: t + WINDOW_MS });
      // counted before the password is checked, so a burst of parallel guesses is caught too
      if (++a.count > MAX) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many attempts for this account. Try again in a few minutes.' });
    }),
    after: createAuthMiddleware(async (ctx) => {
      const email = emailOf(ctx);
      if (email && ctx.context.newSession) attempts.delete(email);
    }),
  };
}
