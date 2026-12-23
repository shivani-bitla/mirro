import { describe, it, expect } from 'vitest';
import { fitWords, splitNotes } from '../../apps/web/src/board/speech.js';

describe('fitting spoken words into text', () => {
  it('adds spaces and capitals only where they are needed', () => {
    expect(fitWords(' hello there ')).toBe('Hello there');
    expect(fitWords('and more', 'Hello there')).toBe(' and more');
    expect(fitWords('next one', 'Done.')).toBe(' Next one');
    expect(fitWords('big', 'A ', 'board')).toBe('big ');
    expect(fitWords('board', 'A big ', ', please')).toBe('board');
  });

  it('starts a new line only when that is all you say, and only where lines are possible', () => {
    expect(fitWords('New line', 'One')).toBe('\n');
    expect(fitWords('a new line of products', 'We need')).toBe(' a new line of products');
    expect(fitWords('new line', 'One', '', false)).toBe(' new line');
    expect(fitWords('two', 'One\n')).toBe('Two');
  });
});

describe('splitting speech into notes', () => {
  it('makes one per sentence or per "new note"', () => {
    expect(splitNotes('buy milk. call mum')).toEqual(['Buy milk.', 'Call mum']);
    expect(splitNotes('buy milk new note call mum next note water plants')).toEqual(['Buy milk', 'Call mum', 'Water plants']);
    expect(splitNotes('new note buy milk new note')).toEqual(['Buy milk']);
    expect(splitNotes('   ')).toEqual([]);
  });

  it('keeps "next" as an ordinary word', () => {
    expect(splitNotes('the next step is testing')).toEqual(['The next step is testing']);
  });
});
