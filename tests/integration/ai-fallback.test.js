// When Claude can't answer, AI jobs must still finish using the built-in rules.
// A local HTTP server stands in for the Claude API; nothing leaves the machine.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
  delete process.env.AI_MODEL;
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
    answer = message(JSON.stringify({ themes: [{ label: 'Delivery', note_ids: [1, 2, 3, 4] }] }));
    const r = await AI.cluster(notes);
    expect(calls).toBe(1);
    expect(r.themes).toEqual([{ label: 'Delivery', noteIds: ['n0', 'n1', 'n2', 'n3'] }]);
    expect(r.engine).toBe('claude-haiku-5-5');
    expect(r.fallback).toBeUndefined();
    expect(JSON.parse(sent)).toMatchObject({ model: 'claude-haiku-5-5', output_config: { format: { type: 'json_schema' } } });
  });

  it('uses another model when AI_MODEL names one', async () => {
    vi.stubEnv('AI_MODEL', 'claude-sonnet-5-6');
    vi.resetModules();
    const other = await import('../../apps/worker/src/ai.js');
    vi.unstubAllEnvs();
    expect((await other.cluster(notes)).engine).toBe('claude-sonnet-5-6');
    expect(JSON.parse(sent).model).toBe('claude-sonnet-5-6');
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
});
