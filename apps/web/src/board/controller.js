// Imperative canvas controller: camera, tools, pointer/keyboard interaction,
// text editing overlay, and the render loop. React only renders chrome around it.
import { drawScene, drawGrid, drawObject, FONT, layoutText, onFontsLoaded, textBox, textHeight } from './render.js';
import { connectorPoints, distToSegment, intersects, contains, boundsOf, rectOf } from './geometry.js';
import { placeAt } from './pins.js';
import { hasTextStyle, TEXT_PAD, textStyle } from './textStyle.js';
import { ACCENT, DEFAULTS, NOTE } from '@mirro/shared';
import { askText } from '../ui/overlays.jsx';
import { endVoice, speakInto } from '../ui/voice.js';

const HANDLE = 9; // px
const MIN_ZOOM = 0.03, MAX_ZOOM = 6;
const CANVAS_BG = '#f4f4f1';
// a speech bubble whose lower left tip is the point that gets the comment
const COMMENT_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><path d="M2 26V14a12 12 0 1 1 12 12z" fill="${ACCENT}" stroke="#fff" stroke-width="2"/><path d="M14 9v10M9 14h10" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>`)}") 2 26, crosshair`;
const STYLE_KEYS = { b: 'bold', i: 'italic', u: 'underline' };
export const STICKY_COLORS = Object.values(NOTE);

export class CanvasController {
  /** onComment(place): the comment tool was used there. onAway(escape): the board was pressed, or Escape. */
  constructor({ canvas, host, store, onChange, onComment, onAway }) {
    this.canvas = canvas;
    this.host = host;
    this.store = store;
    this.onChange = onChange || (() => {});
    this.onComment = onComment || (() => {});
    this.onAway = onAway || (() => {});
    this.ctx = canvas.getContext('2d');
    this.cam = { x: 0, y: 0, zoom: 1 };
    this.tool = 'select';
    this.selection = new Set();
    this.drag = null;
    this.hover = null; // the object the comment tool points at
    this.marked = null; // the object the open comment box is about
    this.frameHooks = new Set();
    this.editing = null;
    this.spaceDown = false;
    this.dirty = true;
    this.clipboard = null;
    this.stats = { drawn: 0, fps: 0, frameMs: 0 };
    this.lastCursorSent = 0;

    const saved = localStorage.getItem(`mirro.cam.${store.boardId}`);
    if (saved) try { this.cam = JSON.parse(saved); } catch { /* ignore */ }
    this.hasSavedCam = Boolean(saved);

    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    this.ro = new ResizeObserver(this.resize);
    this.ro.observe(host);
    this.resize();

    this.bind(canvas, 'pointerdown', this.onPointerDown);
    // after a tap, browsers send a mouse press too, which would take the focus back from a box the tap opened
    this.bind(canvas, 'mousedown', (e) => e.preventDefault());
    this.bind(window, 'pointermove', this.onPointerMove);
    this.bind(window, 'pointerup', this.onPointerUp);
    this.bind(window, 'pointercancel', this.onPointerCancel);
    this.bind(canvas, 'pointerleave', () => store.setCursor(null));
    this.bind(canvas, 'wheel', this.onWheel, { passive: false });
    this.bind(canvas, 'dblclick', this.onDblClick);
    this.bind(window, 'keydown', this.onKeyDown);
    this.bind(window, 'keyup', (e) => { if (e.code === 'Space') { this.spaceDown = false; this.updateCursor(); } });
    this.bind(canvas, 'contextmenu', (e) => e.preventDefault());

    this.unsub = store.on((type, data) => {
      if (type === 'objects') {
        // drop selection of objects someone else deleted
        for (const id of [...this.selection]) if (!store.get(id)) this.selection.delete(id);
        if (this.editing && !store.get(this.editing.id)) this.finishEditing();
        else if (this.editing && data?.has(this.editing.id)) {
          this.syncEditorFromDoc();
          this.positionEditor(); // its size, colour or text styles may have changed too
        }
        this.emitChange();
      }
      if (type === 'load' || (type === 'status' && store.synced)) this.fitOnOpen();
      this.dirty = true;
    });
    store.awareness.on('change', () => (this.dirty = true));
    this.offFonts = onFontsLoaded(() => { this.dirty = true; this.positionEditor(); });
    if (store.synced) this.fitOnOpen();
    this.raf = requestAnimationFrame(this.loop);
  }

  bind(target, ev, fn, opts) {
    const h = fn.bind(this);
    target.addEventListener(ev, h, opts);
    (this.bindings ||= []).push(() => target.removeEventListener(ev, h, opts));
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.bindings.forEach((u) => u());
    this.unsub();
    this.offFonts();
    if (this.editor) endVoice(this.editor);
    this.editor?.remove();
  }

