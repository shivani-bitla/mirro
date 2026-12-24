import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { ArrowUp, Check, CornerDownRight, RotateCcw, X } from 'lucide-react';
import { api } from '../api.js';
import { Avatar, Time } from './kit.jsx';
import { MicButton } from './Mic.jsx';
import { endVoice } from './voice.js';

const TYPE_LABEL = { sticky: 'Sticky note', rect: 'Rectangle', ellipse: 'Ellipse', text: 'Text', connector: 'Connector', frame: 'Frame' };

export default function CommentsPanel({ boardId, role, me, selection, store, onFocus, onCounts, hidden }) {
  const [comments, setComments] = useState([]);
  const [members, setMembers] = useState([]);
  const [draft, setDraft] = useState('');
  const draftBox = useRef(null);
  const [replyTo, setReplyTo] = useState(null);
  const [showResolved, setShowResolved] = useState(false);
  const [err, setErr] = useState(null);
  const canComment = role !== 'viewer';
  const target = selection.length === 1 ? selection[0] : null;

  const latest = useRef(0);
  const load = useCallback(() => {
    const n = ++latest.current; // answers can arrive out of order: only the newest one counts
    api(`/boards/${boardId}/comments`).then((r) => n === latest.current && setComments(r.comments)).catch(() => {});
  }, [boardId]);
  useEffect(() => {
    api(`/boards/${boardId}/members`).then((r) => setMembers(r.members)).catch(() => {});
  }, [boardId]);
  // The server says when comments change. We may miss that, so also look after every
  // (re)connect, and on a slow timer that speeds up while there is no connection.
  useEffect(() => {
    let timer;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(check, store.synced ? 60_000 : 10_000);
      load();
    };
    check();
    const off = store.on((type) => (type === 'comments' || (type === 'status' && store.synced)) && check());
    return () => { clearTimeout(timer); off(); };
  }, [store, load]);

  useEffect(() => {
    const m = new Map();
    for (const c of comments) if (c.object_id && !c.resolved && !c.parent_id) m.set(c.object_id, (m.get(c.object_id) || 0) + 1);
    onCounts(m);
  }, [comments, onCounts]);

  const threads = useMemo(() => {
    const roots = comments.filter((c) => !c.parent_id && (showResolved || !c.resolved));
    const replies = (id) => comments.filter((c) => c.parent_id === id);
    const list = target ? roots.filter((c) => c.object_id === target) : roots;
    return list.map((r) => ({ ...r, replies: replies(r.id) })).reverse();
  }, [comments, target, showResolved]);

  const mention = draft.match(/@([a-z0-9_]*)$/i);
  const suggestions = mention ? members.filter((m) => m.handle.startsWith(mention[1].toLowerCase()) && m.id !== me.id).slice(0, 5) : [];

  const submit = async (e) => {
    e.preventDefault();
    if (!draft.trim()) return;
    endVoice(draftBox.current);
    setErr(null);
    try {
      await api(`/boards/${boardId}/comments`, { method: 'POST', body: { body: draft, object_id: replyTo ? undefined : target, parent_id: replyTo?.id } });
      setDraft('');
      setReplyTo(null);
      load();
    } catch (e2) { setErr(e2.message); }
  };

  const resolve = async (c) => {
    await api(`/boards/${boardId}/comments/${c.id}`, { method: 'PATCH', body: { resolved: !c.resolved } });
    load();
  };

  const label = (oid) => {
    const o = store.get(oid);
    if (!o) return 'Deleted object';
    const text = (o.text || '').replace(/\s+/g, ' ').trim();
    return text ? (text.length > 36 ? `${text.slice(0, 35)}…` : text) : TYPE_LABEL[o.type] || o.type;
  };

  const render = (body) => body.split(/(@[a-z0-9_]+)/gi).map((part, i) => (part.startsWith('@') ? <b key={i} className="mention">{part}</b> : part));

  const hasResolved = comments.some((c) => !c.parent_id && c.resolved);

  return (
    <div className="panel" hidden={hidden}>
      <div className="panel-bar">
        <span>{target ? <>On <b>{label(target)}</b></> : 'Everything on this board'}</span>
        {hasResolved && <label className="switch"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />Show resolved</label>}
      </div>
      <div className="threads">
        {threads.map((t) => (
          <article key={t.id} className={`thread ${t.resolved ? 'resolved' : ''}`}>
            {t.object_id && !target && <button className="thread-target" onClick={() => onFocus(t.object_id)}><CornerDownRight size={14} />{label(t.object_id)}</button>}
            {[t, ...t.replies].map((c) => (
              <div key={c.id} className="comment">
                <Avatar id={c.author_id} name={c.author_name} size={28} />
                <div className="who">
                  <div><b>{c.author_name}</b>{c.author_is_bot && <span className="pill">AI</span>} <Time at={c.created_at} /></div>
                  <div className="comment-body">{render(c.body)}</div>
                </div>
              </div>
            ))}
            {canComment && (
              <div className="thread-actions">
                <button className="link" onClick={() => setReplyTo(t)}>Reply</button>
                <button className="link" onClick={() => resolve(t)}>{t.resolved ? <><RotateCcw size={14} />Reopen</> : <><Check size={14} />Resolve</>}</button>
              </div>
            )}
          </article>
        ))}
        {!threads.length && (
          <div className="panel-empty">
            <b>{target ? 'No comments on this object' : 'No comments yet'}</b>
            <span className="muted">{canComment ? 'Select an object to comment on it, or write to the whole board below. Use @ to notify someone.' : 'Comments that people leave on this board show up here.'}</span>
          </div>
        )}
      </div>
      {canComment ? (
        <form className="composer" onSubmit={submit}>
          {replyTo && <div className="replying">Replying to {replyTo.author_name}<button type="button" className="icon-btn" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X size={14} /></button></div>}
          {suggestions.length > 0 && (
            <div className="suggest">
              {suggestions.map((m) => (
                <button type="button" key={m.id} className="item" onClick={() => setDraft(draft.replace(/@([a-z0-9_]*)$/i, `@${m.handle} `))}><Avatar id={m.id} name={m.name} size={24} />{m.name}<span className="muted small">@{m.handle}</span></button>
              ))}
            </div>
          )}
          <div className="composer-box">
            <textarea ref={draftBox} rows={2} aria-label="Comment" placeholder={replyTo ? 'Write a reply' : target ? 'Comment on this object' : 'Comment on the board'} value={draft}
              onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e); }} />
            {!hidden && <MicButton box={draftBox} />}
            <button className="primary send" aria-label="Post comment" title="Post (Ctrl Enter)" disabled={!draft.trim()}><ArrowUp size={16} /></button>
          </div>
          {err && <div className="error small">{err}</div>}
        </form>
      ) : <p className="muted small panel-foot">You can read comments here. Ask an owner for comment access to post.</p>}
    </div>
  );
}
