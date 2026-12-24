import { describe, it, expect } from 'vitest';
import { clusterChange, placeGroups } from '@mirro/shared';

const note = (id, x, y = 0) => ({ id, type: 'sticky', x, y, w: 200, h: 200 });
const notes = [note('a', 0), note('b', 220), note('c', 440), note('d', 660)];
const themes = [{ label: 'One', noteIds: ['a', 'b'] }, { label: 'Two', noteIds: ['c', 'd'] }];
const group = (...others) => placeGroups(clusterChange(themes, notes), [...notes, ...others]);
const corner = (change) => [change.create[0].x, change.create[0].y];
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe('placing grouped notes', () => {
  it('stays where the notes were when nothing else is there', () => {
    expect(group()).toEqual(clusterChange(themes, notes));
    expect(group({ id: 'line', type: 'connector', from: 'a', to: 'b' })).toEqual(clusterChange(themes, notes));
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
});
