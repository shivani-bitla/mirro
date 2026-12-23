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
// ours, not part of y-websocket: "fetch this board's comments again" (store.js listens for it)
export const MSG_COMMENTS_CHANGED = 4;

// Redis envelope types
const R_UPDATE = 0, R_AWARENESS = 1, R_SYNC_REQ = 2;

const IDLE_UNLOAD_MS = Number(process.env.IDLE_UNLOAD_MS || 60_000);
const CONFIRM_MS = 1000; // ask devices to confirm what they have at most this often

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
    this.conns = new Map(); // ws -> { clientIds:Set, role, readOnly, user, device, asked:Map }
    this.confirmTimer = null;
    this.lastConfirm = 0;
    this.pings = 0;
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
    this.confirmSoon();
    if (origin === LOAD || origin === REMOTE) return;
    // Our own client (or the internal REST API) produced this update:
    // we are responsible for persisting it and telling the other instances.
    if (this.manager.persistence.append(this.boardId, update)) this.logRows++;
    this.manager.publish(this.boardId, R_UPDATE, update);
    if (this.logRows > COMPACT_EVERY) this.compactSoon();
  }

  compactSoon() {
    if (this.compacting) return;
    this.compacting = setTimeout(async () => {
      const counted = this.logRows;
      await this.manager.persistence.compact(this.boardId);
      // Whatever came of it, the next one waits for COMPACT_EVERY more rows. Otherwise, a
      // failure or another instance doing the work would make every edit start one.
      this.logRows -= counted;
      this.compacting = null;
    }, 500);
  }

  broadcast(buf, except) {
    for (const ws of this.conns.keys()) {
      if (ws !== except) send(ws, buf);
    }
  }

  /** After a change, ask every device to confirm it has the new version (see devices.js). */
  confirmSoon() {
    if (this.confirmTimer) return;
    this.confirmTimer = setTimeout(() => {
      this.confirmTimer = null;
      this.lastConfirm = Date.now();
      this.askToConfirm([...this.conns.keys()]);
    }, Math.max(0, this.lastConfirm + CONFIRM_MS - Date.now()));
  }

  askToConfirm(sockets) {
    // skip sockets that haven't been sent the board yet: their pong would prove nothing
    const ready = sockets.filter((ws) => ws.readyState === 1 && this.conns.get(ws)?.hasBoard);
    if (!ready.length) return;
    const version = Y.snapshot(this.doc);
    const n = ++this.pings;
    for (const ws of ready) {
      this.conns.get(ws).asked.set(n, version);
      ws.ping(String(n));
    }
  }

  onPong(ws, n) {
    const conn = this.conns.get(ws);
    if (!conn) return;
    // the plain 30s heartbeat carries no number: the device is alive, nothing new confirmed
    const version = conn.asked.get(n);
    for (const k of conn.asked.keys()) if (k <= n) conn.asked.delete(k);
    this.manager.devices.seen(this.boardId, conn, version);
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

  addConn(ws, { user, role, readOnly, deviceId }) {
    clearTimeout(this.unloadTimer);
    const conn = { clientIds: new Set(), role, readOnly, user, device: this.manager.devices.identify(deviceId), asked: new Map() };
    this.conns.set(ws, conn);
    this.manager.devices.seen(this.boardId, conn);
    ws.on('pong', (data) => this.onPong(ws, Number(data.toString())));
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
      if (sub === syncProtocol.messageYjsSyncStep1) {
        // it told us what it has and we just sent the rest
        conn.hasBoard = true;
        this.askToConfirm([ws]);
      }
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
    this.manager.devices.left(this.boardId, conn);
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
    for (const [ws, c] of this.conns) {
      if (c.user.id !== userId) continue;
      this.removeConn(ws); // stop listening now, even if the client ignores the close
      ws.close(4001, 'permissions changed');
    }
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
  constructor({ persistence, devices, redisPub, redisSub, instanceId, log = console }) {
    this.persistence = persistence;
    this.devices = devices;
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
    const { lastUsed } = room;
    await this.persistence.flush();
    if (room.conns.size || room.lastUsed !== lastUsed) return; // in use again
    // Postgres is away, so this is the server's only copy of the latest edits: keep it for now
    if (this.persistence.pending.has(boardId)) return room.scheduleUnload();
    this.rooms.delete(boardId);
    await this.persistence.compact(boardId);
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
      await Promise.all([...room.conns.values()].map((conn) => this.devices.left(id, conn)));
      room.conns.clear();
      await this.unload(id);
    }
    await this.persistence.flush();
  }
}

const CHANNEL_PREFIX = 'mirro:board:';
const channel = (id) => CHANNEL_PREFIX + id;
