// Comments on the board itself: a pin where each conversation is, and the box that opens next to
// it. They are HTML over the canvas, moved along with it after every frame the canvas draws.
import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { pinPoint } from '../board/pins.js';
import { Avatar } from './kit.jsx';
import Composer from './Composer.jsx';
import { Messages, ResolveButton, aboutLabel } from './Thread.jsx';

const PIN = 34; // px, as in the CSS
const STACK = 24; // px between pins that share the edge of one object
const CORNER = { x: -8, y: PIN + 10 }; // px from the corner to the first of them: clear of the resize handle, and of the text styles bar above
const MARGIN = 8;
const NEW = 'new';
const touch = matchMedia('(pointer: coarse)').matches;

/** `open` is what the box shows: { id } for a conversation, a place on the board for a new comment, or null. */
export default function BoardComments({ ctl, store, me, comments, open, setOpen, drafts }) {
  const { threads, members, post, resolve } = comments;
  const get = (id) => store.get(id);
  const layer = useRef(null);
  const box = useRef(null);
  const list = useRef(null);
  const thread = open?.id ? threads.find((t) => t.id === open.id) : null;
  const subject = open?.id ? thread : open; // what the box points at

  // comments without a spot of their own line up down the right edge of their object; on the whole board, they have no pin
  const pins = useMemo(() => {
    const corner = new Map();
    return threads.filter((t) => (t.object_id || t.x != null) && (!t.resolved || t.id === open?.id)).map((t) => {
      if (!t.object_id || t.x != null) return { t, nth: 0 };
      const nth = corner.get(t.object_id) || 0;
      corner.set(t.object_id, nth + 1);
      return { t, nth };
    });
  }, [threads, open?.id]);
  const inCorner = ({ t }) => subject.x == null && t.x == null && t.object_id === subject.object_id;
  const shown = subject && !thread ? [...pins, { t: { ...subject, id: NEW }, nth: pins.filter(inCorner).length }] : pins;

  const place = () => {
    const els = layer.current.children;
    const mine = shown.findIndex(({ t }) => t.id === (thread?.id || NEW)); // the pin the box belongs to
    const size = box.current && mine >= 0 && { w: box.current.offsetWidth, h: box.current.offsetHeight, pin: els[mine].offsetWidth || PIN };
    const scale = Math.max(0.5, Math.min(1, ctl.cam.zoom / 0.4)); // smaller on a board seen from afar
    let at = null;
    shown.forEach(({ t, nth }, i) => {
      const p = pinPoint(t, get);
      const s = p && ctl.toScreen(p.x, p.y);
      if (s && t.x == null) {
        const edge = get(t.object_id).type === 'connector' ? { x: 0, y: 0 } : CORNER;
        s.x += edge.x * scale;
        s.y += (edge.y + nth * STACK) * scale;
      }
      if (i === mine) at = s;
      const visible = s && s.x > -PIN && s.x < ctl.w && s.y > 0 && s.y < ctl.h + PIN;
      els[i].style.display = visible ? '' : 'none';
      if (visible) els[i].style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y - PIN)}px) scale(${i === mine ? 1 : scale})`;
    });
    if (!size || !at) return; // nothing to point at any more: the box stays where it is
    const keep = (v, max) => Math.max(MARGIN, Math.min(v, max - MARGIN));
    const right = at.x + size.pin + MARGIN, left = at.x - MARGIN - size.w;
    let x = right, y = at.y - PIN;
    if (right + size.w > ctl.w - MARGIN) {
      x = left;
      if (left < MARGIN) { // no room at either side, as on a phone: go under the pin, or over it
        x = at.x;
        y = at.y + MARGIN + size.h < ctl.h ? at.y + MARGIN : at.y - PIN - MARGIN - size.h;
      }
    }
    box.current.style.transform = `translate(${Math.round(keep(x, ctl.w - size.w))}px, ${Math.round(keep(y, ctl.h - size.h))}px)`;
  };
  const placeRef = useRef(null);
  useLayoutEffect(() => { // before the browser paints, and before the text box takes the focus
    placeRef.current = place;
    place();
  });
  useEffect(() => ctl.onFrame(() => placeRef.current()), [ctl]);

  useEffect(() => {
    const onWheel = (e) => ctl.onWheel(e); // a pin under the mouse doesn't stop scrolling and zooming
    const el = layer.current;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ctl]);

  const about = subject?.object_id || null;
  useEffect(() => {
    ctl.mark(about);
    return () => ctl.mark(null);
  }, [ctl, about]);

  const isOpen = Boolean(subject);
  useEffect(() => {
    if (!isOpen) return undefined;
    const grown = new ResizeObserver(() => placeRef.current());
    grown.observe(box.current);
    return () => grown.disconnect();
  }, [isOpen]);

  // start at the newest reply, and follow new ones
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [thread?.id, thread?.replies.length]);

  // a viewer's box has no text box to focus, and on a phone the keyboard would cover the conversation
  useEffect(() => { if (thread && (!store.canComment || touch)) box.current.focus({ preventScroll: true }); }, [thread?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => { setOpen(null); ctl.canvas.focus({ preventScroll: true }); };
  const buttons = useMemo(() => pins.map(({ t }) => ( // kept while the board only pans or zooms
    <button key={t.id} type="button" className="pin" aria-expanded={t.id === open?.id} aria-label={`Comment by ${t.author_name}: ${t.body}`}
      onClick={() => (t.id === open?.id ? close() : setOpen({ id: t.id }))}>
      <Avatar id={t.author_id} name={t.author_name} size={26} title={undefined} />
      {t.replies.length > 0 && <span className="pin-count">{t.replies.length + 1}</span>}
      <span className="pin-preview"><b>{t.author_name}</b><span>{t.body}</span></span>
    </button>
  )), [pins, open?.id, ctl]); // eslint-disable-line react-hooks/exhaustive-deps
  const sendNew = async (body) => {
    await post({ body, object_id: open.object_id, x: open.x, y: open.y });
    close();
  };
  const writing = { members, me, drafts };

  return (
    <>
      <div className="pins" ref={layer}>
        {buttons}
        {shown !== pins && <span className="pin draft"><Plus size={16} /></span>}
      </div>
      {subject && (
        <div className="comment-box floating" ref={box} role="dialog" tabIndex={-1} aria-label={thread ? 'Conversation' : 'New comment'}
          onKeyDown={(e) => { if (e.key === 'Escape') close(); e.stopPropagation(); /* keep canvas shortcuts off */ }}>
          <header>
            <span className="about">{subject.object_id ? <>On <b>{aboutLabel(subject, store)}</b></> : aboutLabel(subject, store)}</span>
            {thread && store.canComment && <ResolveButton thread={thread} onResolve={(t, resolved) => { resolve(t, resolved); if (resolved) close(); }} />}
            <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}><X size={16} /></button>
          </header>
          {thread && <div className="messages" ref={list}><Messages thread={thread} /></div>}
          {!thread ? <Composer key={NEW} {...writing} label="Comment" placeholder="Add a comment" draftKey={NEW} onSend={sendNew} autoFocus />
            : store.canComment ? <Composer key={thread.id} {...writing} label="Reply" placeholder="Reply" draftKey={thread.id} onSend={(body) => post({ body, parent_id: thread.id })} autoFocus={!touch} />
              : <p className="muted small">Ask an owner for comment access to reply.</p>}
        </div>
      )}
    </>
  );
}
