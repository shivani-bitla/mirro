// What a device is missing, given the version it last confirmed.
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { createObject, updateObject, deleteObjects } from '@mirro/shared';
import { pendingFor } from '../../apps/sync/src/devices.js';

const confirmed = (doc) => Y.encodeSnapshot(Y.snapshot(doc));
const pending = (doc, version) => pendingFor(doc, Y.snapshot(doc), version);

describe('pending updates for a device', () => {
  it('a device that never confirmed anything needs the whole board', () => {
    const doc = new Y.Doc();
    createObject(doc, { type: 'sticky', text: 'hello' });
    expect(pending(doc, null)).toEqual({ needs_push: true, bytes_to_push: Y.encodeStateAsUpdate(doc).length });
  });

  it('an up-to-date device needs nothing, and an empty board needs nothing', () => {
    const doc = new Y.Doc();
    expect(pending(doc, null).needs_push).toBe(false);
    createObject(doc, { type: 'sticky', text: 'hello' });
    expect(pending(doc, confirmed(doc))).toEqual({ needs_push: false, bytes_to_push: 0 });
  });

  it('only the changes since the confirmed version are pending, not the whole board', () => {
    const doc = new Y.Doc();
    const ids = Array.from({ length: 200 }, (_, i) => createObject(doc, { type: 'sticky', text: `note ${i}` }));
    const version = confirmed(doc);
    updateObject(doc, ids[0], { x: 500 });
    const p = pending(doc, version);
    expect(p.needs_push).toBe(true);
    expect(p.bytes_to_push).toBeLessThan(Y.encodeStateAsUpdate(doc).length / 50);
  });

  it('a deletion counts as pending even though it does not move the state vector', () => {
    const doc = new Y.Doc();
    const id = createObject(doc, { type: 'sticky', text: 'bye' });
    const version = confirmed(doc);
    const vector = Y.encodeStateVector(doc);
    deleteObjects(doc, [id]);
    expect(Y.encodeStateVector(doc)).toEqual(vector);
    expect(pending(doc, version).needs_push).toBe(true);
  });
});
