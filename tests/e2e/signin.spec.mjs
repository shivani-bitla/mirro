// Who a tab is signed in as: your own sign-in, ?token= links, and an api that is briefly down.
import { test, expect } from '@playwright/test';

const evalSession = async (request) => (await request.post('/api/eval/session')).json();
const boardAs = async (page) => {
  await page.waitForFunction(() => window.mirro?.store?.synced, null, { timeout: 15_000 });
  return page.evaluate(() => `${window.mirro.store.user.name.split(' ')[0]}, ${window.mirro.store.role}`);
};

async function ownSignIn(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/');
  const r = await ctx.request.post('/api/ba/sign-up/email', {
    headers: { origin: new URL(page.url()).origin },
    data: { email: `ana${Date.now()}@t.io`, password: 'password12', name: 'Ana' },
  });
  expect(r.status()).toBe(200);
  await page.reload();
  await expect(page.locator('.account-row')).toContainText('Ana');
  return { ctx, page };
}

test('a token link signs in only its own tab, and signing out there leaves your own sign-in', async ({ browser, request }) => {
  const { ctx, page } = await ownSignIn(browser);
  const s = await evalSession(request);
  const [owner, viewer] = [await ctx.newPage(), await ctx.newPage()];
  await owner.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await viewer.goto(`/#/b/${s.board_id}?token=${s.viewer_token}`);
  // side by side, and each still itself after a refresh
  for (const again of [false, true]) {
    if (again) await Promise.all([owner.reload(), viewer.reload(), page.reload()]);
    expect(await boardAs(owner)).toBe('Owner, owner');
    expect(await boardAs(viewer)).toBe('Viewer, viewer');
    await expect(page.locator('.account-row')).toContainText('Ana');
  }
  // the board belongs to the link's user, and the page says who you are instead of only refusing
  await page.goto(`/#/b/${s.board_id}`);
  await expect(page.getByText("You're signed in as Ana")).toBeVisible();

  await viewer.getByLabel('Your account').click();
  await viewer.getByRole('button', { name: 'Sign out' }).click();
  await expect(viewer.locator('.account-row')).toContainText('Ana');
  await page.goto('/');
  await page.reload();
  await expect(page.locator('.account-row')).toContainText('Ana');
  await ctx.close();
});

test('a visitor with only a link can open more tabs, until they sign out', async ({ browser, request }) => {
  const ctx = await browser.newContext();
  const [page, second] = [await ctx.newPage(), await ctx.newPage()];
  const s = await evalSession(request);
  await page.goto(`/#/b/${s.board_id}?token=${s.editor_token}`);
  expect(await boardAs(page)).toBe('Editor, editor');
  await second.goto(`/#/b/${s.board_id}`);
  expect(await boardAs(second)).toBe('Editor, editor');
  await page.getByLabel('Your account').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Mirro' })).toBeVisible();
  await ctx.close();
});

test('refreshing while the api is down does not sign you out', async ({ browser }) => {
  const { ctx, page } = await ownSignIn(browser);
  await ctx.clearCookies(); // only the saved token is left to recover from
  let down = true;
  await page.route('**/api/**', (route) => (down ? route.fulfill({ status: 502 }) : route.continue()));
  await page.reload();
  await expect(page.getByText("Can't reach Mirro right now")).toBeVisible();
  down = false;
  await expect(page.locator('.account-row')).toContainText('Ana', { timeout: 10_000 });
  await ctx.close();
});
