// Mirro realtime sync server.
//  - WebSocket endpoint  /sync/:boardId?token=JWT   (y-websocket protocol)
//  - WebSocket endpoint  /sync/me/notifications?token=JWT   (tells a browser its bell changed)
//  - Internal HTTP API   /internal/...  (used by the API service and AI worker so that
//    REST edits and AI results go through the very same live CRDT document)
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import Redis from 'ioredis';
import jwt from 'jsonwebtoken';
import * as Y from 'yjs';
import {
  resolveRole, canEdit, listObjects, getObject, createObject, updateObject, deleteObjects,
  applyTrackedChange, revertAction, diffToTarget, listActions, sanitizeFields, OBJECT_TYPES,
} from '@mirro/shared';
import { migrate, openPool } from '@mirro/shared/node';
import { Persistence } from './persistence.js';
import { RoomManager, MSG_COMMENTS_CHANGED } from './rooms.js';
import { DeviceTracker } from './devices.js';
import { Bells } from './bells.js';

const PORT = Number(process.env.SYNC_PORT || process.env.PORT || 4001);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || 'dev-internal-token';

const LINK_CHECK_MS = 2000;

/**
 * A share link expires without anybody calling the api, so look for open boards of people
 * whose link has ended and close them. They reconnect with the role they have left, if any.
 */
async function closeEndedLinks(pool, rooms) {
  const open = [...rooms.rooms.values()].filter((room) => room.conns.size).map((room) => room.boardId);
  if (!open.length) return;
  const { rows } = await pool.query(
    `SELECT DISTINCT s.board_id, l.user_id FROM share_links s JOIN share_link_members l ON l.token = s.token
     WHERE s.board_id = ANY($1) AND (s.expires_at <= now() OR s.revoked_at IS NOT NULL)`, [open]);
  for (const { board_id: boardId, user_id: userId } of rows) {
    const mine = () => [...(rooms.rooms.get(boardId)?.conns.values() || [])].filter((c) => c.user.id === userId);
    if (!mine().length) continue;
    const role = await resolveRole(pool, boardId, userId);
    if (mine().some((c) => c.role !== role)) rooms.rooms.get(boardId).kickUser(userId);
  }
}

