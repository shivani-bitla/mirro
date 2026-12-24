import { describe, it, expect } from 'vitest';
import { createLine } from '../../apps/api/src/signUpQueue.js';

describe('sign-up line', () => {
  const setup = () => {
    let t = 1_000_000;
    const enter = createLine({ now: () => t });
    return { enter, pass: (ms) => { t += ms; }, burst: (n = 30, a = 'room') => Array.from({ length: n }, () => enter(a)) };
  };

  it('lets 30 people straight in, then hands out places in line', () => {
    const { enter, burst } = setup();
    expect(burst()).toEqual(Array(30).fill(null));
    expect([enter('room').place, enter('room').place]).toEqual([1, 2]);
    expect(enter('elsewhere')).toBe(null); // one busy network doesn't hold up another
  });

  it('lets the line in one after another, in order', () => {
    const { enter, pass, burst } = setup();
    burst();
    let line = Array.from({ length: 6 }, (_, id) => ({ id, ...enter('room') }));
    const order = [];
    for (let step = 0; step < 6; step++) {
      pass(500);
      const still = [];
      for (const p of line) { const q = enter('room', p.ticket); if (q) still.push({ id: p.id, ...q }); else order.push(p.id); }
      expect(still).toHaveLength(line.length - 1);
      expect(still.map((p) => p.place)).toEqual(still.map((_, i) => i + 1));
      line = still;
    }
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('does not let newcomers or made-up tickets past the people waiting', () => {
    const { enter, pass, burst } = setup();
    burst();
    const first = enter('room');
    pass(9_999);
    enter('room', first.ticket); // let in
    burst();
    const waiting = enter('room');
    expect(waiting.place).toBeGreaterThan(0);
    expect(enter('room').place).toBe(waiting.place + 1);
    expect(enter('room', 'made-up').place).toBe(waiting.place + 2);
  });

  it('gives up the place of someone who left, and refuses once the line is full', () => {
    const { enter, pass, burst } = setup();
    burst();
    const people = Array.from({ length: 100 }, () => enter('room'));
    expect(people.at(-1).place).toBe(100);
    expect(enter('room')).toEqual({ full: true });
    pass(15_000);
    expect(enter('room')).toBe(null); // everyone waiting had gone
  });
});
