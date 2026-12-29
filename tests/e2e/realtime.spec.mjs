// End-to-end: several real browsers editing one board at once, plus REST writes,
// offline edits, AI undo and a 2,000-object load. Run against a live stack:
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

async function evalSession(request) {
  const r = await request.post('/api/eval/session');
  expect(r.status()).toBe(201);
  return r.json();
}

async function openBoard(browser, s, role) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s[`${role}_token`]}`);
  await page.waitForFunction(() => window.mirro?.store?.synced);
  return { ctx, page };
}

const count = (page) => page.evaluate(() => window.mirro.store.cache.size);
const texts = (page) => page.evaluate(() => [...window.mirro.store.cache.values()].map((o) => o.text).sort());

test('6 browsers + REST editing concurrently converge with no lost edits', async ({ browser, request }) => {
  const s = await evalSession(request);
  const clients = [];
  for (let i = 0; i < 6; i++) clients.push(await openBoard(browser, s, i % 2 ? 'editor' : 'owner'));
  const PER = 15;
  // every browser creates notes through the UI while REST clients hammer the API
  // zoom out so each browser gets its own strip of empty canvas (sticky = 40px)
  for (const { page } of clients) await page.evaluate(() => { const c = window.mirro.ctl; c.cam = { x: 0, y: 0, zoom: 0.2 }; c.camChanged(); });
  const ui = clients.map(({ page }, i) => (async () => {
    for (let k = 0; k < PER; k++) {
      await page.mouse.dblclick(120 + k * 50, 220 + i * 60);
      await page.keyboard.type(`b${i}-${k}`);
      await page.keyboard.press('Escape');
    }
  })());
  const rest = Array.from({ length: 40 }, (_, k) => request.post(`/api/boards/${s.board_id}/objects`, {
    headers: { authorization: `Bearer ${k % 2 ? s.editor_token : s.owner_token}` },
    data: { type: 'sticky', x: 2000 + k * 10, y: 0, w: 100, h: 100, text: `rest-${k}` },
  }));
  await Promise.all([...ui, ...rest]);
  const expected = 6 * PER + 40;
  for (const { page } of clients) await expect.poll(() => count(page), { timeout: 15000 }).toBe(expected);
  const api = await (await request.get(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.viewer_token}` } })).json();
  expect(api.objects.length).toBe(expected);
  const ref = await texts(clients[0].page);
  for (const { page } of clients) expect(await texts(page)).toEqual(ref);
  expect(ref.filter((t) => t.startsWith('b')).length).toBe(6 * PER);
  for (const c of clients) await c.ctx.close();
});

test('the owner picks when a share link expires, and revoking it closes the boards of people who used it', async ({ browser, request }) => {
  const s = await evalSession(request);
  const { ctx, page } = await openBoard(browser, s, 'owner');
  const links = async () => (await (await request.get(`/api/boards/${s.board_id}/share-links`, { headers: { authorization: `Bearer ${s.owner_token}` } })).json()).links;
  const daysLeft = async () => Math.round((new Date((await links())[0]?.expires_at) - Date.now()) / 86400_000);
  await page.getByRole('button', { name: 'Share' }).click();
  await page.getByLabel('How long the link works').selectOption({ label: 'for 30 days' });
  await page.getByRole('button', { name: 'Create link' }).click();
  const row = page.locator('.links li');
  await expect(row).toContainText('30 days left. Nobody has joined with it yet.');
  expect(await daysLeft()).toBe(30);
  await row.getByRole('button', { name: 'Change end date' }).click();
  await page.getByLabel('Date and time').fill(await page.evaluate(() => { // a day from now, in the browser's own time zone
    const d = new Date(Date.now() + 86400_000);
    return new Date(d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }));
  await page.getByRole('button', { name: 'Set end time' }).click();
  await expect(row).toContainText('24 hours left');
  expect(await daysLeft()).toBe(1);

  const { token } = await (await request.post('/api/auth/register', { data: { email: `guest${Date.now()}@t.io`, password: 'secret12', name: 'Guest' } })).json();
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`/#/s/${(await links())[0].token}?token=${token}`);
  await expect(guest.locator('.status')).toHaveText('Live');
  await page.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'Share' }).click();
  const people = page.locator('.people:not(.links) li', { hasText: 'Guest' });
  await expect(people).toContainText('By link, 24 hours left');
  await expect(row).toContainText('Guest joined, and loses access when it ends.');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('dialog', { name: 'Revoke this link?' }).getByRole('button', { name: 'Revoke link' }).click();
  await expect(guest.getByRole('heading', { name: /^Your access to Eval board .* has ended$/ })).toBeVisible();
  await expect(people).toHaveCount(0);
  await guest.context().close();
  await ctx.close();
});

