// Handing over a board and a workspace, and removing someone, through the interface.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

test('owners hand over boards and workspaces, and can remove people', async ({ browser, request }) => {
  const call = async (method, path, token, data) => (await request.fetch(`/api${path}`, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })).json();
  const join = async (name) => {
    const email = `${name.toLowerCase()}${Date.now()}@t.io`;
    const { token } = await call('POST', '/auth/register', null, { email, password: 'secret12', name });
    return { name, email, token };
  };
  const [ana, ben, cat] = [await join('Ana'), await join('Ben'), await join('Cat')];
  const { id: wid } = await call('POST', '/workspaces', ana.token, { name: 'Design team' });
  for (const p of [ben, cat]) await call('POST', `/workspaces/${wid}/members`, ana.token, { email: p.email, role: 'editor' });
  const { id: board } = await call('POST', '/boards', ben.token, { workspace_id: wid, title: 'Sprint retro' });

  const open = async (who, path) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/#${path}?token=${who.token}`);
    return page;
  };
  const row = (page, name) => page.locator('.people li', { hasText: name });
  const confirm = (page, action) => page.getByRole('dialog', { name: /Hand|Remove/ }).getByRole('button', { name: action, exact: true }).click();

  // Ben made the board but doesn't own the workspace, so handing it over makes Ben an editor
  const cats = await open(cat, `/b/${board}`);
  await expect(cats.locator('.status')).toHaveText('Live');
  await expect(cats.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
  const bens = await open(ben, `/b/${board}`);
  await bens.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(row(bens, 'Ben (you)')).toContainText('Owner');
  await expect(row(bens, 'Ben (you)').locator('select, button')).toHaveCount(0);
  await row(bens, 'Cat').getByRole('button', { name: 'Hand this board to Cat' }).click();
  await confirm(bens, 'Hand over');
  await expect(bens.locator('.toast')).toHaveText('Cat now owns this board. You can still edit it.');
  // both open boards follow without a reload
  await expect(bens.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
  await expect(cats.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  await expect(bens.locator('.status')).toHaveText('Live');

  // Ana owns the workspace: removing Ben closes the board Ben has open
  const anas = await open(ana, '/');
  await anas.getByRole('button', { name: 'Design team' }).click();
  await anas.getByRole('tab', { name: /Members/ }).click();
  await expect(row(anas, 'Ana (you)').getByRole('button')).toHaveCount(0);
  await row(anas, 'Ben').getByRole('button', { name: 'Remove Ben' }).click();
  await confirm(anas, 'Remove');
  await expect(row(anas, 'Ben')).toHaveCount(0);
  await expect(bens.getByRole('heading', { name: "This board can't be opened" })).toBeVisible();

  // and handing over the workspace takes the owner's controls with it
  await row(anas, 'Cat').getByRole('button', { name: 'Hand this workspace to Cat' }).click();
  await confirm(anas, 'Hand over');
  await expect(row(anas, 'Cat')).toContainText('Owner');
  await expect(row(anas, 'Ana (you)')).toContainText('Can edit');
  await expect(anas.getByRole('button', { name: 'Add member' })).toHaveCount(0);
  await expect(anas.locator('.people').getByRole('button')).toHaveCount(0);
});
