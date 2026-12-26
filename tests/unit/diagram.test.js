// Where the AI's diagrams put boxes, arrows and labels. The checks read the result the way
// the canvas draws it, with connectorPoints from the web client.
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { applyTrackedChange, listObjects } from '@mirro/shared';
import { diagramChange } from '../../apps/worker/src/diagram.js';
import { connectorPath, connectorPoints, distToConnector } from '../../apps/web/src/board/geometry.js';

/** Draw a graph on an empty board and read it back. */
function draw(graph, at) {
  const doc = new Y.Doc();
  const { suggested, ...change } = diagramChange(graph, at);
  applyTrackedChange(doc, change);
  const objects = listObjects(doc);
  const get = (id) => objects.find((o) => o.id === id);
  const boxes = objects.filter((o) => o.type !== 'connector' && o.type !== 'frame');
  const arrows = objects.filter((o) => o.type === 'connector').map((o) => ({ ...o, ...connectorPoints(o, get) }));
  return { suggested, get, boxes, arrows, frame: objects.find((o) => o.type === 'frame'), box: (text) => boxes.find((b) => b.text === text) };
}

const labelRect = ({ text, label }) => ({ x: label.x - text.length * 3.8 - 8, y: label.y - 12, w: text.length * 7.6 + 16, h: 24 });
const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
/** Does the arrow's line come closer than `gap` to the rectangle? Walks along it in small steps. */
const passes = ({ points }, r, gap = 0) => points.slice(1).some((q, i) => {
  const p = points[i], n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 4) || 1;
  return Array.from({ length: n + 1 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / n, y: p.y + ((q.y - p.y) * k) / n, w: 0, h: 0 })).some((s) => overlap(s, r, gap));
});

/** Everything that made diagrams hard to read. Returns what is wrong, in words. */
function problems({ boxes, arrows, frame }) {
  const wrong = [];
  const labels = arrows.filter((a) => a.text);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => overlap(a, b, 30) && wrong.push(`${a.text} and ${b.text} are too close`)));
  for (const a of arrows) for (const b of boxes) if (b.id !== a.from && b.id !== a.to && passes(a, b, 5)) wrong.push(`"${a.text}" runs through ${b.text}`);
  for (const l of labels) {
    for (const b of boxes) if (overlap(labelRect(l), b)) wrong.push(`the label "${l.text}" is on ${b.text}`);
    for (const a of arrows) if (a !== l && passes(a, labelRect(l), -4)) wrong.push(`"${a.text}" runs through the label "${l.text}"`);
  }
  labels.forEach((a, i) => labels.slice(i + 1).forEach((b) => overlap(labelRect(a), labelRect(b)) && wrong.push(`the labels "${a.text}" and "${b.text}" overlap`)));
  for (const o of [...boxes, ...labels.map(labelRect), ...arrows.flatMap((a) => a.points.map((p) => ({ ...p, w: 0, h: 0 })))]) {
    if (o.x < frame.x || o.y < frame.y + 60 || o.x + o.w > frame.x + frame.w || o.y + o.h > frame.y + frame.h) wrong.push(`${o.text || 'an arrow'} is outside the frame`);
  }
  return wrong;
}

// The diagram that came out unreadable on the live site on 24 December: two loops
const ecmascript = {
  title: 'Architecture of ECMAScript Execution',
  nodes: [
    ['src', 'JavaScript Source Code', 'client', 0, 0], ['parser', 'Parser and Lexer', 'service', 1, 0], ['ast', 'Abstract Syntax Tree', 'storage', 2, 0],
    ['interp', 'Interpreter and Bytecode', 'service', 3, 0], ['jit', 'JIT Compiler', 'service', 4, 0], ['heap', 'Memory Heap and GC', 'storage', 4, 1],
    ['stack', 'Call Stack', 'service', 3, 1], ['loop', 'Event Loop', 'queue', 2, 1], ['host', 'Host Web APIs', 'external', 2, 2], ['dom', 'DOM and Output', 'client', 3, 2],
  ].map(([id, label, kind, column, row]) => ({ id, label, kind, column, row })),
  edges: [
    ['src', 'parser', 'tokenize'], ['parser', 'ast', 'builds'], ['ast', 'interp', 'compiles to bytecode'], ['interp', 'jit', 'hot code'],
    ['interp', 'stack', 'executes frames'], ['jit', 'stack', 'optimized code'], ['stack', 'heap', 'allocates objects'], ['stack', 'host', 'calls async APIs'],
    ['host', 'loop', 'queues callbacks'], ['loop', 'stack', 'pushes when stack empty'], ['stack', 'dom', 'updates DOM'],
  ].map(([from, to, label]) => ({ from, to, label })),
};
const withoutCells = (g) => ({ ...g, nodes: g.nodes.map(({ column, row, ...n }) => n) });