test('concurrent moves of the same object and REST patches converge', async ({ browser, request }) => {
  const s = await evalSession(request);
  const { id } = await (await request.post(`/api/boards/${s.board_id}/objects`, {
    headers: { authorization: `Bearer ${s.owner_token}` }, data: { type: 'rect', x: 0, y: 0, w: 100, h: 100, text: 'shared' },
  })).json();
  const a = await openBoard(browser, s, 'owner');
  const b = await openBoard(browser, s, 'editor');
  await Promise.all([
    a.page.evaluate((oid) => { for (let i = 0; i < 50; i++) window.mirro.store.update(oid, { x: i }); }, id),
    b.page.evaluate((oid) => { for (let i = 0; i < 50; i++) window.mirro.store.update(oid, { y: i * 2 }); }, id),
    request.patch(`/api/boards/${s.board_id}/objects/${id}`, { headers: { authorization: `Bearer ${s.editor_token}` }, data: { text: 'patched', fill: '#ff0000' } }),
  ]);
  const read = (p) => p.evaluate((oid) => window.mirro.store.get(oid), id);
  // both replicas must hold the identical object (compare fresh reads every poll)
  await expect.poll(async () => JSON.stringify(await read(a.page)) === JSON.stringify(await read(b.page)), { timeout: 10000 }).toBe(true);
  const o = await read(a.page);
  // different fields never clobber each other
  expect([o.x, o.y, o.text, o.fill]).toEqual([49, 98, 'patched', '#ff0000']);
  await a.ctx.close(); await b.ctx.close();
});

test('offline edits are kept and merge on reconnect', async ({ browser, request }) => {
  const s = await evalSession(request);
  const a = await openBoard(browser, s, 'owner');
  const b = await openBoard(browser, s, 'editor');
  await a.ctx.setOffline(true);
  await a.page.evaluate(() => window.mirro.store.provider.disconnect());
  await a.page.evaluate(() => { for (let i = 0; i < 5; i++) window.mirro.store.create({ type: 'sticky', x: i * 220, y: 0, text: `offline-${i}` }); });
  await b.page.evaluate(() => { for (let i = 0; i < 5; i++) window.mirro.store.create({ type: 'sticky', x: i * 220, y: 300, text: `online-${i}` }); });
  await a.page.waitForTimeout(500);
  expect(await count(a.page)).toBe(5);
  await a.ctx.setOffline(false);
  await a.page.evaluate(() => window.mirro.store.provider.connect());
  await expect.poll(() => count(a.page), { timeout: 15000 }).toBe(10);
  await expect.poll(() => count(b.page), { timeout: 15000 }).toBe(10);
  await a.ctx.close(); await b.ctx.close();
});

