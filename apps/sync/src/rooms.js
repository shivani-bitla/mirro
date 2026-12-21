// In-memory live documents ("rooms"), the y-websocket wire protocol, and
// cross-instance fan-out over Redis pub/sub.
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { COMPACT_EVERY } from './persistence.js';

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_QUERY_AWARENESS = 3;

// Redis envelope types
const R_UPDATE = 0, R_AWARENESS = 1, R_SYNC_REQ = 2;

const IDLE_UNLOAD_MS = Number(process.env.IDLE_UNLOAD_MS || 60_000);

/** Origins that mean "this update did not come from one of our own clients". */
const REMOTE = 'redis';
const LOAD = 'load';

export class Room {
  constructor(manager, boardId) {
    this.manager = manager;
    this.boardId = boardId;
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
    this.conns = new Map(); // ws -> { clientIds:Set, readOnly, user }
    this.logRows = 0;
    this.lastUsed = Date.now();
    this.unloadTimer = null;
    this.ready = null;

    this.doc.on('update', (update, origin) => this.onDocUpdate(update, origin));
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed);
      if (origin && origin !== REMOTE && this.conns.has(origin)) {
        const c = this.conns.get(origin);
        added.forEach((id) => c.clientIds.add(id));
        removed.forEach((id) => c.clientIds.delete(id));
      }
      const payload = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, payload);
      this.broadcast(encoding.toUint8Array(enc));
      if (origin !== REMOTE) this.manager.publish(this.boardId, R_AWARENESS, payload);
    });
  }

  async load() {
    // subscribe first so nothing published while we read the DB is missed
    await this.manager.subscribe(this.boardId);
    const { update, logRows } = await this.manager.persistence.load(this.boardId);
    if (update) Y.applyUpdate(this.doc, update, LOAD);
    this.logRows = logRows;
    // ask other instances for anything they hold that isn't persisted yet
    this.manager.publish(this.boardId, R_SYNC_REQ, Y.encodeStateVector(this.doc));
    if (this.logRows > COMPACT_EVERY) this.compactSoon();
  }

  onDocUpdate(update, origin) {
    this.touch();
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.broadcast(encoding.toUint8Array(enc), origin);
    if (origin === LOAD || origin === REMOTE) return;
    // Our own client (or the internal REST API) produced this update:
    // we are responsible for persisting it and telling the other instances.
    this.manager.persistence.append(this.boardId, update);
    this.manager.publish(this.boardId, R_UPDATE, update);
    if (++this.logRows > COMPACT_EVERY) this.compactSoon();
  }

  compactSoon() {
    if (this.compacting) return;
    this.compacting = setTimeout(async () => {
      const r = await this.manager.persistence.compact(this.boardId);
      if (r) this.logRows = Math.max(0, this.logRows - r.rows);
      this.compacting = null;
    }, 500);
  }

  broadcast(buf, except) {
    for (const ws of this.conns.keys()) {
      if (ws !== except) send(ws, buf);
    }
  }

  touch() {
    this.lastUsed = Date.now();
  }

  /** Message from the Redis channel for this board (another instance). */
  onRemote(type, payload) {
    if (type === R_UPDATE) Y.applyUpdate(this.doc, payload, REMOTE);
    else if (type === R_AWARENESS) awarenessProtocol.applyAwarenessUpdate(this.awareness, payload, REMOTE);
    else if (type === R_SYNC_REQ) {
      const diff = Y.encodeStateAsUpdate(this.doc, payload);
      if (diff.length > 2) this.manager.publish(this.boardId, R_UPDATE, diff);
    }
  }

  addConn(ws, { user, readOnly }) {
    clearTimeout(this.unloadTimer);
    this.conns.set(ws, { clientIds: new Set(), readOnly, user });
    ws.on('message', (data) => {
      try {
        this.onMessage(ws, new Uint8Array(data));
      } catch (e) {
        this.manager.log.warn('[ws] bad message', e.message);
      }
    });
    ws.on('close', () => this.removeConn(ws));
    // initial sync: send our state vector (step 1) and current awareness
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    send(ws, encoding.toUint8Array(enc));
    const states = this.awareness.getStates();
    if (states.size) {
      const e2 = encoding.createEncoder();
      encoding.writeVarUint(e2, MSG_AWARENESS);
      encoding.writeVarUint8Array(e2, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...states.keys()]));
      send(ws, encoding.toUint8Array(e2));
    }
  }

  onMessage(ws, msg) {
    const conn = this.conns.get(ws);
    if (!conn) return;
    const dec = decoding.createDecoder(msg);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const sub = decoding.peekVarUint(dec);
      // Role enforcement: viewers and commenters may *read* (sync step 1 asks
      // for our state) but any message carrying document changes is dropped.
      if (conn.readOnly && sub !== syncProtocol.messageYjsSyncStep1) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, enc, this.doc, ws);
      if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(dec);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
    } else if (type === MSG_QUERY_AWARENESS) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...this.awareness.getStates().keys()]));
      send(ws, encoding.toUint8Array(enc));
    }
  }

  removeConn(ws) {
    const conn = this.conns.get(ws);
    if (!conn) return;
    this.conns.delete(ws);
    awarenessProtocol.removeAwarenessStates(this.awareness, [...conn.clientIds], null);
    this.scheduleUnload();
  }

  scheduleUnload() {
    clearTimeout(this.unloadTimer);
    this.unloadTimer = setTimeout(() => {
      if (this.conns.size === 0 && Date.now() - this.lastUsed >= IDLE_UNLOAD_MS - 50) this.manager.unload(this.boardId);
      else if (this.conns.size === 0) this.scheduleUnload();
    }, IDLE_UNLOAD_MS);
  }

  /** Close every socket of a user (e.g. after their role changed) so they reconnect with fresh rights. */
  kickUser(userId) {
    for (const [ws, c] of this.conns) if (c.user.id === userId) ws.close(4001, 'permissions changed');
  }
}

