// A board's comments, kept up to date while the board is open. The pins on the board and the
// list in the side panel both read from here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { toast } from './overlays.jsx';

export function useComments(boardId, store, me) {
  const [comments, setComments] = useState([]);
  const [members, setMembers] = useState([]);
  const latest = useRef(0);
  const url = `/boards/${boardId}/comments`;

  const load = useCallback(async () => {
    const n = ++latest.current; // answers can arrive out of order: only the newest one counts
    try {
      const r = await api(url);
      if (n === latest.current) setComments(r.comments);
      return r.comments;
    } catch { return []; } // the timer below asks again
  }, [url]);

  useEffect(() => {
    if (store) api(`/boards/${boardId}/members`).then((r) => setMembers(r.members)).catch(() => {});
  }, [boardId, store]);

  // The server says when comments change. We may miss that, so also look after every
  // (re)connect, and on a slow timer that speeds up while there is no connection.
  useEffect(() => {
    if (!store) return undefined;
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

  /** Every conversation, oldest first: its first comment, with the replies to it. */
  const threads = useMemo(() => {
    const byId = new Map(comments.filter((c) => !c.parent_id).map((c) => [c.id, { ...c, replies: [] }]));
    for (const c of comments) byId.get(c.parent_id)?.replies.push(c);
    return [...byId.values()];
  }, [comments]);

  /** Post a comment. It shows up at once, without waiting for the list to load again. */
  const post = async (fields) => {
    const { comment } = await api(url, { method: 'POST', body: fields });
    setComments((list) => (list.some((c) => c.id === comment.id) ? list : [...list, { author_name: me.name, ...comment }]));
    load();
  };

  const resolve = async (thread, resolved = true) => {
    setComments((list) => list.map((c) => (c.id === thread.id ? { ...c, resolved } : c)));
    try {
      await api(`${url}/${thread.id}`, { method: 'PATCH', body: { resolved } });
    } catch (e) { toast(e.message); }
    load();
  };

  /** The conversation a comment belongs to, asking the server if it isn't in the list yet. */
  const find = async (id) => {
    const rootOf = (list) => { const c = list.find((x) => x.id === id); return c && list.find((x) => x.id === (c.parent_id || c.id)); };
    return rootOf(comments) || rootOf(await load());
  };

  return { threads, members, post, resolve, find };
}
