// When Claude can't answer, AI jobs must still finish using the built-in rules.
// A local HTTP server stands in for the Claude API; nothing leaves the machine.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';

const reply = (status, body) => ({ status, body });
const message = (text, stop = 'end_turn') => reply(200, { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', stop_reason: stop, content: text === null ? [] : [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
const apiError = (status, type) => reply(status, { type: 'error', error: { type, message: type } });
const notes = ['CI is slow', 'CI flaky', 'Deploys fail', 'Deploys on Friday'].map((text, i) => ({ id: `n${i}`, type: 'sticky', text }));

let answer, calls, sent, fake, AI;
beforeAll(async () => {
  fake = http.createServer(async (req, res) => {
    calls++;
    sent = '';
    for await (const chunk of req) sent += chunk;
    if (!answer) return req.socket.destroy();
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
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

describe('falling back from Claude to the built-in rules', () => {
  it('uses Claude when it answers', async () => {
    calls = 0;
    answer = message(JSON.stringify({ themes: [{ label: 'Delivery', note_ids: ['n0', 'n1', 'n2', 'n3'] }] }));
    const r = await AI.cluster(notes);
    expect(calls).toBe(1);
    expect(r.themes).toEqual([{ label: 'Delivery', noteIds: ['n0', 'n1', 'n2', 'n3'] }]);
    expect(r.engine).not.toBe('heuristic');
    expect(r.fallback).toBeUndefined();
  });

  it.each([
    ['the connection drops', null],
    ['the key is wrong', apiError(401, 'authentication_error')],
    ['the account has no credit', apiError(400, 'invalid_request_error')],
    ['Claude refuses', message(null, 'refusal')],
    ['the output is cut off', message('{"themes": [', 'max_tokens')],
    ['the output is not JSON', message('Sorry, no.')],
  ])('uses the rules when %s', async (_why, a) => {
    calls = 0;
    answer = a;
    const r = await AI.cluster(notes);
    expect(calls).toBeGreaterThan(0);
    expect(r).toMatchObject({ engine: 'heuristic', fallback: true });
    expect(r.themes.flatMap((t) => t.noteIds).sort()).toEqual(['n0', 'n1', 'n2', 'n3']);
  });

  it('covers diagrams, summaries and critiques too', async () => {
    answer = apiError(401, 'authentication_error');
    const board = [{ id: 'a', type: 'rect', text: 'API' }, { id: 'b', type: 'rect', text: 'Database' }];
    const [d, s, c] = await Promise.all([AI.diagram('a URL shortener'), AI.summary(notes), AI.critique(board)]);
    expect(d.nodes.length).toBeGreaterThan(4);
    expect(s.summary).toContain('4 sticky notes');
    expect(c.comments.length).toBeGreaterThan(0);
    for (const r of [d, s, c]) expect(r).toMatchObject({ engine: 'heuristic', fallback: true });
  });
});

describe('correcting what someone said', () => {
  const said = ['the the server is down wen we deploy', 'what is a <cache>'];

  it('returns the corrected texts in the order they were sent', async () => {
    answer = message(JSON.stringify({ texts: [{ id: 2, text: 'What is a <cache>?' }, { id: 1, text: 'The server is down when we deploy. ' }] }));
    expect((await AI.correct(said)).texts).toEqual(['The server is down when we deploy.', 'What is a <cache>?']);
    expect(JSON.parse(JSON.parse(sent).messages[0].content)).toEqual([{ id: 1, text: said[0] }, { id: 2, text: said[1] }]);
  });

  it.each([
    ['Claude is down', apiError(401, 'authentication_error')],
    ['a text is missing', message(JSON.stringify({ texts: [{ id: 1, text: 'The server is down.' }] }))],
    ['a text came back empty', message(JSON.stringify({ texts: [{ id: 1, text: 'The server is down.' }, { id: 2, text: ' ' }] }))],
    ['it answered instead', message(JSON.stringify({ texts: [{ id: 1, text: 'The server is down.' }, { id: 2, text: 'A cache keeps copies. '.repeat(10) }] }))],
  ])('fails instead of guessing when %s', async (_why, a) => {
    answer = a;
    await expect(AI.correct(said)).rejects.toThrow();
  });
});

const stack = process.env.DATABASE_URL && process.env.REDIS_URL ? describe : describe.skip;
stack('an AI job with Claude down', () => {
  let sync, api, worker, base;
  const quiet = { info: () => {}, warn: () => {}, error: console.error };
  const call = async (method, path, token, body) => (await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  })).json();

  beforeAll(async () => {
    Object.assign(process.env, { EVAL_HOOKS: '1', PROXY_SYNC: '0' });
    const { startSync } = await import('../../apps/sync/src/index.js');
    sync = await startSync({ port: 0, log: quiet });
    process.env.SYNC_INTERNAL_URLS = `http://127.0.0.1:${sync.port}`;
    api = await (await import('../../apps/api/src/index.js')).startApi({ port: 0, log: quiet });
    base = `http://127.0.0.1:${api.port}`;
    worker = await (await import('../../apps/worker/src/index.js')).startWorker({ log: quiet });
  });
  afterAll(async () => {
    await worker?.close();
    await api?.close();
    await sync?.close();
  });

  it('finishes, draws the diagram and says the rules were used', async () => {
    answer = null;
    const s = await call('POST', '/api/eval/session');
    const { job_id: id } = await call('POST', `/api/boards/${s.board_id}/ai/diagram`, s.editor_token, { prompt: 'a URL shortener' });
    let job;
    for (let i = 0; i < 100; i++) {
      job = await call('GET', `/api/ai/jobs/${id}`, s.editor_token);
      if (['done', 'failed'].includes(job.status)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(job).toMatchObject({ status: 'done', result: { engine: 'heuristic', fallback: true } });
    expect(job.message).toContain('Claude was unavailable');
    const { objects } = await call('GET', `/api/boards/${s.board_id}/objects`, s.viewer_token);
    expect(objects.length).toBeGreaterThan(5);
  });

  it('hands a correction only to the person who asked, and leaves the board alone', async () => {
    const s = await call('POST', '/api/eval/session');
    const correct = (token, texts) => call('POST', `/api/boards/${s.board_id}/ai/correct`, token, { texts });
    const finished = async (id) => {
      let job;
      for (let i = 0; i < 100 && !['done', 'failed'].includes(job?.status); i++) {
        await new Promise((r) => setTimeout(r, 100));
        job = await call('GET', `/api/ai/jobs/${id}`, s.commenter_token);
      }
      return job;
    };
    answer = message(JSON.stringify({ texts: [{ id: 1, text: 'We agreed.' }] }));
    const { job_id: id } = await correct(s.commenter_token, ['we we agreed']);
    expect(await finished(id)).toMatchObject({ status: 'done', result: { texts: ['We agreed.'] } });
    expect(await call('GET', `/api/ai/jobs/${id}`, s.owner_token)).toMatchObject({ error: 'not_found' });
    expect((await call('GET', `/api/boards/${s.board_id}/ai/jobs`, s.owner_token)).jobs).toEqual([]);
    expect((await call('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).objects).toEqual([]);

    answer = null;
    expect(await finished((await correct(s.commenter_token, ['we we agreed'])).job_id)).toMatchObject({ status: 'failed' });

    expect(await correct(s.viewer_token, ['hello'])).toMatchObject({ error: 'forbidden' });
    for (const texts of [undefined, [], [' '], [1]]) expect(await correct(s.editor_token, texts)).toMatchObject({ error: 'texts_required' });
    expect(await correct(s.editor_token, ['x'.repeat(10_001)])).toMatchObject({ error: 'too_long' });
  });
});
