// The box you write a comment or a reply in, on the board and in the side panel.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { Avatar } from './kit.jsx';
import { MicButton } from './Mic.jsx';
import { endVoice } from './voice.js';

const MENTION = /(^|[^a-z0-9_])@([a-z0-9_]*)$/i; // being typed right before the caret

/** `drafts` is a Map that keeps what was written but not sent, under `draftKey`, when the box closes. */
export default function Composer({ label, placeholder, members, me, drafts, draftKey, onSend, autoFocus }) {
  const [text, setText] = useState(() => drafts.get(draftKey) || '');
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0); // the highlighted suggestion
  const [closed, setClosed] = useState(false); // the suggestions, by Escape
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    if (!autoFocus) return;
    box.current.focus({ preventScroll: true });
    box.current.setSelectionRange(text.length, text.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { // as tall as the text, up to the limit in the CSS
    box.current.style.height = 'auto';
    box.current.style.height = `${box.current.scrollHeight + 2}px`;
  }, [text]);

  const change = () => {
    const { value, selectionStart } = box.current;
    setText(value);
    setCaret(selectionStart);
    setPick(0);
    setClosed(false);
    if (value.trim()) drafts.set(draftKey, value);
    else drafts.delete(draftKey);
  };

  const typed = !closed && text.slice(0, caret).match(MENTION)?.[2].toLowerCase();
  const fits = (m) => m.id !== me.id && [m.handle, ...m.name.toLowerCase().split(/\s+/)].some((w) => w.startsWith(typed));
  const suggestions = typeof typed === 'string' ? members.filter(fits).slice(0, 5) : [];
  const mention = (m) => {
    box.current.setRangeText(`@${m.handle} `, caret - typed.length - 1, caret, 'end');
    change();
    box.current.focus({ preventScroll: true });
  };

  const send = async (e) => {
    e?.preventDefault();
    endVoice(box.current);
    const body = box.current.value.trim();
    if (!body || sending) return;
    setSending(true);
    setErr(null);
    try {
      await onSend(body);
      drafts.delete(draftKey);
      setText('');
    } catch (e2) { setErr(e2.message); }
    setSending(false);
  };

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (suggestions.length) {
      const n = suggestions.length;
      const act = {
        ArrowDown: () => setPick((pick + 1) % n), ArrowUp: () => setPick((pick + n - 1) % n),
        Enter: () => mention(suggestions[pick]), Tab: () => mention(suggestions[pick]), Escape: () => setClosed(true),
      }[e.key];
      if (act) { e.preventDefault(); e.stopPropagation(); act(); }
      if (act) return;
    }
    if (e.key === 'Enter' && !e.shiftKey) send(e);
  };

  return (
    <form className="composer" onSubmit={send}>
      {suggestions.length > 0 && (
        <div className="suggest" role="listbox" aria-label="People to mention">
          {suggestions.map((m, i) => (
            <button type="button" role="option" aria-selected={i === pick} key={m.id} className="item" onMouseDown={(e) => e.preventDefault()} onClick={() => mention(m)}>
              <Avatar id={m.id} name={m.name} size={24} />{m.name}<span className="muted small">@{m.handle}</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer-box">
        <textarea ref={box} rows={1} aria-label={label} placeholder={placeholder} value={text} readOnly={sending}
          onChange={change} onSelect={() => setCaret(box.current.selectionStart)} onKeyDown={onKeyDown} />
        <div className="composer-bar">
          <span className="muted small">@ to mention</span>
          <MicButton box={box} />
          <button className="primary send" aria-label={`Post ${label.toLowerCase()}`} title="Post (Enter)" disabled={!text.trim() || sending}><ArrowUp size={16} /></button>
        </div>
      </div>
      {err && <div className="error small">{err}</div>}
    </form>
  );
}
