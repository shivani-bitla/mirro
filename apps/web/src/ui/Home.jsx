import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';
import { go } from '../App.jsx';
import Notifications from './Notifications.jsx';

export default function Home({ user, onLogout }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [wid, setWid] = useState(null);
  const [boards, setBoards] = useState([]);
  const [shared, setShared] = useState([]);
  const [members, setMembers] = useState([]);
  const [invite, setInvite] = useState({ email: '', role: 'editor' });
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const { workspaces } = await api('/workspaces');
    setWorkspaces(workspaces);
    setWid((w) => w || workspaces[0]?.id || null);
    const { boards } = await api('/boards');
    setShared(boards.filter((b) => !workspaces.some((w) => w.id === b.workspace_id)));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!wid) return;
    api(`/workspaces/${wid}/boards`).then((r) => setBoards(r.boards));
    api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
  }, [wid]);

  const ws = workspaces.find((w) => w.id === wid);
  const newBoard = async () => {
    const title = prompt('Board name', 'Untitled board');
    if (!title) return;
    const { id } = await api('/boards', { method: 'POST', body: { workspace_id: wid, title } });
    go(`/b/${id}`);
  };
  const newWorkspace = async () => {
    const name = prompt('Workspace name');
    if (!name) return;
    const w = await api('/workspaces', { method: 'POST', body: { name } });
    await load();
    setWid(w.id);
  };
  const addMember = async (e) => {
    e.preventDefault();
    try {
      await api(`/workspaces/${wid}/members`, { method: 'POST', body: invite });
      setMsg(`Added ${invite.email}`);
      setInvite({ ...invite, email: '' });
      api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
    } catch (e2) { setMsg(e2.message); }
  };

  return (
    <div className="home">
      <header className="topbar">
        <div className="logo">Mirro</div>
        <div className="spacer" />
        <Notifications />
        <a className="muted" href="#/account" title="Account and linked sign-ins">{user.name} (@{user.handle})</a>
        <button onClick={onLogout}>Sign out</button>
      </header>
      <div className="home-body">
        <aside className="ws-list">
          <h4>Workspaces</h4>
          {workspaces.map((w) => (
            <button key={w.id} className={`ws ${w.id === wid ? 'active' : ''}`} onClick={() => setWid(w.id)}>
              {w.name} <span className="role">{w.role}</span>
            </button>
          ))}
          <button className="link" onClick={newWorkspace}>+ New workspace</button>
        </aside>
        <main className="boards">
          <div className="row">
            <h2>{ws?.name || 'Boards'}</h2>
            <div className="spacer" />
            {ws && ['owner', 'editor'].includes(ws.role) && <button className="primary" onClick={newBoard}>+ New board</button>}
          </div>
          <div className="grid">
            {boards.map((b) => (
              <a key={b.id} className="board-card" href={`#/b/${b.id}`}>
                <div className="thumb" />
                <div className="title">{b.title}</div>
                <div className="muted small">Updated {new Date(b.updated_at).toLocaleString()}</div>
              </a>
            ))}
            {!boards.length && <div className="muted">No boards yet.</div>}
          </div>
          {shared.length > 0 && (
            <>
              <h3>Shared with you</h3>
              <div className="grid">
                {shared.map((b) => (
                  <a key={b.id} className="board-card" href={`#/b/${b.id}`}>
                    <div className="thumb" />
                    <div className="title">{b.title}</div>
                    <div className="muted small">{b.role}</div>
                  </a>
                ))}
              </div>
            </>
          )}
          {ws && (
            <section className="members">
              <h3>Workspace members</h3>
              <ul>{members.map((m) => <li key={m.id}>{m.name} <span className="muted">@{m.handle} · {m.role}</span></li>)}</ul>
              {ws.role === 'owner' && (
                <form className="row" onSubmit={addMember}>
                  <input type="email" placeholder="teammate@company.com" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} required />
                  <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
                    {['owner', 'editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}
                  </select>
                  <button>Add</button>
                  {msg && <span className="muted">{msg}</span>}
                </form>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
