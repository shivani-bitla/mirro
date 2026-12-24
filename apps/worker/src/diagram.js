// Turns a diagram from the model into shapes and arrows on the board. The model names the
// components, says what connects to what, and may suggest a grid cell for each component.
// Exact positions are worked out here, because coordinates from a model overlap too easily.
//
// dagre gives every arrow that passes a rank of boxes, and every label, a free lane of its
// own. The arrows follow those lanes, so they never run through a box, also when the diagram
// has loops.
import { graphlib, layout } from '@dagrejs/dagre';
import { LINE_STROKE, SHAPE_STROKE, ZONE } from '@mirro/shared';

const BOX = { w: 200, h: 90 };
const STUB = 20; // an arrow leaves and enters a box straight for this long before it may turn
const PORT_GAP = 22; // between arrows on the same side of a box
const LABEL_STEP = 28; // from one label to the one below it
const PAD = 60, TITLE = 90;
const SCREEN = { w: 1500, h: 800 }; // roughly what a laptop shows of the board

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

// the canvas draws labels at 14px, on a white patch with 8px of padding; no canvas here to measure with
const labelBox = (text) => (text ? { width: Math.ceil(text.length * 7.6) + 16, height: 24 } : { width: 0, height: 0 });

/**
 * nodes: [{ id, label, kind, column?, row? }], edges: [{ from, to, label }]
 * `suggested` in the result says whether the model's cells were followed.
 */
export function diagramChange({ title, nodes, edges }, at = { x: 0, y: 0 }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = edges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
  const { w, h, boxes, routes, suggested } = bestPlan([...byId.values()], links);

  const change = { suggested: Boolean(suggested), create: [{ ref: 'frame', type: 'frame', x: at.x, y: at.y, w: w + PAD * 2, h: h + TITLE + PAD, text: title || 'Diagram', fill: ZONE.white, z: -1e12 }] };
  for (const n of byId.values()) {
    const { x, y } = boxes.get(n.id);
    change.create.push({
      ref: `n:${n.id}`, ...(KIND_STYLE[n.kind] || KIND_STYLE.service), stroke: SHAPE_STROKE,
      x: at.x + PAD + x, y: at.y + TITLE + y, ...BOX, text: n.label, kind: n.kind || 'service',
    });
  }
  links.forEach((e, i) => {
    change.create.push({ type: 'connector', from: `n:${e.from}`, to: `n:${e.to}`, text: e.label || '', stroke: LINE_STROKE, ...routes[i] });
  });
  return change;
}

/**
 * Lay the diagram out in up to four ways and keep the clearest: left to right and top to
 * bottom, following the model's suggested cells and ignoring them. Crossing arrows count
 * against a plan, and so does being too big to read on one screen.
 */
function bestPlan(nodes, links) {
  const ids = nodes.map((n) => n.id);
  const plans = [{ ...arrange(ids, links, 'LR'), cost: 0 }, { ...arrange(ids, links, 'TB'), cost: 0.4 }]; // left to right reads best
  if (nodes.every((n) => Number.isFinite(n.column) && Number.isFinite(n.row))) {
    const grid = (rank, order) => new Map(nodes.map((n) => [n.id, { rank: n[rank], order: n[order] }]));
    // the model knows what belongs together, so its plan may be a little less tidy
    for (const plan of [arrange(ids, links, 'LR', grid('column', 'row')), arrange(ids, links, 'TB', grid('row', 'column'))]) {
      if (plan) plans.push({ ...plan, cost: -1.5, suggested: true });
    }
  }
  const cost = (p) => p.cost + p.crossings + 4 * (1 - p.zoom);
  return plans.reduce((best, p) => (cost(p) < cost(best) ? p : best));
}

/**
 * Lay the graph out in one direction. Returns its size, the boxes' corners, the arrows'
 * routes and how often they cross. `cells` fixes each box's rank (its column when the
 * diagram runs left to right) and its order in that rank; the result is null if the arrows
 * between the boxes of one rank don't fit there.
 */
