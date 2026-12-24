// The parts of a conversation that the board and the side panel both show.
import React from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { Avatar, Time } from './kit.jsx';

const TYPE_LABEL = { sticky: 'Sticky note', rect: 'Rectangle', ellipse: 'Ellipse', text: 'Text', connector: 'Connector', frame: 'Frame' };

/** What a comment is about, in a few words. */
export function aboutLabel({ object_id: id, x }, store) {
  if (!id) return x == null ? 'The whole board' : 'A spot on the board';
  const o = store.get(id);
  if (!o) return 'Deleted object';
  const text = (o.text || '').replace(/\s+/g, ' ').trim();
  return text ? (text.length > 36 ? `${text.slice(0, 35)}…` : text) : TYPE_LABEL[o.type] || o.type;
}

const withMentions = (body) => body.split(/(@[a-z0-9_]+)/gi).map((part, i) => (part.startsWith('@') ? <b key={i} className="mention">{part}</b> : part));

export function Messages({ thread }) {
  return [thread, ...thread.replies].map((c) => (
    <div key={c.id} className="comment">
      <Avatar id={c.author_id} name={c.author_name} size={28} />
      <div className="who">
        <div><b>{c.author_name}</b>{c.author_is_bot && <span className="pill">AI</span>} <Time at={c.created_at} /></div>
        <div className="comment-body">{withMentions(c.body)}</div>
      </div>
    </div>
  ));
}

export function ResolveButton({ thread, onResolve }) {
  return (
    <button type="button" className="link" onClick={() => onResolve(thread, !thread.resolved)}>
      {thread.resolved ? <><RotateCcw size={14} />Reopen</> : <><Check size={14} />Resolve</>}
    </button>
  );
}
