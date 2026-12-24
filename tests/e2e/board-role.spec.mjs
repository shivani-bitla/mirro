// Giving someone from the workspace a different role on one board, through the Share dialog.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

test('an owner makes a workspace editor a viewer on one board, and back', async ({ browser, request }) => {
  const call = async (method, path, token, data) => (await request.fetch(`/api${path}`, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })).json();
  const join = async (name) => {
    const email = `${name.toLowerCase()}${Date.now()}@t.io`;
    const { token } = await call('POST', '/auth/register', null, { email, password: 'secret12', name });
    return { name, email, token };
  };
  const [ana, ben, cat] = [await join('Ana'), await join('Ben'), await join('Cat')];
  const { id: wid } = await call('POST', '/workspaces', ana.token, { name: 'Design team' });
  await call('POST', `/workspaces/${wid}/members`, ana.token, { email: ben.email, role: 'editor' });
  const { id: board } = await call('POST', '/boards', ben.token, { workspace_id: wid, title: 'Budget' });
  await call('POST', `/workspaces/${wid}/members`, ana.token, { email: cat.email, role: 'editor' });

  const open = async (who) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/#/b/${board}?token=${who.token}`);
    await expect(page.locator('.status')).toHaveText('Live');
    return page;
  };
  const cats = await open(cat);
  const stickyTool = cats.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: /Sticky/ });
  await expect(stickyTool).toBeEnabled();

  // Ben made the board, so Ben can set roles on it. Not for Ana, who owns the workspace.
  const bens = await open(ben);
  await bens.getByRole('button', { name: 'Share', exact: true }).click();
  const row = (name) => bens.locator('.people li', { hasText: name });
  await expect(row('Ana').locator('select')).toHaveCount(0);
  const role = bens.getByLabel('Role of Cat on this board');
  await expect(role.locator('option:checked')).toHaveText('Can edit (workspace)');

  await role.selectOption('viewer');
  await expect(row('Cat')).toContainText('in the workspace: can edit');
  await expect(cats.locator('.topbar .pill')).toHaveText('Can view');
  await expect(stickyTool).toBeDisabled();

  await role.selectOption('');
  await expect(row('Cat')).toContainText('from the workspace');
  await expect(stickyTool).toBeEnabled();

  // inviting the workspace owner with less says why it doesn't work
  await bens.getByPlaceholder('Invite by email').fill(ana.email);
  await bens.locator('.invite select').selectOption('viewer');
  await bens.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(bens.locator('dialog .error')).toHaveText('They own this workspace, so they are always an owner of its boards.');
});
