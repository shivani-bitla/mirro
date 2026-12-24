// Every comment on the board in one list. Writing a new one happens on the board (BoardComments.jsx).
import React, { useState } from 'react';
import { CornerDownRight, MessageCirclePlus } from 'lucide-react';
import { pinPoint } from '../board/pins.js';
import { plural } from './kit.jsx';
import Composer from './Composer.jsx';
import { Messages, ResolveButton, aboutLabel } from './Thread.jsx';

export default function CommentsPanel({ store, me, comments, openId, onOpen, onAdd, drafts }) {
  const { threads, members, post, resolve } = comments;
  const [replyTo, setReplyTo] = useState(null);
  const [showResolved, setShowResolved] = useState(false);
  const waiting = threads.filter((t) => !t.resolved).length;
  const list = threads.filter((t) => showResolved || !t.resolved).reverse(); // newest first

  return (
    <div className="panel">
      {threads.length > 0 && (
        <div className="panel-bar">
          <span>{waiting ? plural(waiting, 'open comment') : 'All comments are resolved'}</span>
          {waiting < threads.length && <label className="switch"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />Show resolved</label>}
        </div>
      )}
      <div className="threads">
        {list.map((t) => {
          const about = aboutLabel(t, store);
          return (
            <article key={t.id} className={`thread ${t.resolved ? 'resolved' : ''} ${t.id === openId ? 'current' : ''}`}>
              {pinPoint(t, (id) => store.get(id))
                ? <button className="thread-target" title="Show on the board" onClick={() => onOpen(t)}><CornerDownRight size={14} />{about}</button>
                : <span className="thread-target">{about}</span>}
              <Messages thread={t} />
              {store.canComment && (
                <div className="thread-actions">
                  <button className="link" onClick={() => setReplyTo(replyTo === t.id ? null : t.id)}>Reply</button>
                  <ResolveButton thread={t} onResolve={resolve} />
                </div>
              )}
              {replyTo === t.id && (
                <Composer label="Reply" placeholder="Reply" members={members} me={me} drafts={drafts} draftKey={t.id} autoFocus
                  onSend={async (body) => { await post({ body, parent_id: t.id }); setReplyTo(null); }} />
              )}
            </article>
          );
        })}
        {!threads.length && (
          <div className="panel-empty">
            <b>No comments yet</b>
            <span className="muted">{store.canComment ? 'Press the button below, then click anything on the board to comment on it.' : 'Comments that people leave on this board show up here.'}</span>
          </div>
        )}
      </div>
      <div className="panel-foot">
        {store.canComment
          ? <button onClick={onAdd}><MessageCirclePlus size={16} />Add a comment</button>
          : <p className="muted small">You can read comments here. Ask an owner for comment access to post.</p>}
      </div>
    </div>
  );
}
