// A tab left open across a deploy: its old code can't reach the sync server any more.
import { test, expect } from '@playwright/test';

test('a stale tab loads the new version by itself and its unsent edits are kept', async ({ page, request }) => {
  const s = await (await request.post('/api/eval/session')).json();
  let oldCode = true;
  await page.routeWebSocket(/\/sync\//, (ws) => { if (oldCode) ws.close(); else ws.connectToServer(); });
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await page.waitForFunction(() => window.mirro?.store);
  await page.evaluate(() => window.mirro.store.create({ type: 'sticky', x: 0, y: 0, text: 'written while stuck' }));
  const saved = async () => (await (await request.get(`/api/boards/${s.board_id}/objects`, { headers: { authorization: `Bearer ${s.viewer_token}` } })).json()).objects.map((o) => o.text);
  expect(await saved()).toEqual([]);

  // a new version is deployed: the page now names a different script
  await page.route((url) => url.pathname === '/', async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace(/index-[\w-]+\.js/, 'index-newer.js') });
  });
  const reloaded = page.waitForEvent('load', { timeout: 40_000 });
  await page.evaluate(() => window.mirro.store.provider.disconnect()); // the old code never gets through
  oldCode = false;
  await reloaded;
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await expect.poll(saved, { timeout: 10_000 }).toEqual(['written while stuck']);
});
