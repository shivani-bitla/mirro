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

const inside = (o, p) => p.x > o.x && p.x < o.x + o.w && p.y > o.y && p.y < o.y + o.h;
const between = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Where the line from `p`, inside the object, to `q`, outside it, leaves its outline. */
function leaves(o, p, q) {
  const c = center(o);
  const ux = q.x - p.x, uy = q.y - p.y;
  if (!ux && !uy) return p;
  if (o.type === 'ellipse') {
    // on the unit circle: |p + t u| = 1
    const rx = o.w / 2, ry = o.h / 2;
    const x = (p.x - c.x) / rx, y = (p.y - c.y) / ry, dx = ux / rx, dy = uy / ry;
    const A = dx * dx + dy * dy, B = x * dx + y * dy, C = x * x + y * y - 1;
    if (C < 0) return between(p, q, (-B + Math.sqrt(B * B - A * C)) / A);
  } else if (inside(o, p)) {
    const side = (at, u, min, max) => (u > 0 ? (max - at) / u : u < 0 ? (min - at) / u : Infinity);
    return between(p, q, Math.min(side(p.x, ux, o.x, o.x + o.w), side(p.y, uy, o.y, o.y + o.h)));
  }
  return edgePoint(o, q.x, q.y); // the object was made smaller since: aim from its centre
}

/**
 * The bends of a connector that goes around things, as the AI's diagrams have them, or null.
 * `route` holds an offset (x, y) for each point, from a place on the straight line between
 * the two centres. The places are spread evenly over that line, so the first point stays with
 * the first object, the last with the last, and the rest follow in between.
 */
function bends(c, p1, p2) {
  const r = c.route;
  if (!Array.isArray(r) || r.length < 4 || r.length % 2 || !r.every(Number.isFinite)) return null;
  const n = r.length / 2;
  return Array.from({ length: n }, (_, i) => {
    const p = between(p1, p2, i / (n - 1));
    return { x: p.x + r[i * 2], y: p.y + r[i * 2 + 1] };
  });
}

/**
 * A connector in world coordinates: the `points` it passes, the first and last of them as `a`
 * and `b`, and where its `label` goes. Null if an endpoint object is gone.
 */
export function connectorPoints(c, get) {
  const a = c.from ? get(c.from) : null;
  const b = c.to ? get(c.to) : null;
  if (c.from && !a) return null;
  if (c.to && !b) return null;
  const p1 = a ? center(a) : { x: c.x || 0, y: c.y || 0 };
  const p2 = b ? center(b) : { x: (c.x || 0) + (c.w || 0), y: (c.y || 0) + (c.h || 0) };
  const points = a && b && bends(c, p1, p2);
  if (!points) {
    const ends = { a: a ? edgePoint(a, p2.x, p2.y) : p1, b: b ? edgePoint(b, p1.x, p1.y) : p2 };
    return { ...ends, points: [ends.a, ends.b], label: between(ends.a, ends.b, 0.5) };
  }
  const at = points[c.labelAt] && points[c.labelAt + 1] ? c.labelAt : Math.floor(points.length / 2) - 1;
  const label = between(points[at], points[at + 1], 0.5);
  while (points.length > 2 && inside(a, points[1])) points.shift();
  while (points.length > 2 && inside(b, points.at(-2))) points.pop();
  points[0] = leaves(a, points[0], points[1]);
  points[points.length - 1] = leaves(b, points.at(-1), points.at(-2));
  return { a: points[0], b: points.at(-1), points, label };
}

const CORNER = 24; // where a bend starts to turn, in px before and after the corner

/** The line through a connector's points with its corners rounded, as SVG path data. The canvas takes the same. */
export function connectorPath(points) {
  const at = (p) => `${+p.x.toFixed(1)},${+p.y.toFixed(1)}`;
  const mid = points.slice(1, -1).map((p, i) => {
    const before = points[i], after = points[i + 2];
    const cut = (q) => { const d = Math.hypot(q.x - p.x, q.y - p.y); return d ? Math.min(0.5, CORNER / d) : 0; };
    return `L${at(between(p, before, cut(before)))} Q${at(p)} ${at(between(p, after, cut(after)))}`;
  });
  return [`M${at(points[0])}`, ...mid, `L${at(points.at(-1))}`].join(' ');
}

/** How far a place is from a connector's line. */
export const distToConnector = (p, { points }) => Math.min(...points.slice(1).map((q, i) => distToSegment(p, points[i], q)));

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
      for (const q of p.points) {
        x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y);
        x2 = Math.max(x2, q.x); y2 = Math.max(y2, q.y);
      }
      continue;
    }
    x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y);
    x2 = Math.max(x2, o.x + o.w); y2 = Math.max(y2, o.y + o.h);
  }
  if (x1 === Infinity) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
