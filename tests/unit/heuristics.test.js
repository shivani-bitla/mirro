import { describe, it, expect } from 'vitest';
import { clusterNotes, diagramFromText, summarize } from '../../apps/worker/src/heuristics.js';

describe('AI fallbacks (used without an API key)', () => {
  it('clusters every note exactly once', () => {
    const notes = ['CI is slow', 'CI flaky tests', 'Deploys fail', 'Deploys on Friday', 'Lunch was great', 'Pairing helped']
      .map((text, i) => ({ id: `n${i}`, text }));
    const themes = clusterNotes(notes);
    const ids = themes.flatMap((t) => t.noteIds);
    expect(ids.sort()).toEqual(notes.map((n) => n.id).sort());
    expect(themes.map((t) => t.label)).toContain('CI');
  });

  it('draws a URL shortener with connected components', () => {
    const d = diagramFromText('draw the architecture of a URL shortener');
    expect(d.nodes.length).toBeGreaterThan(4);
    const ids = new Set(d.nodes.map((n) => n.id));
    d.edges.forEach((e) => { expect(ids.has(e.from) && ids.has(e.to)).toBe(true); });
  });

  it('parses explicit arrow chains', () => {
    const d = diagramFromText('Browser -> API -> Postgres');
    expect(d.nodes.map((n) => n.label)).toEqual(['Browser', 'API', 'Postgres']);
    expect(d.edges).toHaveLength(2);
  });

  it('extracts action items', () => {
    const s = summarize([{ type: 'sticky', text: 'Fix the flaky test' }, { type: 'sticky', text: 'Nice demo' }]);
    expect(s.actionItems.map((a) => a.text)).toEqual(['Fix the flaky test']);
  });
});