export function send(ws, buf) {
  if (ws.readyState !== 1) return;
  try {
    ws.send(buf, (err) => err && ws.close());
  } catch {
    ws.close();
  }
}

export class RoomManager {
  constructor({ persistence, redisPub, redisSub, instanceId, log = console }) {
    this.persistence = persistence;
    this.pub = redisPub;
    this.sub = redisSub;
    this.instanceId = instanceId;
    this.log = log;
    this.rooms = new Map();
    this.subscribed = new Set();
    if (this.sub) {
      this.sub.on('messageBuffer', (channel, message) => this.onRedis(channel.toString(), message));
    }
  }

  async get(boardId) {
    let room = this.rooms.get(boardId);
    if (!room) {
      room = new Room(this, boardId);
      this.rooms.set(boardId, room);
      room.ready = room.load().catch((e) => {
        this.rooms.delete(boardId);
        throw e;
      });
    }
    await room.ready;
    room.touch();
    if (room.conns.size === 0) room.scheduleUnload();
    return room;
  }

  async unload(boardId) {
    const room = this.rooms.get(boardId);
    if (!room || room.conns.size) return;
    this.rooms.delete(boardId);
    await this.persistence.flush();
    if (room.logRows > 0) await this.persistence.compact(boardId);
    room.doc.destroy();
    if (this.sub && this.subscribed.has(boardId)) {
      this.subscribed.delete(boardId);
      await this.sub.unsubscribe(channel(boardId)).catch(() => {});
    }
  }

  async subscribe(boardId) {
    if (!this.sub || this.subscribed.has(boardId)) return;
    this.subscribed.add(boardId);
    await this.sub.subscribe(channel(boardId));
  }

  publish(boardId, type, payload) {
    if (!this.pub) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, type);
    encoding.writeVarString(enc, this.instanceId);
    encoding.writeVarUint8Array(enc, payload);
    this.pub.publish(channel(boardId), Buffer.from(encoding.toUint8Array(enc))).catch((e) => this.log.warn('[redis] publish', e.message));
  }

  onRedis(ch, message) {
    const boardId = ch.slice(CHANNEL_PREFIX.length);
    const room = this.rooms.get(boardId);
    if (!room) return;
    const dec = decoding.createDecoder(new Uint8Array(message));
    const type = decoding.readVarUint(dec);
    const from = decoding.readVarString(dec);
    if (from === this.instanceId) return;
    const payload = decoding.readVarUint8Array(dec);
    room.onRemote(type, payload);
  }

  async shutdown() {
    for (const id of [...this.rooms.keys()]) {
      const room = this.rooms.get(id);
      for (const ws of room.conns.keys()) ws.close(1012, 'restarting');
      room.conns.clear();
      await this.unload(id);
    }
    await this.persistence.flush();
  }
}

const CHANNEL_PREFIX = 'mirro:board:';
const channel = (id) => CHANNEL_PREFIX + id;
