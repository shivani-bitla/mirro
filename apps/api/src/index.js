// Mirro API service: auth, workspaces, boards, permissions, comments, versions,
// AI job queueing and the public object REST contract. Also serves the built
// web client and (optionally) proxies /sync WebSockets to the sync service so the
// whole app can run behind one origin.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import httpProxy from 'http-proxy';
import { migrate, poolConfig } from '@mirro/shared/node';
import { authMiddleware, HttpError } from './lib.js';
import { toNodeHandler } from 'better-auth/node';
import authRoutes, { ensureMirroUser } from './routes/auth.js';
import { createAuth } from './betterAuth.js';
import boardRoutes, { describeLink } from './routes/boards.js';
import contentRoutes from './routes/content.js';
import evalRoutes from './routes/eval.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function startApi({ port = Number(process.env.API_PORT || process.env.PORT || 4000), log = console } = {}) {
  const pool = new pg.Pool(poolConfig());
  if (process.env.SKIP_MIGRATE !== '1') await migrate(pool);
  const { auth: betterAuthInstance } = await createAuth(pool, { onUserCreated: (u) => ensureMirroUser(pool, u) });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  // Better Auth reads the raw body itself, so it is mounted before express.json()
  app.all('/api/ba/*', toNodeHandler(betterAuthInstance));
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => {
    // the API is used cross-origin by tests and by a separately hosted client
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  const auth = authMiddleware(pool);
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/config', (_req, res) => res.json({ syncUrl: process.env.PUBLIC_SYNC_URL || null, evalHooks: process.env.EVAL_HOOKS === '1' }));
  if (process.env.EVAL_HOOKS === '1') {
    app.use('/api/eval', evalRoutes(pool));
    log.info?.('[api] eval hooks enabled');
  }
  app.use('/api/auth', authRoutes(pool, auth, betterAuthInstance.api));
  app.get('/api/share/:token', describeLink(pool)); // no sign-in: it is what people see before they have an account
  app.use('/api', auth, boardRoutes(pool));
  app.use('/api', auth, contentRoutes(pool));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found')));

  // static web client
  const dist = process.env.WEB_DIST || path.resolve(here, '../../web/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message, ...err.details });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    log.error('[api]', err);
    res.status(500).json({ error: 'internal_error' });
  });

  const server = app.listen(port);
  await new Promise((r) => server.once('listening', r));

  // same-origin websocket proxy: /sync/* -> sync service (round-robin over instances)
  const targets = (process.env.SYNC_WS_TARGETS || process.env.SYNC_INTERNAL_URLS || process.env.SYNC_INTERNAL_URL || 'http://localhost:4001')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (process.env.PROXY_SYNC !== '0') {
    const proxy = httpProxy.createProxyServer({ ws: true });
    proxy.on('error', (_e, _req, socket) => socket?.destroy?.());
    let i = 0;
    server.on('upgrade', (req, socket, head) => {
      // a browser that drops out before its socket is open; unhandled, it would stop the whole api
      socket.on('error', () => socket.destroy());
      if (!req.url.startsWith('/sync/')) return socket.destroy();
      proxy.ws(req, socket, head, { target: targets[i++ % targets.length] });
    });
  }
  log.info?.(`[api] listening on :${server.address().port}`);
  return { app, server, pool, port: server.address().port, close: async () => { server.close(); await pool.end(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startApi();
}
