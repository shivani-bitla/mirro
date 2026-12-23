import React, { useEffect, useState } from 'react';
import { AtSign, Bell, Reply } from 'lucide-react';
import { api } from '../api.js';
import { watchBell } from '../bell.js';
import { go } from '../App.jsx';
import { Menu, timeAgo } from './kit.jsx';

/** onChange (optional) is called whenever this person's notifications may have changed. */
export default function Notifications({ onChange }) {
  const [data, setData] = useState({ notifications: [], unread: 0 });
  useEffect(() => {
    let latest = 0;
    const load = () => {
      const n = ++latest; // answers can arrive out of order: only the newest one counts
      api('/notifications').then((d) => n === latest && setData(d)).catch(() => {});
    };
    const stop = watchBell(() => { load(); onChange?.(); });
    return () => { latest = 0; stop(); };
  }, [onChange]);
  const markAll = async () => {
    await api('/notifications/read', { method: 'POST', body: {} });
    setData({ ...data, unread: 0, notifications: data.notifications.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })) });
  };
  const openItem = (n) => {
    api('/notifications/read', { method: 'POST', body: { ids: [n.id] } });
    if (!n.read_at) setData({ unread: data.unread - 1, notifications: data.notifications.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)) });
    go(`/b/${n.board_id}?comment=${n.comment_id}${n.object_id ? `&focus=${n.object_id}` : ''}`);
  };
  return (
    <Menu className="notif-pop" trigger={(p) => (
      <button {...p} type="button" className="icon-btn" title="Notifications" aria-label={data.unread ? `Notifications, ${data.unread} unread` : 'Notifications'}>
        <Bell size={18} />{data.unread > 0 && <span className="badge">{data.unread}</span>}
      </button>
    )}>
      {(close) => (
        <>
          <div className="pop-head"><b>Notifications</b>{data.unread > 0 && <button type="button" className="link" onClick={markAll}>Mark all as read</button>}</div>
          {!data.notifications.length && <p className="muted pop-empty">Nothing yet. You'll hear about it here when someone mentions you or replies.</p>}
          {data.notifications.map((n) => (
            <button type="button" key={n.id} className={`notif-item ${n.read_at ? '' : 'unread'}`} onClick={() => { close(); openItem(n); }}>
              <span className="notif-kind">{n.kind === 'mention' ? <AtSign size={16} /> : <Reply size={16} />}</span>
              <span className="who"><span>{n.body}</span><span className="muted small">{n.board_title} · {timeAgo(n.created_at)}</span></span>
            </button>
          ))}
        </>
      )}
    </Menu>
  );
}