test('viewer cannot change the board even by sending raw CRDT updates', async ({ browser, request }) => {
  const s = await evalSession(request);
  const v = await openBoard(browser, s, 'viewer');
  const o = await openBoard(browser, s, 'owner');
  // bypass the read-only UI and write to the doc directly
  await v.page.evaluate(() => { window.mirro.store.readOnly = false; window.mirro.store.create({ type: 'sticky', text: 'sneaky' }); });
  await o.page.evaluate(() => window.mirro.store.create({ type: 'sticky', text: 'legit' }));
  await o.page.waitForTimeout(1500);
  expect(await texts(o.page)).toEqual(['legit']);
  const r = await request.post(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.viewer_token}` }, data: { type: 'sticky' } });
  expect(r.status()).toBe(403);
  await v.ctx.close(); await o.ctx.close();
});

test('AI result syncs to everyone and Ctrl+Z undoes it for everyone', async ({ browser, request }) => {
  const s = await evalSession(request);
  const H = { authorization: `Bearer ${s.editor_token}` };
  const a = await openBoard(browser, s, 'editor');
  const b = await openBoard(browser, s, 'owner');
  const r = await a.page.evaluate(async ({ bid }) => {
    const res = await fetch(`/api/boards/${bid}/ai/diagram`, { method: 'POST', headers: { authorization: `Bearer ${sessionStorage.getItem('mirro.token')}`, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'architecture of a URL shortener', x: 0, y: 0 }) });
    return res.json();
  }, { bid: s.board_id });
  let job;
  await expect.poll(async () => { job = await (await request.get(`/api/ai/jobs/${r.job_id}`, { headers: H })).json(); return job.status; }, { timeout: 60000 }).toBe('done');
  await expect.poll(() => count(b.page), { timeout: 10000 }).toBeGreaterThan(5);
  const n = await count(b.page);
  await a.page.locator('canvas').click({ position: { x: 5, y: 5 } });
  await a.page.keyboard.press('Control+z');
  await expect.poll(() => count(b.page), { timeout: 10000 }).toBe(0);
  await a.page.keyboard.press('Control+Shift+z');
  await expect.poll(() => count(b.page), { timeout: 10000 }).toBe(n);
  await a.ctx.close(); await b.ctx.close();
});

test('a 2,000 object board loads in under 2 seconds', async ({ browser, request }) => {
  const s = await evalSession(request);
  const seed = await openBoard(browser, s, 'owner');
  await seed.page.evaluate(() => {
    const items = [];
    for (let i = 0; i < 2000; i++) items.push({ type: i % 7 ? 'sticky' : 'rect', x: (i % 50) * 230, y: Math.floor(i / 50) * 230, w: 200, h: 200, text: `Note number ${i}` });
    window.mirro.store.insert(items);
  });
  await expect.poll(async () => (await (await request.get(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.viewer_token}` } })).json()).objects.length, { timeout: 15000 }).toBe(2000);
  await seed.ctx.close();
  // fresh browser, no IndexedDB cache: measure until all 2,000 objects are rendered
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`/#/b/${s.board_id}?token=${s.viewer_token}`);
  await page.waitForFunction(() => window.mirro?.store?.cache.size === 2000, null, { timeout: 10000 });
  await page.waitForFunction(() => window.mirro.ctl.stats.drawn > 0);
  const ms = Date.now() - t0;
  console.log(`2,000-object board ready in ${ms} ms`);
  expect(ms).toBeLessThan(2000);
  // panning: average frame time at full zoom-out must stay well under 16 ms
  const frame = await page.evaluate(async () => {
    const ctl = window.mirro.ctl;
    ctl.zoomToFit();
    const times = [];
    for (let i = 0; i < 60; i++) {
      ctl.cam.x += 10; ctl.dirty = true;
      const t = performance.now(); ctl.render(); times.push(performance.now() - t);
    }
    return times.reduce((a, b) => a + b) / times.length;
  });
  console.log(`avg frame ${frame.toFixed(2)} ms at 2,000 objects`);
  expect(frame).toBeLessThan(16);
  await ctx.close();
});

