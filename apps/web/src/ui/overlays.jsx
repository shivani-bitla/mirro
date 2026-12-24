// Modal dialogs and toasts. askText / askConfirm / toast are plain functions, so
// the canvas controller can use them as well as React components. They replace the
// browser's prompt(), confirm() and alert(), which can't be styled and block the page.
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { MicButton } from './Mic.jsx';

let emit = () => {};
let nextId = 1;
const ask = (dialog) => new Promise((resolve) => emit({ type: 'dialog', dialog: { ...dialog, id: nextId++, resolve } }));

/** Ask for one line of text, or another kind of input (`input` is its props). Resolves to the string, or null if cancelled. */
export const askText = (opts) => ask({ kind: 'text', ...opts });
/** Ask a yes/no question. Resolves to true or false. */
export const askConfirm = (opts) => ask({ kind: 'confirm', ...opts });
export const toast = (text) => emit({ type: 'toast', toast: { id: nextId++, text } });

/** A native <dialog>: the browser handles the focus trap, Escape and the backdrop. */
export function Modal({ title, onClose, width = 440, children }) {
  const ref = useRef(null);
  useEffect(() => { if (!ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal" style={{ width }} aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}
      onKeyDown={(e) => e.stopPropagation() /* keep canvas shortcuts off while a dialog is open */}>
      <div className="modal-body">
        <header className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function AskDialog({ d, done }) {
  const [value, setValue] = useState(d.value || '');
  const box = useRef(null);
  const cancel = () => done(d.kind === 'text' ? null : false);
  const submit = (e) => {
    e.preventDefault();
    if (d.kind === 'text' && !d.optional && !value.trim()) return;
    done(d.kind === 'text' ? value : true);
  };
  return (
    <Modal title={d.title} onClose={cancel}>
      <form className="stack" onSubmit={submit}>
        {d.body && <p className="muted">{d.body}</p>}
        {d.kind === 'text' && (
          <div className="field">
            <label htmlFor="ask-text">{d.label}</label>
            <div className="mic-box">
              <input ref={box} id="ask-text" value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} autoFocus maxLength={120} {...d.input} />
              {!d.input && <MicButton box={box} autoStart={d.speak} />}
            </div>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={cancel}>Cancel</button>
          <button className="primary" autoFocus={d.kind === 'confirm'} disabled={d.kind === 'text' && !d.optional && !value.trim()}>{d.action || 'OK'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Mounted once, next to the app. */
export function Overlays() {
  const [dialogs, setDialogs] = useState([]);
  const [toasts, setToasts] = useState([]);
  const toastBox = useRef(null);
  useEffect(() => {
    emit = (ev) => {
      if (ev.type === 'dialog') setDialogs((l) => [...l, ev.dialog]);
      else {
        setToasts((l) => [...l, ev.toast]);
        setTimeout(() => setToasts((l) => l.filter((t) => t.id !== ev.toast.id)), 5000);
      }
    };
    return () => { emit = () => {}; };
  }, []);
  // shown as a popover, so that a toast is in front of an open dialog
  useEffect(() => {
    const el = toastBox.current;
    if (!el.showPopover) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (toasts.length) el.showPopover();
  }, [toasts.length]);
  return (
    <>
      {dialogs.map((d) => <AskDialog key={d.id} d={d} done={(v) => { setDialogs((l) => l.filter((x) => x.id !== d.id)); d.resolve(v); }} />)}
      <div ref={toastBox} className="toasts" popover="manual" role="status">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>
    </>
  );
}
