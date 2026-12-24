// Pure layout helpers that turn AI output into a change set (see actions.js).
// Kept free of any model or network code so they can be unit-tested.
import { NOTE, ZONE, SHAPE_STROKE, LINE_STROKE } from './palette.js';

export function bounds(objs) {
  if (!objs.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objs) {
    if (o.type === 'connector') continue;
    x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y);
    x2 = Math.max(x2, o.x + (o.w || 0)); y2 = Math.max(y2, o.y + (o.h || 0));
  }
  if (x1 === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

const THEME_COLORS = [ZONE.blue, ZONE.pink, ZONE.green, ZONE.orange, ZONE.purple, ZONE.cyan, ZONE.yellow, ZONE.grey];

/**
 * themes: [{ label, noteIds }] ; notes: the sticky objects being clustered.
 * Lays out one labelled frame per theme, in a row starting at the notes'
 * top-left corner, and moves each note into a grid inside its frame.
 */
export function clusterChange(themes, notes, origin) {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const start = origin || bounds(notes);
  const gap = 24, pad = 32, header = 56;
  const change = { create: [], update: [] };
  let cx = start.x;
  themes.forEach((t, i) => {
    const members = t.noteIds.map((id) => byId.get(id)).filter(Boolean);
    if (!members.length) return;
    const cols = Math.max(1, Math.ceil(Math.sqrt(members.length)));
    const rows = Math.ceil(members.length / cols);
    const cw = Math.max(...members.map((m) => m.w || 200));
    const ch = Math.max(...members.map((m) => m.h || 200));
    const fw = pad * 2 + cols * cw + (cols - 1) * gap;
    const fh = header + pad + rows * ch + (rows - 1) * gap;
    change.create.push({
      ref: `theme${i}`, type: 'frame', x: cx, y: start.y, w: fw, h: fh,
      text: t.label, fill: THEME_COLORS[i % THEME_COLORS.length], z: -1e12 + i, kind: 'theme',
    });
    members.forEach((m, j) => {
      const c = j % cols, r = Math.floor(j / cols);
      change.update.push({
        id: m.id,
        patch: { x: cx + pad + c * (cw + gap), y: start.y + header + r * (ch + gap) },
      });
    });
    cx += fw + 48;
  });
  return change;
}

const KIND_STYLE = {
  client: { type: 'rect', fill: ZONE.blue },
  service: { type: 'rect', fill: ZONE.white },
  gateway: { type: 'rect', fill: ZONE.purple },
  database: { type: 'ellipse', fill: ZONE.green },
  cache: { type: 'ellipse', fill: ZONE.orange },
  queue: { type: 'rect', fill: ZONE.pink },
  storage: { type: 'ellipse', fill: ZONE.cyan },
  external: { type: 'rect', fill: ZONE.grey },
};

/**
 * Layered left-to-right layout for a node/edge diagram.
 * nodes: [{ id, label, kind }], edges: [{ from, to, label }]
 */
export function diagramChange({ title, nodes, edges }, at = { x: 0, y: 0 }) {
  const ids = new Set(nodes.map((n) => n.id));
  const es = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  // rank = longest path from a source, ignoring back edges (simple DFS cycle guard)
  const out = new Map(nodes.map((n) => [n.id, []]));
  es.forEach((e) => out.get(e.from).push(e.to));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  es.forEach((e) => indeg.set(e.to, indeg.get(e.to) + 1));
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  if (!queue.length && nodes.length) queue.push(nodes[0].id);
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const nx of out.get(id)) {
      if (!seen.has(nx)) {
        rank.set(nx, Math.max(rank.get(nx), rank.get(id) + 1));
        indeg.set(nx, indeg.get(nx) - 1);
        if (indeg.get(nx) <= 0) queue.push(nx);
      }
    }
  }
  for (const n of nodes) if (!seen.has(n.id)) rank.set(n.id, 0);
  const layers = [];
  nodes.forEach((n) => {
    const r = rank.get(n.id);
    (layers[r] ||= []).push(n);
  });
  const W = 200, H = 90, GX = 120, GY = 50, pad = 60, header = 60;
  const maxRows = Math.max(1, ...layers.filter(Boolean).map((l) => l.length));
  const colsUsed = layers.length;
  const frameW = pad * 2 + colsUsed * W + (colsUsed - 1) * GX;
  const frameH = header + pad + maxRows * H + (maxRows - 1) * GY;
  const change = { create: [] };
  change.create.push({ ref: 'frame', type: 'frame', x: at.x, y: at.y, w: frameW, h: frameH, text: title || 'Diagram', fill: ZONE.white, z: -1e12 });
  layers.forEach((layer, c) => {
    if (!layer) return;
    const offset = ((maxRows - layer.length) * (H + GY)) / 2;
    layer.forEach((n, r) => {
      const st = KIND_STYLE[n.kind] || KIND_STYLE.service;
      change.create.push({
        ref: `n:${n.id}`, type: st.type, fill: st.fill, stroke: SHAPE_STROKE,
        x: at.x + pad + c * (W + GX), y: at.y + header + offset + r * (H + GY), w: W, h: H,
        text: n.label, kind: n.kind || 'service',
      });
    });
  });
  es.forEach((e) => {
    change.create.push({ type: 'connector', from: `n:${e.from}`, to: `n:${e.to}`, text: e.label || '', stroke: LINE_STROKE });
  });
  return change;
}

