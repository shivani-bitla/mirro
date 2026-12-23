// The AI facilitator running on Kimi. A local HTTP server stands in for Kimi's
// Messages API; nothing leaves the machine.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';

const notes = ['CI is slow', 'CI flaky', 'Deploys fail', 'Deploys on Friday'].map((text, i) => ({ id: `n${i}`, type: 'sticky', text }));
const themes = { themes: [{ label: 'Delivery', note_ids: ['n0', 'n1', 'n2', 'n3'] }] };
const message = (text, stop = 'end_turn') => ({ status: 200, body: {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'kimi-k3.1-pro', stop_reason: stop,
  content: [{ type: 'thinking', thinking: 'Two topics, both about delivery.', signature: 's' }, { type: 'text', text }],
  usage: { input_tokens: 1, output_tokens: 1 },
} });

let answer, requests, fake, AI;
beforeAll(async () => {
  fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, headers: req.headers, body: JSON.parse(body) });
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => fake.once('listening', r));
  Object.assign(process.env, {
    KIMI_API_KEY: 'kimi-key',
    KIMI_BASE_URL: `http://127.0.0.1:${fake.address().port}/anthropic`,
    ANTHROPIC_API_KEY: 'claude-key',
  });
  delete process.env.AI_MODEL;
  delete process.env.AI_DISABLE;
  AI = await import('../../apps/worker/src/ai.js');
});
beforeEach(() => { requests = []; });
afterAll(() => {
  fake.close();
  for (const k of ['KIMI_API_KEY', 'KIMI_BASE_URL', 'ANTHROPIC_API_KEY']) delete process.env[k];
});

describe('the facilitator on Kimi', () => {
  it('asks Kimi and uses its answer', async () => {
    answer = message(JSON.stringify(themes));
    const r = await AI.cluster(notes);
    expect(r).toEqual({ themes: [{ label: 'Delivery', noteIds: ['n0', 'n1', 'n2', 'n3'] }], engine: 'kimi-k3.1-pro' });
  });

  it('sends only the Kimi key and only settings Kimi documents', async () => {
    answer = message(JSON.stringify(themes));
    await AI.cluster(notes);
    const [{ path, headers, body }] = requests;
    expect(path).toBe('/anthropic/v1/messages');
    expect(headers.authorization).toBe('Bearer kimi-key');
    expect(JSON.stringify(headers)).not.toContain('claude-key');
    expect(headers['anthropic-beta']).toBeUndefined();
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    expect(body.system).toContain(JSON.stringify(body.output_config.format.schema));
  });

  it('reads JSON wrapped in a code fence', async () => {
    answer = message('```json\n' + JSON.stringify(themes) + '\n```');
    expect((await AI.cluster(notes)).engine).toBe('kimi-k3.1-pro');
  });

  it('uses the built-in rules when Kimi fails', async () => {
    for (const a of [
      { status: 401, body: { type: 'error', error: { type: 'invalid_authentication_error', message: 'Invalid Authentication' } } },
      message('', 'refusal'),
      message('{"themes": [', 'max_tokens'),
      message('{}'),
    ]) {
      answer = a;
      expect(await AI.cluster(notes)).toMatchObject({ engine: 'heuristic', fallback: true });
    }
    expect(AI.PROVIDER).toBe('Kimi');
  });
});

describe('choosing the model', () => {
  it.each([
    ['no key', {}, 'Claude', 'claude-opus-5-5', false],
    ['a Claude key', { ANTHROPIC_API_KEY: 'c' }, 'Claude', 'claude-opus-5-5', true],
    ['a Kimi key', { KIMI_API_KEY: 'k' }, 'Kimi', 'kimi-k3.1-pro', true],
    ['an OpenRouter key', { KIMI_API_KEY: 'sk-or-v1-k' }, 'Kimi', 'moonshotai/kimi-k3.1-pro', true],
    ['both keys', { KIMI_API_KEY: 'k', ANTHROPIC_API_KEY: 'c' }, 'Kimi', 'kimi-k3.1-pro', true],
    ['both keys and a Claude model', { KIMI_API_KEY: 'k', ANTHROPIC_API_KEY: 'c', AI_MODEL: 'claude-haiku-5-5' }, 'Claude', 'claude-haiku-5-5', true],
    ['a Claude model without its key', { KIMI_API_KEY: 'k', AI_MODEL: 'claude-opus-5-5' }, 'Claude', 'claude-opus-5-5', false],
  ])('%s', (_what, env, name, model, hasKey) => {
    expect(AI.provider(env)).toMatchObject({ name, model, hasKey });
  });

  it('sends each kind of Kimi key to the service that issued it', () => {
    expect(AI.provider({ KIMI_API_KEY: ' k\n' }).client).toMatchObject({ baseURL: 'https://api.moonshot.ai/anthropic', authToken: 'k', apiKey: null });
    expect(AI.provider({ KIMI_API_KEY: 'sk-or-v1-k' }).client).toMatchObject({ baseURL: 'https://openrouter.ai/api', authToken: 'sk-or-v1-k', apiKey: null });
  });
});
