// An open tab must stay quiet: no request that triggers itself, and no endless retries.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

async function openBoard(browser, request, role) {
  const s = await (await request.post('/api/eval/session')).json();
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s[`${role}_token`]}`);
  await expect(page.locator('.status')).toHaveText('Live');
  const asOwner = (method, path) => request.fetch(`/api/boards/${s.board_id}${path}`, { method, headers: { authorization: `Bearer ${s.owner_token}` } });
  const { sub: id } = JSON.parse(Buffer.from(s[`${role}_token`].split('.')[1], 'base64url'));
  return { page, asOwner, id };
}

/** How many times the page asks for something that matches, from now on. */
function counter(page, event, pattern) {
  const seen = { count: 0 };
  page.on(event, (x) => { if (pattern.test(x.url())) seen.count++; });
  return seen;
}

test('the AI panel asks for its jobs every few seconds, not nonstop, and still follows a running job', async ({ browser, request }) => {
  const { page } = await openBoard(browser, request, 'owner');
  const asked = counter(page, 'request', /\/ai\/jobs$/);
  await page.getByRole('tab', { name: 'AI facilitator' }).click();
  await page.waitForTimeout(6000);
  expect(asked.count).toBeGreaterThanOrEqual(2); // when it opens, and 4 s later
  expect(asked.count).toBeLessThanOrEqual(3);
  await page.getByRole('button', { name: 'Draw diagram' }).click();
  await expect(page.locator('.jstatus.done')).toBeVisible({ timeout: 10_000 });
});

test('a board that can no longer be opened stops trying to connect', async ({ browser, request }) => {
  const [open, away] = await Promise.all([openBoard(browser, request, 'viewer'), openBoard(browser, request, 'editor')]);
  const refused = (page) => page.getByRole('heading', { name: "This board can't be opened" });

  // one person is removed with the board open, the other while their network is down
  await away.page.context().setOffline(true); // refuses new connections, but leaves the open one
  await away.page.evaluate(() => window.mirro.store.provider.ws.close());
  await expect(away.page.locator('.status')).not.toHaveText('Live');
  for (const { asOwner, id } of [open, away]) expect((await asOwner('DELETE', `/members/${id}`)).status()).toBe(200);
  await expect(refused(open.page)).toBeVisible();
  await away.page.waitForTimeout(1000);
  await expect(refused(away.page)).toBeHidden(); // offline is not a reason to give up
  await away.page.context().setOffline(false);
  await expect(refused(away.page)).toBeVisible({ timeout: 30_000 });

  const tries = [open, away].map(({ page }) => counter(page, 'websocket', /\/sync\/b_/));
  await open.page.waitForTimeout(9000); // it used to try every 4 s
  expect(tries.map((t) => t.count)).toEqual([0, 0]);
});
