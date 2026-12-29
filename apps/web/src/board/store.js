// Client-side board state: the Yjs document, its network + offline persistence,
// per-user undo/redo, presence, and a plain-object cache the renderer reads from.
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  objectToJSON, createObject, updateObject, deleteObjects, newId, revertAction, getActionsMap, listActions,
} from '@mirro/shared';
import { api } from '../api.js';
import { takeConnection } from './open.js';

const UNDO_MS = 400; // edits closer together than this undo as one
export const LOCAL = 'local-user'; // origin of this browser's own edits (the only ones it can undo)

// people: every colour carries white text at 4.5:1 or better, and none is close to the selection blue
const COLORS = ['#c92a2a', '#a61e4d', '#862e9c', '#5f3dc4', '#0b7285', '#087f5b', '#247a36', '#a8510b', '#7c4a21', '#495057'];
export function colorFor(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

export class BoardStore {
  constructor({ boardId, token, user, role }) {
    this.boardId = boardId;
    this.user = user;
    this.role = role;
    this.readOnly = !['editor', 'owner'].includes(role);
    this.canComment = role !== 'viewer';
    const { doc, provider } = takeConnection(boardId, token);
    this.doc = doc;
    this.objects = this.doc.getMap('objects');
    this.actions = getActionsMap(this.doc);
    this.cache = new Map();
    this.sorted = [];
    this.orderDirty = true;
    this.listeners = new Set();
    this.status = provider.wsconnected ? 'connected' : 'connecting';
    this.synced = provider.synced;
    this.loadedFromCache = false;
    this.myServerActions = []; // AI results / restores I triggered, newest last
    this.startedAt = Date.now();

    // Offline first: the board is cached in IndexedDB, so it opens instantly and
    // edits made while offline survive a reload and merge when we reconnect.
    this.idb = new IndexeddbPersistence(`mirro:${boardId}:${user.id}`, this.doc);
    this.idb.once('synced', () => {
      this.loadedFromCache = this.objects.size > 0;
      this.emit('load');
    });

    this.provider = provider;
    // message type 4 is MSG_COMMENTS_CHANGED in apps/sync/src/rooms.js
    this.provider.messageHandlers[4] = () => this.emit('comments');
    this.awareness = this.provider.awareness;
    this.awareness.setLocalStateField('user', { id: user.id, name: user.name, color: colorFor(user.id) });
    this.provider.on('status', ({ status }) => {
      this.status = status === 'connected' ? 'connected' : navigator.onLine ? 'connecting' : 'offline';
      this.emit('status');
    });
    this.provider.on('sync', (s) => {
      this.synced = s;
      this.emit('status');
    });
    this.provider.on('connection-close', (ev) => {
      if (ev?.code === 4001) this.emit('permissions-changed');
      // a refused socket looks the same as a lost network, so every fifth failure in a row ask the api
      const { wsconnected, wsUnsuccessfulReconnects: failed } = this.provider;
      if (!wsconnected && failed % 5 === 4) this.checkAccess();
    });
    // a connection opened early may be up by now: say so once the page is listening
    if (provider.wsconnected) queueMicrotask(() => this.emit('status'));
    this.onOffline = () => { this.status = 'offline'; this.emit('status'); };
    window.addEventListener('offline', this.onOffline);

    // Undo only ever touches edits made in this browser (origin LOCAL), never
    // other people's. Both maps are in scope so undoing an AI-revert also
    // restores the action's "reverted" flag.
    this.undoManager = new Y.UndoManager([this.objects, this.actions], {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: UNDO_MS,
    });
    this.undoManager.on('stack-item-added', (e) => {
      e.stackItem.meta.set('t', Date.now());
      this.emit('undo');
    });
    this.undoManager.on('stack-item-popped', () => this.emit('undo'));

    // keep a plain-object cache in sync, touching only what changed
    for (const [id, m] of this.objects) this.cache.set(id, { ...objectToJSON(m), id });
    this.objects.observeDeep((events) => {
      const touched = new Set();
      for (const ev of events) {
        if (ev.target === this.objects) ev.changes.keys.forEach((_c, key) => touched.add(key));
        else if (ev.path.length) touched.add(ev.path[0]);
      }
      for (const id of touched) {
        const m = this.objects.get(id);
        if (m) this.cache.set(id, { ...objectToJSON(m), id });
        else this.cache.delete(id);
      }
      this.orderDirty = true;
      this.emit('objects', touched);
    });
    this.actions.observe((ev) => {
      ev.changes.keys.forEach((c, key) => {
        if (c.action !== 'add') return;
        const a = this.actions.get(key);
        // a server-side action I requested arrived: make it part of my undo history
        if (a && a.by === user.id && !a.reverted && a.at >= this.startedAt - 5000) {
          this.myServerActions.push({ id: key, t: Date.now() });
          this.emit('undo');
        }
      });
      this.emit('actions');
    });
  }

  /** Without this, a tab whose access or sign-in ended while it was away would try to connect forever. */
  async checkAccess() {
    try {
      await api(`/boards/${this.boardId}`);
    } catch (e) {
      if ([401, 403, 404].includes(e.status)) this.emit('permissions-changed');
    }
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type, data) {
    for (const fn of this.listeners) fn(type, data);
  }

  list() {
    if (this.orderDirty) {
      this.sorted = [...this.cache.values()].sort((a, b) => frameFirst(a) - frameFirst(b) || (a.z || 0) - (b.z || 0));
      this.orderDirty = false;
    }
    return this.sorted;
  }

  get(id) {
    return this.cache.get(id);
  }

  // ---- edits (all tagged LOCAL so they are undoable by this user) ----
  transact(fn) {
    if (this.readOnly) return;
    this.doc.transact(fn, LOCAL);
  }

  create(fields) {
    if (this.readOnly) return null;
    return createObject(this.doc, { createdBy: this.user.id, ...fields }, { origin: LOCAL });
  }

  update(id, patch) {
    if (this.readOnly) return;
    updateObject(this.doc, id, patch, { origin: LOCAL });
  }

  updateMany(patches) {
    if (this.readOnly) return;
    this.doc.transact(() => {
      for (const [id, patch] of patches) updateObject(this.doc, id, patch, { origin: LOCAL });
    }, LOCAL);
  }

  remove(ids) {
    if (this.readOnly) return [];
    return deleteObjects(this.doc, ids, { origin: LOCAL });
  }

  /** Insert a batch of objects (templates, paste, voice); `ref` fields wire connectors. */
  insert(items) {
    if (this.readOnly) return [];
    const refs = {};
    items.forEach((it) => { refs[it.ref || newId('r')] = it.id = newId(); });
    this.doc.transact(() => {
      for (const { ref, id, ...f } of items) {
        if (f.from && refs[f.from]) f.from = refs[f.from];
        if (f.to && refs[f.to]) f.to = refs[f.to];
        createObject(this.doc, { createdBy: this.user.id, ...f }, { id, origin: LOCAL });
      }
    }, LOCAL);
    return items.map((i) => i.id);
  }

  stopCapturing() {
    this.undoManager.stopCapturing();
  }

  /** Everything between these two is one undo step, however long it takes. */
  beginStep() {
    this.undoManager.stopCapturing();
    this.undoManager.captureTimeout = Infinity;
  }

  endStep() {
    this.undoManager.captureTimeout = UNDO_MS;
    this.undoManager.stopCapturing();
  }

  // ---- undo / redo ----
  canUndo() {
    return this.undoManager.undoStack.length > 0 || this.myServerActions.some((a) => this.isLive(a.id));
  }

  canRedo() {
    return this.undoManager.redoStack.length > 0;
  }

  isLive(actionId) {
    const a = this.actions.get(actionId);
    return a && !a.reverted;
  }

  undo() {
    if (this.readOnly) return;
    this.myServerActions = this.myServerActions.filter((a) => this.isLive(a.id));
    const lastLocal = this.undoManager.undoStack.at(-1)?.meta.get('t') || 0;
    const lastServer = this.myServerActions.at(-1);
    if (lastServer && lastServer.t > lastLocal) {
      this.myServerActions.pop();
      this.revertServerAction(lastServer.id, { asRedoable: true });
    } else {
      this.undoManager.undo();
    }
  }

  redo() {
    if (this.readOnly) return;
    this.undoManager.redo();
  }

  /**
   * Undo an AI result / restore. The revert is a normal LOCAL transaction, so it
   * syncs to everyone. With asRedoable it is moved straight onto the redo stack,
   * which makes Ctrl+Shift+Z bring the AI result back.
   */
  revertServerAction(actionId, { asRedoable = false } = {}) {
    if (this.readOnly) return null;
    this.undoManager.stopCapturing();
    const report = revertAction(this.doc, actionId, { origin: LOCAL, by: this.user.id });
    this.undoManager.stopCapturing();
    if (asRedoable && report.ok) {
      const item = this.undoManager.undoStack.pop();
      if (item) this.undoManager.redoStack.push(item);
    }
    this.emit('undo');
    return report;
  }

  listActions() {
    return listActions(this.doc);
  }

  // ---- presence ----
  setCursor(pt) {
    this.awareness.setLocalStateField('cursor', pt);
  }

  setSelection(ids) {
    this.awareness.setLocalStateField('selection', ids);
  }

  peers() {
    const out = [];
    this.awareness.getStates().forEach((s, clientId) => {
      if (clientId === this.doc.clientID || !s.user) return;
      out.push({ clientId, ...s });
    });
    return out;
  }

  destroy() {
    window.removeEventListener('offline', this.onOffline);
    this.undoManager.destroy();
    this.provider.destroy();
    this.idb.destroy();
    this.doc.destroy();
  }
}

const frameFirst = (o) => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2);
