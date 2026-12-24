// Small things about editing and exporting a board.
//   EVAL_HOOKS=1 npm start  &&  CHROME_PATH=/path/to/chrome npx playwright test
import fs from 'node:fs';
import { test, expect } from '@playwright/test';

async function openBoard(browser, request) {
  const s = await (await request.post('/api/eval/session')).json();
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s.owner_token}`);
  await expect(page.locator('.status')).toHaveText('Live');
  return page;
}

test('a drag is one undo, even when it pauses halfway', async ({ browser, request }) => {
  const page = await openBoard(browser, request);
  const id = await page.evaluate(() => window.mirro.store.create({ type: 'sticky', x: 0, y: 0, w: 200, h: 200, text: 'drag me' }));
  const at = () => page.evaluate((i) => { const { x, y } = window.mirro.store.get(i); return [x, y]; }, id);
  const spot = (dx, dy) => page.evaluate(([x, y]) => {
    const { ctl } = window.mirro, p = ctl.toScreen(x, y), r = ctl.canvas.getBoundingClientRect();
    return [r.left + p.x, r.top + p.y];
  }, [100 + dx, 100 + dy]);
  const dragBy = async (...stops) => {
    const [x, y] = await at();
    await page.mouse.move(...await spot(x, y));
    await page.mouse.down();
    for (const [dx, dy] of stops) {
      await page.mouse.move(...await spot(x + dx, y + dy), { steps: 5 });
      await page.waitForTimeout(700); // longer than the time that normally separates two undo steps
    }
    await page.mouse.up();
  };

  await dragBy([60, 0], [120, 40]);
  expect(await at()).toEqual([120, 40]);
  await dragBy([0, 50]);
  expect(await at()).toEqual([120, 90]);
  // two drags, two undos, and the note itself is still there
  await page.keyboard.press('Control+z');
  expect(await at()).toEqual([120, 40]);
  await page.keyboard.press('Control+z');
  expect(await at()).toEqual([0, 0]);
  await page.keyboard.press('Control+Shift+z');
  expect(await at()).toEqual([120, 40]);
  // edits that are not part of a drag are still told apart by time
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+z');
  expect(await at()).toEqual([125, 40]);
  await page.context().close();
});

test('a PDF of a whole board is small enough to email', async ({ browser, request }) => {
  const page = await openBoard(browser, request);
  await page.evaluate(() => window.mirro.store.insert(Array.from({ length: 60 }, (_, i) => (
    { type: i % 7 ? 'sticky' : 'ellipse', x: (i % 10) * 240, y: Math.floor(i / 10) * 240, w: 200, h: 200, text: `Note number ${i}` }))));
  await page.getByRole('button', { name: 'Export' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF document' }).click()]);
  const pdf = fs.readFileSync(await file.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  console.log(`PDF of 60 objects: ${Math.round(pdf.length / 1024)} KB`);
  expect(pdf.length).toBeLessThan(3 * 1024 * 1024); // it used to be about 24 MB
  await page.context().close();
});
