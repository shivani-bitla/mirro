// Sign-ups from one network address. The first BURST in any WINDOW_MS go straight through.
// After that people wait in line and are let in one after another, instead of being refused.
// Being let in is what costs something (hashing the password); waiting is only a list entry.
import { randomUUID } from 'node:crypto';
import { APIError, createAuthMiddleware, getIP } from 'better-auth/api';

const BURST = 30;
const WINDOW_MS = 10_000;
const GAP_MS = 500; // between two people let in from the line
const MAX_LINE = 100; // per address: about 50 seconds of waiting
const GONE_MS = 15_000; // someone who stops asking has closed the page, and gives up their place

/** Returns null when the caller may go on, or { full } or { ticket, place, wait } when not yet. */
export function createLine({ now = Date.now } = {}) {
  const lines = new Map(); // address -> { recent: [time], waiting: [{ ticket, seen }], movedAt }
  const tidy = (line, t) => {
    line.recent = line.recent.filter((x) => t - x < WINDOW_MS);
    line.waiting = line.waiting.filter((w) => t - w.seen < GONE_MS);
    return line;
  };
  return (address, ticket) => {
    const t = now();
    if (lines.size > 10_000) for (const [k, l] of lines) if (!tidy(l, t).recent.length && !l.waiting.length) lines.delete(k);
    if (!lines.has(address)) lines.set(address, { recent: [], waiting: [], movedAt: t });
    const line = tidy(lines.get(address), t);
    let i = ticket ? line.waiting.findIndex((w) => w.ticket === ticket) : -1;
    if (i < 0) {
      if (!line.waiting.length) {
        if (line.recent.length < BURST) { line.recent.push(t); return null; }
        line.movedAt = t;
      }
      if (line.waiting.length >= MAX_LINE) return { full: true };
      i = line.waiting.push({ ticket: randomUUID(), seen: t }) - 1;
    }
    if (i < Math.floor((t - line.movedAt) / GAP_MS)) {
      line.waiting.splice(i, 1);
      line.movedAt += GAP_MS;
      line.recent.push(t);
      return null;
    }
    line.waiting[i].seen = t;
    return { ticket: line.waiting[i].ticket, place: i + 1, wait: Math.min((i + 1) * GAP_MS, 3000) };
  };
}

/** Better Auth plugin. The browser asks again with its ticket until it is let in (Login.jsx). */
export function signUpQueue(opts) {
  const enter = createLine(opts);
  return {
    id: 'sign-up-queue',
    hooks: {
      before: [{
        matcher: (ctx) => ctx.path === '/sign-up/email',
        handler: createAuthMiddleware(async (ctx) => {
          if (!ctx.request) return; // our own /api/auth/register, used by scripts and tests
          const queue = enter(getIP(ctx.request, ctx.context.options) || 'unknown', ctx.request.headers.get('x-queue-ticket'));
          if (queue?.full) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many people are signing up right now. Try again in a minute.' });
          if (queue) throw new APIError('TOO_MANY_REQUESTS', { message: 'Lots of people are signing up right now. Try again in a few seconds.', queue });
        }),
      }],
    },
  };
}