/** A summary frame with a text block and one sticky per action item. */
export function summaryChange({ summary, actionItems = [], themes = [] }, at) {
  const W = 760;
  const lines = [summary, themes.length ? `\nThemes: ${themes.join(', ')}` : ''].join('');
  const textH = Math.max(120, Math.ceil(lines.length / 70) * 26 + 40);
  const cols = 3, sw = 220, sh = 160, gap = 20;
  const rows = Math.ceil(actionItems.length / cols);
  const h = 60 + textH + (rows ? 50 + rows * (sh + gap) : 0) + 20;
  const change = { create: [] };
  change.create.push({ ref: 'frame', type: 'frame', x: at.x, y: at.y, w: W, h, text: 'Board summary', fill: ZONE.white, z: -1e12 });
  change.create.push({ type: 'text', x: at.x + 30, y: at.y + 60, w: W - 60, h: textH, text: lines, fontSize: 18 });
  if (actionItems.length) {
    change.create.push({ type: 'text', x: at.x + 30, y: at.y + 60 + textH, w: 300, h: 40, text: 'Action items', fontSize: 22 });
  }
  actionItems.forEach((a, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const label = a.owner ? `${a.text}\n— ${a.owner}` : a.text;
    change.create.push({
      type: 'sticky', fill: NOTE.orange, w: sw, h: sh, text: label,
      x: at.x + 30 + c * (sw + gap), y: at.y + 60 + textH + 50 + r * (sh + gap),
    });
  });
  return change;
}

/** Bounding box of the shapes a change set creates. */
export function changeBounds(change) {
  return bounds((change.create || []).filter((c) => c.type !== 'connector'));
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + (a.w || 0) > b.x && a.y < b.y + b.h && a.y + (a.h || 0) > b.y;
const contains = (a, b) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

/**
 * Fit a grouping (from clusterChange) onto the board. It goes where the notes were, or to the
 * nearest free spot straight right of or below that: these are people's own notes, which they
 * are looking at. The notes being moved don't count as in the way, nor does a frame with room
 * for all of it. Frames that an earlier grouping made and this one empties are deleted, so
 * grouping the same notes again replaces the old groups.
 */
export function placeGroups(change, existing, gap = 48) {
  const ids = new Set(change.update.map((u) => u.id));
  const moving = existing.filter((o) => ids.has(o.id));
  const rest = existing.filter((o) => !ids.has(o.id));
  const surrounds = (o, box) => o.type === 'frame' && contains(o, box);
  const uses = (o, f) => (o.type === 'connector' ? o.from === f.id || o.to === f.id : overlaps(o, f) && !surrounds(o, f));
  const emptied = rest.filter((f) => f.type === 'frame' && f.kind === 'theme' &&
    moving.some((n) => overlaps(n, f)) && !rest.some((o) => o !== f && uses(o, f)));
  change.delete = emptied.map((f) => f.id);

  const box = changeBounds(change);
  const start = bounds([...moving, ...emptied]);
  const others = rest.filter((o) => o.type !== 'connector' && !emptied.includes(o));
  const free = ([x, y]) => {
    const spot = { ...box, x, y };
    return !others.some((o) => overlaps(o, spot) && !surrounds(o, spot));
  };
  const spots = [[start.x, start.y]];
  for (const o of others) {
    const right = o.x + (o.w || 0) + gap, below = o.y + (o.h || 0) + gap;
    if (right > start.x) spots.push([right, start.y]);
    if (below > start.y) spots.push([start.x, below]);
  }
  const far = ([x, y]) => x - start.x + y - start.y;
  // right of everything is always free, so there is always an answer
  const [x, y] = spots.sort((a, b) => far(a) - far(b)).find(free);
  for (const o of [...change.create, ...change.update.map((u) => u.patch)]) {
    o.x += x - box.x;
    o.y += y - box.y;
  }
  return change;
}

/** Shift a change set's created objects so they don't overlap anything already on the board. */
export function placeInFreeSpace(change, existing, gap = 150) {
  const box = changeBounds(change);
  const others = existing.filter((o) => o.type !== 'connector');
  const hit = others.some((o) => overlaps(o, box));
  if (!hit) return change;
  const b = bounds(others);
  const dx = b.x + b.w + gap - box.x, dy = b.y - box.y;
  for (const c of change.create) {
    if (c.type === 'connector') continue;
    c.x += dx;
    c.y += dy;
  }
  return change;
}