  emitChange() {
    this.onChange({ selection: [...this.selection], tool: this.tool, zoom: this.cam.zoom, editor: this.editor || null, micSpot: this.micSpot() });
  }

  // ---------- coordinates ----------
  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.canvas.style.width = `${r.width}px`;
    this.canvas.style.height = `${r.height}px`;
    this.dpr = dpr;
    this.dirty = true;
  }

  toWorld(sx, sy) {
    return { x: sx / this.cam.zoom + this.cam.x, y: sy / this.cam.zoom + this.cam.y };
  }

  toScreen(wx, wy) {
    return { x: (wx - this.cam.x) * this.cam.zoom, y: (wy - this.cam.y) * this.cam.zoom };
  }

  eventPoint(e) {
    const r = this.canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  viewRect() {
    return { x: this.cam.x, y: this.cam.y, w: this.w / this.cam.zoom, h: this.h / this.cam.zoom };
  }

  viewCenter() {
    const v = this.viewRect();
    return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
  }

  setZoom(zoom, sx = this.w / 2, sy = this.h / 2) {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    const before = this.toWorld(sx, sy);
    this.cam.zoom = z;
    this.cam.x = before.x - sx / z;
    this.cam.y = before.y - sy / z;
    this.camChanged();
  }

  camChanged() {
    this.dirty = true;
    this.positionEditor();
    clearTimeout(this.camSave);
    this.camSave = setTimeout(() => localStorage.setItem(`mirro.cam.${this.store.boardId}`, JSON.stringify(this.cam)), 300);
    this.emitChange();
  }

  zoomToFit(objs) {
    const list = objs || this.store.list();
    const b = boundsOf(list, (id) => this.store.get(id));
    if (!b) {
      this.cam = { x: -this.w / 2, y: -this.h / 2, zoom: 1 };
      return this.camChanged();
    }
    const pad = 80;
    const zoom = Math.max(MIN_ZOOM, Math.min(1.5, Math.min((this.w - pad * 2) / (b.w || 1), (this.h - pad * 2) / (b.h || 1))));
    this.cam = { zoom, x: b.x + b.w / 2 - this.w / 2 / zoom, y: b.y + b.h / 2 - this.h / 2 / zoom };
    this.camChanged();
  }

  /** First visit to a board: show all of it. The local cache is empty then, so this
   *  has to wait for the objects to arrive from the server. */
  fitOnOpen() {
    if (this.hasSavedCam || this.fitted) return;
    this.zoomToFit();
    this.fitted = this.store.synced || this.store.cache.size > 0;
  }

  focusObject(id) {
    const o = this.store.get(id);
    if (!o) return;
    this.selection = new Set([id]);
    this.store.setSelection([id]);
    const zoom = Math.min(1.2, Math.max(this.cam.zoom, 0.6));
    this.cam = { zoom, x: o.x + (o.w || 0) / 2 - this.w / 2 / zoom, y: o.y + (o.h || 0) / 2 - this.h / 2 / zoom };
    this.camChanged();
  }

  /** Bring a point into view, if it isn't there already or is too small to make out. */
  showPoint(p) {
    const s = this.toScreen(p.x, p.y);
    if (this.cam.zoom >= 0.4 && s.x > 80 && s.x < this.w - 80 && s.y > 80 && s.y < this.h - 80) return;
    const zoom = Math.min(1.2, Math.max(this.cam.zoom, 0.6));
    this.cam = { zoom, x: p.x - this.w / 2 / zoom, y: p.y - this.h / 2 / zoom };
    this.camChanged();
  }

  /** The first gap near the middle of the screen that holds a w by h object, for things nobody placed by hand. */
  freeSpot(w, h, gap = 20) {
    const v = this.viewRect(), c = this.viewCenter();
    const cols = Math.max(1, Math.min(3, Math.floor(v.w / (w + gap))));
    const taken = this.store.list().filter((o) => o.type !== 'connector' && o.type !== 'frame').map(rectOf);
    const x0 = c.x - (cols * (w + gap) - gap) / 2, y0 = c.y - h - gap / 2;
    for (let i = 0; ; i++) {
      const box = { x: Math.round(x0 + (i % cols) * (w + gap)), y: Math.round(y0 + Math.floor(i / cols) * (h + gap)), w, h };
      if (!taken.some((r) => intersects(box, r))) return { x: box.x, y: box.y };
    }
  }

  /** Scroll down just enough to show all of an object, clear of the bar at the bottom. */
  reveal(id) {
    const o = this.store.get(id);
    const over = o ? o.y + o.h + 150 / this.cam.zoom - (this.cam.y + this.h / this.cam.zoom) : 0;
    if (over <= 0) return;
    this.cam.y += over;
    this.camChanged();
  }

  // ---------- hit testing ----------
  hitTest(wx, wy) {
    const list = this.store.list();
    const tol = 6 / this.cam.zoom;
    const get = (id) => this.store.get(id);
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      if (o.type === 'connector') {
        const p = connectorPoints(o, get);
        if (p && distToSegment({ x: wx, y: wy }, p.a, p.b) < tol) return o;
      } else if (wx >= o.x && wx <= o.x + o.w && wy >= o.y && wy <= o.y + o.h) {
        return o;
      }
    }
    return null;
  }

  handleAt(sx, sy) {
    if (this.selection.size !== 1) return null;
    const o = this.store.get([...this.selection][0]);
    if (!o || o.type === 'connector') return null;
    const a = this.toScreen(o.x, o.y), b = this.toScreen(o.x + o.w, o.y + o.h);
    const corners = { nw: [a.x, a.y], ne: [b.x, a.y], sw: [a.x, b.y], se: [b.x, b.y] };
    for (const [k, [hx, hy]] of Object.entries(corners)) {
      if (Math.abs(sx - hx) <= HANDLE && Math.abs(sy - hy) <= HANDLE) return { handle: k, obj: o };
    }
    return null;
  }

  // ---------- tools ----------
  setTool(tool) {
    this.tool = tool;
    this.hover = null;
    this.dirty = true;
    this.updateCursor();
    this.emitChange();
  }

  updateCursor() {
    const c = this.spaceDown || this.tool === 'hand' ? (this.drag?.kind === 'pan' ? 'grabbing' : 'grab') : this.tool === 'select' ? 'default' : this.tool === 'comment' ? COMMENT_CURSOR : 'crosshair';
    this.canvas.style.cursor = c;
  }

  select(ids) {
    this.selection = new Set(ids);
    this.store.setSelection([...this.selection]);
    this.dirty = true;
    this.emitChange();
  }

  // ---------- pointer ----------
  onPointerDown(e) {
    if (this.editing) this.finishEditing();
    this.canvas.focus?.();
    const { sx, sy } = this.eventPoint(e);
    const wp = this.toWorld(sx, sy);
    this.canvas.setPointerCapture?.(e.pointerId);
    this.store.beginStep(); // one drag is one undo, even with a pause in the middle

    if (e.button === 1 || e.button === 2 || this.spaceDown || this.tool === 'hand') {
      this.drag = { kind: 'pan', sx, sy, cam: { ...this.cam } };
      this.updateCursor();
      return;
    }
    const ro = this.store.readOnly;

    if (this.tool === 'comment') {
      this.drag = { kind: 'comment' }; // the box opens on release, or the canvas would take its focus
      return;
    }
    this.onAway(false);
    if (this.tool !== 'select' && !ro) {
      if (this.tool === 'connector') {
        const hit = this.hitTest(wp.x, wp.y);
        this.drag = { kind: 'connect', from: hit && hit.type !== 'connector' ? hit.id : null, start: wp, cur: wp };
      } else {
        this.drag = { kind: 'create', type: this.tool, start: wp, cur: wp };
      }
      return;
    }

    if (!ro) {
      const h = this.handleAt(sx, sy);
      if (h) {
        this.drag = { kind: 'resize', id: h.obj.id, handle: h.handle, orig: rectOf(h.obj), start: wp };
        return;
      }
    }
    const hit = this.hitTest(wp.x, wp.y);
    if (hit) {
      const fresh = !this.selection.has(hit.id);
      if (e.shiftKey) {
        const s = new Set(this.selection);
        s.has(hit.id) ? s.delete(hit.id) : s.add(hit.id);
        this.select(s);
      } else if (!this.selection.has(hit.id)) {
        this.select([hit.id]);
      }
      if (ro) return;
      // moving a frame carries along everything fully inside it
      const moving = new Set(this.selection);
      for (const id of this.selection) {
        const o = this.store.get(id);
        if (o?.type === 'frame') {
          for (const other of this.store.list()) {
            if (other.type !== 'connector' && other.id !== id && contains(rectOf(o), rectOf(other))) moving.add(other.id);
          }
        }
      }
      const orig = new Map();
      for (const id of moving) {
        const o = this.store.get(id);
        if (o && (o.type !== 'connector' || (!o.from && !o.to))) orig.set(id, { x: o.x || 0, y: o.y || 0 });
      }
      this.drag = { kind: 'move', start: wp, orig, moved: false, fresh };
    } else {
      if (!e.shiftKey) this.select([]);
      this.drag = { kind: 'marquee', start: wp, cur: wp, base: new Set(this.selection) };
    }
  }

  onPointerMove(e) {
    const { sx, sy } = this.eventPoint(e);
    const wp = this.toWorld(sx, sy);
    const now = performance.now();
    if (now - this.lastCursorSent > 40 && sx >= 0 && sy >= 0 && sx <= this.w && sy <= this.h) {
      this.lastCursorSent = now;
      this.store.setCursor({ x: Math.round(wp.x), y: Math.round(wp.y) });
    }
    const d = this.drag;
    if (!d) {
      if (this.tool === 'select' && !this.spaceDown) {
        const h = !this.store.readOnly && this.handleAt(sx, sy);
        this.canvas.style.cursor = h ? (h.handle === 'nw' || h.handle === 'se' ? 'nwse-resize' : 'nesw-resize') : 'default';
      } else if (this.tool === 'comment') {
        const id = e.target === this.canvas ? this.hitTest(wp.x, wp.y)?.id : null;
        if (id !== this.hover) { this.hover = id; this.dirty = true; }
      }
      return;
    }
    if (d.kind === 'pan') {
      this.cam.x = d.cam.x - (sx - d.sx) / this.cam.zoom;
      this.cam.y = d.cam.y - (sy - d.sy) / this.cam.zoom;
      this.camChanged();
    } else if (d.kind === 'move') {
      const dx = wp.x - d.start.x, dy = wp.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) * this.cam.zoom < 3) return;
      d.moved = true;
      d.pending = [...d.orig].map(([id, p]) => [id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) }]);
      this.scheduleWrite();
    } else if (d.kind === 'resize') {
      const o = d.orig;
      let { x, y, w, h } = o;
      const dx = wp.x - d.start.x, dy = wp.y - d.start.y;
      if (d.handle.includes('e')) w = o.w + dx;
      if (d.handle.includes('s')) h = o.h + dy;
      if (d.handle.includes('w')) { x = o.x + dx; w = o.w - dx; }
      if (d.handle.includes('n')) { y = o.y + dy; h = o.h - dy; }
      const min = 20;
      if (w < min) { if (d.handle.includes('w')) x = o.x + o.w - min; w = min; }
      if (h < min) { if (d.handle.includes('n')) y = o.y + o.h - min; h = min; }
      if (e.shiftKey && this.store.get(d.id)?.type === 'sticky') h = w;
      d.pending = [[d.id, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }]];
      this.scheduleWrite();
    } else {
      d.cur = wp;
      if (d.kind === 'marquee') {
        const r = normRect(d.start, d.cur);
        const ids = new Set(d.base);
        for (const o of this.store.list()) {
          const or = o.type === 'connector' ? null : rectOf(o);
          if (or && contains(r, or)) ids.add(o.id);
        }
        this.selection = ids;
        this.emitChange();
      }
      this.dirty = true;
    }
  }

  /** Batch drag writes to one CRDT transaction per animation frame. */
  scheduleWrite() {
    if (this.writeQueued) return;
    this.writeQueued = true;
    requestAnimationFrame(() => {
      this.writeQueued = false;
      const d = this.drag;
      if (d?.pending) {
        this.store.updateMany(d.pending);
        d.pending = null;
      }
    });
  }

  onPointerUp(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.pending) this.store.updateMany(d.pending);
    this.store.endStep();
    const { sx, sy } = this.eventPoint(e);
    const wp = this.toWorld(sx, sy);
    if (d.kind === 'pan') this.updateCursor();
    else if (d.kind === 'marquee') this.select(this.selection);
    else if (d.kind === 'create') this.finishCreate(d, wp);
    else if (d.kind === 'connect') this.finishConnect(d, wp);
    else if (d.kind === 'comment') this.commentAt(wp);
    this.dirty = true;
  }

  /** The system took the pointer over, such as for a touch gesture: keep what was moved so far. */
  onPointerCancel() {
    if (!this.drag) return;
    this.drag = null;
    this.store.endStep();
    this.dirty = true;
  }

  finishCreate(d, wp) {
    const type = d.type;
    const r = normRect(d.start, wp);
    const def = DEFAULTS[type] || { w: 200, h: 120 };
    const dragged = r.w * this.cam.zoom > 8 && r.h * this.cam.zoom > 8 && type !== 'sticky';
    const box = dragged ? r : { x: d.start.x - def.w / 2, y: d.start.y - def.h / 2, w: def.w, h: def.h };
    const fields = { type, x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h), text: '' };
    if (type === 'sticky') fields.fill = this.lastStickyColor || NOTE.yellow;
    if (type === 'frame') {
      fields.text = 'Frame';
      const min = Math.min(0, ...this.store.list().map((o) => o.z || 0));
      fields.z = min - 1;
    }
    const id = this.store.create(fields);
    this.setTool('select');
    this.select([id]);
    if (type !== 'frame') this.startEditing(id);
  }

  commentAt(wp) {
    this.setTool('select');
    this.onComment(placeAt(wp, this.hitTest(wp.x, wp.y), (id) => this.store.get(id)));
  }

  finishConnect(d, wp) {
    const hit = this.hitTest(wp.x, wp.y);
    const to = hit && hit.type !== 'connector' && hit.id !== d.from ? hit.id : null;
    if (!d.from && !to && Math.hypot(wp.x - d.start.x, wp.y - d.start.y) * this.cam.zoom < 10) return;
    const f = { type: 'connector', text: '' };
    if (d.from) f.from = d.from;
    if (to) f.to = to;
    // free endpoints are stored in x/y (start) and x+w/y+h (end)
    f.x = Math.round(d.start.x);
    f.y = Math.round(d.start.y);
    f.w = Math.round(wp.x - d.start.x);
    f.h = Math.round(wp.y - d.start.y);
    if (!d.from) { f.x = Math.round(d.start.x); f.y = Math.round(d.start.y); }
    if (d.from && !to) { f.x = Math.round(wp.x); f.y = Math.round(wp.y); f.w = 0; f.h = 0; }
    const id = this.store.create(f);
    this.select([id]);
  }

  onWheel(e) {
    e.preventDefault();
    const { sx, sy } = this.eventPoint(e);
    if (e.ctrlKey || e.metaKey) {
      this.setZoom(this.cam.zoom * Math.exp(-e.deltaY * 0.01), sx, sy);
    } else {
      const k = e.deltaMode === 1 ? 20 : 1;
      this.cam.x += (e.deltaX * k) / this.cam.zoom;
      this.cam.y += (e.deltaY * k) / this.cam.zoom;
      this.camChanged();
    }
  }

  onDblClick(e) {
    const { sx, sy } = this.eventPoint(e);
    const wp = this.toWorld(sx, sy);
    const hit = this.hitTest(wp.x, wp.y);
    if (this.store.readOnly) return;
    // double-click on a frame's title edits it; anywhere else in the frame adds a note
    const onFrameBody = hit?.type === 'frame' && wp.y > hit.y + 56;
    if (hit && !onFrameBody) this.startEditing(hit.id);
    else {
      const id = this.store.create({ type: 'sticky', x: Math.round(wp.x - 100), y: Math.round(wp.y - 100), fill: this.lastStickyColor || NOTE.yellow });
      this.select([id]);
      this.startEditing(id);
    }
  }

  // ---------- keyboard ----------
  onKeyDown(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    // let Space and Enter press a button that has keyboard focus
    if ((e.code === 'Space' || e.key === 'Enter') && t?.closest?.('button, a, select, summary')) return;
    const mod = e.ctrlKey || e.metaKey;
    const ro = this.store.readOnly;
    if (this.styleShortcut(e)) return;
    if (e.code === 'Space') { this.spaceDown = true; this.updateCursor(); e.preventDefault(); return; }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.store.redo() : this.store.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.store.redo(); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); this.select(this.store.list().map((o) => o.id)); return; }
    if (mod && e.key.toLowerCase() === 'c') { this.copy(); return; }
    if (mod && e.key.toLowerCase() === 'v' && !ro) { e.preventDefault(); this.paste(); return; }
    if (mod && e.key.toLowerCase() === 'd' && !ro) { e.preventDefault(); this.copy(); this.paste(20); return; }
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); this.setZoom(this.cam.zoom * 1.25); return; }
    if (mod && e.key === '-') { e.preventDefault(); this.setZoom(this.cam.zoom / 1.25); return; }
    if (e.shiftKey && e.key === '!') { this.zoomToFit(); return; }
    if (mod) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && !ro && this.selection.size) {
      e.preventDefault();
      this.store.remove([...this.selection]);
      this.select([]);
      return;
    }
    if (e.key === 'Escape') { this.onAway(true); this.select([]); this.setTool('select'); return; }
    if (e.key === 'Enter' && this.tool === 'comment') { e.preventDefault(); this.commentAt(this.viewCenter()); return; }
    if (e.key === 'Enter' && this.selection.size === 1 && !ro) { e.preventDefault(); this.startEditing([...this.selection][0]); return; }
    if (e.key.startsWith('Arrow') && this.selection.size && !ro) {
      e.preventDefault();
      const step = e.shiftKey ? 50 : 5;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      this.store.updateMany([...this.selection].map((id) => this.store.get(id)).filter(Boolean).map((o) => [o.id, { x: (o.x || 0) + dx, y: (o.y || 0) + dy }]));
      return;
    }
    const tools = { v: 'select', h: 'hand', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', c: 'connector', f: 'frame' };
    const tool = tools[e.key.toLowerCase()];
    if (e.key.toLowerCase() === 'm' && !e.altKey && this.store.canComment) this.setTool('comment');
    if (tool && (!ro || tool === 'select' || tool === 'hand')) this.setTool(tool);
  }

  copy() {
    const ids = new Set(this.selection);
    if (!ids.size) return;
    this.clipboard = this.store.list().filter((o) => ids.has(o.id) && (o.type !== 'connector' || (ids.has(o.from) || !o.from) && (ids.has(o.to) || !o.to)));
  }

  paste(offset = 40) {
    if (!this.clipboard?.length) return;
    const items = this.clipboard.map((o) => {
      const { id, z, aiAction, createdBy, ...rest } = o;
      return { ...rest, ref: id, x: (o.x || 0) + offset, y: (o.y || 0) + offset };
    });
    const ids = this.store.insert(items);
    this.clipboard = items.map((it, i) => ({ ...it, id: ids[i], from: it.from, to: it.to }));
    this.clipboard = this.store.list().filter((o) => ids.includes(o.id));
    this.select(ids);
  }

  // ---------- text editing ----------
  /** `speak` starts voice typing right away: after the text of a note or shape, in place of a title or label. */
  startEditing(id, { speak = false } = {}) {
    const o = this.store.get(id);
    if (!o || this.store.readOnly) return;
    if (o.type === 'connector') {
      askText({ title: 'Connector label', label: 'Text shown on the line', value: o.text || '', optional: true, action: 'Save', speak })
        .then((label) => label !== null && this.store.get(id) && this.store.update(id, { text: label }));
      return;
    }
    this.finishEditing();
    this.select([id]); // the text styles bar works on the selection
    this.store.stopCapturing();
    const ta = document.createElement('textarea');
    ta.className = 'mirro-editor';
    ta.value = o.text || '';
    ta.spellcheck = true;
    this.host.appendChild(ta);
    this.editor = ta;
    this.editing = { id, type: o.type, undoDepth: this.store.undoManager.undoStack.length, undone: 0 };
    ta.addEventListener('input', () => {
      const cur = this.store.get(id);
      const h = cur?.type === 'text' ? Math.max(cur.h, textHeight({ ...cur, text: ta.value })) : cur?.h;
      this.store.update(id, h === cur?.h ? { text: ta.value } : { text: ta.value, h });
    });
    // words that are still being worked out, from voice typing or an input method, are one undo step
    ta.addEventListener('compositionstart', () => this.store.beginStep());
    ta.addEventListener('compositionend', () => this.store.endStep());
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        this.finishEditing();
      }
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'z' || key === 'y')) {
        e.preventDefault();
        this.undoEditing(key === 'y' || e.shiftKey);
      }
      this.styleShortcut(e);
      e.stopPropagation();
    });
    // the box keeps the focus when the whole window loses it, such as to the browser's microphone question
    ta.addEventListener('blur', () => setTimeout(() => this.editing?.id === id && document.activeElement !== ta && this.finishEditing(), 0));
    this.positionEditor();
    ta.focus();
    if (speak && o.type !== 'frame') ta.setSelectionRange(ta.value.length, ta.value.length);
    else ta.select();
    this.emitChange();
    if (speak) speakInto(ta);
    this.dirty = true;
  }

  /** Ctrl+Z while typing. The browser's own undo doesn't know about text styles, so this uses
   *  the board's, but never goes back further than the moment the text was opened. */
  undoEditing(redo) {
    const { undoManager } = this.store;
    if (redo && this.editing.undone) {
      this.editing.undone--;
      undoManager.redo();
    } else if (!redo && undoManager.undoStack.length > this.editing.undoDepth) {
      this.editing.undone++;
      undoManager.undo();
    }
  }

  syncEditorFromDoc() {
    // someone else typed in the note we're editing: merge their text in, keep our caret
    const o = this.store.get(this.editing.id);
    const ta = this.editor;
    if (!o || !ta || ta.value === (o.text || '')) return;
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    ta.value = o.text || '';
    const idx = ta.value.indexOf(before) === 0 ? pos : Math.min(pos, ta.value.length);
    ta.setSelectionRange(idx, idx);
    this.positionEditor();
  }

  positionEditor() {
    if (!this.editing || !this.editor) return;
    const o = this.store.get(this.editing.id);
    if (!o) return;
    const z = this.cam.zoom;
    const p = this.toScreen(o.x, o.y);
    const ta = this.editor;
    const isFrame = o.type === 'frame';
    const style = isFrame ? { bold: true, align: 'left' } : textStyle(o);
    const size = isFrame ? 20 : layoutText(o).size;
    const filled = o.type !== 'text' && !isFrame && o.fill !== 'transparent';
    Object.assign(ta.style, {
      left: `${p.x}px`, top: `${p.y}px`,
      width: `${o.w * z}px`, height: `${(isFrame ? 50 : o.h) * z}px`,
      fontSize: `${size * z}px`, fontFamily: FONT,
      padding: `${(isFrame ? 10 : TEXT_PAD[o.type]) * z}px`,
      textAlign: style.align,
      background: (filled && (o.fill || DEFAULTS[o.type].fill)) || 'rgba(255,255,255,0.95)',
      color: style.color || '',
      fontWeight: isFrame ? 600 : style.bold ? 700 : 400,
      fontStyle: style.italic ? 'italic' : 'normal',
      textDecoration: style.underline ? 'underline' : 'none',
    });
  }

  /** Where the microphone of the open text box goes, in screen pixels: under its bottom left corner. */
  micSpot() {
    const o = this.editing && this.store.get(this.editing.id);
    if (!o) return null;
    const p = this.toScreen(o.x, o.y + (o.type === 'frame' ? 50 : o.h));
    return { left: Math.max(72, Math.min(this.w - 130, p.x)), top: Math.max(8, Math.min(this.h - 48, p.y + 10)) };
  }

  finishEditing() {
    if (!this.editing) return;
    const { id, type } = this.editing;
    const ta = this.editor;
    endVoice(ta);
    this.editing = null;
    this.editor = null;
    ta?.remove();
    const o = this.store.get(id);
    if (o && type === 'text' && !(o.text || '').trim()) this.store.remove([id]);
    this.store.endStep();
    this.emitChange();
    this.dirty = true;
  }

  // ---------- text styles ----------
  /** The selected objects whose text this person can style. */
  textSelection() {
    if (this.store.readOnly) return [];
    return [...this.selection].map((id) => this.store.get(id)).filter((o) => o && hasTextStyle(o));
  }

  /** Give the selected text these styles, as one undo step. */
  styleText(patch) {
    const resizes = ['fontSize', 'bold', 'italic'].some((k) => k in patch);
    this.store.stopCapturing();
    this.store.updateMany(this.textSelection().map((o) => [
      o.id, { ...patch, ...(resizes && o.type === 'text' && textBox({ ...o, ...patch })) },
    ]));
    this.store.stopCapturing();
  }

  /** Turn bold, italic or underline on for all of the selection, or off if all of it has it. */
  toggleTextStyle(key) {
    this.styleText({ [key]: !this.textSelection().every((o) => textStyle(o)[key]) });
  }

  styleShortcut(e) {
    const key = STYLE_KEYS[e.key.toLowerCase()];
    if (!key || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !this.textSelection().length) return false;
    e.preventDefault();
    this.toggleTextStyle(key);
    return true;
  }

  /** The bar is a React element, but it is moved here so that it never lags behind the canvas. */
  setTextBar(el) {
    this.textBar = el;
    this.dirty = true;
  }

  /** Put the text styles bar above the selected text, or below it when there is no room. */
  placeTextBar() {
    const bar = this.textBar;
    if (!bar) return;
    const d = this.drag;
    const dragging = d && d.kind !== 'pan' && (d.kind !== 'move' || d.moved || d.fresh);
    const b = boundsOf(this.textSelection());
    const show = b && !dragging && intersects(b, this.viewRect());
    bar.style.visibility = show ? 'visible' : 'hidden';
    if (!show) return;
    const GAP = 12, POPOVER = 176; // px; the tallest menu that opens from the bar, with its gap
    const w = bar.offsetWidth, h = bar.offsetHeight;
    // keep clear of the selection bar at the top, the tools on the left and the panel buttons on the right
    const under = (selector) => { const el = this.host.querySelector(selector); return el ? el.offsetTop + el.offsetHeight : 0; };
    const top = Math.max(under('.selbar') + 8, 14);
    const p = this.toScreen(b.x, b.y), q = this.toScreen(b.x + b.w, b.y + b.h);
    let y = p.y - GAP - h;
    const above = y >= top;
    if (!above) y = q.y + GAP + h <= this.h - 14 ? Math.max(top, q.y + GAP) : top;
    const right = y < under('.panel-rail') && this.w > 720 ? 74 : 8;
    const x = Math.min(Math.max((p.x + q.x - w) / 2, 74), this.w - right - w);
    bar.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    // menus open away from the text if they fit there
    bar.classList.toggle('menus-up', above ? y > POPOVER : y + h + POPOVER > this.h);
  }

  // ---------- render loop ----------
  loop(t) {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.dirty) return;
    this.dirty = false;
    const t0 = performance.now();
    this.render();
    const dt = performance.now() - t0;
    this.stats.frameMs = this.stats.frameMs * 0.9 + dt * 0.1;
    if (this.lastFrame) this.stats.fps = this.stats.fps * 0.9 + (1000 / Math.max(1, t - this.lastFrame)) * 0.1;
    this.lastFrame = t;
  }

  render() {
    const { ctx, cam, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, -cam.x * cam.zoom * dpr, -cam.y * cam.zoom * dpr);
    const view = this.viewRect();
    drawGrid(ctx, view, cam.zoom);
    const get = (id) => this.store.get(id);
    this.stats.drawn = drawScene(ctx, this.store.list(), { view, zoom: cam.zoom, get, editingId: this.editing?.id });

    // previews
    const d = this.drag;
    if (d?.kind === 'create') {
      const r = normRect(d.start, d.cur);
      ctx.strokeStyle = ACCENT;
      ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
      ctx.lineWidth = 1.5 / cam.zoom;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
    }
    if (d?.kind === 'connect') {
      const from = d.from ? get(d.from) : null;
      drawObject(ctx, { type: 'connector', from: d.from, x: d.cur.x, y: d.cur.y, w: 0, h: 0, ...(from ? {} : { x: d.start.x, y: d.start.y, w: d.cur.x - d.start.x, h: d.cur.y - d.start.y }) }, { zoom: cam.zoom, get });
    }

    // remote selections
    const peers = this.store.peers();
    for (const p of peers) {
      for (const id of p.selection || []) {
        const o = get(id);
        if (!o || o.type === 'connector') continue;
        ctx.strokeStyle = p.user.color;
        ctx.lineWidth = 2 / cam.zoom;
        ctx.strokeRect(o.x - 4 / cam.zoom, o.y - 4 / cam.zoom, o.w + 8 / cam.zoom, o.h + 8 / cam.zoom);
      }
    }

    // my selection, and what a comment is about
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 2 / cam.zoom;
    for (const id of new Set([...this.selection, this.marked, this.hover])) {
      const o = get(id);
      if (!o) continue;
      if (o.type === 'connector') {
        const p = connectorPoints(o, get);
        if (!p) continue;
        ctx.fillStyle = ACCENT;
        for (const q of [p.a, p.b]) {
          ctx.beginPath();
          ctx.arc(q.x, q.y, 5 / cam.zoom, 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      ctx.strokeRect(o.x, o.y, o.w, o.h);
    }

    this.placeTextBar();
    for (const fn of this.frameHooks) fn();

    // screen-space overlays
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.selection.size === 1 && !this.store.readOnly) {
      const o = get([...this.selection][0]);
      if (o && o.type !== 'connector') {
        const a = this.toScreen(o.x, o.y), b = this.toScreen(o.x + o.w, o.y + o.h);
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1.5;
        for (const [hx, hy] of [[a.x, a.y], [b.x, a.y], [a.x, b.y], [b.x, b.y]]) {
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(hx - 5, hy - 5, 10, 10, 3) : ctx.rect(hx - 5, hy - 5, 10, 10);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    if (d?.kind === 'marquee') {
      const r = normRect(d.start, d.cur);
      const a = this.toScreen(r.x, r.y);
      ctx.fillStyle = 'rgba(36,71,240,0.08)';
      ctx.strokeStyle = 'rgba(36,71,240,0.7)';
      ctx.lineWidth = 1;
      ctx.fillRect(a.x, a.y, r.w * cam.zoom, r.h * cam.zoom);
      ctx.strokeRect(a.x, a.y, r.w * cam.zoom, r.h * cam.zoom);
    }
    for (const p of peers) {
      if (!p.cursor) continue;
      const s = this.toScreen(p.cursor.x, p.cursor.y);
      if (s.x < -20 || s.y < -20 || s.x > this.w + 20 || s.y > this.h + 20) continue;
      ctx.fillStyle = p.user.color;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + 3, s.y + 17);
      ctx.lineTo(s.x + 7.5, s.y + 12);
      ctx.lineTo(s.x + 14, s.y + 12);
      ctx.closePath();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fill();
      ctx.font = `600 12px ${FONT}`;
      const tw = ctx.measureText(p.user.name).width;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(s.x + 12, s.y + 16, tw + 12, 20, 6) : ctx.rect(s.x + 12, s.y + 16, tw + 12, 20);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.user.name, s.x + 18, s.y + 26.5);
    }
  }

  /** Calls back after every drawn frame, to move HTML that sits on the board along with it. */
  onFrame(fn) {
    this.frameHooks.add(fn);
    this.dirty = true;
    return () => this.frameHooks.delete(fn);
  }

  /** Outline the object that the open comment box is about. */
  mark(id) {
    this.marked = id;
    this.dirty = true;
  }
}

export function normRect(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export { intersects };
