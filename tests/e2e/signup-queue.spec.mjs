// A crowd signing up from one network: the first 30 go straight in, the rest wait in line on the page.
import { test, expect } from '@playwright/test';

const room = () => ({ extraHTTPHeaders: { 'x-forwarded-for': `198.51.100.${1 + Math.floor(Math.random() * 250)}` } });

async function fillForm(page, name) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(`${name.toLowerCase()}${Date.now()}@t.io`);
  await page.getByLabel(/Password/).fill('password12');
}

test('people over the limit see their place in line, can leave it, and are let in by themselves', async ({ browser }) => {
  const ctx = room();
  const pages = await Promise.all(['Ana', 'Ben', 'Cleo', 'Dev'].map(async (name) => {
    const page = await (await browser.newContext(ctx)).newPage();
    await fillForm(page, name);
    return page;
  }));
  const [ana, ben, cleo, dev] = pages;
  const origin = new URL(ana.url()).origin;
  const crowd = await Promise.all(Array.from({ length: 30 }, (_, i) => ana.context().request.post('/api/ba/sign-up/email', {
    headers: { origin }, data: { email: `crowd${i}-${Date.now()}@t.io`, password: 'password12', name: `Crowd ${i}` },
  })));
  expect(crowd.map((r) => r.status())).toEqual(Array(30).fill(200));
  await Promise.all(pages.map((p) => p.context().clearCookies()));

  await Promise.all(pages.map((p) => p.getByRole('button', { name: 'Create account' }).click()));
  await Promise.all(pages.map((p) => expect(p.getByText(/You're number \d in line/)).toBeVisible()));
  // someone who goes back to signing in leaves the line, and no account is made for them
  await dev.getByRole('button', { name: 'Sign in' }).click();
  await expect(dev.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  for (const [p, name] of [[ana, 'Ana'], [ben, 'Ben'], [cleo, 'Cleo']]) await expect(p.locator('.account-row')).toContainText(name, { timeout: 15_000 });
  await expect(dev.getByRole('heading', { name: 'Sign in to Mirro' })).toBeVisible();
  for (const p of pages) await p.context().close();
});
