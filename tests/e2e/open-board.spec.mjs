// How a board link opens: everything it needs is asked for at once, and nothing is left
// running when the board can't be opened.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

const session = async (request) => (await request.post('/api/eval/session')).json();
const live = (page) => expect(page.locator('.status')).toHaveText('Live');
const boardSockets = (page) => {
  const seen = [];
  page.on('websocket', (ws) => { if (/\/sync\/b_/.test(ws.url())) seen.push(ws); });
  return seen;
};
/** Hold back the answers to one request until told to let them go. */
async function hold(page, url) {
  let letGo;
  const gate = new Promise((r) => { letGo = r; });
  await page.route(url, async (route) => { await gate; await route.continue(); });
  return letGo;
}

test('a board link connects while the sign-in is still being checked, and uses that one connection', async ({ browser, request }) => {
  const s = await session(request);
  await request.post(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.owner_token}` }, data: { type: 'sticky', text: 'already here' } });
  const page = await (await browser.newContext()).newPage();
  const sockets = boardSockets(page);
  const asked = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/boards/${s.board_id}`) asked.push(r); });
  const letSignInGo = await hold(page, '**/api/auth/me');

  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await expect.poll(() => [sockets.length, asked.length]).toEqual([1, 1]);
  await page.waitForTimeout(500); // the objects have arrived before the page has anywhere to show them
  await expect(page.getByText('Loading…')).toBeVisible();

  letSignInGo();
  await live(page);
  await expect.poll(() => page.evaluate(() => [...window.mirro.store.cache.values()].map((o) => o.text))).toEqual(['already here']);
  // and it is a normal connection: an edit is saved, and opening took no second one
  await page.evaluate(() => window.mirro.store.create({ type: 'sticky', text: 'new' }));
  await expect.poll(async () => (await (await request.get(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.viewer_token}` } })).json()).objects.length).toBe(2);
  expect([sockets.length, asked.length]).toEqual([1, 1]);
  await page.context().close();
});

test('a board opened from the home page, or from another board, connects once', async ({ browser, request }) => {
  const s = await session(request);
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await live(page);
  const { workspaces } = await (await request.get('/api/workspaces', { headers: { authorization: `Bearer ${s.owner_token}` } })).json();
  const { id: other } = await (await request.post('/api/boards', { headers: { authorization: `Bearer ${s.owner_token}` }, data: { workspace_id: workspaces[0].id, title: 'Other board' } })).json();
  const shown = () => page.evaluate(() => window.mirro.store.boardId);

  for (const steps of [['/', s.board_id], [other], [s.board_id]]) {
    const sockets = boardSockets(page);
    for (const to of steps) {
      await page.evaluate((h) => { location.hash = h; }, to === '/' ? '/' : `/b/${to}`);
      if (to === '/') await expect(page.locator('.status')).toHaveCount(0);
    }
    await live(page);
    await expect.poll(shown).toBe(steps.at(-1));
    await page.waitForTimeout(300);
    expect(sockets.length).toBe(1);
    expect(sockets[0].isClosed()).toBe(false);
  }
  // a link to a comment on the board that is already open must not connect again
  const sockets = boardSockets(page);
  await page.evaluate((id) => { location.hash = `/b/${id}?comment=c_1`; }, s.board_id);
  await page.waitForTimeout(500);
  expect(sockets.length).toBe(0);
  await live(page);
  await page.context().close();
});

test('a board link that can not be opened stops trying', async ({ browser, request }) => {
  const s = await session(request);
  const stranger = await session(request);
  for (const [token, heading] of [['not.a.token', 'Sign in to Mirro'], [stranger.owner_token, "This board can't be opened"]]) {
    const page = await (await browser.newContext()).newPage();
    const sockets = boardSockets(page);
    await page.goto(`/#/b/${s.board_id}?token=${token}`);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await page.waitForTimeout(500);
    const tries = sockets.length;
    await page.waitForTimeout(5000);
    expect(sockets.length).toBe(tries);
    await page.context().close();
  }
});

test('a board link opened while the server is away opens once it is back', async ({ browser, request }) => {
  const s = await session(request);
  const page = await (await browser.newContext()).newPage();
  await page.route('**/api/**', (route) => route.abort());
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await expect(page.getByText("Can't reach Mirro right now")).toBeVisible();
  await page.unroute('**/api/**');
  await live(page);
  await page.context().close();
});

test('path-style links sign in with their token too', async ({ browser, request }) => {
  const s = await session(request);
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/b/${s.board_id}?token=${s.editor_token}`);
  await live(page);
  expect(await page.evaluate(() => window.mirro.store.role)).toBe('editor');
  expect(page.url()).not.toContain('token');
  await page.context().close();
});
