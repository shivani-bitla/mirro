import React, { useEffect, useState, useCallback } from 'react';
import { Plus, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { go } from '../App.jsx';
import Notifications from './Notifications.jsx';
import AccountMenu from './AccountMenu.jsx';
import BoardThumb from './BoardThumb.jsx';
import { Avatar, RoleSelect, plural, roleLabel, shortDate, timeAgo } from './kit.jsx';
import { Logo } from './icons.jsx';
import { askConfirm, askText, toast } from './overlays.jsx';

/** "Maya Rao is the admin owner. Ravi Shah and Lena Berg are owners too." */
function owners(members) {
  const admin = members.find((m) => m.is_admin);
  const others = members.filter((m) => m.role === 'owner' && !m.is_admin).map((m) => m.name);
  return [admin && `${admin.name} is the admin owner.`,
    others.length && `${new Intl.ListFormat('en-GB').format(others)} ${others.length === 1 ? 'is an owner' : 'are owners'} too.`].filter(Boolean).join(' ');
}

export default function Home({ user, onLogout }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [loaded, setLoaded] = useState(false);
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
    setLoaded(true);
    setWid((w) => w || workspaces[0]?.id || null);
    const { boards } = await api('/boards');
    setShared(boards.filter((b) => !workspaces.some((w) => w.id === b.workspace_id)));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    setBoards(null);
    setMsg(null);
    if (!wid) { setMembers([]); return; }
    let current = true; // a late answer about the workspace open before must not show up in this one
    api(`/workspaces/${wid}/boards`).then((r) => current && setBoards(r.boards));
    api(`/workspaces/${wid}/members`).then((r) => current && setMembers(r.members));
    return () => { current = false; };
  }, [wid]);

  const ws = workspaces.find((w) => w.id === wid);
  const isOwner = ws?.role === 'owner';
  const canCreate = isOwner || (ws?.role === 'editor' && ws.editors_can_create !== false);
  const shownTab = tab === 'settings' && !isOwner ? 'boards' : tab;
  const canManage = (m) => isOwner && m.id !== user.id && !m.is_admin; // the admin owner answers to nobody else
  const openTab = (t) => { setMsg(null); setTab(t); };
  const newBoard = async () => {
    const title = await askText({ title: 'New board', label: 'Board name', value: 'Untitled board', action: 'Create board' });
    if (!title) return;
    try {
      const { id } = await api('/boards', { method: 'POST', body: { workspace_id: wid, title } });
      go(`/b/${id}`);
    } catch (e) { toast(e.message); load(); }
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
      body: `${m.name} will be ${ws.is_admin ? 'the admin owner, able to manage the people and every board here, and the only one who can delete the workspace' : 'an owner, able to manage the people and every board here'}. You become an editor, and can't undo this yourself. You still own the boards you created.`,
      action: 'Hand over',
    });
    if (!ok) return;
    try {
      await api(`/workspaces/${wid}/handover`, { method: 'POST', body: { user_id: m.id } });
      setMsg({ text: `${m.name} is now ${ws.is_admin ? 'the admin owner' : 'an owner'} of this workspace. You can still edit its boards.` });
      load();
      api(`/workspaces/${wid}/members`).then((r) => setMembers(r.members));
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const setRole = async (m, role) => {
    try {
      await api(`/workspaces/${wid}/members`, { method: 'POST', body: { email: m.email, role } });
      setMsg(null);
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
  const setEditorsCanCreate = async (allowed) => {
    try {
      await api(`/workspaces/${wid}`, { method: 'PATCH', body: { editors_can_create: allowed } });
      setMsg({ text: allowed ? 'Saved. Owners and editors can create boards.' : 'Saved. Only owners can create boards.' });
      load();
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const deleteWorkspace = async () => {
    const n = boards?.length;
    const typed = await askText({
      title: `Delete ${ws.name}?`,
      body: `This deletes the workspace${n ? ` and ${n === 1 ? 'its board' : `its ${n} boards`}` : ''} for everyone, including people invited to a single board. You can't undo this in Mirro.`,
      label: `Type "${ws.name}" to confirm`,
      action: 'Delete workspace',
    });
    if (typed === null) return;
    if (typed.trim() !== ws.name.trim()) { setMsg({ text: "The name didn't match, so nothing was deleted.", bad: true }); return; }
    try {
      await api(`/workspaces/${wid}`, { method: 'DELETE' });
      toast(`${ws.name} was deleted.`);
      setTab('boards');
      setWid(null);
      load();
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
        {loaded && !workspaces.length && (
          <div className="empty">
            <h2>You have no workspace</h2>
            <p className="muted">A workspace holds your boards and the people you share them with.</p>
            <button className="primary" onClick={newWorkspace}><Plus size={16} />New workspace</button>
          </div>
        )}
        {ws && <div className="tabs" role="tablist">
          <button role="tab" aria-selected={shownTab === 'boards'} onClick={() => openTab('boards')}>Boards <span className="count">{boards?.length ?? ''}</span></button>
          <button role="tab" aria-selected={shownTab === 'members'} onClick={() => openTab('members')}>Members <span className="count">{members.length || ''}</span></button>
          {isOwner && <button role="tab" aria-selected={shownTab === 'settings'} onClick={() => openTab('settings')}>Settings</button>}
        </div>}

        {shownTab === 'boards' && (
          <>
            {boards?.length > 0 && <div className="grid">{boards.map((b) => <BoardCard key={b.id} board={b} detail={`Edited ${timeAgo(b.updated_at)}`} />)}</div>}
            {boards?.length === 0 && (
              <div className="empty">
                <h2>No boards here yet</h2>
                <p className="muted">{canCreate ? 'Create one, then start from a retro, user journey or system design template.' : ws?.editors_can_create === false ? 'Only owners can create boards in this workspace. They will show up here.' : 'Boards that people create in this workspace will show up here.'}</p>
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

        {shownTab === 'members' && ws && (
          <section className="members">
            {isOwner && (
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
                  {canManage(m)
                    ? <RoleSelect className="quiet" aria-label={`Role of ${m.name} in this workspace`} value={m.role} onChange={(role) => setRole(m, role)} />
                    : <span className="muted">{m.is_admin ? 'Admin owner' : roleLabel(m.role)}</span>}
                  {canManage(m) && (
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

        {shownTab === 'settings' && (
          <section className="members settings">
            {msg && <p className={msg.bad ? 'error' : 'note'}>{msg.text}</p>}
            <div>
              <label htmlFor="who-creates">Who can create boards</label>
              <p className="muted">Boards that already exist stay as they are.</p>
              <select id="who-creates" value={ws.editors_can_create === false ? 'owners' : 'editors'} onChange={(e) => setEditorsCanCreate(e.target.value === 'editors')}>
                <option value="editors">Owners and editors</option>
                <option value="owners">Only owners</option>
              </select>
            </div>
            <div>
              <h3>Ownership</h3>
              <p className="muted">{owners(members)} A workspace can have up to 3 owners, and there is always one admin owner. To give your place to someone else, press Hand over next to their name in Members.</p>
              <button type="button" onClick={() => openTab('members')}>Open Members</button>
            </div>
            <div>
              <h3>Delete this workspace</h3>
              <p className="muted">This deletes it and every board in it, for everyone. Only the admin owner can do this.</p>
              {ws.is_admin && <button type="button" className="danger" onClick={deleteWorkspace}>Delete workspace</button>}
            </div>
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
