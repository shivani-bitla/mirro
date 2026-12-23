import React, { useEffect, useState, useCallback } from 'react';
import { Check, Copy, Link2, Plus } from 'lucide-react';
import { api } from '../api.js';
import { Avatar, RoleSelect, roleLabel } from './kit.jsx';
import { Modal, askConfirm, toast } from './overlays.jsx';

const LINK_ROLES = ['editor', 'commenter', 'viewer'];

export default function ShareDialog({ boardId, me, onClose }) {
  const [members, setMembers] = useState([]);
  const [links, setLinks] = useState([]);
  const [invite, setInvite] = useState({ email: '', role: 'editor' });
  const [linkRole, setLinkRole] = useState('viewer');
  const [copied, setCopied] = useState(null);
  const [msg, setMsg] = useState(null);
  const load = useCallback(() => {
    api(`/boards/${boardId}/members`).then((r) => setMembers(r.members));
    api(`/boards/${boardId}/share-links`).then((r) => setLinks(r.links));
  }, [boardId]);
  useEffect(() => { load(); }, [load]);
  const url = (t) => `${location.origin}/#/s/${t}`;

  const add = async (e) => {
    e.preventDefault();
    try {
      await api(`/boards/${boardId}/members`, { method: 'POST', body: invite });
      setMsg({ text: `${invite.email} now has access (${roleLabel(invite.role).toLowerCase()}).` });
      setInvite({ ...invite, email: '' });
      load();
    } catch (e2) { setMsg({ text: e2.message, bad: true }); }
  };
  const setRole = async (m, role) => {
    await api(`/boards/${boardId}/members`, { method: 'POST', body: { user_id: m.id, role } });
    load();
  };
  const handOver = async (m) => {
    const keepsRole = members.find((x) => x.id === me.id)?.source === 'workspace';
    const ok = await askConfirm({
      title: `Hand this board to ${m.name}?`,
      body: `${m.name} will be the owner, able to manage people and links or delete the board. ${keepsRole
        ? 'You stay an owner too, because the board is in your workspace.'
        : "You become an editor, and can't undo this yourself."}`,
      action: 'Hand over',
    });
    if (!ok) return;
    try {
      const { role } = await api(`/boards/${boardId}/handover`, { method: 'POST', body: { user_id: m.id } });
      if (role === 'owner') { setMsg({ text: `${m.name} is now an owner of this board.` }); load(); }
      else { onClose(); toast(`${m.name} now owns this board. You can still edit it.`); }
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const removeMember = async (m) => { await api(`/boards/${boardId}/members/${m.id}`, { method: 'DELETE' }); load(); };
  const copy = async (token) => {
    try { await navigator.clipboard.writeText(url(token)); } catch { return; }
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 2000);
  };
  const newLink = async () => {
    const l = await api(`/boards/${boardId}/share-links`, { method: 'POST', body: { role: linkRole } });
    copy(l.token);
    load();
  };
  const revoke = async (t) => { await api(`/boards/${boardId}/share-links/${t}`, { method: 'DELETE' }); load(); };

  return (
    <Modal title="Share this board" width={560} onClose={onClose}>
      <form className="invite" onSubmit={add}>
        <input type="email" aria-label="Email address" placeholder="Invite by email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} required autoFocus />
        <RoleSelect value={invite.role} onChange={(role) => setInvite({ ...invite, role })} />
        <button className="primary">Invite</button>
      </form>
      {msg && <div className={msg.bad ? 'error' : 'note'}>{msg.text}</div>}

      <h3>People with access</h3>
      <ul className="people">
        {members.map((m) => (
          <li key={m.id}>
            <Avatar id={m.id} name={m.name} size={34} />
            <span className="who"><b>{m.name}{m.id === me.id ? ' (you)' : ''}</b><span className="muted small">{m.email || `@${m.handle}`}{m.source === 'workspace' ? ' · from the workspace' : ''}</span></span>
            {m.source === 'board' && m.id !== me.id
              ? <RoleSelect className="quiet" value={m.role} onChange={(role) => setRole(m, role)} />
              : <span className="muted">{roleLabel(m.role)}</span>}
            {m.id !== me.id && <button type="button" className="link" aria-label={`Hand this board to ${m.name}`} onClick={() => handOver(m)}>Hand over</button>}
            {m.source === 'board' && m.id !== me.id && <button type="button" className="link" onClick={() => removeMember(m)}>Remove</button>}
          </li>
        ))}
      </ul>

      <h3>Share links</h3>
      <div className="row">
        <span className="muted">Anyone who signs in with the link</span>
        <RoleSelect value={linkRole} roles={LINK_ROLES} onChange={setLinkRole} />
        <button type="button" onClick={newLink}><Plus size={16} />Create link</button>
      </div>
      {links.length > 0 && (
        <ul className="people links">
          {links.map((l) => (
            <li key={l.token}>
              <Link2 size={18} className="muted" />
              <span className="who"><b>{roleLabel(l.role)}</b><code title={url(l.token)}>{url(l.token)}</code></span>
              <button type="button" onClick={() => copy(l.token)}>{copied === l.token ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy</>}</button>
              <button type="button" className="link" onClick={() => revoke(l.token)}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