test('a mention reaches the bell at once, on a board and on the home page, and after a lost connection', async ({ browser, request }) => {
  const s = await evalSession(request);
  const as = (role) => ({ headers: { authorization: `Bearer ${s[`${role}_token`]}` } });
  const owner = (await (await request.get(`/api/boards/${s.board_id}/members`, as('owner'))).json()).members.find((m) => m.role === 'owner');
  const mention = (body) => request.post(`/api/boards/${s.board_id}/comments`, { ...as('commenter'), data: { body: `@${owner.handle} ${body}` } });

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  let bell; // the page's end of its bell connection
  await page.routeWebSocket(/\/sync\/me\/notifications/, (ws) => { bell = ws; ws.connectToServer(); });
  const badge = page.locator('.badge');
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await expect.poll(() => Boolean(bell)).toBe(true);
  await page.waitForTimeout(500); // let the first load finish, so that only the bell can explain the change

  // without the push, the badge would take up to 10 seconds
  await mention('one');
  await expect(badge).toHaveText('1', { timeout: 1500 });
  await expect(page.locator('.thread', { hasText: 'one' })).toBeVisible({ timeout: 1500 });

  await page.goto('/#/');
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
  await page.waitForTimeout(500);
  await mention('two');
  await expect(badge).toHaveText('2', { timeout: 1500 });

  // what was missed while disconnected shows up on reconnecting
  await bell.close();
  await mention('three');
  await expect(badge).toHaveText('3', { timeout: 5000 });
  await page.waitForTimeout(500);
  await mention('four');
  await expect(badge).toHaveText('4', { timeout: 1500 });
  await ctx.close();
});

test('everyone on a board sees comments change at once, without asking for them over and over', async ({ browser, request }) => {
  const s = await evalSession(request);
  const as = (role) => ({ headers: { authorization: `Bearer ${s[`${role}_token`]}` } });
  const comments = `/api/boards/${s.board_id}/comments`;
  const say = async (body, parent_id) => (await (await request.post(comments, { ...as('commenter'), data: { body, parent_id } })).json()).comment.id;

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  let board, asked = 0; // the page's end of its board connection, and how often it fetches the comments
  await page.routeWebSocket((url) => url.pathname === `/sync/${s.board_id}`, (ws) => { board = ws; ws.connectToServer(); });
  page.on('request', (r) => { if (r.url().endsWith(comments)) asked++; });
  await page.goto(`/#/b/${s.board_id}?token=${s.viewer_token}`); // a viewer nobody mentions
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await page.waitForTimeout(500);

  asked = 0;
  const thread = page.locator('.thread');
  const id = await say('first');
  await expect(thread.filter({ hasText: 'first' })).toBeVisible({ timeout: 1500 });
  await say('a reply', id);
  await expect(thread.filter({ hasText: 'a reply' })).toBeVisible({ timeout: 1500 });
  await request.patch(`${comments}/${id}`, { ...as('commenter'), data: { resolved: true } });
  await expect(thread).toHaveCount(0, { timeout: 1500 });
  await page.waitForTimeout(6000);
  expect(asked).toBe(3); // once for each change, and never while nothing happens

  // what was missed while disconnected shows up on reconnecting
  await board.close();
  await say('missed');
  await expect(thread.filter({ hasText: 'missed' })).toBeVisible({ timeout: 5000 });
  await ctx.close();
});