export async function startSync({ port = PORT, log = console } = {}) {
  const instanceId = process.env.INSTANCE_ID || `sync-${crypto.randomBytes(3).toString('hex')}`;
  const pool = openPool();
  if (process.env.SKIP_MIGRATE !== '1') await migrate(pool);
  let redisPub = null, redisSub = null;
  if (process.env.REDIS_URL) {
    redisPub = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
    redisSub = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
    log.info?.(`[sync ${instanceId}] redis fan-out enabled`);
  }
  const persistence = new Persistence(pool, log);
  const rooms = new RoomManager({ persistence, devices: new DeviceTracker(pool, log), redisPub, redisSub, instanceId, log });
  const bells = new Bells();

  const server = http.createServer((req, res) => handleHttp(req, res, { rooms, bells, pool, instanceId }).catch((e) => {
    log.error('[sync http]', e);
    json(res, 500, { error: 'internal_error' });
  }));

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 20 * 1024 * 1024,
    // A whole board is one large message, and about a quarter of the size compressed. Cursors and
    // single edits stay below the threshold: compressing those costs time and saves nothing.
    perMessageDeflate: { threshold: 8 * 1024, serverNoContextTakeover: true, clientNoContextTakeover: true },
  });
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy()); // it can drop while we check the role
    try {
      const url = new URL(req.url, 'http://x');
      const forBell = url.pathname === '/sync/me/notifications';
      const m = url.pathname.match(/^\/sync\/([A-Za-z0-9_-]+)$/);
      if (!m && !forBell) throw Object.assign(new Error('bad path'), { code: 404 });
      let payload;
      try {
        payload = jwt.verify(url.searchParams.get('token') || '', JWT_SECRET);
      } catch {
        throw Object.assign(new Error('unauthorized'), { code: 401 });
      }
      const accept = (use) => wss.handleUpgrade(req, socket, head, (ws) => {
        ws.isAlive = true;
        ws.on('pong', () => (ws.isAlive = true));
        ws.on('error', () => ws.terminate()); // a malformed frame; unhandled, it would stop the whole server
        use(ws);
      });
      if (forBell) return accept((ws) => bells.add(payload.sub, ws));
      const boardId = m[1];
      const role = await resolveRole(pool, boardId, payload.sub);
      if (!role) throw Object.assign(new Error('forbidden'), { code: 403 });
      const room = await rooms.get(boardId);
      accept((ws) => room.addConn(ws, { user: { id: payload.sub, name: payload.name }, role, readOnly: !canEdit(role), deviceId: url.searchParams.get('device') }));
    } catch (e) {
      const code = http.STATUS_CODES[e.code] ? e.code : 500; // a database error has its own kind of code
      socket.write(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    }
  });

  // drop dead sockets so presence doesn't show ghosts
  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);

  let checking = false;
  const links = setInterval(async () => {
    if (checking) return;
    checking = true;
    await closeEndedLinks(pool, rooms).catch((e) => log.warn('[sync] checking share links:', e.message));
    checking = false;
  }, LINK_CHECK_MS);

  await new Promise((r) => server.listen(port, r));
  log.info?.(`[sync ${instanceId}] listening on :${port}`);

  const close = async () => {
    clearInterval(ping);
    clearInterval(links);
    await rooms.shutdown();
    bells.shutdown();
    await new Promise((r) => server.close(r));
    redisPub?.disconnect();
    redisSub?.disconnect();
    await pool.end();
  };
  return { server, rooms, close, port: server.address().port };
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 25 * 1024 * 1024) throw new Error('too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleHttp(req, res, { rooms, bells, pool, instanceId }) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') return json(res, 200, { ok: true, instance: instanceId, rooms: rooms.rooms.size });
  if (!url.pathname.startsWith('/internal/')) return json(res, 404, { error: 'not_found' });
  if (req.headers['x-internal-token'] !== INTERNAL_TOKEN) return json(res, 401, { error: 'unauthorized' });

  if (url.pathname === '/internal/kick' && req.method === 'POST') {
    const { userId } = await readBody(req);
    for (const room of rooms.rooms.values()) room.kickUser(userId);
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/internal/notify' && req.method === 'POST') {
    const { boardId, userIds = [] } = await readBody(req);
    userIds.forEach((id) => bells.ring(id));
    // only if the board is open here: no need to load it just to tell nobody
    rooms.rooms.get(boardId)?.broadcast(Uint8Array.of(MSG_COMMENTS_CHANGED));
    return json(res, 200, { ok: true });
  }
  const m = url.pathname.match(/^\/internal\/boards\/([A-Za-z0-9_-]+)(\/.*)?$/);
  if (!m) return json(res, 404, { error: 'not_found' });
  const [, boardId, rest = ''] = m;
  const room = await rooms.get(boardId);
  const doc = room.doc;
  const method = req.method;
  const origin = 'rest';

  if (rest === '/objects' && method === 'GET') return json(res, 200, { objects: listObjects(doc) });
  if (rest === '/objects' && method === 'POST') {
    const body = await readBody(req);
    if (body.type && !OBJECT_TYPES.includes(body.type)) return json(res, 400, { error: 'invalid_type' });
    const fields = sanitizeFields(body, { creating: true });
    if (body.createdBy) fields.createdBy = body.createdBy;
    const id = createObject(doc, fields, { origin, sanitize: false });
    return json(res, 201, { id });
  }
  const om = rest.match(/^\/objects\/([A-Za-z0-9_.:-]+)$/);
  if (om) {
    const oid = om[1];
    if (method === 'GET') {
      const o = getObject(doc, oid);
      return o ? json(res, 200, o) : json(res, 404, { error: 'not_found' });
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      if (body.type && !OBJECT_TYPES.includes(body.type)) return json(res, 400, { error: 'invalid_type' });
      const ok = updateObject(doc, oid, body, { origin });
      return ok ? json(res, 200, getObject(doc, oid)) : json(res, 404, { error: 'not_found' });
    }
    if (method === 'DELETE') {
      const removed = deleteObjects(doc, [oid], { origin });
      return removed.length ? json(res, 200, { removed }) : json(res, 404, { error: 'not_found' });
    }
  }
  if (rest === '/state' && method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    return res.end(Buffer.from(Y.encodeStateAsUpdate(doc)));
  }
  if (rest === '/devices' && method === 'GET') return json(res, 200, await rooms.devices.status(boardId, doc));
  if (rest === '/actions' && method === 'GET') return json(res, 200, { actions: listActions(doc) });
  if (rest === '/actions' && method === 'POST') {
    // apply a tracked (undoable) change set: AI results
    const body = await readBody(req);
    const r = applyTrackedChange(doc, body.change || {}, body.meta || {}, { origin: 'server-action' });
    return json(res, 200, r);
  }
  const am = rest.match(/^\/actions\/([A-Za-z0-9_-]+)\/revert$/);
  if (am && method === 'POST') {
    const body = await readBody(req);
    const r = revertAction(doc, am[1], { by: body.by || null });
    return json(res, r.ok ? 200 : r.error === 'not_found' ? 404 : 409, r);
  }
  if (rest === '/restore' && method === 'POST') {
    // body: { versionId, by, byName }; the version's state is read from Postgres
    const body = await readBody(req);
    const { rows } = await pool.query('SELECT data, label, created_at FROM board_versions WHERE id = $1 AND board_id = $2', [body.versionId, boardId]);
    if (!rows[0]) return json(res, 404, { error: 'not_found' });
    const target = new Y.Doc();
    Y.applyUpdate(target, new Uint8Array(rows[0].data));
    const change = diffToTarget(doc, target);
    const label = `Restored version from ${new Date(rows[0].created_at).toISOString()}`;
    const r = applyTrackedChange(doc, change, { kind: 'restore', label, by: body.by, byName: body.byName }, { origin: 'server-action' });
    target.destroy();
    return json(res, 200, { ...r, changes: { create: change.create.length, update: change.update.length, delete: change.delete.length } });
  }
  if (rest === '/flush' && method === 'POST') {
    await rooms.persistence.flush();
    const r = await rooms.persistence.compact(boardId);
    return json(res, 200, { compacted: r });
  }
  return json(res, 404, { error: 'not_found' });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = await startSync();
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
