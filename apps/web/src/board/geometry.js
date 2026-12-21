export const isShape = (o) => o.type !== 'connector';

export function rectOf(o) {
  return { x: o.x || 0, y: o.y || 0, w: o.w || 0, h: o.h || 0 };
}

export function center(o) {
  return { x: (o.x || 0) + (o.w || 0) / 2, y: (o.y || 0) + (o.h || 0) / 2 };
}

/** Point where the ray from the object's centre towards (tx,ty) leaves its outline. */
export function edgePoint(o, tx, ty) {
  const c = center(o);
  const dx = tx - c.x, dy = ty - c.y;
  if (!dx && !dy) return c;
  const hw = (o.w || 0) / 2, hh = (o.h || 0) / 2;
  if (o.type === 'ellipse') {
    const t = 1 / Math.sqrt((dx * dx) / (hw * hw || 1) + (dy * dy) / (hh * hh || 1));
    return { x: c.x + dx * t, y: c.y + dy * t };
  }
  const sx = hw / Math.abs(dx || 1e-9), sy = hh / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

/** Endpoints of a connector in world coordinates (null if an endpoint object is gone). */
export function connectorPoints(c, get) {
  const a = c.from ? get(c.from) : null;
  const b = c.to ? get(c.to) : null;
  if (c.from && !a) return null;
  if (c.to && !b) return null;
  const p1 = a ? center(a) : { x: c.x || 0, y: c.y || 0 };
  const p2 = b ? center(b) : { x: (c.x || 0) + (c.w || 0), y: (c.y || 0) + (c.h || 0) };
  return {
    a: a ? edgePoint(a, p2.x, p2.y) : p1,
    b: b ? edgePoint(b, p1.x, p1.y) : p2,
  };
}

export function distToSegment(p, a, b) {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  let t = l2 ? ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}

export function intersects(r, v) {
  return r.x < v.x + v.w && r.x + r.w > v.x && r.y < v.y + v.h && r.y + r.h > v.y;
}

export function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

export function boundsOf(objs, get) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objs) {
    if (o.type === 'connector') {
      const p = get && connectorPoints(o, get);
      if (!p) continue;
      x1 = Math.min(x1, p.a.x, p.b.x); y1 = Math.min(y1, p.a.y, p.b.y);
      x2 = Math.max(x2, p.a.x, p.b.x); y2 = Math.max(y2, p.a.y, p.b.y);
      continue;
    }
    x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y);
    x2 = Math.max(x2, o.x + o.w); y2 = Math.max(y2, o.y + o.h);
  }
  if (x1 === Infinity) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
