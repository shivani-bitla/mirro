// The Settings tab of a workspace: who can create boards, and deleting the workspace.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import { test, expect } from '@playwright/test';

test('an owner limits who creates boards, then deletes the workspace', async ({ browser, request }) => {
  const call = async (method, path, token, data) => (await request.fetch(`/api${path}`, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })).json();
  const join = async (name) => {
    const email = `${name.toLowerCase()}${Date.now()}@t.io`;
    const { token } = await call('POST', '/auth/register', null, { email, password: 'secret12', name });
    return { name, email, token };
  };
  const [ana, ben] = [await join('Ana'), await join('Ben')];
  const { id: wid } = await call('POST', '/workspaces', ana.token, { name: 'Design team' });
  await call('POST', `/workspaces/${wid}/members`, ana.token, { email: ben.email, role: 'editor' });
  const { id: board } = await call('POST', '/boards', ana.token, { workspace_id: wid, title: 'Sprint retro' });
  const open = async (who, path) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/#${path}?token=${who.token}`);
    return page;
  };
  const openTeam = async (page) => { await page.getByRole('button', { name: 'Design team' }).click(); await expect(page.getByRole('heading', { name: 'Design team' })).toBeVisible(); };

  const newBoard = (page) => page.locator('.page-head').getByRole('button', { name: 'New board' });

  // Ben is an editor: no settings, but new boards are fine
  const bens = await open(ben, '/');
  await openTeam(bens);
  await expect(newBoard(bens)).toBeVisible();
  await expect(bens.getByRole('tab', { name: 'Settings' })).toHaveCount(0);

  const anas = await open(ana, '/');
  await openTeam(anas);
  await anas.getByRole('tab', { name: 'Settings' }).click();
  await expect(anas.locator('.settings')).toContainText('Ana is the admin owner.');
  await anas.getByLabel('Who can create boards').selectOption('owners');
  await expect(anas.locator('.settings .note')).toHaveText('Saved. Only owners can create boards.');

  // Ben's page is still open from before, so the button is there, and the server says no
  await newBoard(bens).click();
  await bens.getByRole('button', { name: 'Create board' }).click();
  await expect(bens.locator('.toast')).toHaveText('Only owners can create boards in this workspace');
  await expect(newBoard(bens)).toHaveCount(0);

  // deleting takes the name, and closes the board Ben has open
  const bensBoard = await open(ben, `/b/${board}`);
  await expect(bensBoard.locator('.status')).toHaveText('Live');
  const remove = async (name) => {
    await anas.getByRole('button', { name: 'Delete workspace' }).click();
    const dialog = anas.getByRole('dialog', { name: 'Delete Design team?' });
    await expect(dialog).toContainText('This deletes the workspace and its board for everyone');
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Delete workspace' }).click();
  };
  await remove('Design');
  await expect(anas.locator('.settings .error')).toHaveText("The name didn't match, so nothing was deleted.");
  await remove('Design team');
  await expect(anas.locator('.toast')).toHaveText('Design team was deleted.');
  await expect(anas.getByRole('button', { name: 'Design team' })).toHaveCount(0);
  await expect(bensBoard.getByRole('heading', { name: "This board can't be opened" })).toBeVisible();

  // without any workspace, the page offers to make one
  for (const w of (await call('GET', '/workspaces', ana.token)).workspaces) await call('DELETE', `/workspaces/${w.id}`, ana.token);
  await anas.reload();
  await expect(anas.getByRole('heading', { name: 'You have no workspace' })).toBeVisible();
  await anas.getByRole('main').getByRole('button', { name: 'New workspace' }).click();
  await anas.getByRole('textbox').fill('Fresh start');
  await anas.getByRole('button', { name: 'Create workspace' }).click();
  await expect(anas.getByRole('heading', { name: 'Fresh start' })).toBeVisible();
  await expect(newBoard(anas)).toBeVisible();
});
