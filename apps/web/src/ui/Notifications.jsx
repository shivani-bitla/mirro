import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { go } from '../App.jsx';

export default function Notifications() {
  const [data, setData] = useState({ notifications: [], unread: 0 });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => api('/notifications').then((d) => alive && setData(d)).catch(() => {});
    load();
    const t = setInterval(load, 10000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const markAll = async () => {
    await api('/notifications/read', { method: 'POST', body: {} });
    setData({ ...data, unread: 0, notifications: data.notifications.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })) });
  };
  return (
    <div className="notif">
      <button className="icon-btn" title="Notifications" onClick={() => setOpen(!open)}>
        🔔{data.unread > 0 && <span className="badge">{data.unread}</span>}
      </button>
      {open && (
        <div className="popover notif-pop">
          <div className="row"><b>Notifications</b><div className="spacer" /><button className="link" onClick={markAll}>Mark all read</button></div>
          {!data.notifications.length && <div className="muted">Nothing yet. You'll be notified when someone @mentions you or replies.</div>}
          {data.notifications.map((n) => (
            <button key={n.id} className={`notif-item ${n.read_at ? '' : 'unread'}`} onClick={() => {
              setOpen(false);
              api('/notifications/read', { method: 'POST', body: { ids: [n.id] } });
              go(`/b/${n.board_id}${n.object_id ? `?focus=${n.object_id}` : ''}`);
            }}>
              <div>{n.body}</div>
              <div className="muted small">{n.board_title} · {new Date(n.created_at).toLocaleString()}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
