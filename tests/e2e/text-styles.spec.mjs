// The floating text styles bar: who gets it, what it writes, and that the styles
// survive undo, other people's edits, version restore, copy and export.
import { test, expect } from '@playwright/test';

async function setup(request, objects) {
  const s = await (await request.post('/api/eval/session')).json();
  const as = (role) => ({ headers: { authorization: `Bearer ${s[`${role}_token`]}` } });
  const base = `/api/boards/${s.board_id}`;
  const ids = [];
  for (const data of objects) ids.push((await (await request.post(`${base}/objects`, { ...as('owner'), data })).json()).id);
  return { s, as, base, ids, read: async (id) => (await request.get(`${base}/objects/${id}`, as('viewer'))).json() };
}

/** Open the board at 100%, with board position 0,0 at 300,300 on the canvas. */
async function open(browser, s, role, viewport) {
  const ctx = await browser.newContext(viewport && { viewport });
  const page = await ctx.newPage();
  await page.goto(`/#/b/${s.board_id}?token=${s[`${role}_token`]}`);
  await page.waitForFunction(() => window.mirro?.store?.synced);
  await page.evaluate(() => { const { ctl } = window.mirro; ctl.cam = { x: -300, y: -300, zoom: 1 }; ctl.camChanged(); });
  const at = (x, y) => page.locator('.canvas-host > canvas').boundingBox().then((b) => [b.x + 300 + x, b.y + 300 + y]);
  return {
    ctx, page,
    bar: page.getByRole('toolbar', { name: 'Text styles' }),
    click: async (x, y, options) => page.mouse.click(...await at(x, y), options),
    dblclick: async (x, y) => page.mouse.dblclick(...await at(x, y)),
    get: (id) => page.evaluate((oid) => window.mirro.store.get(oid), id),
  };
}

const note = (x, text, more) => ({ type: 'sticky', x, y: 0, w: 200, h: 200, text, ...more });

