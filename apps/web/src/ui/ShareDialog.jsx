import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';

export default function ShareDialog({ boardId, onClose }) {
  const [members, setMembers] = useState([]);
  const [links, setLinks] = useState([]);
  const [invite, setInvite] = useState({ email: '', role: 'editor' });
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
      setMsg(`Added ${invite.email} as ${invite.role}`);
      setInvite({ ...invite, email: '' });
      load();
    } catch (e2) { setMsg(e2.message); }
  };
  const setRole = async (m, role) => {
    await api(`/boards/${boardId}/members`, { method: 'POST', body: { user_id: m.id, role } });
    load();
  };
  const removeMember = async (m) => { await api(`/boards/${boardId}/members/${m.id}`, { method: 'DELETE' }); load(); };
  const newLink = async (role) => {
    const l = await api(`/boards/${boardId}/share-links`, { method: 'POST', body: { role } });
    navigator.clipboard?.writeText(url(l.token)).catch(() => {});
    setMsg('Link created and copied');
    load();
  };
  const revoke = async (t) => { await api(`/boards/${boardId}/share-links/${t}`, { method: 'DELETE' }); load(); };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h3>Share board</h3><div className="spacer" /><button onClick={onClose}>✕</button></div>
        <form className="row" onSubmit={add}>
          <input type="email" placeholder="Invite by email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} required />
          <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
            {['editor', 'commenter', 'viewer', 'owner'].map((r) => <option key={r}>{r}</option>)}
          </select>
          <button className="primary">Invite</button>
        </form>
        {msg && <div className="note small">{msg}</div>}
        <h4>People with access</h4>
        {members.map((m) => (
          <div className="row member" key={m.id}>
            <span>{m.name} <span className="muted small">@{m.handle}{m.email ? ` · ${m.email}` : ''}{m.source === 'workspace' ? ' · via workspace' : ''}</span></span>
            <div className="spacer" />
            {m.source === 'board' ? (
              <>
                <select value={m.role} onChange={(e) => setRole(m, e.target.value)}>
                  {['owner', 'editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}
                </select>
                <button className="link" onClick={() => removeMember(m)}>Remove</button>
              </>
            ) : <span className="muted small">{m.role}</span>}
          </div>
        ))}
        <h4>Share links</h4>
        <div className="row">
          <span className="small muted">Create a link that grants:</span>
          {['editor', 'commenter', 'viewer'].map((r) => <button key={r} onClick={() => newLink(r)}>{r}</button>)}
        </div>
        {links.map((l) => (
          <div className="row small" key={l.token}>
            <code className="linkcode">{url(l.token)}</code>
            <span className="role-pill">{l.role}</span>
            <button className="link" onClick={() => navigator.clipboard?.writeText(url(l.token))}>Copy</button>
            <button className="link" onClick={() => revoke(l.token)}>Revoke</button>
          </div>
        ))}
      </div>
    </div>
  );
}
