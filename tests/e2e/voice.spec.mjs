// Voice typing in every place it works, with a stand-in for the browser's speech service:
// `hear` plays the part of someone talking into the microphone.
import { test, expect } from '@playwright/test';

const fakeSpeech = () => {
  window.starts = 0;
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    results = [];
    start() { window.starts++; window.live = this; }
    stop() { this.settle(); setTimeout(() => this.end(), 20); }
    abort() { this.end(); }
    end() { if (window.live !== this) return; window.live = null; this.onend?.(); }
    settle() { const last = this.results.at(-1); if (last && !last.isFinal) this.say(last[0].transcript, true); }
    say(transcript, isFinal) {
      const open = this.results.length && !this.results.at(-1).isFinal;
      const i = open ? this.results.length - 1 : this.results.length;
      this.results[i] = Object.assign([{ transcript, confidence: isFinal ? 0.9 : 0 }], { isFinal });
      this.onresult?.({ resultIndex: i, results: this.results });
    }
    fail(error) { this.onerror?.({ error }); this.end(); }
  };
};
const hear = (page, words, final = true) => page.evaluate(([w, f]) => window.live.say(w, f), [words, final]);
const listening = (page) => page.evaluate(() => Boolean(window.live));
const objects = (page) => page.evaluate(() => window.mirro.store.list().map(({ id, type, text, x, y, w, h }) => ({ id, type, text, x, y, w, h })));
const textOf = (page, id) => page.evaluate((i) => window.mirro.store.get(i)?.text, id);
/** Put one object in the middle of the screen and select it, or not. */
const place = (page, fields, select = true) => page.evaluate(([f, s]) => {
  const { store, ctl } = window.mirro;
  ctl.cam = { x: 0, y: 0, zoom: 1 };
  ctl.camChanged();
  const id = store.create(f);
  ctl.select(s ? [id] : []);
  store.stopCapturing();
  return id;
}, [fields, select]);

let page, ctx, session;
const toolbarMic = () => page.locator('.toolbar').getByRole('button', { name: /^(Voice|Speak|Stop)/ });

test.beforeEach(async ({ browser, request }) => {
  session = await (await request.post('/api/eval/session')).json();
  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.addInitScript(fakeSpeech);
  await page.goto(`/#/b/${session.board_id}?token=${session.owner_token}`);
  await page.waitForFunction(() => window.mirro?.store?.synced);
});
test.afterEach(() => ctx.close());