test('a notification jumps to its comment, on a first visit and on a board that is already open', async ({ browser, request }) => {
  const s = await evalSession(request);
  const as = (role) => ({ headers: { authorization: `Bearer ${s[`${role}_token`]}` } });
  const add = async (x, text) => (await (await request.post(`/api/boards/${s.board_id}/objects`, { ...as('owner'), data: { type: 'sticky', x, y: 0, w: 200, h: 200, text } })).json()).id;
  const near = await add(0, 'near');
  const far = await add(9000, 'far away');
  const owner = (await (await request.get(`/api/boards/${s.board_id}/members`, as('owner'))).json()).members.find((m) => m.role === 'owner');
  const comment = (body, object_id) => request.post(`/api/boards/${s.board_id}/comments`, { ...as('commenter'), data: { body: `@${owner.handle} ${body}`, object_id } });
  await comment('look at this note', far);
  await comment('about the whole board');

  const { ctx, page } = await openBoard(browser, s, 'owner');
  const box = page.locator('.comment-box');
  const farOnScreen = () => page.evaluate((id) => {
    const { ctl, store } = window.mirro;
    const o = store.get(id), p = ctl.toScreen(o.x + o.w / 2, o.y + o.h / 2);
    return p.x > 0 && p.x < ctl.w && p.y > 0 && p.y < ctl.h;
  }, far);
  const openNotification = async (text) => {
    await page.getByRole('button', { name: /^Notifications/ }).click();
    await page.locator('.notif-item', { hasText: text }).click();
  };
  const lookElsewhere = async () => {
    await page.getByRole('tab', { name: 'History' }).click();
    await page.evaluate((id) => window.mirro.ctl.focusObject(id), near);
    expect(await farOnScreen()).toBe(false);
  };

  // twice, because clicking the same notification again must work too
  for (let i = 0; i < 2; i++) {
    await lookElsewhere();
    await openNotification('look at this note');
    await expect.poll(farOnScreen).toBe(true); // the box may still be open from the first time
    await expect(box).toContainText('look at this note');
  }
  // a comment on the whole board has no spot to jump to: show the list
  await lookElsewhere();
  await openNotification('about the whole board');
  await expect(page.locator('.thread', { hasText: 'about the whole board' })).toBeVisible();

  // a notification from another board opens that board, at the comment
  const ws = (await (await request.get('/api/workspaces', as('owner'))).json()).workspaces[0];
  const other = (await (await request.post('/api/boards', { ...as('owner'), data: { workspace_id: ws.id, title: 'Other board' } })).json()).id;
  const members = (await (await request.get(`/api/boards/${s.board_id}/members`, as('owner'))).json()).members;
  await request.post(`/api/boards/${other}/members`, { ...as('owner'), data: { user_id: members.find((m) => m.role === 'commenter').id, role: 'commenter' } });
  const { id: note } = await (await request.post(`/api/boards/${other}/objects`, { ...as('owner'), data: { type: 'sticky', x: 5000, y: 0, text: 'elsewhere' } })).json();
  await request.post(`/api/boards/${other}/comments`, { ...as('commenter'), data: { body: `@${owner.handle} over here`, object_id: note } });
  await page.reload();
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await openNotification('over here');
  await expect(box).toContainText('over here');
  await expect(box).toContainText('On elsewhere');
  expect(await page.evaluate(() => window.mirro.store.boardId)).toBe(other);
  expect(new URL(page.url()).hash).toBe(`#/b/${other}`);
  await ctx.close();

  // first visit in a fresh browser: nothing is cached, so the note arrives after the page opens
  const fresh = await browser.newContext();
  const first = await fresh.newPage();
  const [{ id: about }] = (await (await request.get(`/api/boards/${s.board_id}/comments`, as('owner'))).json()).comments;
  await first.goto(`/#/b/${s.board_id}?comment=${about}&focus=${far}&token=${s.owner_token}`);
  await expect(first.locator('.comment-box')).toContainText('look at this note');
  // a link to an object alone selects it
  await first.goto(`/#/b/${s.board_id}?focus=${near}`);
  await expect.poll(() => first.evaluate(() => [...window.mirro.ctl.selection])).toEqual([near]);
  await fresh.close();
});

test('a board link with a token wins over an earlier sign-in in the same browser', async ({ browser, request }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/');
  const signUp = await ctx.request.post('/api/ba/sign-up/email', {
    headers: { origin: new URL(page.url()).origin },
    data: { email: `someone${Date.now()}@t.io`, password: 'password12', name: 'Someone' },
  });
  expect(signUp.status()).toBe(200);
  const openAs = async (tab, s, role) => {
    await tab.goto(`/#/b/${s.board_id}?token=${s[`${role}_token`]}`);
    await tab.waitForFunction((id) => window.mirro?.store?.synced && window.mirro.store.boardId === id, s.board_id, { timeout: 10_000 });
    return tab.evaluate(() => `${window.mirro.store.user.name.split(' ')[0]}, ${window.mirro.store.role}`);
  };
  // the session cookie is still there, but this tab's own token is missing or no longer valid
  for (const stale of [null, 'expired']) {
    await page.evaluate((t) => (t ? localStorage.setItem('mirro.token', t) : localStorage.removeItem('mirro.token')), stale);
    const tab = await ctx.newPage();
    expect(await openAs(tab, await evalSession(request), 'editor')).toBe('Editor, editor');
    // and again in a tab that already has a board open
    expect(await openAs(tab, await evalSession(request), 'viewer')).toBe('Viewer, viewer');
    await tab.close();
  }
  await ctx.close();
});