test('styles picked in the bar reach other people and the API, and undo one at a time', async ({ browser, request }) => {
  const { s, ids: [id], read } = await setup(request, [note(0, 'Ship it')]);
  const before = await read(id);
  const a = await open(browser, s, 'editor');
  const b = await open(browser, s, 'owner');
  await expect(a.bar).toHaveCount(0);
  await a.click(100, 100);
  await expect(a.bar).toBeVisible();

  await a.bar.getByRole('button', { name: 'Text size, 22' }).click();
  await a.bar.getByRole('button', { name: '36', exact: true }).click();
  await a.bar.getByRole('button', { name: 'Bold' }).click();
  await a.page.keyboard.press('Control+i');
  await a.page.keyboard.press('Control+u');
  await a.bar.getByRole('button', { name: 'Alignment, center' }).click();
  await a.bar.getByRole('button', { name: 'Align right' }).click();
  await a.bar.getByRole('button', { name: 'Text colour' }).click();
  await a.bar.getByRole('button', { name: 'Red' }).click();
  const styled = { fontSize: 36, bold: true, italic: true, underline: true, align: 'right', color: '#a01c1c' };
  await expect.poll(() => b.get(id)).toEqual({ ...before, ...styled });
  // the fields that were there before are untouched, and the text is still a plain string
  await expect.poll(() => read(id)).toEqual({ ...before, ...styled });
  await b.click(100, 100);
  for (const name of ['Bold', 'Italic', 'Underline']) await expect(b.bar.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');

  await a.page.keyboard.press('Control+z');
  await expect.poll(() => b.get(id)).toEqual({ ...before, ...styled, color: undefined });
  for (let i = 0; i < 5; i++) await a.page.keyboard.press('Control+z');
  await expect.poll(() => b.get(id)).toEqual(before);
  await a.page.keyboard.press('Control+Shift+z');
  await expect.poll(() => b.get(id)).toEqual({ ...before, fontSize: 36 });
  await a.ctx.close(); await b.ctx.close();
});

test('styling while typing keeps the caret, a colleague\'s edits and one undo order', async ({ browser, request }) => {
  const { s, ids: [id] } = await setup(request, [note(0, 'Plan')]);
  const a = await open(browser, s, 'editor');
  const b = await open(browser, s, 'owner');
  await a.dblclick(100, 100);
  const editor = a.page.locator('.mirro-editor');
  await a.page.keyboard.press('End');
  await a.page.keyboard.type(' A');
  await a.bar.getByRole('button', { name: 'Bold' }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS('font-weight', '700');
  await b.page.evaluate((oid) => window.mirro.store.update(oid, { color: '#1a35bd' }), id);
  await expect(editor).toHaveCSS('color', 'rgb(26, 53, 189)');
  await a.page.keyboard.type(' B');
  await expect.poll(() => b.get(id)).toMatchObject({ text: 'Plan A B', bold: true, color: '#1a35bd' });

  await a.page.keyboard.press('Control+z');
  await expect.poll(() => b.get(id)).toMatchObject({ text: 'Plan A', bold: true });
  await a.page.keyboard.press('Control+z');
  await expect(editor).toHaveCSS('font-weight', '400');
  await a.page.keyboard.press('Control+Shift+z');
  await expect(editor).toHaveCSS('font-weight', '700');
  // going on undoing stops at the text as it was when the note was opened
  for (let i = 0; i < 6; i++) await a.page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('Plan');
  await expect.poll(() => b.get(id)).toMatchObject({ text: 'Plan', color: '#1a35bd' });
  await a.ctx.close(); await b.ctx.close();
});

test('the bar styles everything selected, skips frames, and text boxes grow with their text', async ({ browser, request }) => {
  const { s, ids: [n1, n2, text, frame] } = await setup(request, [
    note(0, 'one', { bold: true }), note(240, 'two', { fontSize: 48 }),
    { type: 'text', x: 0, y: 240, w: 200, h: 40, text: 'Retrospective notes' }, { type: 'frame', x: 480, y: 0, w: 300, h: 200, text: 'Frame' },
  ]);
  const a = await open(browser, s, 'editor');
  await a.click(630, 180);
  await expect(a.page.getByRole('toolbar', { name: 'Selection' })).toBeVisible();
  await expect(a.bar).toHaveCount(0);
  await a.page.keyboard.press('Control+a');
  await expect(a.bar.getByRole('button', { name: 'Text size, mixed' })).toBeVisible();
  await a.bar.getByRole('button', { name: 'Bold' }).click(); // some were bold: all are now
  expect(await Promise.all([n1, n2, text, frame].map(async (id) => (await a.get(id)).bold))).toEqual([true, true, true, undefined]);
  await a.bar.getByRole('button', { name: 'Bold' }).click();
  expect(await Promise.all([n1, n2, text].map(async (id) => (await a.get(id)).bold))).toEqual([false, false, false]);

  await a.click(630, 180);
  await a.click(100, 250);
  await a.bar.getByRole('button', { name: /^Text size/ }).click();
  await a.bar.getByRole('button', { name: '60', exact: true }).click();
  const box = await a.get(text);
  expect(box.h).toBe(2 * 60 * 1.25 + 8);
  expect(box.w).toBeGreaterThan(350); // "Retrospective" still fits on one line
  await a.ctx.close();
});

test('named styles have the looks of Apple Pages, and new text starts as Body', async ({ browser, request }) => {
  const { s, ids: [id, long], read } = await setup(request, [note(0, 'Sprint goals', { align: 'left' }), { type: 'text', x: 0, y: 240, w: 200, h: 40, text: 'Retrospective' }]);
  const a = await open(browser, s, 'editor');
  const b = await open(browser, s, 'owner');
  const style = (now) => a.bar.getByRole('button', { name: `Text style, ${now}`, exact: true });
  const pick = async (now, next) => { await style(now).click(); await a.bar.getByRole('button', { name: next, exact: true }).click(); };
  const plain = { bold: false, italic: false, underline: false, caps: false, color: '#15171c', align: 'left', text: 'Sprint goals' };

  await a.click(100, 100);
  let now = 'Body';
  for (const [name, look] of [
    ['Title', { fontSize: 60, bold: true }], ['Subtitle', { fontSize: 40 }], ['Heading', { fontSize: 36, bold: true }], ['Heading 2', { fontSize: 32, bold: true }],
    ['Heading 3', { fontSize: 28 }], ['Heading Red', { fontSize: 32, bold: true, color: '#a01c1c' }], ['Caption', { fontSize: 20, bold: true, caps: true }], ['Body', { fontSize: 22 }],
  ]) {
    await pick(now, name);
    await expect.poll(() => read(id)).toMatchObject({ ...plain, ...look });
    await expect(style(name)).toBeVisible();
    now = name;
  }

  // a style is one undo; colour and italic can change without losing its name, another size can't
  await pick('Body', 'Heading');
  await a.page.keyboard.press('Control+z');
  await expect(style('Body')).toBeVisible();
  await a.page.keyboard.press('Control+Shift+z');
  await a.page.keyboard.press('Control+i');
  await expect(style('Heading')).toBeVisible();
  await a.bar.getByRole('button', { name: 'Text size, 36' }).click();
  await a.bar.getByRole('button', { name: '14', exact: true }).click();
  await expect(style('none')).toBeVisible();

  // a title on a note is as big as fits without cutting a word, and a text box makes room for it
  await pick('none', 'Title');
  await a.bar.getByRole('button', { name: 'Text size, 60' }).click();
  await expect(a.bar.getByText(/^Shown at 5\d to fit$/)).toBeVisible();
  await a.page.keyboard.press('Escape');
  await a.click(100, 250);
  await pick('none', 'Title');
  expect(await a.get(long)).toMatchObject({ h: 60 * 1.25 + 8 });

  // capitals are only how it looks: in the editor, on the board and in an SVG, but not in the text
  await a.click(100, 100);
  await pick('Title', 'Caption');
  await a.dblclick(100, 100);
  await expect(a.page.locator('.mirro-editor')).toHaveCSS('text-transform', 'uppercase');
  await expect(a.page.locator('.mirro-editor')).toHaveValue('Sprint goals');
  await a.page.keyboard.press('Escape');
  const download = b.page.waitForEvent('download');
  await b.page.getByRole('button', { name: 'Export' }).click();
  await b.page.getByRole('button', { name: 'SVG drawing' }).click();
  expect(await (await (await download).createReadStream()).toArray().then((c) => Buffer.concat(c).toString())).toContain('SPRINT GOALS');

  // text, shapes and notes added by hand start as Body; what was on the board keeps its look
  for (const [key, y] of [['t', 50], ['r', 400]]) {
    await a.page.keyboard.press(key);
    await a.click(550, y);
    await expect(style('Body')).toBeVisible();
    await expect(a.page.locator('.mirro-editor')).toHaveCSS('font-size', '22px');
    await a.page.keyboard.type('New');
    await a.page.keyboard.press('Escape');
  }
  await a.ctx.close(); await b.ctx.close();
});

test('people who can only view or comment get no bar and no shortcuts', async ({ browser, request }) => {
  const { s, as, base, ids: [id], read } = await setup(request, [note(0, 'Read only')]);
  const before = await read(id);
  for (const role of ['viewer', 'commenter']) {
    const { ctx, page, bar, click, get } = await open(browser, s, role);
    await click(100, 100);
    expect(await page.evaluate(() => [...window.mirro.ctl.selection])).toEqual([id]);
    await page.keyboard.press('Control+b');
    await page.waitForTimeout(300);
    await expect(bar).toHaveCount(0);
    expect(await get(id)).toEqual(before);
    expect((await request.patch(`${base}/objects/${id}`, { ...as(role), data: { bold: true } })).status()).toBe(403);
    await ctx.close();
  }
  expect(await read(id)).toEqual(before);
});

test('styles come back with an old version and are kept by copies and exports', async ({ browser, request }) => {
  const styles = { bold: true, italic: true, underline: true, align: 'left', color: '#14602c', fontSize: 28 };
  const { s, as, base, ids: [id], read } = await setup(request, [note(0, 'Keep me', styles)]);
  const version = await (await request.post(`${base}/versions`, { ...as('owner'), data: { label: 'Styled' } })).json();
  await request.patch(`${base}/objects/${id}`, { ...as('editor'), data: { bold: false, align: 'right', color: '#15171c', fontSize: 14, strike: true } });
  const a = await open(browser, s, 'owner');
  expect(await a.get(id)).toMatchObject({ bold: false, align: 'right' });
  await request.post(`${base}/versions/${version.id}/restore`, as('owner'));
  await expect.poll(() => a.get(id)).toMatchObject(styles);
  expect((await read(id)).strike).toBeUndefined();

  await a.click(100, 100);
  await a.page.keyboard.press('Control+d');
  const [copy] = await a.page.evaluate(() => [...window.mirro.ctl.selection]);
  expect(copy).not.toBe(id);
  expect(await a.get(copy)).toMatchObject({ text: 'Keep me', ...styles });

  const download = a.page.waitForEvent('download');
  await a.page.getByRole('button', { name: 'Export' }).click();
  await a.page.getByRole('button', { name: 'SVG drawing' }).click();
  const svg = await (await (await download).createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(svg).toContain('font-size="28" font-weight="700" font-style="italic" text-decoration="underline" text-anchor="start" fill="#14602c"');
  await a.ctx.close();
});

test('the bar stays on screen and next to the text at every edge, zoom and on a phone', async ({ browser, request }) => {
  const { s } = await setup(request, [note(0, 'Edge')]);
  for (const viewport of [{ width: 1400, height: 850 }, { width: 390, height: 800 }]) {
    const { ctx, page, bar } = await open(browser, s, 'editor', viewport);
    await page.evaluate(() => { const { ctl } = window.mirro; ctl.select([ctl.store.list()[0].id]); });
    for (const [x, y, zoom] of [[-20, -400, 1], [-20, -20, 1], [-900, -400, 1], [-20, -600, 1], [-250, -100, 1], [-10, -10, 6], [-2000, -1500, 0.1]]) {
      await page.evaluate((cam) => { const { ctl } = window.mirro; ctl.cam = cam; ctl.camChanged(); }, { x, y, zoom });
      const onScreen = await page.evaluate(() => {
        const { ctl } = window.mirro;
        ctl.render();
        const host = ctl.host.getBoundingClientRect(), o = ctl.store.list()[0], p = ctl.toScreen(o.x, o.y), q = ctl.toScreen(o.x + o.w, o.y + o.h);
        const r = document.querySelector('.textbar').getBoundingClientRect();
        return {
          visible: p.x < host.width && p.y < host.height && q.x > 0 && q.y > 0,
          inside: r.left >= host.left && r.right <= host.right && r.top >= host.top && r.bottom <= host.bottom,
        };
      });
      if (onScreen.visible) { await expect(bar).toBeVisible(); expect(onScreen.inside, `${viewport.width} px, ${x},${y} at ${zoom}`).toBe(true); } else await expect(bar).toBeHidden();
    }
    await ctx.close();
  }
});
