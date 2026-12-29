// Integration tests against real Postgres + Redis, with TWO sync instances
// (to prove cross-instance fan-out), the API and the AI worker, all in-process.
// Requires DATABASE_URL and REDIS_URL (skipped otherwise).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import net from 'node:net';
import { createRequire } from 'node:module';
import * as Y from 'yjs';
import WebSocket from 'ws';
import pg from 'pg';
import { WebsocketProvider } from 'y-websocket';
import { createObject, listObjects } from '@mirro/shared';

const enabled = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
const d = enabled ? describe : describe.skip;

let syncA, syncB, api, worker, base, s, Persistence;
const providers = [];

async function http(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function connect(port, boardId, token, device) {
  const doc = new Y.Doc();
  const p = new WebsocketProvider(`ws://127.0.0.1:${port}/sync`, boardId, doc, { WebSocketPolyfill: WebSocket, params: { token, ...(device && { device }) }, disableBc: true });
  providers.push(p);
  return new Promise((resolve) => p.once('sync', () => resolve({ doc, p })));
}

const until = async (fn, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

d('Mirro stack', () => {
  beforeAll(async () => {
    process.env.EVAL_HOOKS = '1';
    process.env.IDLE_UNLOAD_MS = '1500';
    process.env.COMPACT_EVERY = '20';
    const quiet = { info: () => {}, warn: () => {}, error: console.error };
    const { startSync } = await import('../../apps/sync/src/index.js');
    ({ Persistence } = await import('../../apps/sync/src/persistence.js'));
    syncA = await startSync({ port: 0, log: quiet });
    syncB = await startSync({ port: 0, log: quiet });
    process.env.SYNC_INTERNAL_URLS = `http://127.0.0.1:${syncA.port},http://127.0.0.1:${syncB.port}`;
    process.env.PROXY_SYNC = '0';
    process.env.GITHUB_CLIENT_ID = 'test-gh'; process.env.GITHUB_CLIENT_SECRET = 'test-secret';
    delete process.env.GOOGLE_CLIENT_ID;
    const { startApi } = await import('../../apps/api/src/index.js');
    api = await startApi({ port: 0, log: quiet });
    base = `http://127.0.0.1:${api.port}`;
    const { startWorker } = await import('../../apps/worker/src/index.js');
    process.env.AI_DISABLE = '1';
    worker = await startWorker({ log: quiet });
    s = (await http('POST', '/api/eval/session')).body;
  });

  afterAll(async () => {
    providers.forEach((p) => p.destroy());
    await worker?.close();
    await api?.close();
    await syncA?.close();
    await syncB?.close();
  });

  it('eval session returns the documented shape', () => {
    expect(Object.keys(s).sort()).toEqual(['board_id', 'commenter_token', 'editor_token', 'owner_token', 'viewer_token']);
  });

  it('limits password guessing per account, whatever address the caller claims', async () => {
    const [victim, other] = ['victim', 'other'].map((n) => `${n}${Date.now()}@t.io`);
    for (const email of [victim, other]) await http('POST', '/api/auth/register', null, { email, password: 'password12' });
    const signIn = (email, password, i) => fetch(`${base}/api/ba/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4000', 'x-real-ip': `203.0.113.${i}` },
      body: JSON.stringify({ email, password }),
    }).then((r) => r.status);
    // a successful sign-in clears earlier mistakes
    expect(await signIn(victim, 'wrong-password', 200)).toBe(401);
    expect(await signIn(victim, 'password12', 201)).toBe(200);
    const guesses = await Promise.all(Array.from({ length: 25 }, (_, i) => signIn(victim, `wrong-guess-${i}`, i)));
    expect(guesses.filter((c) => c === 401)).toHaveLength(20);
    expect(guesses.filter((c) => c === 429)).toHaveLength(5);
    // the JSON login shares the limit, and other accounts are unaffected
    expect((await http('POST', '/api/auth/login', null, { email: victim, password: 'password12' })).status).toBe(429);
    expect((await http('POST', '/api/auth/login', null, { email: other, password: 'password12' })).status).toBe(200);
  });

  it('gives each visitor their own sign-in limit when the host overwrites x-real-ip', async () => {
    const tryAs = (visitor, i) => fetch(`${base}/api/ba/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4000', 'x-real-ip': '198.51.100.7', 'x-vercel-forwarded-for': visitor },
      body: JSON.stringify({ email: `nobody${i}@t.io`, password: 'wrong-password' }),
    }).then((r) => r.status);
    const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => tryAs(`192.0.2.${i}`, i)));
    expect(codes).toEqual(Array(8).fill(401));
  });

  it('lets a group on one network sign up at once, queues the rest, and still limits sign-in there', async () => {
    // Better Auth only limits in production, so this uses the api's own options with the limit on
    const { betterAuth } = await import(createRequire(new URL('../../apps/api/src/index.js', import.meta.url)).resolve('better-auth'));
    const { authOptions } = await import('../../apps/api/src/betterAuth.js');
    const options = authOptions(api.pool);
    const auth = betterAuth({ ...options, rateLimit: { ...options.rateLimit, enabled: true } });
    const post = async (path, body, headers) => {
      const r = await auth.handler(new Request(`${options.baseURL}/api/ba${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: options.baseURL, 'x-vercel-forwarded-for': '192.0.2.77', ...headers },
        body: JSON.stringify(body),
      }));
      return { status: r.status, ...(await r.json()) };
    };
    const people = Array.from({ length: 33 }, (_, i) => ({ name: `Guest ${i}`, email: `guest${i}-${Date.now()}@t.io`, password: 'password12' }));
    const first = await Promise.all(people.map((p) => post('/sign-up/email', p)));
    expect(first.filter((r) => r.status === 200)).toHaveLength(30);
    const line = first.map((r, i) => ({ ...r, person: people[i] })).filter((r) => r.status === 429);
    expect(line.map((r) => r.queue.place)).toEqual([1, 2, 3]);
    // everyone in line gets in by asking again with their ticket
    await Promise.all(line.map((r) => until(async () => (await post('/sign-up/email', r.person, { 'x-queue-ticket': r.queue.ticket })).status === 200)));

    const signIns = await Promise.all(people.slice(0, 12).map(({ email, password }) => post('/sign-in/email', { email, password })));
    expect(signIns.filter((r) => r.status === 200)).toHaveLength(10);
    expect(signIns.filter((r) => r.status === 429)).toHaveLength(2);
  });

  it('enforces roles on the server', async () => {
    const B = `/api/boards/${s.board_id}`;
    expect((await http('GET', `${B}/objects`)).status).toBe(401);
    expect((await http('GET', `${B}/objects`, s.viewer_token)).status).toBe(200);
    for (const t of [s.viewer_token, s.commenter_token]) expect((await http('POST', `${B}/objects`, t, { type: 'sticky' })).status).toBe(403);
    expect((await http('POST', `${B}/comments`, s.viewer_token, { body: 'hi' })).status).toBe(403);
    expect((await http('POST', `${B}/comments`, s.commenter_token, { body: 'hi' })).status).toBe(201);
    expect((await http('POST', `${B}/share-links`, s.editor_token, { role: 'viewer' })).status).toBe(403);
    expect((await http('POST', `${B}/share-links`, s.owner_token, { role: 'viewer' })).status).toBe(201);
    expect((await http('POST', `${B}/objects`, s.editor_token, { type: 'nope' })).status).toBe(400);
    const outsider = (await http('POST', '/api/auth/register', null, { email: `x${Date.now()}@t.io`, password: 'secret12', name: 'Outsider' })).body.token;
    expect((await http('GET', `${B}/objects`, outsider)).status).toBe(404);
  });

  it('REST writes from many users across two sync instances all land, and live clients on both instances see them', async () => {
    const onA = await connect(syncA.port, s.board_id, s.viewer_token);
    const onB = await connect(syncB.port, s.board_id, s.editor_token);
    const before = (await http('GET', `/api/boards/${s.board_id}/objects`, s.viewer_token)).body.objects.length;
    const tokens = [s.owner_token, s.editor_token];
    const N = 120;
    const res = await Promise.all(Array.from({ length: N }, (_, i) =>
      http('POST', `/api/boards/${s.board_id}/objects`, tokens[i % 2], { type: 'sticky', x: i, y: i, w: 100, h: 100, text: `n${i}` })));
    expect(res.every((r) => r.status === 201 && r.body.id)).toBe(true);
    await until(() => listObjects(onA.doc).length === before + N && listObjects(onB.doc).length === before + N);
    // PATCH goes through the same CRDT
    const id = res[0].body.id;
    expect((await http('PATCH', `/api/boards/${s.board_id}/objects/${id}`, s.editor_token, { text: 'patched', x: 999 })).status).toBe(200);
    await until(() => onA.doc.getMap('objects').get(id)?.get('x') === 999);
    expect(onA.doc.getMap('objects').get(id).get('text').toString()).toBe('patched');
  });

  it('read-only websocket clients cannot write', async () => {
    const viewer = await connect(syncA.port, s.board_id, s.viewer_token);
    const n = (await http('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).body.objects.length;
    viewer.doc.getMap('objects').set('hack', new Y.Map());
    await new Promise((r) => setTimeout(r, 500));
    expect((await http('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).body.objects.length).toBe(n);
  });

  it('lowering a role or removing someone cuts off their open boards on every sync instance', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const W = `/api/workspaces/${(await http('GET', B, t.owner_token)).body.board.workspace_id}`;
    const email = `z${Date.now()}@t.io`;
    const u = (await http('POST', '/api/auth/register', null, { email, password: 'secret12', name: 'Zed' })).body;
    const setRole = (path, role) => http('POST', `${path}/members`, t.owner_token, { email, role });
    const serverSockets = () => [syncA, syncB].flatMap((x) => [...(x.rooms.rooms.get(t.board_id)?.conns || [])]).filter(([, c]) => c.user.name === 'Zed');

    const changes = {
      'board role lowered': [() => setRole(B, 'editor'), () => setRole(B, 'viewer')],
      'removed from board': [() => setRole(B, 'editor'), async () => http('DELETE', `${B}/members/${(await http('GET', `${B}/members`, t.owner_token)).body.members.find((m) => m.name === 'Zed').id}`, t.owner_token)],
      'workspace role lowered': [() => setRole(W, 'editor'), () => setRole(W, 'viewer')],
    };
    for (const [name, [allow, restrict]] of Object.entries(changes)) {
      await allow();
      const conns = await Promise.all([syncA, syncB].map((x) => connect(x.port, t.board_id, u.token)));
      const before = (await http('GET', `${B}/objects`, t.owner_token)).body.objects.length;
      // the worst client: it ignores the close and keeps sending
      const old = serverSockets();
      expect(old.map(([, c]) => c.readOnly), name).toEqual([false, false]);
      const codes = old.map(([ws]) => new Promise((resolve) => { ws.close = resolve; }));
      await restrict();
      expect(await Promise.all(codes), name).toEqual([4001, 4001]);
      conns.forEach(({ doc }) => doc.getMap('objects').set(`late-${doc.clientID}`, new Y.Map()));
      await new Promise((r) => setTimeout(r, 300));
      expect((await http('GET', `${B}/objects`, t.owner_token)).body.objects.length, name).toBe(before);
      conns.forEach(({ p }) => p.destroy());
      old.forEach(([ws]) => ws.terminate());
    }
  });

  it('a role set on one board counts there instead of the workspace role, and a share link cannot raise it', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const wid = (await http('GET', B, t.owner_token)).body.board.workspace_id;
    const W = `/api/workspaces/${wid}`;
    const other = (await http('POST', '/api/boards', t.owner_token, { workspace_id: wid, title: 'Other board' })).body.id;
    const email = `ravi${Date.now()}@t.io`;
    const { token, user } = (await http('POST', '/api/auth/register', null, { email, password: 'secret12', name: 'Ravi' })).body;
    const set = (path, role) => http('POST', `${path}/members`, t.owner_token, { email, role });
    const role = async (path = B) => (await http('GET', path, token)).body.role;
    const listed = async () => {
      const { role: r, source, workspace_role: w, via_link: l } = (await http('GET', `${B}/members`, t.owner_token)).body.members.find((m) => m.id === user.id);
      return [r, source, w, l];
    };
    const write = async (path) => (await http('POST', `${path}/objects`, token, { type: 'sticky', text: 'hi' })).status;
    await set(W, 'editor');
    expect(await listed()).toEqual(['editor', 'workspace', 'editor', false]);

    // weaker on this board, on an open board too, and nowhere else
    const open = await connect(syncB.port, t.board_id, token);
    const conn = () => [...(syncB.rooms.rooms.get(t.board_id)?.conns.values() || [])].find((c) => c.user.id === user.id);
    expect(conn().readOnly).toBe(false);
    expect((await set(B, 'viewer')).status).toBe(201);
    await until(() => conn()?.readOnly === true);
    expect(await listed()).toEqual(['viewer', 'board', 'editor', false]);
    expect([await write(B), await write(`/api/boards/${other}`)]).toEqual([403, 201]);

    // neither a link nor a change in the workspace moves it
    const link = (await http('POST', `${B}/share-links`, t.owner_token, { role: 'editor' })).body.token;
    expect((await http('POST', `/api/share/${link}/join`, token)).body.board_id).toBe(t.board_id);
    expect((await http('GET', `${B}/share-links`, t.owner_token)).body.links[0].joined).toBe(0);
    await set(W, 'commenter');
    expect([await role(), await role(`/api/boards/${other}`)]).toEqual(['viewer', 'commenter']);

    // stronger works as well, and without it the workspace role is back
    await set(B, 'editor');
    expect(await role()).toBe('editor');
    await http('DELETE', `${B}/members/${user.id}`, t.owner_token);
    await until(() => conn()?.role === 'commenter');
    expect(await listed()).toEqual(['commenter', 'workspace', 'commenter', false]);

    // with no role set on the board, a link adds to the workspace role until the owner decides
    await http('POST', `/api/share/${link}/join`, token);
    expect(await listed()).toEqual(['editor', 'board', 'commenter', true]);
    await set(B, 'viewer');
    await http('POST', `/api/share/${link}/join`, token);
    expect(await listed()).toEqual(['viewer', 'board', 'commenter', false]);
    open.p.destroy();
  });

  it('a board cannot limit someone who owns its workspace', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const wid = (await http('GET', `/api/boards/${t.board_id}`, t.owner_token)).body.board.workspace_id;
    const owner = (await http('GET', '/api/auth/me', t.owner_token)).body.user;
    const email = `maker${Date.now()}@t.io`;
    const { token } = (await http('POST', '/api/auth/register', null, { email, password: 'secret12', name: 'Maker' })).body;
    await http('POST', `/api/workspaces/${wid}/members`, t.owner_token, { email, role: 'editor' });
    const made = `/api/boards/${(await http('POST', '/api/boards', token, { workspace_id: wid, title: 'Made by an editor' })).body.id}`;
    for (const role of ['editor', 'commenter', 'viewer']) {
      const r = await http('POST', `${made}/members`, token, { user_id: owner.id, role });
      expect([r.status, r.body.error]).toEqual([400, 'workspace_owner']);
    }
    expect((await http('GET', made, t.owner_token)).body.role).toBe('owner');
  });

  it('owners hand over instead of lowering their own role, on boards and workspaces', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const W = `/api/workspaces/${(await http('GET', B, t.owner_token)).body.board.workspace_id}`;
    const join = async (name) => {
      const email = `${name}${Date.now()}@t.io`;
      const { token } = (await http('POST', '/api/auth/register', null, { email, password: 'secret12', name })).body;
      return { email, token, id: (await http('GET', '/api/auth/me', token)).body.user.id };
    };
    const [ana, ben, cat] = await Promise.all(['ana', 'ben', 'cat'].map(join));
    const owner = (await http('GET', '/api/auth/me', t.owner_token)).body.user;
    const boardRole = async (token) => (await http('GET', B, token)).body.role;
    const wsRoles = async () => Object.fromEntries((await http('GET', `${W}/members`, t.owner_token)).body.members.map((m) => [m.id, m.role]));

    // no lowering yourself, whichever way you name yourself
    for (const [path, me] of [[B, { user_id: owner.id }], [B, { email: owner.email }], [W, { email: owner.email }]]) {
      for (const role of ['editor', 'commenter', 'viewer']) {
        const r = await http('POST', `${path}/members`, t.owner_token, { ...me, role });
        expect([r.status, r.body.error], `${path} ${role}`).toEqual([400, 'owner_must_hand_over']);
      }
    }
    expect((await http('DELETE', `${W}/members/${owner.id}`, t.owner_token)).body.error).toBe('owner_must_hand_over');
    expect(await wsRoles()).toEqual({ [owner.id]: 'owner' });

    // a handover needs an owner, and someone else who already has access
    await http('POST', `${W}/members`, t.owner_token, { email: ana.email, role: 'editor' });
    for (const path of [B, W]) {
      const handOver = (token, user_id) => http('POST', `${path}/handover`, token, { user_id });
      expect((await handOver(ana.token, ana.id)).status, path).toBe(403);
      expect((await handOver(t.owner_token, owner.id)).status, path).toBe(400);
      expect((await handOver(t.owner_token)).status, path).toBe(400);
      expect((await handOver(t.owner_token, ben.id)).status, path).toBe(404);
    }

    // a board made by a workspace editor: they become an editor, on open boards too
    const made = (await http('POST', '/api/boards', ana.token, { workspace_id: W.split('/').pop(), title: 'Ana board' })).body.id;
    await http('POST', `/api/boards/${made}/members`, ana.token, { email: ben.email, role: 'viewer' });
    const open = await connect(syncB.port, made, ben.token);
    const conn = () => [...(syncB.rooms.rooms.get(made)?.conns.values() || [])].find((c) => c.user.id === ben.id);
    expect(conn().readOnly).toBe(true);
    expect((await http('POST', `/api/boards/${made}/handover`, ana.token, { user_id: ben.id })).body.role).toBe('editor');
    await until(() => conn()?.readOnly === false);
    open.p.destroy();
    expect((await http('GET', `/api/boards/${made}`, ben.token)).body.role).toBe('owner');
    expect((await http('GET', `/api/boards/${made}/share-links`, ana.token)).status).toBe(403);
    expect((await http('POST', `/api/boards/${made}/members`, ana.token, { user_id: ana.id, role: 'owner' })).status).toBe(403);

    // the workspace owner stays an owner of its boards, through the workspace
    expect((await http('POST', `${B}/handover`, t.owner_token, { user_id: ana.id })).body.role).toBe('owner');
    expect(await boardRole(ana.token)).toBe('owner');

    // the workspace: exactly one owner before and after
    await http('POST', `${W}/members`, t.owner_token, { email: cat.email, role: 'viewer' });
    expect((await http('POST', `${W}/handover`, t.owner_token, { user_id: cat.id })).body.role).toBe('editor');
    expect(await wsRoles()).toEqual({ [owner.id]: 'editor', [ana.id]: 'editor', [cat.id]: 'owner' });
    expect(await boardRole(t.owner_token)).toBe('editor');
    expect((await http('POST', `${W}/handover`, t.owner_token, { user_id: owner.id })).status).toBe(403);
  });

  it('removing someone from a workspace takes all its boards away, and nothing else', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const wid = (await http('GET', B, t.owner_token)).body.board.workspace_id;
    const W = `/api/workspaces/${wid}`;
    const email = `gone${Date.now()}@t.io`;
    const { token } = (await http('POST', '/api/auth/register', null, { email, password: 'secret12', name: 'Gone' })).body;
    const { id } = (await http('GET', '/api/auth/me', token)).body.user;
    await http('POST', `${W}/members`, t.owner_token, { email, role: 'editor' });
    // roles that would outlive the workspace one: a board they made, and a direct invite
    const made = (await http('POST', '/api/boards', token, { workspace_id: wid, title: 'Made here' })).body.id;
    await http('POST', `${B}/members`, t.owner_token, { email, role: 'editor' });
    const viaLink = (await http('POST', '/api/boards', t.owner_token, { workspace_id: wid, title: 'Joined by link' })).body.id;
    await http('POST', `${W}/members`, t.owner_token, { email, role: 'viewer' });
    const link = (await http('POST', `/api/boards/${viaLink}/share-links`, t.owner_token, { role: 'editor' })).body.token;
    await http('POST', `/api/share/${link}/join`, token);
    expect((await http('GET', `/api/boards/${viaLink}`, token)).body.role).toBe('editor');
    // and a board in someone else's workspace, which must stay
    const elsewhere = (await http('POST', '/api/eval/session')).body;
    await http('POST', `/api/boards/${elsewhere.board_id}/members`, elsewhere.owner_token, { email, role: 'viewer' });

    const open = await connect(syncA.port, t.board_id, token);
    const sockets = () => [...(syncA.rooms.rooms.get(t.board_id)?.conns.values() || [])].filter((c) => c.user.id === id);
    expect(sockets()).toHaveLength(1);
    expect((await http('DELETE', `${W}/members/${id}`, token)).status).toBe(403);
    expect((await http('DELETE', `${W}/members/${id}`, t.editor_token)).status).toBe(403);
    expect((await http('DELETE', `${W}/members/${id}`, t.owner_token)).status).toBe(200);
    await until(() => sockets().length === 0);
    await new Promise((r) => setTimeout(r, 1000)); // it tries to reconnect, and is refused
    expect(sockets()).toHaveLength(0);
    open.p.destroy();

    for (const path of [B, `/api/boards/${made}`, `/api/boards/${viaLink}`, `${W}/boards`]) expect((await http('GET', path, token)).status, path).toBe(404);
    expect((await http('GET', `/api/boards/${made}`, t.owner_token)).body.role).toBe('owner');
    expect((await http('GET', `/api/boards/${elsewhere.board_id}`, token)).body.role).toBe('viewer');
    expect((await http('DELETE', `${W}/members/${id}`, t.owner_token)).status).toBe(404);
  });

  it('persists: snapshot + update log reloads to the same state after compaction and restart of the room', async () => {
    const live = (await http('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).body.objects;
    providers.splice(0).forEach((p) => p.destroy());
    await http('POST', `/api/boards/${s.board_id}/versions`, s.owner_token, { label: 'checkpoint' });
    // force both instances to unload the room, then load fresh from Postgres
    await until(() => !syncA.rooms.rooms.has(s.board_id) && !syncB.rooms.rooms.has(s.board_id), 10000);
    // unloading ends with a compaction, which folds everything into the snapshot
    const logRows = async () => (await api.pool.query('SELECT count(*)::int AS n FROM board_updates WHERE board_id = $1', [s.board_id])).rows[0].n;
    await until(async () => (await logRows()) === 0);
    const reloaded = (await http('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).body.objects;
    const key = (a) => JSON.stringify(a.sort((x, y) => x.id.localeCompare(y.id)));
    expect(key(reloaded)).toBe(key(live));
  });

  it('loads every edit of a board that is being compacted at that moment', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    for (const text of ['one', 'two', 'three']) await http('POST', `/api/boards/${t.board_id}/objects`, t.owner_token, { type: 'sticky', text });
    await Promise.all([syncA, syncB].map((x) => x.rooms.persistence.flush()));
    // the worst timing: a compaction commits right after each query that load() makes
    let turn = Promise.resolve();
    const pool = {
      query: (...args) => {
        turn = turn.then(async () => {
          const result = await api.pool.query(...args);
          await new Persistence(api.pool).compact(t.board_id);
          return result;
        });
        return turn;
      },
    };
    const { update, logRows } = await new Persistence(pool).load(t.board_id);
    const doc = new Y.Doc();
    if (update) Y.applyUpdate(doc, update);
    expect(listObjects(doc).map((o) => o.text).sort()).toEqual(['one', 'three', 'two']);
    expect(logRows).toBeGreaterThan(0);
    const again = await new Persistence(api.pool).load(t.board_id); // from the snapshot alone
    expect(again.logRows).toBe(0);
    Y.applyUpdate(doc, again.update);
    expect(listObjects(doc)).toHaveLength(3);
  });

  it('compacts once per COMPACT_EVERY log rows, however busy the board is', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const { rooms } = syncA;
    const room = await rooms.get(t.board_id);
    const compact = vi.spyOn(rooms.persistence, 'compact');
    try {
      // ten changes in each batch of 40 ms: they are saved as one row, so they count as one
      for (let tick = 0; tick < 70; tick++) {
        for (let i = 0; i < 10; i++) createObject(room.doc, { type: 'sticky', text: `${tick}/${i}` }, { origin: 'rest' });
        await new Promise((r) => setTimeout(r, 50));
      }
      const runs = (await Promise.all(compact.mock.results.map((r) => r.value))).filter(Boolean);
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) expect(run.rows).toBeGreaterThan(20);

      // one that fails is not tried again on the next edit
      await until(() => !room.compacting);
      compact.mockClear().mockResolvedValue(null);
      room.logRows = 21;
      for (let i = 0; i < 3; i++) {
        createObject(room.doc, { type: 'sticky', text: `later ${i}` }, { origin: 'rest' });
        await new Promise((r) => setTimeout(r, 700));
      }
      expect(compact).toHaveBeenCalledTimes(1);
    } finally {
      compact.mockRestore();
    }
  });

  it('restores a version and can undo the restore', async () => {
    const B = `/api/boards/${s.board_id}`;
    const v = (await http('POST', `${B}/versions`, s.editor_token, { label: 'before cleanup' })).body;
    const objs = (await http('GET', `${B}/objects`, s.owner_token)).body.objects;
    await Promise.all(objs.slice(0, 10).map((o) => http('DELETE', `${B}/objects/${o.id}`, s.editor_token)));
    expect((await http('GET', `${B}/objects`, s.owner_token)).body.objects.length).toBe(objs.length - 10);
    const r = (await http('POST', `${B}/versions/${v.id}/restore`, s.editor_token)).body;
    expect(r.changes.create).toBe(10);
    expect((await http('GET', `${B}/objects`, s.owner_token)).body.objects.length).toBe(objs.length);
    expect((await http('POST', `${B}/actions/${r.actionId}/revert`, s.editor_token)).status).toBe(200);
    expect((await http('GET', `${B}/objects`, s.owner_token)).body.objects.length).toBe(objs.length - 10);
    const versions = (await http('GET', `${B}/versions`, s.viewer_token)).body.versions;
    expect(versions.some((x) => x.kind === 'pre-restore')).toBe(true);
  });

  it('comments with @mentions notify the mentioned member', async () => {
    const B = `/api/boards/${s.board_id}`;
    const members = (await http('GET', `${B}/members`, s.owner_token)).body.members;
    const editor = members.find((m) => m.role === 'editor');
    const obj = (await http('GET', `${B}/objects`, s.owner_token)).body.objects[0];
    const c = await http('POST', `${B}/comments`, s.commenter_token, { object_id: obj.id, body: `@${editor.handle} can you check this?` });
    expect(c.status).toBe(201);
    const n = (await http('GET', '/api/notifications', s.editor_token)).body;
    expect(n.notifications.some((x) => x.kind === 'mention' && x.comment_id === c.body.comment.id)).toBe(true);
    await http('POST', `${B}/comments`, s.editor_token, { parent_id: c.body.comment.id, body: 'on it' });
    const n2 = (await http('GET', '/api/notifications', s.commenter_token)).body;
    expect(n2.notifications.some((x) => x.kind === 'reply')).toBe(true);
  });

  it('replies stop notifying people who can no longer open the board', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const W = `/api/workspaces/${(await http('GET', B, t.owner_token)).body.board.workspace_id}`;
    const join = async (name) => (await http('POST', '/api/auth/register', null, { email: `${name}-${Date.now()}@mirro.test`, name, password: 'password123' })).body;
    const [byWorkspace, byLink] = await Promise.all([join('inworkspace'), join('bylink')]);
    await http('POST', `${W}/members`, t.owner_token, { email: byWorkspace.user.email, role: 'commenter' });
    const link = (await http('POST', `${B}/share-links`, t.owner_token, { role: 'commenter' })).body.token;
    await http('POST', `/api/share/${link}/join`, byLink.token);

    const people = { invited: t.commenter_token, workspace: byWorkspace.token, link: byLink.token, stays: t.editor_token };
    const root = (await http('POST', `${B}/comments`, t.owner_token, { body: 'thoughts?' })).body.comment.id;
    for (const token of Object.values(people)) expect((await http('POST', `${B}/comments`, token, { parent_id: root, body: 'mine' })).status).toBe(201);
    const whoHears = async (body) => {
      await http('POST', `${B}/comments`, t.owner_token, { parent_id: root, body });
      const heard = [];
      for (const [who, token] of Object.entries(people)) {
        const { notifications } = (await http('GET', '/api/notifications', token)).body;
        if (notifications.some((n) => n.body.endsWith(body))) heard.push(who);
      }
      return heard;
    };
    expect(await whoHears('before')).toEqual(['invited', 'workspace', 'link', 'stays']);

    const invited = (await http('GET', `${B}/members`, t.owner_token)).body.members.find((m) => m.role === 'commenter' && m.source === 'board' && !m.via_link);
    await http('DELETE', `${B}/members/${invited.id}`, t.owner_token);
    await http('DELETE', `${W}/members/${byWorkspace.user.id}`, t.owner_token);
    await http('DELETE', `${B}/share-links/${link}`, t.owner_token);
    expect(await whoHears('after')).toEqual(['stays']);
  });

  it('rings the bell of the notified person only, on whichever sync instance they are connected to', async () => {
    const B = `/api/boards/${s.board_id}`;
    const open = (port, token) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/sync/me/notifications?token=${token}`);
      ws.rings = 0;
      ws.on('message', () => ws.rings++);
      ws.on('open', () => resolve(ws)).on('error', reject);
    });
    await expect(open(syncA.port, 'forged')).rejects.toThrow('401');
    const [onA, onB, someoneElse] = await Promise.all([open(syncA.port, s.editor_token), open(syncB.port, s.editor_token), open(syncA.port, s.viewer_token)]);
    try {
      const editor = (await http('GET', `${B}/members`, s.owner_token)).body.members.find((m) => m.role === 'editor');
      await http('POST', `${B}/comments`, s.commenter_token, { body: 'nobody is mentioned here' });
      const c = await http('POST', `${B}/comments`, s.commenter_token, { body: `@${editor.handle} ring ring` });
      await until(() => onA.rings === 1 && onB.rings === 1, 1000);
      // the notification is already there to fetch when the bell rings
      const { notifications } = (await http('GET', '/api/notifications', s.editor_token)).body;
      expect(notifications[0].comment_id).toBe(c.body.comment.id);
      // reading it on one device clears the badge on the others
      await http('POST', '/api/notifications/read', s.editor_token, {});
      await until(() => onA.rings === 2 && onB.rings === 2, 1000);
      expect(someoneElse.rings).toBe(0);
    } finally {
      [onA, onB, someoneElse].forEach((ws) => ws.close());
    }
  });

  it('tells everyone on the board when its comments change, on both sync instances', async () => {
    const B = `/api/boards/${s.board_id}`;
    const listen = async (port, boardId, token) => {
      const c = { told: 0, ...(await connect(port, boardId, token)) };
      c.p.messageHandlers[4] = () => c.told++;
      return c;
    };
    const ws = (await http('GET', '/api/workspaces', s.owner_token)).body.workspaces[0].id;
    const [other, closed] = await Promise.all(['Open elsewhere', 'Not open'].map(async (title) =>
      (await http('POST', '/api/boards', s.owner_token, { workspace_id: ws, title })).body.id));
    const [onA, onB, elsewhere] = await Promise.all([listen(syncA.port, s.board_id, s.viewer_token), listen(syncB.port, s.board_id, s.editor_token), listen(syncA.port, other, s.owner_token)]);
    const told = (n) => until(() => onA.told === n && onB.told === n, 1000);

    const c = (await http('POST', `${B}/comments`, s.commenter_token, { body: 'no mention' })).body.comment;
    await told(1);
    await http('PATCH', `${B}/comments/${c.id}`, s.commenter_token, { resolved: true });
    await told(2);
    await http('DELETE', `${B}/comments/${c.id}`, s.commenter_token);
    await told(3);
    // comments the AI leaves arrive the same way, all at once
    await http('POST', `${B}/ai/critique`, s.commenter_token);
    await until(() => onA.told === 4 && onB.told === 4);
    expect(elsewhere.told).toBe(0);

    // telling a board that nobody has open must not load it into memory
    await http('POST', `/api/boards/${closed}/comments`, s.owner_token, { body: 'anyone here?' });
    await new Promise((r) => setTimeout(r, 200));
    expect([syncA, syncB].some((x) => x.rooms.rooms.has(closed))).toBe(false);
    for (const x of [onA, onB, elsewhere]) x.p.destroy();
  });

  it('survives browsers that drop out while their socket is being opened', async () => {
    process.env.PROXY_SYNC = '1'; // the api forwards /sync, as on a single-address host
    const { startApi } = await import('../../apps/api/src/index.js');
    const proxy = await startApi({ port: 0, log: { info() {}, warn() {}, error: console.error } });
    process.env.PROXY_SYNC = '0';
    const drop = (port, when) => new Promise((done) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(`GET /sync/nope?token=${s.owner_token} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
        if (when === 'refused') socket.once('data', () => socket.resetAndDestroy());
        else setTimeout(() => socket.resetAndDestroy(), when);
      });
      socket.on('close', done);
    });
    // an unhandled error in either server fails the run
    for (const port of [proxy.port, syncA.port]) for (let i = 0; i < 60; i++) await drop(port, [0, 1, 2, 3, 'refused'][i % 5]);
    expect((await fetch(`http://127.0.0.1:${proxy.port}/api/health`)).status).toBe(200);
    await proxy.close();
  });

  it('sends a whole board compressed, but not to a browser that can not read that', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const words = 'users want faster checkout dark mode onboarding is confusing payments fail on slow networks'.split(' ');
    const { doc, p } = await connect(syncA.port, t.board_id, t.owner_token);
    doc.transact(() => {
      for (let i = 0; i < 500; i++) createObject(doc, { type: 'sticky', x: i * 7, y: i * 13, w: 200, h: 200, text: `${words[i % 14]} ${words[(i * 5) % 14]} ${words[(i * 11) % 14]} ${i}` });
    });
    await until(async () => (await http('GET', `/api/boards/${t.board_id}/objects`, t.viewer_token)).body.objects.length === 500);
    p.destroy();
    const open = (options) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${syncA.port}/sync/${t.board_id}?token=${t.viewer_token}`, options);
      let socket;
      ws.on('upgrade', (res) => { socket = res.socket; });
      ws.on('open', () => ws.send(Uint8Array.of(0, 0, 1, 0))); // sync step 1: "I have nothing yet"
      ws.on('message', (data) => {
        if (data[0] !== 0 || data[1] !== 1) return; // sync step 2 brings the board
        resolve({ board: data.length, received: socket.bytesRead });
        ws.close();
      });
      ws.on('error', reject);
    });
    const [packed, plain] = await Promise.all([open(), open({ perMessageDeflate: false })]);
    expect(plain.board).toBe(packed.board);
    expect(plain.received).toBeGreaterThan(plain.board);
    expect(packed.received).toBeLessThan(packed.board / 2);
  });

  it('survives a malformed frame', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${syncA.port}/sync/${s.board_id}?token=${s.viewer_token}`);
    await new Promise((resolve) => ws.on('open', resolve));
    ws._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    await new Promise((resolve) => ws.on('close', resolve).on('error', () => {}));
    expect((await fetch(`http://127.0.0.1:${syncA.port}/health`)).status).toBe(200);
  });

  it('AI jobs run async with progress and land as one undoable edit', async () => {
    const B = `/api/boards/${s.board_id}`;
    const before = (await http('GET', `${B}/objects`, s.owner_token)).body.objects.length;
    const j = await http('POST', `${B}/ai/diagram`, s.editor_token, { prompt: 'architecture of a chat app', x: 5000, y: 0 });
    expect(j.status).toBe(202);
    let job;
    await until(async () => (job = (await http('GET', `/api/ai/jobs/${j.body.job_id}`, s.editor_token)).body).status === 'done', 15000);
    expect(job.progress).toBe(100);
    const after = (await http('GET', `${B}/objects`, s.owner_token)).body.objects;
    expect(after.length).toBeGreaterThan(before + 5);
    expect(after.filter((o) => o.type === 'connector').every((c) => after.some((o) => o.id === c.from))).toBe(true);
    await http('POST', `${B}/actions/${job.result.actionId}/revert`, s.owner_token);
    expect((await http('GET', `${B}/objects`, s.owner_token)).body.objects.length).toBe(before);
    // grouping moves the notes without covering what stands beside them
    const make = async (o) => (await http('POST', `${B}/objects`, s.editor_token, o)).body.id;
    const notes = await Promise.all(['CI is slow', 'CI is flaky', 'Deploys fail', 'Deploys are slow'].map((text, i) => make({ type: 'sticky', x: 9000 + i * 220, y: 9000, w: 200, h: 200, text })));
    const beside = await make({ type: 'text', x: 9900, y: 9040, w: 200, h: 60, text: 'Keep me visible' });
    const g = await http('POST', `${B}/ai/cluster`, s.editor_token, { object_ids: notes });
    await until(async () => (job = (await http('GET', `/api/ai/jobs/${g.body.job_id}`, s.editor_token)).body).status === 'done', 15000);
    const grouped = (await http('GET', `${B}/objects`, s.owner_token)).body.objects;
    const text = grouped.find((o) => o.id === beside);
    const frames = grouped.filter((o) => o.type === 'frame' && job.result.themes.some((t) => t.label === o.text));
    expect(frames.map((f) => f.id)).toContain(job.result.frameId);
    expect(frames.filter((f) => f.x < text.x + text.w && f.x + f.w > text.x && f.y < text.y + text.h && f.y + f.h > text.y)).toEqual([]);
    // viewers may not run edit-producing AI jobs
    expect((await http('POST', `${B}/ai/summary`, s.viewer_token, {})).status).toBe(403);
  });

  it('share links grant their role and never downgrade', async () => {
    const link = (await http('POST', `/api/boards/${s.board_id}/share-links`, s.owner_token, { role: 'commenter' })).body;
    const u = (await http('POST', '/api/auth/register', null, { email: `y${Date.now()}@t.io`, password: 'secret12', name: 'Guest' })).body.token;
    expect((await http('POST', `/api/share/${link.token}/join`, u)).status).toBe(200);
    expect((await http('GET', `/api/boards/${s.board_id}`, u)).body.role).toBe('commenter');
    const viewLink = (await http('POST', `/api/boards/${s.board_id}/share-links`, s.owner_token, { role: 'viewer' })).body;
    await http('POST', `/api/share/${viewLink.token}/join`, u);
    expect((await http('GET', `/api/boards/${s.board_id}`, u)).body.role).toBe('commenter');
    await http('DELETE', `/api/boards/${s.board_id}/share-links/${link.token}`, s.owner_token);
    expect((await http('POST', `/api/share/${link.token}/join`, u)).status).toBe(404);
  });

  it('share links always expire, and the owner can change when', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const L = `/api/boards/${t.board_id}/share-links`;
    const days = (iso) => (new Date(iso) - Date.now()) / 86400_000;
    const guest = async (n) => (await http('POST', '/api/auth/register', null, { email: `exp${n}-${Date.now()}@t.io`, password: 'secret12', name: `Guest ${n}` })).body.token;
    const join = async (token, user) => (await http('POST', `/api/share/${token}/join`, user)).status;

    const link = (await http('POST', L, t.owner_token, { role: 'viewer' })).body;
    expect(days(link.expires_at)).toBeCloseTo(7, 1);
    const long = (await http('POST', L, t.owner_token, { role: 'viewer', expires_in_days: 90 })).body;
    expect(days(long.expires_at)).toBeCloseTo(90, 1);
    // there is no way to ask for a link that lasts forever
    for (const bad of [null, 0, -1, 1.5, 366, '7']) {
      expect((await http('POST', L, t.owner_token, { role: 'viewer', expires_in_days: bad })).status).toBe(400);
      expect((await http('PATCH', `${L}/${link.token}`, t.owner_token, { expires_in_days: bad })).status).toBe(400);
    }

    const late = await guest(2);
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await pool.query("UPDATE share_links SET expires_at = now() - interval '1 second' WHERE token = $1", [link.token]);
      const refused = await http('POST', `/api/share/${link.token}/join`, late);
      expect([refused.status, refused.body.error]).toEqual([410, 'link_expired']);
      expect((await http('GET', `/api/boards/${t.board_id}`, late)).status).toBe(404);
      expect(await join(link.token, t.editor_token)).toBe(200); // has access anyway: the link still opens the board
      expect((await http('GET', L, t.owner_token)).body.links.map((l) => l.token)).toContain(link.token);

      // only the owner can bring it back, and a revoked link stays revoked
      expect((await http('PATCH', `${L}/${link.token}`, t.editor_token, { expires_in_days: 1 })).status).toBe(403);
      const renewed = await http('PATCH', `${L}/${link.token}`, t.owner_token, { expires_in_days: 1 });
      expect(days(renewed.body.expires_at)).toBeCloseTo(1, 1);
      expect(await join(link.token, late)).toBe(200);
      await http('DELETE', `${L}/${long.token}`, t.owner_token);
      expect((await http('PATCH', `${L}/${long.token}`, t.owner_token, { expires_in_days: 1 })).status).toBe(404);

      // or picks the exact time, which can't have passed
      const at = new Date(Date.now() + 90 * 60_000).toISOString();
      expect((await http('PATCH', `${L}/${link.token}`, t.owner_token, { expires_at: at })).body.expires_at).toBe(at);
      expect((await http('POST', L, t.owner_token, { role: 'viewer', expires_at: at })).body.expires_at).toBe(at);
      for (const bad of [null, '', 'soon', Date.now() + 1e6, new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 366 * 86400_000).toISOString()]) {
        expect((await http('POST', L, t.owner_token, { role: 'viewer', expires_at: bad })).status).toBe(400);
      }

      // links made before links expired have no date and keep working
      await pool.query('UPDATE share_links SET expires_at = NULL WHERE token = $1', [link.token]);
      expect(await join(link.token, await guest(3))).toBe(200);
    } finally { await pool.end(); }
  });

  it('people who joined through a link lose access when it ends, on open boards too', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const L = `${B}/share-links`;
    const person = async (name) => {
      const { token, user } = (await http('POST', '/api/auth/register', null, { email: `${name}${Date.now()}@t.io`, password: 'secret12', name })).body;
      return { token, id: user.id, email: user.email };
    };
    const [ana, ben, cat, dan] = await Promise.all(['ana', 'ben', 'cat', 'dan'].map(person));
    const makeLink = async (role) => (await http('POST', L, t.owner_token, { role })).body.token;
    const join = (link, who) => http('POST', `/api/share/${link}/join`, who.token);
    const role = async (who) => (await http('GET', B, who.token)).body.role;
    const conn = (inst, who) => [...(inst.rooms.rooms.get(t.board_id)?.conns.values() || [])].find((c) => c.user.id === who.id);
    const setRole = (who, r) => http('POST', `${B}/members`, t.owner_token, { user_id: who.id, role: r });
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const expire = (link) => pool.query("UPDATE share_links SET expires_at = now() - interval '1 second' WHERE token = $1", [link]);
    try {
      const [edit, comment] = [await makeLink('editor'), await makeLink('commenter')];
      // Ben is a viewer in the workspace, so the link lifts Ben on this board only while it works
      const W = `/api/workspaces/${(await http('GET', B, t.owner_token)).body.board.workspace_id}`;
      await http('POST', `${W}/members`, t.owner_token, { email: ben.email, role: 'viewer' });
      for (const who of [ana, ben, cat, dan]) await join(edit, who);
      await join(comment, cat);
      await join(edit, { token: t.owner_token }); // the owner trying their own link has not joined through it
      expect((await http('GET', L, t.owner_token)).body.links.find((l) => l.token === edit).joined).toBe(4);
      const listed = (await http('GET', `${B}/members`, t.owner_token)).body.members;
      expect(listed.find((m) => m.id === ana.id)).toMatchObject({ role: 'editor', via_link: true });
      expect(listed.filter((m) => m.via_link)).toHaveLength(4);
      // a role from the owner replaces the link's, lower or not, and outlives it
      await setRole(dan, 'commenter');
      expect(await role(dan)).toBe('commenter');

      const open = [await connect(syncA.port, t.board_id, ana.token), await connect(syncB.port, t.board_id, ben.token), await connect(syncB.port, t.board_id, dan.token)];
      const dans = conn(syncB, dan);
      expect([conn(syncA, ana).readOnly, conn(syncB, ben).readOnly]).toEqual([false, false]);
      await expire(edit); // nobody calls the api: both sync instances notice by themselves
      expect((await http('POST', `${B}/objects`, ana.token, { type: 'sticky' })).status).toBe(404);
      await until(() => !conn(syncA, ana) && conn(syncB, ben)?.readOnly === true);
      expect(conn(syncB, dan)).toBe(dans); // not even reconnected
      expect([await role(ana), await role(ben), await role(cat), await role(dan)]).toEqual([undefined, 'viewer', 'commenter', 'commenter']);
      expect((await http('GET', '/api/boards', ana.token)).body.boards).toEqual([]);

      // extending the link brings them back; revoking it is final and immediate
      await http('PATCH', `${L}/${edit}`, t.owner_token, { expires_in_days: 7 });
      expect([await role(ana), await role(ben), await role(cat)]).toEqual(['editor', 'editor', 'editor']);
      await until(() => conn(syncA, ana));
      await http('DELETE', `${L}/${edit}`, t.owner_token);
      expect([await role(ana), await role(ben), await role(cat)]).toEqual([undefined, 'viewer', 'commenter']);
      await until(() => !conn(syncA, ana), 1500);
      open.forEach(({ p }) => p.destroy());

      // removing someone who joined by link removes them, though the link goes on
      await http('DELETE', `${B}/members/${cat.id}`, t.owner_token);
      expect(await role(cat)).toBe(undefined);
    } finally { await pool.end(); }
  });

  it('a share link says what it offers without an account, and an ended one says why', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const L = `${B}/share-links`;
    const owner = (await http('GET', '/api/auth/me', t.owner_token)).body.user;
    const { title } = (await http('GET', B, t.owner_token)).body.board;
    const person = async (name) => (await http('POST', '/api/auth/register', null, { email: `${name}${Date.now()}@t.io`, password: 'secret12', name })).body.token;
    const [gia, hal] = await Promise.all(['gia', 'hal'].map(person));
    const makeLink = async (role) => (await http('POST', L, t.owner_token, { role })).body;
    const offer = async (token) => (await http('GET', `/api/share/${token}`)).body;
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const link = await makeLink('editor');
      expect(await offer(link.token)).toEqual({ state: 'working', role: 'editor', shared_by: owner.name, board_title: title, ends_at: link.expires_at });
      expect((await http('GET', '/api/share/nope')).body.error).toBe('invalid_link');

      expect((await http('POST', `/api/share/${link.token}/join`, gia)).body.joined).toBe(true);
      expect((await http('POST', `/api/share/${link.token}/join`, gia)).body.joined).toBe(false);
      await http('POST', `/api/share/${link.token}/join`, hal);
      expect((await http('GET', L, t.owner_token)).body.links[0].people.map((p) => p.name)).toEqual(['gia', 'hal']);
      expect((await http('GET', B, gia)).body.by_link).toEqual({ shared_by: owner.name, expires_at: link.expires_at });
      expect((await http('GET', B, t.editor_token)).body.by_link).toBe(null);
      // a role from the owner doesn't end, so there is nothing to warn about, and the link no longer counts
      const halId = (await http('GET', '/api/auth/me', hal)).body.user.id;
      await http('POST', `${B}/members`, t.owner_token, { user_id: halId, role: 'commenter' });
      expect((await http('GET', B, hal)).body.by_link).toBe(null);
      expect((await http('POST', `/api/share/${link.token}/join`, hal)).body).toEqual({ board_id: t.board_id, joined: false, limited_to: 'commenter' });
      const joined = async () => (await http('GET', L, t.owner_token)).body.links.find((l) => l.token === link.token).people.map((p) => [p.name, p.keeps]);
      expect(await joined()).toEqual([['gia', false]]);

      // people in the workspace keep their role there when the link ends, so they aren't locked out
      const wid = (await http('GET', B, t.owner_token)).body.board.workspace_id;
      const jon = await person('jon');
      await http('POST', `/api/workspaces/${wid}/members`, t.owner_token, { email: (await http('GET', '/api/auth/me', jon)).body.user.email, role: 'viewer' });
      expect((await http('POST', `/api/share/${link.token}/join`, jon)).body).toEqual({ board_id: t.board_id, joined: true });
      expect((await http('GET', B, jon)).body).toMatchObject({ role: 'editor', by_link: { shared_by: owner.name } });
      expect(await joined()).toEqual([['gia', false], ['jon', true]]);

      // moving the end reaches boards that are open, so they show the right time
      const { p } = await connect(syncA.port, t.board_id, gia);
      const closed = new Promise((done) => { p.on('connection-close', (ev) => done(ev?.code)); });
      await http('PATCH', `${L}/${link.token}`, t.owner_token, { expires_in_days: 1 });
      expect(await closed).toBe(4001);
      p.destroy();

      await pool.query("UPDATE share_links SET expires_at = now() - interval '1 hour' WHERE token = $1", [link.token]);
      const ended = await offer(link.token);
      expect(ended).toMatchObject({ state: 'expired', shared_by: owner.name });
      expect(ended).not.toHaveProperty('board_title'); // only for people who can open the board, or could
      expect((await http('GET', B, jon)).body).toMatchObject({ role: 'viewer', by_link: null });
      const out = await http('GET', B, gia);
      expect([out.status, out.body.error]).toEqual([404, 'link_ended']);
      expect(out.body.link).toEqual({ ...ended, board_title: title });
      expect((await http('GET', B, await person('ivy'))).body).toEqual({ error: 'not_found', message: 'Board not found' });

      // deleting an expired link doesn't change why it ended; revoking a working one does
      await http('DELETE', `${L}/${link.token}`, t.owner_token);
      expect(await offer(link.token)).toEqual(ended);
      const other = await makeLink('viewer');
      await http('DELETE', `${L}/${other.token}`, t.owner_token);
      const revoked = await offer(other.token);
      expect(revoked.state).toBe('revoked');
      expect(new Date(revoked.ends_at) <= Date.now() + 1000).toBe(true);

      await http('DELETE', B, t.owner_token);
      expect((await http('GET', `/api/share/${other.token}`)).status).toBe(404);
    } finally { await pool.end(); }
  });

  it('owners choose whether editors can create boards', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const wid = (await http('GET', `/api/boards/${t.board_id}`, t.owner_token)).body.board.workspace_id;
    const W = `/api/workspaces/${wid}`;
    const person = async (role) => {
      const { token, user } = (await http('POST', '/api/auth/register', null, { email: `${role}${Date.now()}@t.io`, password: 'secret12', name: role })).body;
      await http('POST', `${W}/members`, t.owner_token, { email: user.email, role });
      return token;
    };
    const [editor, commenter, second] = await Promise.all(['editor', 'commenter', 'owner'].map(person)); // a workspace can have more than one owner
    const create = async (token) => { const r = await http('POST', '/api/boards', token, { workspace_id: wid, title: 'New' }); return r.body.error || r.status; };
    const allow = (token, value) => http('PATCH', W, token, { editors_can_create: value });
    const setting = async (token) => (await http('GET', '/api/workspaces', token)).body.workspaces.find((w) => w.id === wid).editors_can_create;

    expect(await setting(editor)).toBe(true); // unless an owner says otherwise
    expect([await create(second), await create(editor), await create(commenter)]).toEqual([201, 201, 'forbidden']);
    expect((await allow(editor, false)).status).toBe(403);
    for (const bad of [undefined, null, 'no', 0]) expect((await allow(t.owner_token, bad)).status).toBe(400);
    expect((await allow(second, false)).status).toBe(200);
    expect(await setting(editor)).toBe(false);
    expect([await create(t.owner_token), await create(second), await create(editor), await create(commenter)]).toEqual([201, 201, 'only_owners_create', 'forbidden']);
    await allow(t.owner_token, true);
    expect(await create(editor)).toBe(201);
  });

  it('a workspace and a board have up to 3 owners', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const wid = (await http('GET', B, t.owner_token)).body.board.workspace_id;
    const people = [];
    for (const name of ['Ana', 'Ben', 'Cat', 'Dev', 'Eli']) {
      people.push((await http('POST', '/api/auth/register', null, { email: `${name}${Date.now()}@t.io`, password: 'secret12', name })).body.user);
    }
    const [ana, ben, cat, dev, eli] = people;
    const owner = (await http('GET', '/api/auth/me', t.owner_token)).body.user;
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

    for (const [path, table, key, group] of [[`/api/workspaces/${wid}`, 'workspace_members', 'workspace_id', wid], [B, 'board_members', 'board_id', t.board_id]]) {
      const set = async (p, role) => { const r = await http('POST', `${path}/members`, t.owner_token, { email: p.email, role }); return [r.status, r.body.error]; };
      const ownerIds = async () => (await pool.query(`SELECT user_id FROM ${table} WHERE ${key} = $1 AND role = 'owner'`, [group])).rows.map((r) => r.user_id).sort();
      const ids = (...who) => who.map((p) => p.id).sort();
      const ok = [201, undefined], full = [409, 'too_many_owners'];

      // the third and the fourth owner asked for at the same moment: only one gets in
      expect(await set(ana, 'owner'), path).toEqual(ok);
      const both = await Promise.all([set(ben, 'owner'), set(cat, 'owner')]);
      expect(both.map(([status]) => status).sort(), path).toEqual([201, 409]);
      for (const p of [ben, cat]) await set(p, 'editor');
      expect(await set(ben, 'owner'), path).toEqual(ok);
      expect(await set(cat, 'owner'), path).toEqual(full);
      expect(await set(ben, 'owner'), path).toEqual(ok); // already one of the three
      expect(await set(cat, 'commenter'), path).toEqual(ok);
      expect(await ownerIds(), path).toEqual(ids(owner, ana, ben));

      // a group with more owners than that, from before the limit, keeps them but gets no new ones
      await pool.query(`INSERT INTO ${table} (${key}, user_id, role) VALUES ($1,$2,'owner'), ($1,$3,'owner') ON CONFLICT (${key}, user_id) DO UPDATE SET role = 'owner'`, [group, cat.id, dev.id]);
      expect(await set(eli, 'owner'), path).toEqual(full);
      expect(await set(dev, 'editor'), path).toEqual(ok);
      expect(await set(dev, 'owner'), path).toEqual(full);
      expect(await ownerIds(), path).toEqual(ids(owner, ana, ben, cat));
      expect(await set(cat, 'editor'), path).toEqual(ok);

      // room for one: on the board, the workspace's three owners don't fill it up
      expect(await set(ana, 'editor'), path).toEqual(path === B ? [400, 'workspace_owner'] : ok);
      if (path !== B) expect(await set(ana, 'owner'), path).toEqual(ok);
    }

    // with three owners, handing over swaps one for another
    expect((await http('POST', `${B}/handover`, t.owner_token, { user_id: cat.id })).status).toBe(200);
    expect((await http('GET', B, t.owner_token)).body.role).toBe('owner'); // through the workspace
    await pool.end();
  });

  it('a workspace always has one admin owner, whom the other owners cannot lower or remove', async () => {
    const register = async (name) => (await http('POST', '/api/auth/register', null, { email: `${name}${Date.now()}@t.io`, password: 'secret12', name })).body;
    const [ana, ben, cat] = [await register('Ana'), await register('Ben'), await register('Cat')];
    const wid = (await http('POST', '/api/workspaces', ana.token, { name: 'Shared' })).body.id;
    const W = `/api/workspaces/${wid}`;
    const set = (by, p, role) => http('POST', `${W}/members`, by.token, { email: p.user.email, role });
    const admins = async () => (await http('GET', `${W}/members`, cat.token)).body.members.filter((m) => m.is_admin).map((m) => m.name);
    const mine = async (p) => (await http('GET', '/api/workspaces', p.token)).body.workspaces.find((w) => w.id === wid);
    await set(ana, ben, 'owner');
    await set(ana, cat, 'editor');
    expect(await admins()).toEqual(['Ana']);
    expect([(await mine(ana)).is_admin, (await mine(ben)).is_admin]).toEqual([true, false]);

    for (const role of ['editor', 'viewer']) expect((await set(ben, ana, role)).body.error).toBe('admin_owner');
    expect((await http('DELETE', `${W}/members/${ana.user.id}`, ben.token)).body.error).toBe('admin_owner');
    expect((await http('DELETE', W, ben.token)).status).toBe(403);
    expect((await mine(ana)).role).toBe('owner');

    // another owner handing over leaves the admin owner alone; the admin owner passes the role on
    expect((await http('POST', `${W}/handover`, ben.token, { user_id: cat.user.id })).status).toBe(200);
    expect(await admins()).toEqual(['Ana']);
    expect((await http('POST', `${W}/handover`, ana.token, { user_id: ben.user.id })).status).toBe(200);
    expect(await admins()).toEqual(['Ben']);
    expect([(await mine(ana)).role, (await mine(ben)).role, (await mine(cat)).role]).toEqual(['editor', 'owner', 'owner']);

    // a workspace from before: its creator if they still own it, otherwise the owner who has been here longest
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const { migrate } = await import('@mirro/shared/node');
    const upgrade = async () => { await pool.query('UPDATE workspaces SET admin_id = NULL WHERE id = $1', [wid]); await migrate(pool); };
    await upgrade();
    expect(await admins()).toEqual(['Ben']);
    await set(ben, ana, 'owner');
    await upgrade();
    expect(await admins()).toEqual(['Ana']);
    await pool.end();
    expect((await http('DELETE', W, ana.token)).status).toBe(200);
  });

  it('only the admin owner can delete a workspace, and its boards close for everyone', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const wid = (await http('GET', B, t.owner_token)).body.board.workspace_id;
    const W = `/api/workspaces/${wid}`;
    const kept = (await http('POST', '/api/workspaces', t.owner_token, { name: 'Another one' })).body.id;
    const keptBoard = (await http('POST', '/api/boards', t.owner_token, { workspace_id: kept, title: 'Stays' })).body.id;
    const { token: member, user } = (await http('POST', '/api/auth/register', null, { email: `member${Date.now()}@t.io`, password: 'secret12', name: 'Member' })).body;
    await http('POST', `${W}/members`, t.owner_token, { email: user.email, role: 'editor' });
    const link = (await http('POST', `${B}/share-links`, t.owner_token, { role: 'viewer' })).body.token;

    expect((await http('DELETE', W, member)).status).toBe(403);
    expect((await http('DELETE', W, t.editor_token)).status).toBe(404); // invited to the board only
    const open = [await connect(syncA.port, t.board_id, member), await connect(syncB.port, t.board_id, t.editor_token)];
    const conns = () => [syncA, syncB].flatMap((x) => [...(x.rooms.rooms.get(t.board_id)?.conns.values() || [])]);
    expect(conns()).toHaveLength(2);
    expect((await http('DELETE', W, t.owner_token)).status).toBe(200);
    await until(() => conns().length === 0);
    await new Promise((r) => setTimeout(r, 1000)); // they try to reconnect, and are refused
    expect(conns()).toHaveLength(0);
    open.forEach(({ p }) => p.destroy());

    for (const token of [t.owner_token, member, t.editor_token]) {
      for (const path of [B, `${B}/objects`, `${W}/boards`, `${W}/members`]) expect((await http('GET', path, token)).status, path).toBe(404);
    }
    expect((await http('POST', `/api/share/${link}/join`, member)).status).toBe(404);
    expect((await http('POST', '/api/boards', t.owner_token, { workspace_id: wid })).status).toBe(403);
    expect((await http('DELETE', W, t.owner_token)).status).toBe(404);
    expect((await http('GET', '/api/workspaces', t.owner_token)).body.workspaces.map((w) => w.id)).not.toContain(wid);
    expect((await http('GET', '/api/boards', t.editor_token)).body.boards).toEqual([]);
    expect((await http('GET', `/api/boards/${keptBoard}`, t.owner_token)).body.role).toBe('owner');
  });

  it('tracks devices on both sync instances and what still has to be pushed to each', async () => {
    const t = (await http('POST', '/api/eval/session')).body;
    const B = `/api/boards/${t.board_id}`;
    const status = async () => (await http('GET', `${B}/devices`, t.owner_token)).body;
    const find = (r, id) => r.devices.find((x) => x.device_id === id);
    const counts = async (total, online, upToDate, need) => {
      let r;
      await until(async () => {
        r = await status();
        return r.devices_total === total && r.devices_online === online && r.up_to_date === upToDate && r.need_push === need;
      }).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(r)}`); });
      return r;
    };
    expect((await http('GET', `${B}/devices`, t.editor_token)).status).toBe(403);
    await counts(0, 0, 0, 0);

    // one device per sync instance, plus a client that sends no device id
    const note = (await http('POST', `${B}/objects`, t.owner_token, { type: 'sticky', text: 'one' })).body.id;
    const laptop = await connect(syncA.port, t.board_id, t.owner_token, 'laptop');
    const phone = await connect(syncB.port, t.board_id, t.editor_token, 'phone');
    const plain = await connect(syncB.port, t.board_id, t.viewer_token);
    await counts(3, 3, 3, 0);
    plain.p.destroy(); // only counted while connected
    await counts(2, 2, 2, 0);

    // the phone leaves; a deletion made meanwhile is what it is missing
    phone.p.destroy();
    await counts(2, 1, 2, 0);
    await http('DELETE', `${B}/objects/${note}`, t.owner_token);
    const behind = find(await counts(2, 1, 1, 1), 'phone');
    expect(behind).toMatchObject({ online: false, needs_push: true });
    expect(behind.bytes_to_push).toBeGreaterThan(0);

    // it comes back through the other instance and catches up
    await connect(syncA.port, t.board_id, t.editor_token, 'phone');
    await counts(2, 2, 2, 0);

    // still connected but not receiving (a stalled network) is reported as behind
    laptop.p.ws._socket.pause();
    await http('POST', `${B}/objects`, t.owner_token, { type: 'sticky', text: 'two' });
    expect(find(await counts(2, 2, 1, 1), 'laptop')).toMatchObject({ online: true, needs_push: true });
    laptop.p.ws._socket.resume();
    await counts(2, 2, 2, 0);

    // a device whose heartbeat stopped (its sync instance died) is not shown as online
    await api.pool.query("UPDATE board_devices SET last_seen_at = now() - interval '2 minutes' WHERE board_id = $1 AND device_id = 'laptop'", [t.board_id]);
    await counts(2, 1, 2, 0);

    // nothing should be pushed to someone who lost access
    const editor = (await http('GET', `${B}/members`, t.owner_token)).body.members.find((m) => m.role === 'editor');
    await http('DELETE', `${B}/members/${editor.id}`, t.owner_token);
    expect(find(await counts(1, 0, 1, 0), 'phone')).toBeUndefined();
  });

  it('Better Auth: cookie sign-up becomes a Mirro user, providers switch on by env, accounts can be linked', async () => {
    const email = `ba${Date.now()}@t.io`;
    const hdr = { 'content-type': 'application/json', origin: base };
    const up = await fetch(`${base}/api/ba/sign-up/email`, { method: 'POST', headers: hdr, body: JSON.stringify({ email, password: 'password12', name: 'Bea' }) });
    expect(up.status).toBe(200);
    const cookie = up.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const tok = await (await fetch(`${base}/api/auth/token`, { headers: { cookie } })).json();
    expect(tok.user.email).toBe(email);
    // the Mirro token works with the normal API and the new user has a workspace
    expect((await http('GET', '/api/workspaces', tok.token)).body.workspaces).toHaveLength(1);
    expect((await http('GET', '/api/auth/providers')).body.providers.map((p) => p.id)).toEqual(['github']);
    const accounts = await (await fetch(`${base}/api/ba/list-accounts`, { headers: { cookie } })).json();
    expect(accounts.map((a) => a.providerId)).toEqual(['credential']);
    const link = await (await fetch(`${base}/api/ba/link-social`, { method: 'POST', headers: { ...hdr, cookie }, body: JSON.stringify({ provider: 'github', callbackURL: '/#/account' }) })).json();
    expect(link.url).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?.*client_id=test-gh/);
    // google has no keys, so it is off
    const g = await fetch(`${base}/api/ba/sign-in/social`, { method: 'POST', headers: hdr, body: JSON.stringify({ provider: 'google' }) });
    expect(g.status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${base}/api/auth/token`)).status).toBe(401);
  });
});
