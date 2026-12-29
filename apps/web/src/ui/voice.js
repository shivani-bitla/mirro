// Voice typing with the browser's Web Speech API. There is one microphone, so one thing listens
// at a time, and it writes to one target: a text box, or the board, which makes new notes.
// Every microphone button, Alt+M and Escape go through here, so they all behave the same.
import { useSyncExternalStore } from 'react';
import { fitWords } from '../board/speech.js';
import { toast } from './overlays.jsx';

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const ANDROID = /Android/.test(navigator.userAgent);
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export const voiceSupported = Boolean(Recognition);
export const VOICE_KEY = MAC ? '⌥ M' : 'Alt M';

const PROBLEMS = {
  'not-allowed': 'Mirro can’t use your microphone. Allow it from the address bar, then try again.',
  'service-not-allowed': 'Voice typing is turned off in this browser. It works in Chrome and Safari.',
  'audio-capture': 'No microphone found.',
  network: 'Voice typing needs the internet, and this browser couldn’t reach it.',
  'language-not-supported': 'This browser can’t type speech in your language.',
  'no-speech': 'Stopped listening, because it was quiet. Press the microphone to go on.',
};

// ---------- what the interface shows ----------
const IDLE = { key: null, words: '' };
let shown = IDLE; // key: the text box or 'board' being spoken to; words: heard, but may still change
const listeners = new Set();
const show = (next) => { shown = next; listeners.forEach((fn) => fn()); };
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const useVoiceKey = () => useSyncExternalStore(subscribe, () => shown.key);
export const useVoiceWords = () => useSyncExternalStore(subscribe, () => shown.words);

// ---------- listening ----------
let session = null;

/** target: { key, write(words, final), done(words) } */
export function startVoice(target) {
  if (!Recognition) return;
  endVoice();
  session = { target, words: '' };
  show({ key: target.key, words: '' });
  listen(session);
}

function listen(s) {
  const rec = s.rec = new Recognition();
  let heard = false;
  let problem = null;
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = navigator.language || 'en-US';
  rec.onresult = (ev) => {
    if (session !== s) return;
    heard = s.worked = true;
    let live = '';
    for (let i = 0; i < ev.results.length; i++) {
      const r = ev.results[i];
      const said = r[0].transcript;
      if (!r.isFinal) live += said;
      // Android marks every guess as final with no confidence, each repeating the one before
      else if (ANDROID && r[0].confidence === 0) live = said;
      else if (i >= ev.resultIndex) { s.target.write(said, true); live = ''; }
    }
    s.words = live;
    s.target.write(live, false);
    if (session === s && !s.stopping) show({ key: s.target.key, words: live });
  };
  rec.onerror = (ev) => { problem = ev.error; };
  rec.onend = () => {
    if (session !== s) return;
    // Browsers end a long session by themselves. Go on if this one heard something; a
    // session that heard nothing never starts another, so this can't loop.
    if (heard && !problem && !s.stopping) return listen(s);
    endVoice();
    if (PROBLEMS[problem] && !s.stopping && !(s.worked && problem === 'not-allowed')) toast(PROBLEMS[problem]);
  };
  try { rec.start(); } catch { endVoice(); }
}

/** Stop listening. The last words can still settle for a moment after this. */
export function stopVoice() {
  if (!session || session.stopping) return;
  session.stopping = true;
  show(IDLE);
  session.rec.stop();
}

/** Stop at once and keep the words as they are. With a key, only if that is what is being spoken to. */
export function endVoice(key) {
  const s = session;
  if (!s || (key && key !== s.target.key)) return;
  session = null;
  s.rec.abort();
  s.target.done(s.words);
  show(IDLE);
}

/** Stop, and wait until the last words are in. */
export function finishVoice() {
  const s = session;
  if (!s) return Promise.resolve();
  stopVoice();
  return new Promise((resolve) => {
    const off = subscribe(() => { if (session !== s) { off(); resolve(); } });
    setTimeout(() => { if (session === s) endVoice(); }, 2000); // the browser never said it had stopped
  });
}

// ---------- typing into a text box ----------
/** Replace everything in a text box, as one undo step. */
export function replaceText(el, text) {
  el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  el.setRangeText(text, 0, el.value.length, 'end');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
}

/** Words appear at the caret while they are spoken, the way an input method composes a word:
 *  they stay provisional until the browser is sure of them, and count as one undo step. */
function textBox(el) {
  let at = 0;
  let live = ''; // our words in the box that may still change
  const fire = (ev) => el.dispatchEvent(ev);
  const settle = () => { live = ''; fire(new CompositionEvent('compositionend', { bubbles: true })); };
  return {
    key: el,
    write(words, final) {
      if (live && !el.value.startsWith(live, at)) { // someone typed before them, or cleared the box
        at = el.value.lastIndexOf(live);
        if (at < 0) settle();
      }
      if (!words.trim() && !live) return;
      if (!live) {
        fire(new CompositionEvent('compositionstart', { bubbles: true }));
        at = el.selectionStart;
      }
      const end = live ? at + live.length : el.selectionEnd;
      const before = el.value.slice(0, at);
      const after = el.value.slice(end);
      let text = fitWords(words, before, after, el.tagName === 'TEXTAREA');
      if (el.maxLength > 0) text = text.slice(0, Math.max(0, el.maxLength - before.length - after.length));
      el.setRangeText(text, at, end, 'end');
      if (!after) el.scrollTop = el.scrollHeight;
      live = text;
      fire(new Event('input', { bubbles: true }));
      if (final || !text) settle();
    },
    done() { if (live) settle(); },
  };
}

/** Speak into a text box. Selected text is replaced, as it would be by typing. */
export function speakInto(el, { replace = false } = {}) {
  if (replace) el.select();
  else if (el !== document.activeElement) el.setSelectionRange(el.value.length, el.value.length);
  if (!matchMedia('(pointer: coarse)').matches) el.focus(); // on a phone this would open the keyboard
  startVoice(textBox(el));
}

// ---------- keyboard ----------
const mics = new Map(); // text box or 'board' -> what its microphone button does

export function offerMic(key, press) {
  mics.set(key, press);
  return () => { mics.delete(key); endVoice(key); };
}

if (voiceSupported) {
  window.addEventListener('keydown', (e) => {
    const shortcut = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'KeyM' || e.key.toLowerCase() === 'm');
    if (shown.key ? !shortcut && e.key !== 'Escape' : !shortcut) return;
    const el = document.activeElement;
    const press = shown.key ? stopVoice
      : mics.get(el) || (!el?.matches('input, textarea, select') && !document.querySelector('dialog[open]') && mics.get('board'));
    if (!press) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // Escape only stops listening; the next one closes the note or dialog
    if (!e.repeat) press();
  }, true);
  // never listen from a tab nobody is looking at
  document.addEventListener('visibilitychange', () => document.hidden && stopVoice());
}
