// The microphone controls: one for every text box, and the board's own.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Mic, Square, StickyNote, Type } from 'lucide-react';
import { DEFAULTS } from '@mirro/shared';
import { STICKY_COLORS } from '../board/controller.js';
import { textHeight } from '../board/render.js';
import { startAsBody } from '../board/textStyle.js';
import { splitNotes } from '../board/speech.js';
import { VOICE_KEY, endVoice, offerMic, speakInto, startVoice, stopVoice, useVoiceKey, useVoiceWords, voiceSupported } from './voice.js';

const keepFocus = (e) => e.preventDefault(); // the caret stays in the text box

/** Sits in the corner of a text box. `box` is a ref to it; `replace` clears it first; `label` shows words next to the icon. */
export function MicButton({ box, replace, label, autoStart }) {
  const key = useVoiceKey();
  const on = Boolean(key) && key === box.current;
  const press = useRef(null);
  press.current = () => (on ? stopVoice() : speakInto(box.current, { replace }));
  useEffect(() => {
    const withdraw = offerMic(box.current, () => press.current());
    if (autoStart) press.current();
    return withdraw;
  }, [box]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!voiceSupported) return null;
  return (
    <button type="button" className={`mic ${on ? 'rec' : ''}`} aria-pressed={on} aria-label="Voice typing" title={`${on ? 'Stop' : 'Speak instead of typing'} (${VOICE_KEY})`}
      onMouseDown={keepFocus} onClick={() => press.current()}>
      <Mic size={16} />{label && <>{on ? 'Stop' : label}<kbd>{VOICE_KEY}</kbd></>}
    </button>
  );
}

/** The one under the text box that is open on the canvas. */
export function EditorMic({ editor, spot }) {
  const box = useMemo(() => ({ current: editor }), [editor]);
  return <div className="editor-mic floating" style={spot}><MicButton box={box} label="Speak" /></div>;
}

const KINDS = [
  ['sticky', 'Sticky notes', StickyNote, 'a sticky note'], ['text', 'Text', Type, 'text'],
  ['rect', 'Rectangles', Square, 'a rectangle'], ['ellipse', 'Ellipses', Circle, 'an ellipse'],
];
const NAMES = { sticky: 'sticky note', text: 'text', rect: 'rectangle', ellipse: 'ellipse', frame: 'frame', connector: 'connector' };

/**
 * The microphone in the board's toolbar. It speaks into the text you are editing, else into the
 * one object you have selected, else it adds a new object for each sentence.
 */
export function useBoardVoice(store, ctlRef, ui) {
  const key = useVoiceKey();
  const [kind, setKind] = useState('sticky');
  const kindRef = useRef(kind);
  const colorRef = useRef(4);
  const adding = key === 'board';
  const on = adding || (Boolean(key) && key === ui.editor);
  const one = ui.selection.length === 1 ? store?.get(ui.selection[0]) : null;

  const make = (type) => { kindRef.current = type; setKind(type); };

  const addTo = (ctl) => {
    let last = null;
    const add = (words) => splitNotes(words).forEach((text) => {
      const type = kindRef.current;
      const fields = { type, text, w: DEFAULTS[type].w, h: DEFAULTS[type].h, ...startAsBody(type) };
      if (type === 'sticky') fields.fill = STICKY_COLORS[colorRef.current++ % STICKY_COLORS.length];
      if (type === 'text') fields.h = textHeight(fields);
      Object.assign(fields, ctl.freeSpot(fields.w, fields.h));
      store.stopCapturing(); // each one is its own undo step
      last = store.create(fields);
      if (!ctl.editing) ctl.select([last]);
      ctl.reveal(last);
    });
    return {
      key: 'board',
      write: (words, final) => final && add(words),
      done: (words) => {
        add(words);
        // leave nothing selected, or the next press would speak into the last note
        if (ctl.selection.size === 1 && ctl.selection.has(last)) ctl.select([]);
      },
    };
  };

  const press = useRef(null);
  press.current = () => {
    const ctl = ctlRef.current;
    if (!ctl || store.readOnly) return;
    if (on) return stopVoice();
    if (ctl.editor) return speakInto(ctl.editor);
    // ask the canvas, not the last render: a key can come right after a click
    if (KINDS.some(([k]) => k === ctl.tool)) { make(ctl.tool); ctl.setTool('select'); }
    else if (ctl.selection.size === 1) return ctl.startEditing([...ctl.selection][0], { speak: true });
    startVoice(addTo(ctl));
  };
  useEffect(() => (store ? offerMic('board', () => press.current()) : undefined), [store]);
  useEffect(() => (ui.editor ? offerMic(ui.editor, () => press.current()) : undefined), [ui.editor]); // Alt+M while typing

  const label = !voiceSupported ? 'Voice needs Chrome or Safari'
    : on ? 'Stop listening' : one ? `Speak into this ${NAMES[one.type]}` : 'Voice to sticky notes and shapes';
  return { on, adding, kind, make, label, press: () => press.current() };
}

/** Shown while speaking new objects onto the board. */
export function VoiceBar({ kind, make }) {
  const words = useVoiceWords();
  const [, , , becomes] = KINDS.find(([k]) => k === kind);
  return (
    <div className="voice-bar" role="group" aria-label="Voice" onMouseDown={keepFocus}>
      <span className="rec-dot" />
      <span className="voice-words">{words || `Each sentence becomes ${becomes}. Pause, or say “new note”, to start the next one.`}</span>
      <div className="voice-kinds">
        {KINDS.map(([k, label, Icon]) => <button key={k} className="tool" aria-pressed={k === kind} aria-label={label} title={label} onClick={() => make(k)}><Icon size={17} strokeWidth={1.8} /></button>)}
      </div>
      <button onClick={stopVoice}>Stop</button>
    </div>
  );
}