function arrange(ids, links, rankdir, cells) {
  if (!ids.length) return { w: BOX.w, h: BOX.h, zoom: 1, crossings: 0, boxes: new Map(), routes: [] };
  // From here on, m is a position along the flow and c is one across it, whichever way the diagram runs
  const LR = rankdir === 'LR';
  const mc = (p) => (LR ? { m: p.x, c: p.y } : { m: p.y, c: p.x });
  const half = LR ? { m: BOX.w / 2, c: BOX.h / 2 } : { m: BOX.h / 2, c: BOX.w / 2 };

  let arrows = links.map((e) => ({ ...e, size: labelBox(e.label), backwards: false }));
  let ranks = null;
  if (cells) {
    const rank = (id) => cells.get(id).rank;
    ranks = [...new Set(ids.map(rank))].sort((a, b) => a - b).map((r) => ids.filter((id) => rank(id) === r).sort((a, b) => cells.get(a).order - cells.get(b).order));
    for (const a of arrows) a.backwards = rank(a.from) > rank(a.to);
    if (!placeWithinRanks(arrows.filter((a) => rank(a.from) === rank(a.to)), ranks, LR, half)) return null;
  }

  const g = runDagre(ids, arrows, rankdir, ranks);
  const node = new Map(ids.map((id) => [id, mc(g.node(id))]));

  // how far each rank reaches along the flow: an arrow keeps to its lane until it is past that
  const reach = new Map();
  const widen = (m, by) => reach.set(m, Math.max(reach.get(m) || 0, by));
  for (const p of node.values()) widen(p.m, half.m);
  arrows = arrows.map((a, i) => {
    const ends = { from: node.get(a.from), to: node.get(a.to), sideways: a.sideways };
    if (a.sideways !== undefined) return ends;
    const { points, width, height, ...at } = a.backwards ? g.edge(a.to, a.from, String(i)) : g.edge(a.from, a.to, String(i));
    if (width) widen(mc(at).m, (LR ? width : height) / 2);
    const lanes = points.slice(1, -1).map(mc); // the first and last point are on the boxes
    return { ...ends, lanes: a.backwards ? lanes.reverse() : lanes, label: width ? mc(at).m : null };
  });
  spreadPorts(arrows.filter((a) => a.lanes), half.c);
  const paths = arrows.map((a) => (a.lanes ? pathAlongLanes(a, half, reach) : pathWithinRank(a, LR)));

  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  const cover = ({ x, y, width = 0, height = 0 }) => {
    x1 = Math.min(x1, x - width / 2); y1 = Math.min(y1, y - height / 2);
    x2 = Math.max(x2, x + width / 2); y2 = Math.max(y2, y + height / 2);
  };
  for (const id of ids) cover(g.node(id));
  for (const e of g.edges()) { const { points, ...label } = g.edge(e); points.forEach(cover); if (label.width) cover(label); }
  const w = x2 - x1, h = y2 - y1;
  return {
    w, h,
    routes: arrows.map((a, i) => (a.sideways === 0 ? {} : toRoute(paths[i], a, LR))),
    crossings: countCrossings(paths),
    zoom: Math.min(1, SCREEN.w / (w + PAD * 2), SCREEN.h / (h + TITLE + PAD)),
    boxes: new Map(ids.map((id) => [id, { x: g.node(id).x - BOX.w / 2 - x1, y: g.node(id).y - BOX.h / 2 - y1 }])),
  };
}

/**
 * Arrows between two boxes of one rank go straight from one to the other, without dagre.
 * Sets `sideways`, how far each stays from the middle to leave room for others between the
 * same two boxes. Returns false if one would have to pass a third box, or there is no room.
 */
function placeWithinRanks(arrows, ranks, LR, half) {
  const place = new Map(ranks.flatMap((r) => r.map((id, i) => [id, i])));
  return arrows.every((a) => {
    const group = arrows.filter((b) => (b.from === a.from && b.to === a.to) || (b.from === a.to && b.to === a.from));
    a.sideways = (group.indexOf(a) - (group.length - 1) / 2) * (LR ? 100 : 30);
    // the room it takes between the two; when the arrows run down, their labels go below each other
    a.room = STUB * 2 + (LR ? group.length * LABEL_STEP : a.size.width);
    return Math.abs(place.get(a.from) - place.get(a.to)) === 1 && group.length <= (LR ? 2 : 3)
      && (!LR || Math.abs(a.sideways) + a.size.width / 2 <= half.m + STUB * 2);
  });
}

/** Let dagre place the boxes and the arrows between ranks. `ranks` lists the boxes per rank if they are given. */
function runDagre(ids, arrows, rankdir, ranks) {
  const within = arrows.filter((a) => a.sideways !== undefined);
  const g = new graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir, ranksep: 120, nodesep: Math.max(50, ...within.map((a) => a.room)), edgesep: 24 });
  for (const id of ids) g.setNode(id, { width: BOX.w, height: BOX.h });
  arrows.forEach((a, i) => {
    if (a.sideways !== undefined) return;
    const [v, w] = a.backwards ? [a.to, a.from] : [a.from, a.to];
    g.setEdge(v, w, { ...a.size, labelpos: 'c' }, String(i));
  });
  if (!ranks) {
    layout(g);
    return g;
  }

  const rankOf = new Map(ranks.flatMap((r, i) => r.map((id) => [id, i * 2]))); // the odd ranks are for labels
  g.graph().ranker = (graph) => graph.nodes().forEach((id) => { graph.node(id).rank = rankOf.get(id) ?? 0; });
  const constraints = ranks.flatMap((r) => r.slice(1).map((id, i) => ({ left: r[i], right: id })));
  const connected = (v, w) => within.some((a) => (a.from === v && a.to === w) || (a.from === w && a.to === v));
  layout(g, {
    customOrder: (graph, order) => {
      order(graph, { constraints });
      for (const r of ranks) keepOrder(graph, r, connected);
    },
  });
  return g;
}

