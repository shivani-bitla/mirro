import { describe, it, expect } from 'vitest';
import { pinPoint, placeAt } from '../../apps/web/src/board/pins.js';

const board = {
  note: { id: 'note', type: 'sticky', x: 100, y: 100, w: 200, h: 200 },
  far: { id: 'far', type: 'rect', x: 900, y: 100, w: 200, h: 200 },
  line: { id: 'line', type: 'connector', from: 'note', to: 'far' },
};
const get = (id) => board[id];

describe('where a comment sits on the board', () => {
  it('stays on the same part of an object that moves and is resized', () => {
    const place = placeAt({ x: 150, y: 250 }, board.note, get);
    expect(place).toEqual({ object_id: 'note', x: 0.25, y: 0.75 });
    expect(pinPoint(place, get)).toEqual({ x: 150, y: 250 });
    expect(pinPoint(place, () => ({ ...board.note, x: 0, y: 0, w: 400, h: 100 }))).toEqual({ x: 100, y: 75 });
  });

  it('sits on a line, at the nearest point to the click', () => {
    const place = placeAt({ x: 450, y: 204 }, board.line, get); // the line runs from x 300 to 900, at y 200
    expect(place).toEqual({ object_id: 'line', x: 0.25, y: 0 });
    expect(pinPoint(place, get)).toEqual({ x: 450, y: 200 });
  });

  it('can sit on an empty part of the board', () => {
    const place = placeAt({ x: 10.4, y: -20.2 }, null, get);
    expect(place).toEqual({ object_id: null, x: 10, y: -20 });
    expect(pinPoint(place, get)).toEqual({ x: 10, y: -20 });
  });

  it('goes to the corner of an object, or the middle of a line, when nobody pointed at a spot', () => {
    expect(pinPoint({ object_id: 'note', x: null, y: null }, get)).toEqual({ x: 300, y: 100 });
    expect(pinPoint({ object_id: 'line' }, get)).toEqual({ x: 600, y: 200 });
  });

  it('has no pin when it is about the whole board, or its object is gone', () => {
    expect(pinPoint({ object_id: null, x: null, y: null }, get)).toBe(null);
    expect(pinPoint({ object_id: 'deleted', x: 0.5, y: 0.5 }, get)).toBe(null);
    expect(pinPoint({ object_id: 'line' }, (id) => id === 'line' && board.line)).toBe(null); // an end is gone
  });
});
