import React, { useEffect, useState, useCallback } from 'react';
import { Plus, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { go } from '../App.jsx';
import Notifications from './Notifications.jsx';
import AccountMenu from './AccountMenu.jsx';
import BoardThumb from './BoardThumb.jsx';
import { Avatar, RoleSelect, plural, roleLabel, shortDate, timeAgo } from './kit.jsx';
import { Logo } from './icons.jsx';
import { askConfirm, askText } from './overlays.jsx';

export default function Home({ user, onLogout }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [wid, setWid] = useState(null);
  const [boards, setBoards] = useState(null);
  const [shared, setShared] = useState([]);
  const [members, setMembers] = useState([]);
  const [tab, setTab] = useState('boards');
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
    setBoards(null);
    setMsg(null);
    api(`/workspaces/${wid}/boards`).then((r) => setBoards(r.boards));
    api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
  }, [wid]);

  const ws = workspaces.find((w) => w.id === wid);
  const canCreate = ws && ['owner', 'editor'].includes(ws.role);
  const newBoard = async () => {
    const title = await askText({ title: 'New board', label: 'Board name', value: 'Untitled board', action: 'Create board' });
    if (!title) return;
    const { id } = await api('/boards', { method: 'POST', body: { workspace_id: wid, title } });
    go(`/b/${id}`);
  };
  const newWorkspace = async () => {
    const name = await askText({ title: 'New workspace', label: 'Workspace name', action: 'Create workspace' });
    if (!name) return;
    const w = await api('/workspaces', { method: 'POST', body: { name } });
    await load();
    setWid(w.id);
  };
  const addMember = async (e) => {
    e.preventDefault();
    try {
      await api(`/workspaces/${wid}/members`, { method: 'POST', body: invite });
      setMsg({ text: `Added ${invite.email}` });
      setInvite({ ...invite, email: '' });
      api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
    } catch (e2) { setMsg({ text: e2.message, bad: true }); }
  };
  const handOver = async (m) => {
    const ok = await askConfirm({
      title: `Hand ${ws.name} to ${m.name}?`,
      body: `${m.name} will be the owner, able to manage the people and every board here. You become an editor, and can't undo this yourself. You still own the boards you created.`,
      action: 'Hand over',
    });
    if (!ok) return;
    try {
      await api(`/workspaces/${wid}/handover`, { method: 'POST', body: { user_id: m.id } });
      setMsg({ text: `${m.name} now owns this workspace. You can still edit its boards.` });
      load();
      api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const removeMember = async (m) => {
    const ok = await askConfirm({
      title: `Remove ${m.name} from ${ws.name}?`,
      body: `${m.name} loses access to every board here at once, including boards they created or were invited to directly. The boards stay.`,
      action: 'Remove',
    });
    if (!ok) return;
    try {
      await api(`/workspaces/${wid}/members/${m.id}`, { method: 'DELETE' });
      setMsg({ text: `Removed ${m.name}` });
      api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };

  return (
    <div className="home">
      <aside className="sidebar">
        <div className="sidebar-top"><Logo /></div>
        <div className="side-label">Workspaces
          <button type="button" className="icon-btn" aria-label="New workspace" title="New workspace" onClick={newWorkspace}><Plus size={16} /></button>
        </div>
        <nav>
          {workspaces.map((w) => (
            <button key={w.id} className={`ws ${w.id === wid ? 'active' : ''}`} aria-current={w.id === wid || undefined} onClick={() => setWid(w.id)}>
              <span className="ws-initial">{w.name.slice(0, 1).toUpperCase()}</span>
              <span className="ws-name">{w.name}</span>
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <AccountMenu user={user} onLogout={onLogout} wide />
      </aside>

      <main className="page">
        <header className="page-head">
          <h1>{ws?.name || 'Boards'}</h1>
          <div className="spacer" />
          <Notifications />
          {canCreate && <button className="primary" onClick={newBoard}><Plus size={16} />New board</button>}
        </header>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'boards'} onClick={() => setTab('boards')}>Boards <span className="count">{boards?.length ?? ''}</span></button>
          <button role="tab" aria-selected={tab === 'members'} onClick={() => setTab('members')}>Members <span className="count">{members.length || ''}</span></button>
        </div>

        {tab === 'boards' && (
          <>
            {boards?.length > 0 && <div className="grid">{boards.map((b) => <BoardCard key={b.id} board={b} detail={`Edited ${timeAgo(b.updated_at)}`} />)}</div>}
            {boards?.length === 0 && (
              <div className="empty">
                <h2>No boards here yet</h2>
                <p className="muted">{canCreate ? 'Create one, then start from a retro, user journey or system design template.' : 'Boards that people create in this workspace will show up here.'}</p>
                {canCreate && <button className="primary" onClick={newBoard}><Plus size={16} />New board</button>}
              </div>
            )}
            {shared.length > 0 && (
              <>
                <h2 className="section">Shared with you</h2>
                <div className="grid">{shared.map((b) => <BoardCard key={b.id} board={b} detail={`${roleLabel(b.role)}${b.expires_at ? ` until ${shortDate(new Date(b.expires_at))}` : ''}`} />)}</div>
              </>
            )}
          </>
        )}

        {tab === 'members' && ws && (
          <section className="members">
            {ws.role === 'owner' && (
              <form className="invite" onSubmit={addMember}>
                <input type="email" aria-label="Email address" placeholder="teammate@company.com" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} required />
                <RoleSelect value={invite.role} onChange={(role) => setInvite({ ...invite, role })} />
                <button className="primary"><UserPlus size={16} />Add member</button>
              </form>
            )}
            {msg && <p className={msg.bad ? 'error' : 'note'}>{msg.text}</p>}
            <p className="muted">{plural(members.length, 'person').replace('persons', 'people')} can open every board in this workspace.</p>
            <ul className="people">
              {members.map((m) => (
                <li key={m.id}>
                  <Avatar id={m.id} name={m.name} size={34} />
                  <span className="who"><b>{m.name}{m.id === user.id ? ' (you)' : ''}</b><span className="muted small">{m.email || `@${m.handle}`}</span></span>
                  <span className="muted">{roleLabel(m.role)}</span>
                  {ws.role === 'owner' && m.id !== user.id && (
                    <>
                      <button type="button" className="link" aria-label={`Hand this workspace to ${m.name}`} onClick={() => handOver(m)}>Hand over</button>
                      <button type="button" className="link" aria-label={`Remove ${m.name}`} onClick={() => removeMember(m)}>Remove</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

function BoardCard({ board, detail }) {
  return (
    <a className="board-card" href={`#/b/${board.id}`}>
      <BoardThumb board={board} />
      <span className="board-card-text"><b>{board.title}</b><span className="muted small">{detail}</span></span>
    </a>
  );
}
