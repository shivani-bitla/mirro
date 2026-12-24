// Where a comment sits on the board. x and y are explained at the comments table in db/schema.sql.
import { connectorPoints } from './geometry.js';

/** The point a comment's pin marks, or null if it has none: it is about the whole board, or its object is gone. */
export function pinPoint({ object_id: id, x, y }, get) {
  const placed = x != null && y != null;
  if (!id) return placed ? { x, y } : null;
  const o = get(id);
  if (!o) return null;
  if (o.type === 'connector') {
    const p = connectorPoints(o, get);
    const t = placed ? x : 0.5;
    return p && { x: p.a.x + (p.b.x - p.a.x) * t, y: p.a.y + (p.b.y - p.a.y) * t };
  }
  return placed ? { x: o.x + o.w * x, y: o.y + o.h * y } : { x: o.x + o.w, y: o.y };
}

/** The place to store for a comment made at point p, on the object there if there is one. */
export function placeAt(p, o, get) {
  if (!o) return { object_id: null, x: Math.round(p.x), y: Math.round(p.y) };
  const share = (v, from, size) => (size ? Math.round(Math.min(1, Math.max(0, (v - from) / size)) * 1000) / 1000 : 0);
  if (o.type === 'connector') {
    const { a, b } = connectorPoints(o, get);
    const dx = b.x - a.x, dy = b.y - a.y;
    return { object_id: o.id, x: share((p.x - a.x) * dx + (p.y - a.y) * dy, 0, dx * dx + dy * dy), y: 0 };
  }
  return { object_id: o.id, x: share(p.x, o.x, o.w), y: share(p.y, o.y, o.h) };
}
