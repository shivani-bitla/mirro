// The model is shown note numbers, not board ids, and its answer is mapped back to the
// right notes. A local HTTP server stands in for the Claude API.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'node:http';

// ids as the board makes them: long, and hard to tell apart
const board = ['Login takes ten seconds', 'Checkout is slow', 'Users ask for dark mode', 'Search is slow'].map((text, i) => ({ id: `o_my1md643levhuoi${i}`, type: 'sticky', text }));
const ids = (...n) => n.map((i) => board[i - 1].id);

let answer, asked, fake, AI;
beforeAll(async () => {
  fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    asked = JSON.parse(body).messages[0].content;
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 1, output_tokens: 1 } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => fake.once('listening', r));
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  delete process.env.AI_DISABLE;
  AI = await import('../../apps/worker/src/ai.js');
});
afterAll(() => {
  fake.close();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_BASE_URL;
});

describe('grouping notes', () => {
  it('numbers the notes and puts each one in the theme the model chose', async () => {
    answer = { themes: [{ label: 'Performance', note_ids: [4, 1, 2] }, { label: 'Requests', note_ids: [3] }] };
    const { themes } = await AI.cluster(board);
    expect(asked).toContain('<note id="1">Login takes ten seconds</note>');
    expect(asked).not.toContain('o_my1md');
    expect(themes).toEqual([{ label: 'Performance', noteIds: ids(4, 1, 2) }, { label: 'Requests', noteIds: ids(3) }]);
  });

  it('keeps every note once when the model repeats, invents or forgets a number, and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = { themes: [{ label: 'Performance', note_ids: [1, 2, 0, 5] }, { label: 'Speed', note_ids: [2, 4] }] };
    const { themes } = await AI.cluster(board);
    expect(themes).toEqual([{ label: 'Performance', noteIds: ids(1, 2) }, { label: 'Speed', noteIds: ids(4) }, { label: 'Other', noteIds: ids(3) }]);
    expect(warn.mock.calls.flat().join()).toContain('left 1 of 4 notes out');
    warn.mockRestore();
  });
});

describe('reviewing a design', () => {
  it('attaches each comment to the component the model chose', async () => {
    const design = [
      { id: 'o_api', type: 'rect', text: 'API' },
      { id: 'o_line', type: 'connector', from: 'o_api', to: 'o_blank' },
      { id: 'o_blank', type: 'ellipse', text: '' },
      { id: 'o_loose', type: 'connector', from: 'o_blank', to: null },
    ];
    answer = { comments: [{ object_id: 2, comment: 'What is this?' }, { object_id: 1, comment: 'Add a rate limit.' }, { object_id: 9, comment: 'Nowhere to put this.' }] };
    const { comments } = await AI.critique(design);
    expect(asked).toContain('API -> component 2\ncomponent 2 -> (nothing)');
    expect(asked).not.toContain('o_');
    expect(comments).toEqual([{ objectId: 'o_blank', comment: 'What is this?' }, { objectId: 'o_api', comment: 'Add a rate limit.' }]);
  });
});