test('voice adds a sticky note per sentence, or a shape, without covering what is there', async () => {
  await place(page, { type: 'rect', x: 400, y: 150, w: 300, h: 300, text: 'In the way' }, false);
  await toolbarMic().click();
  await expect(page.locator('.voice-bar')).toContainText('Each sentence becomes a sticky note');
  await hear(page, 'users want', false);
  await expect(page.locator('.voice-bar')).toContainText('users want');
  await hear(page, 'users want dark mode new note the next step is testing');
  await page.getByRole('button', { name: 'Ellipses' }).click();
  await hear(page, 'payment service');
  await page.getByRole('button', { name: 'Text', exact: true }).last().click();
  await hear(page, 'a much longer thought that needs more than two lines of room on the board before it is all said');
  for (let i = 0; i < 12; i++) await hear(page, `idea ${i}`);
  await page.locator('.voice-bar').getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('.voice-bar')).toHaveCount(0);
  await expect.poll(() => listening(page)).toBe(false);

  const all = await objects(page);
  expect(all.slice(1, 5).map((o) => [o.type, o.text.slice(0, 26)])).toEqual([
    ['sticky', 'Users want dark mode'], ['sticky', 'The next step is testing'], ['ellipse', 'Payment service'], ['text', 'A much longer thought that'],
  ]);
  expect(all).toHaveLength(17);
  expect(all[4].h).toBeGreaterThan(60); // tall enough for its text
  for (const a of all) for (const b of all) {
    if (a.id !== b.id) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.text} on ${b.text}`).toBe(false);
  }
  // the newest one is on screen, and the next press adds notes again instead of writing into it
  const last = all.at(-1);
  expect(await page.evaluate((o) => { const v = window.mirro.ctl.viewRect(); return o.y > v.y && o.y + o.h < v.y + v.h; }, last)).toBe(true);
  await toolbarMic().click();
  await expect(page.locator('.voice-bar')).toBeVisible();
  await hear(page, 'half a tho', false);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await objects(page)).at(-1).text).toBe('Half a tho');
});

test('voice types into shapes, text and frames on the board, live for other people, and undoes by sentence', async ({ browser }) => {
  const other = await (await browser.newContext()).newPage();
  await other.goto(`/#/b/${session.board_id}?token=${session.editor_token}`);
  await other.waitForFunction(() => window.mirro?.store?.synced);

  // selected: the toolbar's microphone speaks after the text that is there
  const rect = await place(page, { type: 'rect', x: 500, y: 200, w: 240, h: 140, text: 'Payment service' });
  await page.getByRole('button', { name: 'Speak into this rectangle' }).click();
  const mic = page.getByRole('toolbar', { name: 'Text styles' }).getByRole('button', { name: 'Voice typing' });
  await expect(mic).toHaveAttribute('aria-pressed', 'true');
  await hear(page, 'handles ref', false);
  await expect.poll(() => textOf(other, rect)).toBe('Payment service handles ref');
  await page.waitForTimeout(700); // slower than the pause that normally splits undo steps
  await hear(page, 'handles refunds');
  await hear(page, 'and invoices');
  await mic.click();
  await expect(mic).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.type(' too');
  await page.keyboard.press('Escape');
  expect(await textOf(page, rect)).toBe('Payment service handles refunds and invoices too');
  await page.evaluate(() => { window.mirro.store.undo(); window.mirro.store.undo(); });
  await expect.poll(() => textOf(other, rect)).toBe('Payment service handles refunds');
  await page.evaluate(() => window.mirro.store.undo());
  expect(await textOf(page, rect)).toBe('Payment service');

  // a new text object grows with what is said; clicking away keeps words that had not settled
  await page.evaluate(() => window.mirro.ctl.setTool('text'));
  await page.mouse.click(700, 560);
  await mic.click();
  await hear(page, 'these words need rather more room than an empty text box has to give them so it has to grow');
  await hear(page, 'last words', false);
  await page.mouse.click(300, 700);
  await expect.poll(() => listening(page)).toBe(false);
  const text = (await objects(page)).at(-1);
  expect(text.text).toMatch(/^These words .* grow last words$/);
  expect(text.h).toBeGreaterThan(100);

  // a frame's title is replaced
  const frame = await place(page, { type: 'frame', x: 300, y: 100, w: 500, h: 300, text: 'Frame' });
  await page.keyboard.press('Alt+m');
  await hear(page, 'sprint goals');
  await page.keyboard.press('Alt+m');
  await page.keyboard.press('Escape');
  expect(await textOf(page, frame)).toBe('Sprint goals');

  // a key pressed in the same moment as something is selected still speaks into it, not into a new note
  const quick = await page.evaluate(() => {
    const { store, ctl } = window.mirro;
    const id = store.create({ type: 'ellipse', x: 600, y: 500, w: 180, h: 120 });
    ctl.select([id]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', altKey: true }));
    return id;
  });
  await hear(page, 'quick');
  await page.keyboard.press('Alt+m');
  await page.keyboard.press('Escape');
  expect(await textOf(page, quick)).toBe('Quick');

  // a connector's label is typed in a dialog
  const line = await place(page, { type: 'connector', x: 400, y: 400, w: 200, h: 0, text: '' });
  await page.getByRole('button', { name: 'Speak into this connector' }).click();
  await hear(page, 'sends events');
  await expect(page.getByLabel('Text shown on the line')).toHaveValue('Sends events');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => textOf(page, line)).toBe('Sends events');
  expect(await listening(page)).toBe(false);
  await other.context().close();
});

