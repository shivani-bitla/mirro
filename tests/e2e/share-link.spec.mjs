// A share link from both sides: what the guest reads before signing in, on the board and
// once the link has ended, and how the owner keeps someone or picks the moment it ends.
import { test, expect } from '@playwright/test';

test.use({ locale: 'en-GB', timezoneId: 'Asia/Kolkata' });

const auth = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const LOOK = 'You can look around and read comments, but not change anything.';

async function setup(request) {
  const s = await (await request.post('/api/eval/session')).json();
  const board = `/api/boards/${s.board_id}`;
  return {
    ...s,
    title: (await (await request.get(board, auth(s.owner_token))).json()).board.title,
    owner: (await (await request.get('/api/auth/me', auth(s.owner_token))).json()).user.name,
    makeLink: async (data) => (await request.post(`${board}/share-links`, { ...auth(s.owner_token), data })).json(),
    moveEnd: (token, ms) => request.patch(`${board}/share-links/${token}`, { ...auth(s.owner_token), data: { expires_at: new Date(Date.now() + ms).toISOString() } }),
    revoke: (token) => request.delete(`${board}/share-links/${token}`, auth(s.owner_token)),
  };
}

test('a new guest sees the invitation, joins, and is told when the link runs out', async ({ page, request }) => {
  const s = await setup(request);
  const link = await s.makeLink({ role: 'viewer', expires_in_days: 7 });
  await page.goto(`/#/s/${link.token}`);
  await expect(page.getByRole('heading', { name: s.title })).toBeVisible();
  await expect(page.locator('.invitation')).toContainText(`${s.owner} invited you to a board`);
  await expect(page.locator('.invitation')).toContainText(LOOK);
  await expect(page.locator('.invitation')).toContainText('(7 days left)');

  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name').fill('Ravi Menon');
  await page.getByLabel('Email').fill(`ravi${Date.now()}@t.io`);
  await page.getByLabel('Password').fill('secret12');
  await page.getByRole('button', { name: 'Create account and open the board' }).click();

  // on the board, the terms are open the first time and stay one click away
  const terms = page.locator('.link-access');
  await expect(terms).toContainText(LOOK);
  await page.keyboard.press('Escape');
  await expect(terms).toHaveCount(0);
  await page.reload();
  const pill = page.getByRole('button', { name: 'Can view · 7 days left' });
  await expect(pill).toBeVisible();
  await expect(terms).toHaveCount(0);

  // the owner moves the end: the open board follows, then closes by itself and says why
  await s.moveEnd(link.token, 8000);
  await expect(page.getByRole('button', { name: /Can view · (under a|1 min)/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: `Your access to ${s.title} has ended` })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('main')).toContainText(`You joined with a share link from ${s.owner}. It expired on`);
  await expect(page.locator('main')).toContainText(`ask ${s.owner} for a new link`);
});

test('a link that no longer works says so before anyone signs up', async ({ page, request }) => {
  const s = await setup(request);
  const [soon, off] = [await s.makeLink({ role: 'editor' }), await s.makeLink({ role: 'editor' })];
  await s.moveEnd(soon.token, 300);
  await s.revoke(off.token);
  await page.waitForTimeout(400);
  for (const [token, heading] of [[soon.token, 'This link has expired'], [off.token, 'This link was turned off'], ['nope', "This link doesn't lead to a board"]]) {
    await page.goto(`/#/s/${token}`);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(page.locator('main')).not.toContainText(s.title);
  }
  // someone the owner invited in person can still get in with the old link
  await page.goto(`/#/s/${soon.token}`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Mirro' })).toBeVisible();
  await page.goto(`/#/s/${soon.token}?token=${s.editor_token}`);
  await expect(page.locator('.status')).toHaveText('Live');
});

test('the owner picks the moment a link ends, and keeps someone who joined', async ({ page, request }) => {
  const s = await setup(request);
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await page.getByRole('button', { name: 'Share' }).click();
  const rows = page.locator('.links li');
  await page.getByLabel('What the link allows').selectOption('commenter');
  await page.getByLabel('How long the link works').selectOption({ label: 'for 1 hour' });
  await page.getByRole('button', { name: 'Create link' }).click();
  await expect(rows).toContainText(/Can comment until .*1 hour left\. Nobody has joined/);

  const day = new Date(Date.now() + 3 * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  await rows.getByRole('button', { name: 'Change end date' }).click();
  await page.getByLabel('Date and time').fill(`${day}T18:00`);
  await page.getByRole('button', { name: 'Set end time' }).click();
  await expect(rows).toContainText(/until .*(18:00|6:00)/);
  const { links } = await (await request.get(`/api/boards/${s.board_id}/share-links`, auth(s.owner_token))).json();
  expect(links[0].expires_at).toBe(new Date(`${day}T18:00+05:30`).toISOString());

  const guest = await (await request.post('/api/auth/register', { data: { email: `noor${Date.now()}@t.io`, password: 'secret12', name: 'Noor Khan' } })).json();
  await request.post(`/api/share/${links[0].token}/join`, auth(guest.token));
  await page.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(rows).toContainText('Noor Khan joined, and loses access when it ends.');
  await page.getByRole('button', { name: 'Keep access for Noor Khan' }).click();
  await expect(rows).toContainText('Nobody has joined with it yet.');
  await rows.getByRole('button', { name: 'Revoke' }).click(); // nobody depends on it, so no question
  await expect(rows).toHaveCount(0);
  const board = await request.get(`/api/boards/${s.board_id}`, auth(guest.token));
  expect((await board.json()).role).toBe('commenter');

  // the owner has set that role now, so a stronger link doesn't raise it, and says so
  const edit = await s.makeLink({ role: 'editor' });
  await page.goto(`/#/s/${edit.token}?token=${guest.token}`);
  await expect(page.locator('.toast')).toHaveText("You can comment here. An owner set that for you, so the link doesn't change it.");
  await expect(page.locator('.topbar .pill')).toHaveText('Can comment');
});
