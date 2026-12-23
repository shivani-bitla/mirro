// Postgres going away must not stop Mirro: not while it starts, and not while people are
// editing. A small TCP proxy stands between the services and the real Postgres, so the
// test can cut the connections and refuse new ones. Requires DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import net from 'node:net';
import * as Y from 'yjs';
import WebSocket from 'ws';
import pg from 'pg';
import { WebsocketProvider } from 'y-websocket';
import { createObject } from '@mirro/shared';

const d = process.env.DATABASE_URL ? describe : describe.skip;

const real = process.env.DATABASE_URL;
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const sockets = new Set();
let down = true;
let proxy, direct, sync, api, worker, base, warn;

const until = async (fn, ms = 10_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};
const http = async (method, path, token, body) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const cutPostgres = () => { down = true; sockets.forEach((s) => s.destroy()); };

d('when Postgres goes away', () => {
  beforeAll(async () => {
    const { hostname, port } = new URL(real);
    proxy = net.createServer((a) => {
      if (down) return a.destroy();
      const b = net.connect(Number(port || 5432), hostname);
      for (const [x, y] of [[a, b], [b, a]]) {
        sockets.add(x);
        x.pipe(y);
        x.on('error', () => {}).on('close', () => { sockets.delete(x); y.destroy(); });
      }
    }).listen(0, '127.0.0.1');
    await new Promise((r) => proxy.once('listening', r));
    direct = new pg.Pool({ connectionString: real });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const url = new URL(real);
    url.hostname = '127.0.0.1';
    url.port = proxy.address().port;
    Object.assign(process.env, { DATABASE_URL: url.href, EVAL_HOOKS: '1', PROXY_SYNC: '0', AI_DISABLE: '1' });
    delete process.env.REDIS_URL;
  });
  afterAll(async () => {
    await worker?.close();
    await api?.close();
    await sync?.close();
    await direct?.end();
    proxy?.close();
    process.env.DATABASE_URL = real;
    warn?.mockRestore();
  });

  it('waits for it at start, but not when the settings are wrong', async () => {
    const { startSync } = await import('../../apps/sync/src/index.js');
    const starting = startSync({ port: 0, log: quiet });
    await until(() => warn.mock.calls.some(([m]) => m === '[pg] waiting for Postgres:'));
    down = false;
    sync = await starting;
    process.env.SYNC_INTERNAL_URLS = `http://127.0.0.1:${sync.port}`;
    api = await (await import('../../apps/api/src/index.js')).startApi({ port: 0, log: quiet });
    base = `http://127.0.0.1:${api.port}`;
    worker = await (await import('../../apps/worker/src/index.js')).startWorker({ log: quiet });

    const { openPool, waitForDatabase } = await import('@mirro/shared/node');
    const wrong = new URL(process.env.DATABASE_URL);
    wrong.pathname = '/no_such_database';
    const pool = openPool({ connectionString: wrong.href });
    await expect(waitForDatabase(pool)).rejects.toMatchObject({ code: '3D000' });
    await pool.end();
  });

  it('keeps open boards working, and saves what was edited meanwhile', async () => {
    const s = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${s.board_id}`;
    const doc = new Y.Doc();
    const person = new WebsocketProvider(`ws://127.0.0.1:${sync.port}/sync`, s.board_id, doc, { WebSocketPolyfill: WebSocket, params: { token: s.editor_token }, disableBc: true });
    let drops = 0;
    try {
      await new Promise((r) => person.once('sync', r));
      person.on('connection-close', () => drops++);
      const client = await sync.rooms.persistence.pool.connect(); // in the middle of a transaction
      await client.query('BEGIN');

      cutPostgres();
      await expect(client.query('SELECT 1')).rejects.toThrow();
      client.release(true);
      createObject(doc, { type: 'sticky', text: 'written during the outage' });
      expect((await http('GET', B, s.owner_token)).status).toBe(500);
      expect((await http('POST', '/api/ba/sign-in/email', null, { email: 'a@b.co', password: 'secret12' })).status).toBe(500);
      const room = sync.rooms.rooms.get(s.board_id);
      expect(await sync.rooms.persistence.compact(s.board_id)).toBeNull();
      await new Promise((r) => setTimeout(r, 1500)); // long enough for a retry to fail too
      expect((await fetch(`${base}/api/health`)).status).toBe(200);

      down = false;
      const saved = async () => (await direct.query('SELECT count(*)::int AS n FROM board_updates WHERE board_id = $1', [s.board_id])).rows[0].n;
      await until(async () => (await saved()) > 0);
      expect(drops).toBe(0);
      expect(sync.rooms.rooms.get(s.board_id)).toBe(room);
      expect((await http('GET', `${B}/objects`, s.owner_token)).body.objects.map((o) => o.text)).toEqual(['written during the outage']);

      const { job_id: job } = (await http('POST', `${B}/ai/diagram`, s.editor_token, { prompt: 'a URL shortener' })).body;
      await until(async () => (await http('GET', `/api/ai/jobs/${job}`, s.editor_token)).body.status === 'done');
    } finally {
      person.destroy();
    }
  });

  it('never unloads a board whose edits are not saved yet', async () => {
    const s = (await http('POST', '/api/eval/session')).body;
    const room = await sync.rooms.get(s.board_id);
    cutPostgres();
    createObject(room.doc, { type: 'sticky', text: 'only in memory' }, { origin: 'rest' });
    await sync.rooms.unload(s.board_id);
    expect(sync.rooms.rooms.get(s.board_id)).toBe(room);
    down = false;
    await until(async () => { await sync.rooms.unload(s.board_id); return !sync.rooms.rooms.has(s.board_id); });
    const again = await sync.rooms.get(s.board_id);
    expect([...again.doc.getMap('objects').values()].map((o) => o.get('text').toString())).toEqual(['only in memory']);
  });
});