describe('AI diagrams', () => {
  it('spreads a diagram with loops over the frame, with arrows around the boxes', () => {
    const d = draw(withoutCells(ecmascript), { x: 300, y: -200 });
    expect(problems(d)).toEqual([]);
    expect(d.suggested).toBe(false);
    // the main flow reads from left to right; boxes in and after a loop used to land in the first column
    const x = ['JavaScript Source Code', 'Parser and Lexer', 'Abstract Syntax Tree', 'Interpreter and Bytecode', 'Call Stack', 'Host Web APIs', 'Event Loop'].map((t) => d.box(t).x);
    expect(x).toEqual([...x].sort((a, b) => a - b));
    expect(new Set(x).size).toBe(x.length);
    expect([d.frame.x, d.frame.y]).toEqual([300, -200]);
  });

  it('follows the cells the model suggests', () => {
    const d = draw(ecmascript);
    expect(problems(d)).toEqual([]);
    expect(d.suggested).toBe(true);
    const { nodes } = ecmascript;
    for (const a of nodes) for (const b of nodes) {
      if (a.column < b.column) expect(d.box(a.label).x).toBeLessThan(d.box(b.label).x);
      if (a.column === b.column && a.row < b.row) expect(d.box(a.label).y).toBeLessThan(d.box(b.label).y);
    }
    expect(d.frame.w).toBeLessThan(draw(withoutCells(ecmascript)).frame.w);
  });

  it('stays readable for any graph, and wherever the model puts the boxes', () => {
    // a fixed sequence of "random" numbers, so that a failure can be repeated
    let seed = 7;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let run = 0; run < 150; run++) {
      const n = 2 + random(11);
      const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `Box ${i}`, kind: ['service', 'database'][random(2)], ...(run % 3 && { column: random(5), row: random(5) }) }));
      const edges = Array.from({ length: n + random(6) }, (_, i) => ({ from: `n${random(n)}`, to: `n${random(n)}`, label: random(4) ? `label ${i}`.padEnd(8 + random(12), '.') : '' }));
      const d = draw({ title: 'T', nodes, edges });
      expect(problems(d), `run ${run}: ${JSON.stringify({ nodes, edges })}`).toEqual([]);
      expect(d.boxes).toHaveLength(n);
      expect(d.arrows).toHaveLength(edges.filter((e) => e.from !== e.to).length);
    }
  });

  it('draws both arrows between two boxes that call each other', () => {
    const nodes = [{ id: 'a', label: 'App', column: 0, row: 0 }, { id: 'b', label: 'API', column: 0, row: 1 }];
    const d = draw({ title: 'T', nodes, edges: [{ from: 'a', to: 'b', label: 'asks' }, { from: 'b', to: 'a', label: 'answers' }] });
    expect(problems(d)).toEqual([]);
    expect(d.arrows[0].points).not.toEqual([...d.arrows[1].points].reverse());
  });

  it('copes with an empty answer, unknown boxes and a box connected to itself', () => {
    expect(draw({ title: '', nodes: [], edges: [] }).frame).toMatchObject({ w: 320, h: 240, text: 'Diagram' });
    const d = draw({ title: 'T', nodes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'A again' }], edges: [{ from: 'a', to: 'a', label: 'self' }, { from: 'a', to: 'gone', label: '' }] });
    expect([d.boxes.length, d.arrows.length]).toEqual([1, 0]);
  });
});

describe('connectors with a route', () => {
  const box = (x, y, more) => ({ type: 'rect', x, y, w: 200, h: 100, ...more });
  const line = (a, b, more) => ({ type: 'connector', from: 'a', to: 'b', route: [0, 20, 0, 60, 0, 60, 0, 20], labelAt: 1, ...more });
  const points = (a, b, more) => connectorPoints(line(a, b, more), (id) => ({ a, b })[id]);

  it('leave and reach the outline of their objects, also after one of them is dragged', () => {
    const a = box(0, 0);
    expect(points(a, box(600, 0)).a).toEqual({ x: 200, y: 70 + 40 / 2 });
    for (const b of [box(600, 0), box(900, 500), box(-700, 40), box(20, 400, { type: 'ellipse' })]) {
      const p = points(a, b);
      const onEdge = ({ x, y }) => Math.min(Math.abs(x - a.x), Math.abs(x - a.x - a.w), Math.abs(y - a.y), Math.abs(y - a.y - a.h)) < 0.01;
      expect(onEdge(p.a)).toBe(true);
      if (b.type === 'ellipse') expect(((p.b.x - 120) / 100) ** 2 + ((p.b.y - 450) / 50) ** 2).toBeCloseTo(1);
      expect(distToConnector(p.label, p)).toBeCloseTo(0);
    }
  });

  it('are straight when the route is missing or broken', () => {
    const straight = { a: { x: 200, y: 50 }, b: { x: 600, y: 50 }, label: { x: 400, y: 50 }, points: [{ x: 200, y: 50 }, { x: 600, y: 50 }] };
    for (const route of [undefined, 'x', [], [1, 2, 3], [0, 0, 'NaN', 0, 0, 0]]) expect(points(box(0, 0), box(600, 0), { route })).toEqual(straight);
  });

  it('never break the board, whatever the fields say and wherever the objects are', () => {
    const numbers = (p) => [...p.points, p.label].every((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
    for (const labelAt of [-1, 0.5, 3, 99, null, 'x']) expect(numbers(points(box(0, 0), box(600, 0), { labelAt }))).toBe(true);
    for (const route of [[0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]) expect(numbers(points(box(0, 0), box(0, 0), { route }))).toBe(true);
    expect(numbers(points(box(0, 0, { type: 'ellipse', w: 0, h: 0 }), box(600, 0)))).toBe(true);
  });

  it('are drawn with rounded corners', () => {
    expect(connectorPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }])).toBe('M0,0 L76,0 Q100,0 100,10 L100,20');
    expect(connectorPath([{ x: 0, y: 0 }, { x: 5, y: 5 }])).toBe('M0,0 L5,5');
  });
});
