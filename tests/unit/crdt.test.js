import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  createObject, updateObject, deleteObjects, listObjects, getObject, applyTrackedChange, revertAction,
  diffToTarget, clusterChange, sanitizeFields,
} from '@mirro/shared';
import { diagramChange } from '../../apps/worker/src/diagram.js';

/** Two replicas exchanging updates, like two browsers through the sync server. */
function pair() {
  const a = new Y.Doc(), b = new Y.Doc();
  const sync = () => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
  };
  return { a, b, sync };
}

describe('CRDT conflict resolution', () => {
  it('concurrent edits to different fields of one object both survive', () => {
    const { a, b, sync } = pair();
    const id = createObject(a, { type: 'sticky', x: 0, y: 0, text: 'hi' });
    sync();
    updateObject(a, id, { x: 100 });          // A moves it
    updateObject(b, id, { fill: '#ff0000' }); // B recolours it, offline
    sync();
    expect(getObject(a, id)).toEqual(getObject(b, id));
    expect(getObject(a, id)).toMatchObject({ x: 100, fill: '#ff0000' });
  });

  it('objects made in the same moment stack in the order they were made', () => {
    const doc = new Y.Doc();
    doc.transact(() => { for (let i = 0; i < 200; i++) createObject(doc, { type: 'sticky', text: String(i) }); });
    const stacked = listObjects(doc).sort((p, q) => p.z - q.z).map((o) => Number(o.text));
    expect(stacked).toEqual([...Array(200).keys()]);
  });

  it('concurrent writes to the same field converge to one value on every replica', () => {
    const { a, b, sync } = pair();
    const id = createObject(a, { type: 'rect', x: 0 });
    sync();
    updateObject(a, id, { x: 10 });
    updateObject(b, id, { x: 20 });
    sync();
    expect(getObject(a, id).x).toBe(getObject(b, id).x);
    expect([10, 20]).toContain(getObject(a, id).x);
  });

  it('concurrent typing in the same note merges character-wise', () => {
    const { a, b, sync } = pair();
    const id = createObject(a, { type: 'sticky', text: 'hello world' });
    sync();
    updateObject(a, id, { text: 'hello brave world' });
    updateObject(b, id, { text: 'hello world!' });
    sync();
    expect(getObject(a, id).text).toBe('hello brave world!');
    expect(getObject(b, id).text).toBe('hello brave world!');
  });

  it('offline replicas creating objects never lose any', () => {
    const { a, b, sync } = pair();
    for (let i = 0; i < 50; i++) createObject(a, { type: 'sticky', text: `a${i}` });
    for (let i = 0; i < 50; i++) createObject(b, { type: 'sticky', text: `b${i}` });
    sync();
    expect(listObjects(a)).toHaveLength(100);
    expect(listObjects(b)).toHaveLength(100);
  });

  it('delete wins over a concurrent update, and attached connectors go too', () => {
    const { a, b, sync } = pair();
    const s1 = createObject(a, { type: 'rect' });
    const s2 = createObject(a, { type: 'rect' });
    createObject(a, { type: 'connector', from: s1, to: s2 });
    sync();
    deleteObjects(a, [s1]);
    updateObject(b, s1, { text: 'edit' });
    sync();
    expect(listObjects(a).map((o) => o.id)).toEqual([s2]);
    expect(listObjects(b).map((o) => o.id)).toEqual([s2]);
  });

  it('sanitises untrusted fields', () => {
    expect(sanitizeFields({ id: 'x', type: 'evil', x: '12', 'bad key': 1, nested: { a: 1 } }, { creating: true }))
      .toMatchObject({ type: 'sticky', x: 12 });
    expect(sanitizeFields({ x: 'NaN' })).toEqual({});
  });
});

describe('tracked server actions (AI edits, restores)', () => {
  it('apply then revert restores the board exactly', () => {
    const doc = new Y.Doc();
    const n1 = createObject(doc, { type: 'sticky', x: 0, y: 0, text: 'CI is slow' });
    const n2 = createObject(doc, { type: 'sticky', x: 50, y: 50, text: 'CI flaky' });
    const before = JSON.stringify(listObjects(doc));
    const notes = listObjects(doc);
    const { actionId, createdIds } = applyTrackedChange(doc, clusterChange([{ label: 'CI', noteIds: [n1, n2] }], notes), { kind: 'ai-cluster' });
    expect(createdIds).toHaveLength(1);
    expect(listObjects(doc)).toHaveLength(3);
    const r = revertAction(doc, actionId);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(listObjects(doc))).toBe(before);
    expect(revertAction(doc, actionId).error).toBe('already_reverted');
  });

  it('revert keeps edits people made after the AI action', () => {
    const doc = new Y.Doc();
    const n1 = createObject(doc, { type: 'sticky', x: 0, y: 0 });
    const { actionId } = applyTrackedChange(doc, { update: [{ id: n1, patch: { x: 500, y: 500 } }] });
    updateObject(doc, n1, { y: 900 }); // a human moves it vertically afterwards
    const r = revertAction(doc, actionId);
    expect(r.fieldsRestored).toBe(1);
    expect(r.fieldsKept).toBe(1);
    expect(getObject(doc, n1)).toMatchObject({ x: 0, y: 900 });
  });

  it('an AI action applied on one replica can be undone from another', () => {
    const { a, b, sync } = pair();
    const { actionId } = applyTrackedChange(a, diagramChange({ title: 'T', nodes: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }], edges: [{ from: 'x', to: 'y' }] }));
    sync();
    expect(listObjects(b)).toHaveLength(4); // frame + 2 nodes + connector
    const conn = listObjects(b).find((o) => o.type === 'connector');
    expect(listObjects(b).map((o) => o.id)).toContain(conn.from);
    revertAction(b, actionId);
    sync();
    expect(listObjects(a)).toHaveLength(0);
  });

  it('restoring a version is a forward diff that can itself be undone', () => {
    const doc = new Y.Doc();
    const keep = createObject(doc, { type: 'sticky', text: 'v1' });
    const gone = createObject(doc, { type: 'rect', text: 'deleted later' });
    const snapshot = Y.encodeStateAsUpdate(doc);
    updateObject(doc, keep, { text: 'v2' });
    deleteObjects(doc, [gone]);
    createObject(doc, { type: 'ellipse', text: 'new' });
    const after = JSON.stringify(listObjects(doc));
    const target = new Y.Doc();
    Y.applyUpdate(target, snapshot);
    const change = diffToTarget(doc, target);
    const { actionId } = applyTrackedChange(doc, change, { kind: 'restore' });
    expect(listObjects(doc).map((o) => o.text).sort()).toEqual(['deleted later', 'v1']);
    revertAction(doc, actionId);
    expect(JSON.stringify(listObjects(doc).sort((x, y) => x.id.localeCompare(y.id))))
      .toBe(JSON.stringify(JSON.parse(after).sort((x, y) => x.id.localeCompare(y.id))));
  });
});