test('voice types comments, AI prompts and names, and only one microphone listens at a time', async () => {
  const comment = page.getByLabel('Comment', { exact: true });
  await comment.fill('Looks good. Thanks');
  await comment.evaluate((el) => el.setSelectionRange(11, 11));
  await page.locator('.composer .mic').click();
  await hear(page, 'ship it', false);
  await expect(comment).toHaveValue('Looks good. Ship it Thanks');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment-body')).toHaveText('Looks good. Ship it Thanks');
  await expect(comment).toHaveValue('');
  expect(await listening(page)).toBe(false);

  await comment.click();
  await page.keyboard.press('Alt+m');
  await expect(page.locator('.composer .mic')).toHaveAttribute('aria-pressed', 'true');
  await toolbarMic().click();
  await expect(page.locator('.composer .mic')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.voice-bar')).toBeVisible();

  // the example prompt is replaced; a prompt of your own is added to
  await page.getByRole('tab', { name: 'AI facilitator' }).click();
  await page.locator('.ai-draw .mic').click();
  await expect(page.locator('.voice-bar')).toHaveCount(0);
  await hear(page, 'draw a login flow');
  await expect(page.locator('#ai-prompt')).toHaveValue('Draw a login flow');
  await page.locator('.ai-draw .mic').click();
  await page.locator('.ai-draw .mic').click();
  await hear(page, 'with a password reset');
  await expect(page.locator('#ai-prompt')).toHaveValue('Draw a login flow with a password reset');
  await page.getByRole('tab', { name: 'Comments' }).click(); // leaving the box stops the microphone
  await expect.poll(() => listening(page)).toBe(false);

  await page.locator('.title-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Rename board' });
  await dialog.getByRole('button', { name: 'Voice typing' }).click();
  await hear(page, `quarterly planning ${'x'.repeat(200)}`, false);
  expect((await page.getByLabel('Board name').inputValue()).length).toBe(120);
  await hear(page, 'quarterly planning');
  await page.keyboard.press('Escape'); // the first Escape only stops listening
  await expect(dialog).toBeVisible();
  await expect.poll(() => listening(page)).toBe(false);
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(page.locator('.title-btn')).toHaveText('Quarterly planning');
});

test('voice says why it stopped, carries on through long talks, and stays out of the way when it is missing', async ({ browser }) => {
  await page.locator('.title-btn').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Voice typing' }).click();
  await page.evaluate(() => window.live.fail('not-allowed'));
  await expect(page.getByText('can’t use your microphone')).toBeVisible();
  // in front of the dialog, not behind it
  expect(await page.locator('.toasts').evaluate((el) => el.matches(':popover-open'))).toBe(true);
  await page.keyboard.press('Escape');

  // the browser's own time limit does not end a talk, but silence does, and it never restarts by itself
  await toolbarMic().click();
  await hear(page, 'one');
  await page.evaluate(() => window.live.end());
  await expect.poll(() => listening(page)).toBe(true);
  await hear(page, 'two');
  await page.evaluate(() => window.live.end());
  await page.evaluate(() => window.live.end());
  expect(await listening(page)).toBe(false);
  expect(await page.evaluate(() => window.starts)).toBe(4);
  expect((await objects(page)).map((o) => o.text)).toEqual(['One', 'Two']);

  // the browser's microphone question takes the focus from the window, not from the note
  await page.mouse.dblclick(300, 600);
  await page.locator('.mirro-editor').evaluate((el) => el.dispatchEvent(new FocusEvent('blur')));
  await page.waitForTimeout(50);
  await expect(page.locator('.mirro-editor')).toBeVisible();

  const plain = await (await browser.newContext()).newPage();
  await plain.addInitScript(() => { window.SpeechRecognition = window.webkitSpeechRecognition = undefined; });
  await plain.goto(`/#/b/${session.board_id}?token=${session.owner_token}`);
  await expect(plain.getByRole('button', { name: 'Voice needs Chrome or Safari' })).toBeDisabled();
  await expect(plain.getByLabel('Comment', { exact: true })).toBeVisible();
  await expect(plain.locator('.mic')).toHaveCount(0);
  await plain.context().close();
});

test('text can be styled while someone is speaking into it, and Ctrl+Z goes back through both', async () => {
  const id = await place(page, { type: 'sticky', x: 500, y: 200, w: 200, h: 200, text: 'Plan' });
  const bar = page.getByRole('toolbar', { name: 'Text styles' });
  await bar.getByRole('button', { name: 'Voice typing' }).click();
  await hear(page, 'ship it', false);
  await bar.getByRole('button', { name: 'Bold' }).click();
  await hear(page, 'ship it today');
  await page.waitForTimeout(150);
  expect(await page.evaluate((i) => window.mirro.store.get(i), id)).toMatchObject({ text: 'Plan ship it today', bold: true });
  await page.keyboard.press('Alt+m');
  await expect.poll(() => listening(page)).toBe(false);
  await page.keyboard.press('Alt+m');
  await expect.poll(() => listening(page)).toBe(true);
  await page.keyboard.press('Alt+m');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+z');
  expect(await page.evaluate((i) => window.mirro.store.get(i), id)).toMatchObject({ text: 'Plan' });
  await expect(page.locator('.mirro-editor')).toHaveValue('Plan');
});

