import { beforeEach, describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { applyTrackedChange, clusterChange, createObject, listObjects, placeGroups, revertAction } from '@mirro/shared';

const note = (id, x, y = 0) => ({ id, type: 'sticky', x, y, w: 200, h: 200 });
const notes = [note('a', 0), note('b', 220), note('c', 440), note('d', 660)];
const themes = [{ label: 'One', noteIds: ['a', 'b'] }, { label: 'Two', noteIds: ['c', 'd'] }];
const group = (...others) => placeGroups(clusterChange(themes, notes), [...notes, ...others]);
const corner = (change) => [change.create[0].x, change.create[0].y];
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe('placing grouped notes', () => {
  it('stays where the notes were when nothing else is there', () => {
    expect(group()).toEqual({ ...clusterChange(themes, notes), delete: [] });
    expect(group({ id: 'line', type: 'connector', from: 'a', to: 'b' })).toEqual(group());
  });

  it('moves clear of an object that the wider groups would cover, taking the notes along', () => {
    const text = { id: 't', type: 'text', x: 900, y: 40, w: 200, h: 60 };
    expect(clusterChange(themes, notes).create.some((f) => overlap(f, text))).toBe(true);
    const change = group(text);
    expect(change.create.some((f) => overlap(f, text))).toBe(false);
    expect(corner(change)).toEqual([0, 148]); // just below it, closer than to its right
    for (const { id, patch } of change.update) {
      const frame = change.create[themes.findIndex((t) => t.noteIds.includes(id))];
      expect(patch.x).toBeGreaterThan(frame.x);
      expect(patch.y).toBeGreaterThan(frame.y);
      expect(patch.x + 200).toBeLessThan(frame.x + frame.w);
      expect(patch.y + 200).toBeLessThan(frame.y + frame.h);
    }
  });

  it('skips a gap that is too small', () => {
    const wall = (id, y) => ({ id, type: 'rect', x: -500, y, w: 5000, h: 100 });
    expect(corner(group(wall('w1', 100), wall('w2', 400)))).toEqual([0, 548]);
  });

  it('stays inside a frame with room for the groups, and leaves one that is too small', () => {
    const frame = (w, h) => ({ id: 'f', type: 'frame', x: -50, y: -80, w, h });
    expect(corner(group(frame(4000, 2000)))).toEqual([0, 0]);
    expect(corner(group(frame(960, 330)))).toEqual([0, 298]);
  });

  it('keeps clear of notes that were not selected', () => {
    const left = note('e', 880);
    expect(group(left).create.some((f) => overlap(f, left))).toBe(false);
  });

  describe('grouping the same notes again', () => {
    let doc, regroup;
    const frames = () => listObjects(doc).filter((o) => o.type === 'frame');
    beforeEach(() => {
      doc = new Y.Doc();
      const ids = notes.map((n) => createObject(doc, n));
      regroup = (...labels) => {
        const now = listObjects(doc).filter((o) => ids.includes(o.id));
        const half = [ids.slice(0, 2), ids.slice(2)];
        return applyTrackedChange(doc, placeGroups(clusterChange(labels.map((label, i) => ({ label, noteIds: half[i] })), now), listObjects(doc)));
      };
      regroup('One', 'Two');
    });

    it('replaces the old groups in place, and undo brings them back', () => {
      const before = frames();
      const { actionId } = regroup('Three', 'Four');
      expect(frames().map((f) => f.text).sort()).toEqual(['Four', 'Three']);
      const place = (fs) => fs.map((f) => [f.x, f.y]).sort((a, b) => a[0] - b[0]);
      expect(place(frames())).toEqual(place(before));
      revertAction(doc, actionId);
      expect(frames().map((f) => f.id).sort()).toEqual(before.map((f) => f.id).sort());
    });

    it('keeps an old group that still holds something', () => {
      const one = frames().find((f) => f.text === 'One');
      createObject(doc, { type: 'text', x: one.x + 40, y: one.y + 60, w: 80, h: 30, text: 'Mine' });
      regroup('Three', 'Four');
      expect(frames().map((f) => f.text).sort()).toEqual(['Four', 'One', 'Three']);
    });

    it("never deletes a person's own frame", () => {
      createObject(doc, { type: 'frame', x: -500, y: -500, w: 5000, h: 3000, text: 'Retro' });
      regroup('Three', 'Four');
      expect(frames().map((f) => f.text).sort()).toEqual(['Four', 'Retro', 'Three']);
    });
  });
});
