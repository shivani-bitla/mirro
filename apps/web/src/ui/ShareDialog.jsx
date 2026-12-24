import React, { useEffect, useState, useCallback } from 'react';
import { Check, Copy, Link2, Plus } from 'lucide-react';
import { api } from '../api.js';
import { Avatar, RoleSelect, expiryLabel, isPast, plural, roleLabel, shortDate } from './kit.jsx';
import { Modal, askConfirm, toast } from './overlays.jsx';

const LINK_ROLES = ['editor', 'commenter', 'viewer'];
const LINK_DAYS = [1, 7, 30, 90];

// workspace owners own every board in it, so there is nothing to set for them
const canSetRole = (m) => (m.workspace_role ? m.workspace_role !== 'owner' : m.source === 'board');

export default function ShareDialog({ boardId, me, onClose }) {
  const [members, setMembers] = useState([]);
  const [links, setLinks] = useState([]);
  const [invite, setInvite] = useState({ email: '', role: 'editor' });
  const [linkRole, setLinkRole] = useState('viewer');
  const [linkDays, setLinkDays] = useState(7);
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
    try {
      await api(`/boards/${boardId}/members`, { method: 'POST', body: { user_id: m.id, role } });
      setMsg(null);
      load();
    } catch (e) { setMsg({ text: e.message, bad: true }); }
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
    const l = await api(`/boards/${boardId}/share-links`, { method: 'POST', body: { role: linkRole, expires_in_days: linkDays } });
    copy(l.token);
    load();
  };
  const setExpiry = async (t, days) => {
    await api(`/boards/${boardId}/share-links/${t}`, { method: 'PATCH', body: { expires_in_days: days } });
    load();
  };
  const revoke = async (l) => {
    const ok = !l.joined || await askConfirm({
      title: 'Revoke this link?',
      body: `${l.joined === 1 ? '1 person' : `${l.joined} people`} joined with it. They lose the access it gave them at once.`,
      action: 'Revoke',
    });
    if (!ok) return;
    await api(`/boards/${boardId}/share-links/${l.token}`, { method: 'DELETE' });
    load();
  };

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
            <span className="who"><b>{m.name}{m.id === me.id ? ' (you)' : ''}</b><span className="muted small">{m.email || `@${m.handle}`}{m.source === 'workspace' ? ' · from the workspace' : m.workspace_role ? ` · in the workspace: ${roleLabel(m.workspace_role).toLowerCase()}` : ''}</span>
              {m.via_link && <span className="muted small">By link{m.expires_at ? ` until ${shortDate(new Date(m.expires_at))}` : ''}</span>}
            </span>
            {canSetRole(m) && m.id !== me.id
              ? <RoleSelect className="quiet" aria-label={`Role of ${m.name} on this board`} inherited={m.workspace_role} value={m.source === 'workspace' ? '' : m.role} onChange={(role) => (role ? setRole(m, role) : removeMember(m))} />
              : <span className="muted">{roleLabel(m.role)}</span>}
            {m.id !== me.id && <button type="button" className="link" aria-label={`Hand this board to ${m.name}`} onClick={() => handOver(m)}>Hand over</button>}
            {m.source === 'board' && !m.workspace_role && m.id !== me.id && <button type="button" className="link" onClick={() => removeMember(m)}>Remove</button>}
          </li>
        ))}
      </ul>

      <h3>Share links</h3>
      <span className="muted">People who join with a link lose access when it ends. To keep someone, invite them by email.</span>
      <div className="row">
        <RoleSelect value={linkRole} roles={LINK_ROLES} onChange={setLinkRole} />
        <select aria-label="Link expires after" value={linkDays} onChange={(e) => setLinkDays(Number(e.target.value))}>
          {LINK_DAYS.map((n) => <option key={n} value={n}>for {plural(n, 'day')}</option>)}
        </select>
        <button type="button" onClick={newLink}><Plus size={16} />Create link</button>
      </div>
      {links.length > 0 && (
        <ul className="people links">
          {links.map((l) => (
            <li key={l.token}>
              <Link2 size={18} className="muted" />
              <span className="who"><b>{roleLabel(l.role)}{l.joined > 0 ? ` · ${l.joined} joined` : ''}</b><code title={url(l.token)}>{url(l.token)}</code></span>
              <select className="quiet" aria-label="Change expiry" title={l.expires_at && new Date(l.expires_at).toLocaleString()} value="" onChange={(e) => setExpiry(l.token, Number(e.target.value))}>
                <option value="" hidden>{expiryLabel(l.expires_at)}</option>
                {LINK_DAYS.map((n) => <option key={n} value={n}>{plural(n, 'day')} from now</option>)}
              </select>
              <button type="button" disabled={isPast(l.expires_at)} onClick={() => copy(l.token)}>{copied === l.token ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy</>}</button>
              <button type="button" className="link" onClick={() => revoke(l)}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