/** Stands in for the AI. `ai.answer` turns the texts into the corrected ones, or into null for a failed job. */
const fakeAI = async () => {
  const ai = { asked: [], answer: (texts) => texts.map((t) => `${t.replace(/\b(\w+) \1\b/gi, '$1')}.`) };
  await page.route('**/api/boards/*/ai/correct', async (route) => {
    ai.asked.push(route.request().postDataJSON().texts);
    await route.fulfill({ status: 202, json: { job_id: `job_${ai.asked.length}`, status: 'queued' } });
  });
  await page.route('**/api/ai/jobs/*', async (route) => {
    await ai.hold;
    const texts = ai.answer(ai.asked.at(-1));
    await route.fulfill({ json: texts ? { status: 'done', result: { texts } } : { status: 'failed', error: 'down' } });
  });
  return ai;
};

test('what was said on the board can be corrected, and the old words come back', async () => {
  const ai = await fakeAI();
  const bar = page.getByRole('toolbar', { name: 'Text styles' });
  const fix = bar.getByRole('button', { name: 'Correct the sentence' });
  const back = bar.getByRole('button', { name: 'Undo the correction' });

  // in an open note, pressed before the last words had settled
  const id = await place(page, { type: 'sticky', x: 500, y: 200, w: 200, h: 200, text: '' });
  await expect(fix).toBeDisabled();
  await bar.getByRole('button', { name: 'Voice typing' }).click();
  await hear(page, 'the the server is is', false);
  await fix.click();
  await expect.poll(() => textOf(page, id)).toBe('The server is.');
  expect(ai.asked).toEqual([['The the server is is']]);
  expect(await listening(page)).toBe(false);
  await expect(page.locator('.mirro-editor')).toHaveValue('The server is.');
  await back.click();
  await expect(page.locator('.mirro-editor')).toHaveValue('The the server is is');
  await fix.click();
  await expect(back).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.mirro-editor')).toHaveValue('The the server is is');
  await page.keyboard.press('Escape');

  // everything said since the microphone was turned on, as one undo step
  await page.evaluate(() => window.mirro.ctl.select([]));
  await toolbarMic().click();
  await hear(page, 'deploys deploys fail');
  await hear(page, 'on on friday', false);
  await page.locator('.voice-bar').getByRole('button', { name: 'Correct' }).click();
  await expect(page.getByText('Corrected. Press Undo')).toBeVisible();
  await expect(page.locator('.voice-bar')).toHaveCount(0);
  const texts = async () => (await objects(page)).slice(1).map((o) => o.text);
  expect(await texts()).toEqual(['Deploys fail.', 'On friday.']);
  expect(ai.asked.at(-1)).toEqual(['Deploys deploys fail', 'On on friday']);
  await page.locator('.toolbar').getByRole('button', { name: 'Undo' }).click();
  expect(await texts()).toEqual(['Deploys deploys fail', 'On on friday']);
});

test('a correction works in comments and frame titles, and never overwrites or loses words', async () => {
  const ai = await fakeAI();
  const comment = page.getByLabel('Comment', { exact: true });
  const fix = page.locator('.composer').getByRole('button', { name: 'Correct the sentence' });
  await expect(fix).toBeDisabled();
  await page.locator('.composer .mic').click();
  await hear(page, 'we we agreed');
  await fix.click();
  await expect(comment).toHaveValue('We agreed.');
  await page.locator('.composer').getByRole('button', { name: 'Undo the correction' }).click();
  await expect(comment).toHaveValue('We we agreed');

  // typed while the AI was busy
  let go;
  ai.hold = new Promise((r) => { go = r; });
  await fix.click();
  await expect(page.locator('.composer').getByRole('button', { name: 'Correcting' })).toBeDisabled();
  await comment.press('End');
  await comment.pressSequentially(' on it');
  go();
  await expect(page.getByText('The text changed while')).toBeVisible();
  await expect(comment).toHaveValue('We we agreed on it');

  ai.answer = () => null;
  await fix.click();
  await expect(page.getByText('Your words are unchanged')).toBeVisible();
  await expect(comment).toHaveValue('We we agreed on it');
  ai.answer = (texts) => texts;
  await fix.click();
  await expect(page.getByText('Nothing to correct.')).toBeVisible();
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment-body')).toHaveText('We we agreed on it');

  ai.answer = () => ['Sprint goals'];
  const frame = await place(page, { type: 'frame', x: 300, y: 100, w: 500, h: 300, text: 'Sprint sprint goals' });
  await page.keyboard.press('Enter');
  await page.locator('.editor-mic').getByRole('button', { name: 'Correct the sentence' }).click();
  await expect.poll(() => textOf(page, frame)).toBe('Sprint goals');
});