/**
 * dagre sees the order it is given as a wish. Put the boxes of a rank in exactly that order,
 * and move arrows that pass between two connected boxes to the far side of them.
 */
function keepOrder(graph, boxes, connected) {
  const { rank } = graph.node(boxes[0]);
  const line = graph.nodes().filter((v) => graph.node(v).rank === rank).sort((a, b) => graph.node(a).order - graph.node(b).order);
  const next = [];
  const passing = [];
  let placed = 0;
  for (const v of line) {
    if (!boxes.includes(v)) { passing.push(v); continue; }
    const box = boxes[placed++];
    if (placed === 1 || !connected(boxes[placed - 2], box)) next.push(...passing.splice(0));
    next.push(box);
  }
  [...next, ...passing].forEach((v, i) => { graph.node(v).order = i; });
}

/** The points an arrow passes from box to box, keeping to its lane in every rank. `label` marks the stretch for its label. */
function pathAlongLanes({ from, to, out, in: into, lanes, label }, half, reach) {
  const dir = Math.sign(to.m - from.m);
  const path = [{ m: from.m, c: from.c + out }, { m: from.m + dir * (half.m + STUB), c: from.c + out }];
  for (const { m, c } of lanes) {
    const r = reach.get(m) || 0;
    path.push({ m: m - dir * r, c, label: m === label }, { m: m + dir * r, c, label: m === label });
  }
  return [...path, { m: to.m - dir * (half.m + STUB), c: to.c + into }, { m: to.m, c: to.c + into }];
}

/** Straight to the next box in the same rank. */
function pathWithinRank({ from, to, sideways }, LR) {
  const m = from.m + sideways, dir = Math.sign(to.c - from.c);
  const c = (from.c + to.c) / 2 + (LR ? (Math.sign(sideways) * LABEL_STEP) / 2 : 0);
  return [{ m, c: from.c }, { m, c: c - dir, label: true }, { m, c: c + dir, label: true }, { m, c: to.c }];
}

function countCrossings(paths) {
  const side = (a, b, p) => Math.sign((b.m - a.m) * (p.c - a.c) - (b.c - a.c) * (p.m - a.m));
  const cross = (a, b, p, q) => side(a, b, p) * side(a, b, q) < 0 && side(p, q, a) * side(p, q, b) < 0;
  let n = 0;
  paths.forEach((one, i) => paths.slice(i + 1).forEach((two) => {
    for (let j = 1; j < one.length; j++) for (let k = 1; k < two.length; k++) if (cross(one[j - 1], one[j], two[k - 1], two[k])) n++;
  }));
  return n;
}

/** Where on a box's side each arrow starts (`out`) and ends (`in`), as an offset from the middle: level with its lane if it can be. */
function spreadPorts(arrows, half) {
  const sides = new Map();
  for (const a of arrows) {
    const forward = a.to.m > a.from.m;
    for (const [end, box, lane] of [['out', a.from, a.lanes[0]], ['in', a.to, a.lanes.at(-1)]]) {
      const side = `${box.m},${box.c},${forward === (end === 'out')}`;
      if (!sides.has(side)) sides.set(side, []);
      sides.get(side).push({ a, end, want: lane.c - box.c });
    }
  }
  const limit = half - 14;
  for (const ports of sides.values()) {
    ports.sort((p, q) => p.want - q.want);
    const gap = Math.min(PORT_GAP, (2 * limit) / (ports.length - 1 || 1));
    let at = -Infinity;
    // as close to its lane as the limit, the port before it and the ports still to come allow
    ports.forEach((p, i) => { at = Math.max(at + gap, -limit + i * gap, Math.min(p.want, limit - (ports.length - 1 - i) * gap)); p.a[p.end] = at; });
  }
}

/**
 * The connector's `route`: the points it passes, each as an offset (x, y) from a place on the
 * straight line between the two boxes' centres. Those places are spread evenly over that
 * line, so the first point moves with the first box, the last with the last, and the rest
 * follow in between when someone drags a box. See `connectorPoints` in the web client.
 * `labelAt` is the stretch of the route that the label sits on.
 */
function toRoute(points, { from, to }, LR) {
  const onLabel = points.filter((p) => p.label);
  const centred = !onLabel.length || Math.abs(onLabel[0].m + onLabel.at(-1).m - from.m - to.m) < 2;
  if (centred && [...points, to].every((p) => Math.abs(p.c - from.c) < 1)) return {}; // a plain straight line, labelled in the middle
  const kept = points.filter((p, i) => p.label || i === 0 || i === points.length - 1 || p.c !== points[i - 1].c || p.c !== points[i + 1].c);
  const route = kept.flatMap((p, i) => {
    const t = i / (kept.length - 1);
    const m = Math.round(p.m - from.m - (to.m - from.m) * t), c = Math.round(p.c - from.c - (to.c - from.c) * t);
    return LR ? [m, c] : [c, m];
  });
  const labelAt = kept.findIndex((p) => p.label);
  return labelAt < 0 ? { route } : { route, labelAt };
}
