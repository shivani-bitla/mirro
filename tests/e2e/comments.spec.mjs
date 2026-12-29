// Commenting on the board: the box opens where you click, a pin stays there, and both follow
// the board and everyone else on it.
import { test, expect } from '@playwright/test';

async function setup(request, objects = [{ type: 'sticky', x: 0, y: 0, w: 200, h: 200, text: 'Ship it' }]) {
  const s = await (await request.post('/api/eval/session')).json();
  const as = (role) => ({ headers: { authorization: `Bearer ${s[`${role}_token`]}` } });
  const base = `/api/boards/${s.board_id}`;
  const ids = [];
  for (const data of objects) ids.push((await (await request.post(`${base}/objects`, { ...as('owner'), data })).json()).id);
  const comments = async () => (await (await request.get(`${base}/comments`, as('viewer'))).json()).comments;
  const say = async (role, data) => (await (await request.post(`${base}/comments`, { ...as(role), data })).json()).comment.id;
  const members = (await (await request.get(`${base}/members`, as('owner'))).json()).members;
  return { s, as, base, ids, comments, say, who: (role) => members.find((m) => m.role === role) };
}

/** Open the board at 100%, with board position 0,0 at 300,300 on the canvas (or at `origin`). */
async function open(browser, s, role, options = {}, origin = [300, 300]) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s[`${role}_token`]}`);
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await page.evaluate(([x, y]) => { const { ctl } = window.mirro; ctl.cam = { x: -x, y: -y, zoom: 1 }; ctl.camChanged(); }, origin);
  const canvas = await page.locator('.canvas-host > canvas').boundingBox();
  const at = (x, y) => [canvas.x + origin[0] + x, canvas.y + origin[1] + y];
  /** The spot a pin marks, as a board position: its lower left tip. */
  const tip = async (pin) => { const b = await pin.boundingBox(); return b && [b.x - canvas.x - origin[0], b.y + b.height - canvas.y - origin[1]].map(Math.round); };
  return {
    ctx, page, canvas, tip,
    box: page.locator('.comment-box'), pins: page.locator('button.pin'),
    text: page.locator('.comment-box textarea'),
    click: (x, y) => page.mouse.click(...at(x, y)),
    move: (x, y) => page.mouse.move(...at(x, y)),
  };
}

test('click a note, type, press Enter: the pin stays there for everyone, and follows the note', async ({ browser, request }) => {
  const { s, as, base, ids: [id], comments } = await setup(request);
  const a = await open(browser, s, 'editor');
  const b = await open(browser, s, 'commenter');

  await a.page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Comment' }).click();
  expect(await a.page.locator('.canvas-host > canvas').evaluate((el) => getComputedStyle(el).cursor)).toContain('url(');
  await a.move(150, 50);
  expect(await a.page.evaluate(() => window.mirro.ctl.hover)).toBe(id); // the note it will be about is outlined
  await a.click(150, 50);
  await expect(a.box).toContainText('On Ship it');
  await expect(a.text).toBeFocused();
  const box = await a.box.boundingBox();
  expect(box.x - (a.canvas.x + 300 + 150)).toBeLessThan(60); // right next to the click
  await a.page.keyboard.type('Can we');
  await a.page.keyboard.press('Shift+Enter');
  await a.page.keyboard.type('wait a day?');
  await a.page.keyboard.press('Enter');
  await expect(a.box).toHaveCount(0);
  await expect(a.pins).toHaveCount(1);
  expect(await comments()).toMatchObject([{ body: 'Can we\nwait a day?', object_id: id, x: 0.75, y: 0.25 }]);

  // the same place in someone else's browser, also after the note moves and grows
  await expect(b.pins).toHaveCount(1, { timeout: 1500 });
  expect(await b.tip(b.pins)).toEqual([150, 50]);
  await request.patch(`${base}/objects/${id}`, { ...as('owner'), data: { x: 100, w: 400 } });
  await expect.poll(() => b.tip(b.pins)).toEqual([400, 50]);

  // they open it from the pin and answer; both see the conversation
  await b.pins.click();
  await expect(b.box).toContainText('wait a day?');
  await b.page.keyboard.type('Yes, tomorrow');
  await b.page.keyboard.press('Enter');
  await expect(b.box.locator('.comment-body')).toHaveText(['Can we\nwait a day?', 'Yes, tomorrow']);
  await expect(b.text).toHaveValue('');
  await expect(a.pins).toHaveText(/2/, { timeout: 1500 });
  await a.pins.click();
  await expect(a.box.locator('.comment-body')).toHaveCount(2);

  // resolving takes the pin away for both, and it can be brought back from the list
  await a.box.getByRole('button', { name: 'Resolve' }).click();
  await expect(a.box).toHaveCount(0);
  await expect(a.pins).toHaveCount(0);
  await b.page.keyboard.press('Escape');
  await expect(b.pins).toHaveCount(0, { timeout: 1500 });
  await b.page.getByLabel('Show resolved').check();
  await b.page.getByRole('button', { name: 'Reopen' }).click();
  await expect(a.pins).toHaveCount(1, { timeout: 1500 });
  await a.ctx.close(); await b.ctx.close();
});

test('comments go on empty space, lines and selected objects too', async ({ browser, request }) => {
  const { s, as, base, ids, comments, say } = await setup(request, [
    { type: 'rect', x: 0, y: 0, w: 100, h: 100, text: 'Api' }, { type: 'rect', x: 300, y: 0, w: 100, h: 100, text: 'Cache' },
  ]);
  const line = (await (await request.post(`${base}/objects`, { ...as('owner'), data: { type: 'connector', from: ids[0], to: ids[1] } })).json()).id;
  const a = await open(browser, s, 'commenter');
  const comment = async (x, y, body) => {
    await a.page.keyboard.press('m');
    await a.click(x, y);
    await expect(a.text).toBeFocused();
    await a.page.keyboard.type(body);
    await a.page.getByRole('button', { name: 'Post comment' }).click();
    await expect(a.box).toHaveCount(0);
  };
  await comment(60, 250, 'room for a queue');
  await comment(150, 50, 'how slow is this?');
  expect(await comments()).toMatchObject([{ object_id: null, x: 60, y: 250 }, { object_id: line, x: 0.25, y: 0 }]);
  expect(await a.tip(a.pins.nth(0))).toEqual([60, 250]);
  expect(await a.tip(a.pins.nth(1))).toEqual([150, 50]);

  // someone who can't edit the board still gets a Comment button for what they select, and only that
  await a.click(350, 50);
  const bar = a.page.getByRole('toolbar', { name: 'Selection' });
  await expect(bar.getByRole('button')).toHaveCount(1);
  await say('owner', { body: 'from the API', object_id: ids[1] }); // no spot of its own: the corner
  await expect(a.pins).toHaveCount(3);
  await bar.getByRole('button', { name: 'Comment' }).click();
  await expect(a.box).toContainText('On Cache');
  await a.page.keyboard.type('which one?');
  await a.page.keyboard.press('Enter');
  await expect(a.pins).toHaveCount(4);
  const [first, second] = [await a.tip(a.pins.nth(2)), await a.tip(a.pins.nth(3))];
  expect(first).toEqual([392, 44]); // on the right edge of the object, just under its corner
  expect(second).toEqual([392, 68]); // one under the other, so both can be clicked

  // with the keyboard only: Enter comments on what is in the middle of the screen
  await a.page.keyboard.press('m');
  await a.page.keyboard.press('Enter');
  await expect(a.text).toBeFocused();
  await a.page.keyboard.press('Escape');
  await expect(a.box).toHaveCount(0);

  // a deleted object takes its pins along; the comments stay in the list
  await request.delete(`${base}/objects/${ids[1]}`, as('owner'));
  await expect(a.page.locator('button.pin:visible')).toHaveCount(1);
  await expect(a.page.locator('.thread', { hasText: 'which one?' })).toContainText('Deleted object');
  await a.ctx.close();
});

test('selecting an object doesn\'t cover its pins with the text styles bar', async ({ browser, request }) => {
  const { s, ids: [id], say } = await setup(request);
  await say('commenter', { body: 'from the API', object_id: id });
  const a = await open(browser, s, 'editor');
  for (const [top, bar] of [[300, 'above'], [60, 'below']]) { // near the top of the screen, the bar goes under the note
    await a.page.evaluate((y) => { const { ctl } = window.mirro; ctl.cam = { x: -300, y: -y, zoom: 1 }; ctl.camChanged(); }, top);
    await a.click(50, top - 300 + 150);
    const styles = a.page.getByRole('toolbar', { name: 'Text styles' });
    await expect(styles).toBeVisible();
    expect((await styles.boundingBox()).y < (await a.pins.boundingBox()).y ? 'above' : 'below').toBe(bar);
    await a.pins.click({ timeout: 2000 }); // fails if anything is in front of it
    await expect(a.box).toContainText('from the API');
    await a.page.keyboard.press('Escape');
  }
  await a.ctx.close();
});

test('@ suggests people, and the keyboard is enough to pick one', async ({ browser, request }) => {
  const { s, who } = await setup(request);
  const a = await open(browser, s, 'editor');
  const owner = who('owner'), commenter = who('commenter');
  const b = await open(browser, s, 'commenter');
  await a.page.keyboard.press('m');
  await a.click(100, 100);
  await a.page.keyboard.type('mail me@');
  await expect(a.page.getByRole('option')).toHaveCount(0); // an address, not a mention
  await a.text.fill('');
  await a.page.keyboard.type('Ask @');
  await expect(a.page.getByRole('option')).toHaveCount(3); // everyone but me
  const options = await a.page.getByRole('option').allTextContents();
  for (let i = options.findIndex((o) => o.includes(`@${commenter.handle}`)); i > 0; i--) await a.page.keyboard.press('ArrowDown');
  await a.page.keyboard.press('Enter'); // picks, and doesn't post yet
  await expect(a.text).toHaveValue(`Ask @${commenter.handle} `);
  await a.page.keyboard.type(`or @${owner.handle.slice(0, 5)}`);
  await a.page.keyboard.press('Escape'); // closes the suggestions, not the box
  await expect(a.page.getByRole('option')).toHaveCount(0);
  await expect(a.box).toBeVisible();
  await a.page.keyboard.press('Enter');
  await expect(a.pins).toHaveCount(1);

  // the notification opens the conversation on the board, from wherever they are
  await b.page.evaluate(() => { const { ctl } = window.mirro; ctl.cam = { x: 9000, y: 9000, zoom: 1 }; ctl.camChanged(); });
  await expect(b.pins).toBeHidden();
  await b.page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await b.page.locator('.notif-item').click();
  await expect(b.box).toContainText('Ask');
  await expect(b.pins).toBeInViewport();
  await a.ctx.close(); await b.ctx.close();
});

test('what you wrote is not lost by a click elsewhere, by closing the box, or by a failed post', async ({ browser, request }) => {
  const { s, base, comments } = await setup(request);
  const a = await open(browser, s, 'editor');
  await a.page.keyboard.press('m');
  await a.click(100, 100);
  await a.click(400, 300); // nothing written: a click elsewhere closes it
  await expect(a.box).toHaveCount(0);

  await a.page.keyboard.press('m');
  await a.click(100, 100);
  await a.page.keyboard.type('half a thought');
  await a.click(400, 300);
  await expect(a.text).toHaveValue('half a thought');
  await a.box.getByRole('button', { name: 'Close' }).click();
  await expect(a.box).toHaveCount(0);
  await a.page.keyboard.press('Delete'); // the board has the keyboard back, and nothing is selected
  expect(await a.page.evaluate(() => window.mirro.store.cache.size)).toBe(1);
  await a.page.keyboard.press('m');
  await a.click(50, 50);
  await expect(a.text).toHaveValue('half a thought');

  await a.page.route(`**${base}/comments`, (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
  await a.page.keyboard.press('Enter');
  await expect(a.box.locator('.error')).toBeVisible();
  await expect(a.text).toHaveValue('half a thought');
  await a.page.unrouteAll();
  await a.text.press('Enter');
  await expect(a.box).toHaveCount(0);
  expect((await comments()).map((c) => c.body)).toEqual(['half a thought']);
  await a.ctx.close();
});

test('people who can only view read the conversations, and get nothing to write in', async ({ browser, request }) => {
  const { s, ids: [id], say } = await setup(request);
  await say('commenter', { body: 'on the note', object_id: id, x: 0.5, y: 0.5 });
  await say('commenter', { body: 'about everything' });
  const a = await open(browser, s, 'viewer');
  await expect(a.page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Comment' })).toBeDisabled();
  await a.page.keyboard.press('m');
  await a.click(20, 20);
  await expect(a.page.getByRole('toolbar', { name: 'Selection' })).toHaveCount(0);
  await expect(a.box).toHaveCount(0);
  await a.pins.click();
  await expect(a.box).toContainText('on the note');
  await expect(a.page.locator('textarea')).toHaveCount(0);
  await expect(a.page.getByRole('button', { name: /Reply|Resolve|Add a comment/ })).toHaveCount(0);
  await a.page.keyboard.press('Escape');
  await expect(a.box).toHaveCount(0);
  await expect(a.page.locator('.thread')).toHaveCount(2); // the list has the one without a pin too
  await a.ctx.close();
});

test('the box stays on the screen at every edge, and pins move and scroll with the board', async ({ browser, request }) => {
  const { s, ids: [id], say } = await setup(request);
  await say('owner', { body: 'long '.repeat(300), object_id: id, x: 0.5, y: 0.5 });
  const a = await open(browser, s, 'editor');
  const inside = async (view) => {
    const b = await view.box.boundingBox();
    expect(b.x).toBeGreaterThanOrEqual(view.canvas.x);
    expect(b.y).toBeGreaterThanOrEqual(view.canvas.y);
    expect(b.x + b.width).toBeLessThanOrEqual(view.canvas.x + view.canvas.width);
    expect(b.y + b.height).toBeLessThanOrEqual(view.canvas.y + view.canvas.height);
  };
  await a.pins.click();
  for (const [x, y] of [[-200, -200], [650, -200], [650, 500], [-200, 500], [300, 100]]) {
    await a.page.evaluate(([cx, cy]) => { const { ctl } = window.mirro; ctl.cam = { x: -cx, y: -cy, zoom: 1 }; ctl.camChanged(); }, [x, y]);
    await a.page.waitForTimeout(80);
    await inside(a);
  }
  await a.page.keyboard.press('Escape');

  // the wheel over a pin moves the board, and doesn't scroll or zoom the page
  await a.pins.hover();
  const before = await a.page.evaluate(() => window.mirro.ctl.cam.y);
  await a.page.mouse.wheel(0, 60);
  await expect.poll(() => a.page.evaluate(() => window.mirro.ctl.cam.y)).toBe(before + 60);
  await a.ctx.close();

  const phone = await open(browser, s, 'commenter', { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }, [120, 200]);
  await phone.page.getByRole('button', { name: 'Comment', exact: true }).tap();
  await phone.page.touchscreen.tap(phone.canvas.x + 200, phone.canvas.y + 350);
  await expect(phone.text).toBeFocused();
  await inside(phone);
  await phone.text.fill('from my phone');
  await phone.page.getByRole('button', { name: 'Post comment' }).tap();
  await expect(phone.pins).toHaveCount(2);
  // from the list, which covers the board on a phone, to the pin
  await phone.page.getByRole('button', { name: 'Comments' }).tap();
  await phone.page.locator('.thread', { hasText: 'long' }).locator('.thread-target').tap();
  await expect(phone.page.locator('.sidepanel')).toBeHidden();
  await expect(phone.box).toContainText('long');
  await inside(phone);
  await phone.ctx.close();
});
