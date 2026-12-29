// "Correct": the AI tidies up words that were spoken or typed, such as misheard words, slips in
// grammar and repeated phrases. It only runs when it is pressed, and pressing it again puts the
// old words back.
import React, { createContext, useContext, useState } from 'react';
import { LoaderCircle, Undo2, WandSparkles } from 'lucide-react';
import { api } from '../api.js';
import { toast } from './overlays.jsx';
import { finishVoice } from './voice.js';

/** The id of the open board. AI jobs belong to a board, so without one there is no button. */
export const OnBoard = createContext(null);

const GIVE_UP_MS = 45_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => a.length === b.length && a.every((t, i) => t === b[i]);

async function ask(boardId, texts) {
  const { job_id: id } = await api(`/boards/${boardId}/ai/correct`, { method: 'POST', body: { texts } });
  for (const end = Date.now() + GIVE_UP_MS; Date.now() < end;) {
    await wait(400);
    const job = await api(`/ai/jobs/${id}`);
    if (job.status === 'done') return job.result.texts;
    if (job.status === 'failed') break;
  }
  throw new Error('no answer');
}

/**
 * Correct the texts that `read` returns and hand them to `write`, both as lists in the same order.
 * A text that changed in the meantime is left alone. Returns { before, after }, or null if
 * nothing was written.
 */
export async function correct(boardId, read, write) {
  try {
    await finishVoice(); // the last words may still be on their way
    const sent = read();
    if (!sent.length) return null;
    const fixed = await ask(boardId, sent);
    const before = read();
    const after = before.map((t, i) => (t === sent[i] ? fixed[i] : t));
    if (same(after, before)) {
      toast(same(fixed, sent) ? 'Nothing to correct.' : 'The text changed while it was being corrected, so it was left as it is.');
      return null;
    }
    write(after);
    return { before, after };
  } catch (e) {
    toast(e.code === 'too_long' ? e.message : 'Mirro couldn’t correct that just now. Your words are unchanged.');
    return null;
  }
}

/** Goes next to a microphone. */
export function CorrectButton({ read, write, className = 'correct', size = 16 }) {
  const boardId = useContext(OnBoard);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);
  if (!boardId) return null;
  const undo = last && same(read(), last.after);
  const press = async () => {
    if (undo) { write(last.before); setLast(null); return; }
    setBusy(true);
    setLast(await correct(boardId, read, write));
    setBusy(false);
  };
  const label = busy ? 'Correcting' : undo ? 'Undo the correction' : 'Correct the sentence';
  const Icon = busy ? LoaderCircle : undo ? Undo2 : WandSparkles;
  return (
    <button type="button" className={className} aria-label={label} title={busy || undo ? label : `${label} with AI`} aria-busy={busy}
      disabled={busy || !read().some((t) => t?.trim())} onMouseDown={(e) => e.preventDefault()} onClick={press}><Icon size={size} /></button>
  );
}
