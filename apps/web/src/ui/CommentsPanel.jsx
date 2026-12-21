import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { api } from '../api.js';

export default function CommentsPanel({ boardId, role, me, selection, store, onFocus, onCounts }) {
  const [comments, setComments] = useState([]);
  const [members, setMembers] = useState([]);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [showResolved, setShowResolved] = useState(false);
  const [err, setErr] = useState(null);
  const canComment = role !== 'viewer';
  const target = selection.length === 1 ? selection[0] : null;

  const load = useCallback(() => api(`/boards/${boardId}/comments`).then((r) => setComments(r.comments)).catch(() => {}), [boardId]);
  useEffect(() => {
    load();
    api(`/boards/${boardId}/members`).then((r) => setMembers(r.members)).catch(() => {});
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [boardId, load]);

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
    if (!o) return 'deleted object';
    return `${o.type}${o.text ? `: “${o.text.slice(0, 30)}”` : ''}`;
  };

  const render = (body) => body.split(/(@[a-z0-9_]+)/gi).map((part, i) => (part.startsWith('@') ? <b key={i} className="mention">{part}</b> : part));

  return (
    <div className="panel">
      <div className="row small">
        <span className="muted">{target ? `Comments on ${label(target)}` : 'All comments · select an object to comment on it'}</span>
        <div className="spacer" />
        <label className="muted"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> resolved</label>
      </div>
      <div className="threads">
        {threads.map((t) => (
          <div key={t.id} className={`thread ${t.resolved ? 'resolved' : ''}`}>
            {t.object_id && !target && <button className="link small" onClick={() => onFocus(t.object_id)}>On {label(t.object_id)}</button>}
            {[t, ...t.replies].map((c) => (
              <div key={c.id} className="comment">
                <div className="small"><b>{c.author_name}</b>{c.author_is_bot && <span className="ai-pill">AI</span>} <span className="muted">{new Date(c.created_at).toLocaleString()}</span></div>
                <div>{render(c.body)}</div>
              </div>
            ))}
            {canComment && (
              <div className="row small">
                <button className="link" onClick={() => setReplyTo(t)}>Reply</button>
                <button className="link" onClick={() => resolve(t)}>{t.resolved ? 'Reopen' : 'Resolve'}</button>
              </div>
            )}
          </div>
        ))}
        {!threads.length && <div className="muted small">No comments yet.</div>}
      </div>
      {canComment ? (
        <form className="composer" onSubmit={submit}>
          {replyTo && <div className="small muted">Replying to {replyTo.author_name} <button type="button" className="link" onClick={() => setReplyTo(null)}>cancel</button></div>}
          <textarea placeholder={target || replyTo ? 'Write a comment… use @name to mention' : 'Comment on the board… use @name to mention'} value={draft}
            onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e); }} />
          {suggestions.length > 0 && (
            <div className="suggest">
              {suggestions.map((m) => (
                <button type="button" key={m.id} onClick={() => setDraft(draft.replace(/@([a-z0-9_]*)$/i, `@${m.handle} `))}>@{m.handle} <span className="muted">{m.name}</span></button>
              ))}
            </div>
          )}
          {err && <div className="error small">{err}</div>}
          <button className="primary" disabled={!draft.trim()}>Comment</button>
        </form>
      ) : <div className="muted small">Viewers can read comments but not post them.</div>}
    </div>
  );
}
