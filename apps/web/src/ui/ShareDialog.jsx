import React, { useEffect, useState, useCallback } from 'react';
import { Check, Copy, Plus } from 'lucide-react';
import { api } from '../api.js';
import { Avatar, ROLE_CAN, RoleSelect, dayAndTime, isPast, nameList, roleLabel, timeLeft } from './kit.jsx';
import { Modal, askConfirm, askText, toast } from './overlays.jsx';
import { ROLE_ICON } from './ShareLink.jsx';

const LINK_ROLES = ['editor', 'commenter', 'viewer'];
const HOUR = 3600_000;
const LENGTHS = [['1', '1 hour'], ['24', '1 day'], ['168', '7 days'], ['720', '30 days'], ['2160', '90 days']];

// A link's end is picked as a number of hours from LENGTHS, or as a date in ISO form.
const isLength = (end) => LENGTHS.some(([hours]) => hours === end);
const endsAt = (end) => (isLength(end) ? new Date(Date.now() + end * HOUR).toISOString() : end);
const endBody = (end) => (isLength(end) && end >= 24 ? { expires_in_days: end / 24 } : { expires_at: endsAt(end) });

/** A date as <input type="datetime-local"> wants it: local time, to the minute. */
const localInput = (d) => new Date(d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Ask for the moment a link ends. Resolves to an ISO date, or null if cancelled. */
async function askEnd({ value = Date.now() + 168 * HOUR, ...opts } = {}) {
  const at = await askText({
    title: 'When should this link end?', label: 'Date and time', action: 'Set end time', value: localInput(new Date(value)), ...opts,
    input: { type: 'datetime-local', min: localInput(new Date(Date.now() + 60_000)), max: localInput(new Date(Date.now() + 364 * 24 * HOUR)), required: true },
  });
  return at && new Date(at).toISOString();
}

// workspace owners own every board in it, so there is nothing to set for them
const canSetRole = (m) => (m.workspace_role ? m.workspace_role !== 'owner' : m.source === 'board');

export default function ShareDialog({ boardId, me, onClose }) {
  const [members, setMembers] = useState([]);
  const [links, setLinks] = useState([]);
  const [invite, setInvite] = useState({ email: '', role: 'editor' });
  const [linkRole, setLinkRole] = useState('viewer');
  const [linkEnd, setLinkEnd] = useState('168');
  const [copied, setCopied] = useState(null);
  const [msg, setMsg] = useState(null);
  const load = useCallback(() => {
    api(`/boards/${boardId}/members`).then((r) => setMembers(r.members));
    // an api from before links listed their people only counts them
    api(`/boards/${boardId}/share-links`).then((r) => setLinks(r.links.map((l) => ({ people: l.joined ? [{ name: 'Someone' }] : [], ...l }))));
  }, [boardId]);
  const live = links.filter((l) => !isPast(l.expires_at));
  const ended = links.filter((l) => isPast(l.expires_at));
  useEffect(() => { load(); }, [load, ended.length]); // again when a link ends while the dialog is open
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
      setMsg(m.via_link ? { text: `${m.name} ${roleLabel(role).toLowerCase()} from now on, also after the link ends.` } : null);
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
    try { await navigator.clipboard.writeText(url(token)); } catch { return false; }
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 2000);
    return true;
  };
  const copyOrShow = async (token) => {
    if (!await copy(token)) askText({ title: 'Copy this link', body: "Your browser didn't let Mirro copy it for you.", label: 'Share link', value: url(token), action: 'Done', input: { readOnly: true } });
  };
  const newLink = async () => {
    try {
      const l = await api(`/boards/${boardId}/share-links`, { method: 'POST', body: { role: linkRole, ...endBody(linkEnd) } });
      setMsg(null);
      copy(l.token);
      load();
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const pickLinkEnd = async (e) => {
    const end = e.target.value === 'date' ? await askEnd() : e.target.value;
    if (end) setLinkEnd(end);
  };
  const setEnd = async (l, asking) => {
    const end = await askEnd(asking);
    if (!end) return;
    try {
      await api(`/boards/${boardId}/share-links/${l.token}`, { method: 'PATCH', body: { expires_at: end } });
      load();
    } catch (e) { setMsg({ text: e.message, bad: true }); }
  };
  const revoke = async (l) => {
    const { leaving, staying } = joinedWith(l);
    const ok = !l.people.length || isPast(l.expires_at) || await askConfirm({
      title: 'Revoke this link?',
      body: `It stops working now and can't be turned on again. ${leaving.length
        ? `${names(leaving)} joined with it and will lose access at once. To keep someone, press Keep access next to their name first.`
        : `${names(staying)} joined with it, and can still open the board without it.`}`,
      action: 'Revoke link',
    });
    if (!ok) return;
    await api(`/boards/${boardId}/share-links/${l.token}`, { method: 'DELETE' });
    load();
  };

  return (
    <Modal title="Share this board" width={600} onClose={onClose}>
      <form className="invite" onSubmit={add}>
        <input type="email" aria-label="Email address" placeholder="Invite by email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} required autoFocus />
        <RoleSelect value={invite.role} onChange={(role) => setInvite({ ...invite, role })} />
        <button className="primary">Invite</button>
      </form>
      {msg && <div className={msg.bad ? 'error' : 'note'}>{msg.text}</div>}

      <h3>Share links</h3>
      <div className="row new-link">
        <RoleSelect value={linkRole} roles={LINK_ROLES} onChange={setLinkRole} aria-label="What the link allows" />
        <select value={linkEnd} onChange={pickLinkEnd} aria-label="How long the link works">
          {LENGTHS.map(([hours, label]) => <option key={hours} value={hours}>for {label}</option>)}
          {!isLength(linkEnd) && <option value={linkEnd}>until {dayAndTime(linkEnd)}</option>}
          <option value="date">Pick a date…</option>
        </select>
        <button type="button" onClick={newLink}><Plus size={16} />Create link</button>
      </div>
      <p className="muted">
        Anyone who opens it and signs in can {ROLE_CAN[linkRole]}, until {dayAndTime(endsAt(linkEnd))}. Then the link stops and they lose access. If you set someone's role below, that counts instead.
      </p>
      {links.length > 0 && (
        <ul className="people links">
          {live.map((l) => (
            <LinkRow key={l.token} link={l} title={`${roleLabel(l.role)}${l.expires_at ? ` until ${dayAndTime(l.expires_at)}` : ', with no end date'}`}
              detail={`${l.expires_at ? timeLeft(l.expires_at) : 'It works until you set an end date or revoke it'}. ${whoJoined(l)}`}>
              <button type="button" className="copy" onClick={() => copyOrShow(l.token)}>{copied === l.token ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy link</>}</button>
              <button type="button" className="link" onClick={() => setEnd(l, { value: l.expires_at || undefined })}>{l.expires_at ? 'Change' : 'Set'} end date</button>
              <button type="button" className="link" onClick={() => revoke(l)}>Revoke</button>
            </LinkRow>
          ))}
          {ended.map((l) => (
            <LinkRow key={l.token} link={l} ended title={`Expired ${dayAndTime(l.expires_at)}`}
              detail={`${roleLabel(l.role)}. ${whoLeft(l)}`}>
              <button type="button" className="link" onClick={() => setEnd(l, { title: 'Turn this link on again?', label: 'Until', action: 'Turn on again' })}>Turn on again</button>
              <button type="button" className="link" onClick={() => revoke(l)}>Delete</button>
            </LinkRow>
          ))}
        </ul>
      )}

      <h3>People with access</h3>
      <ul className="people">
        {members.map((m) => (
          <li key={m.id}>
            <Avatar id={m.id} name={m.name} size={34} />
            <span className="who"><b>{m.name}{m.id === me.id ? ' (you)' : ''}</b><span className="muted small">{m.email || `@${m.handle}`}{m.source === 'workspace' ? ' · from the workspace' : m.workspace_role ? ` · in the workspace: ${roleLabel(m.workspace_role).toLowerCase()}` : ''}</span>
              {m.via_link && (
                <span className="muted small by-link">By link{m.expires_at && `, ${timeLeft(m.expires_at)}`}
                  <button type="button" className="link" aria-label={`Keep access for ${m.name}`} title="Keep this role after the link ends" onClick={() => setRole(m, m.role)}>Keep access</button>
                </span>
              )}
            </span>
            {canSetRole(m) && m.id !== me.id
              ? <RoleSelect className="quiet" aria-label={`Role of ${m.name} on this board`} inherited={m.workspace_role} value={m.source === 'workspace' ? '' : m.role} onChange={(role) => (role ? setRole(m, role) : removeMember(m))} />
              : <span className="muted">{roleLabel(m.role)}</span>}
            {m.id !== me.id && <button type="button" className="link" aria-label={`Hand this board to ${m.name}`} onClick={() => handOver(m)}>Hand over</button>}
            {m.source === 'board' && !m.workspace_role && m.id !== me.id && <button type="button" className="link" onClick={() => removeMember(m)}>Remove</button>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

const names = (people) => nameList(people.map((p) => p.name));
/** The people who joined with a link: those who can only open the board through it, and those with another way in. */
const joinedWith = (l) => ({ leaving: l.people.filter((p) => !p.keeps), staying: l.people.filter((p) => p.keeps) });

function whoJoined(l) {
  const { leaving, staying } = joinedWith(l);
  if (!l.people.length) return 'Nobody has joined with it yet.';
  return [
    leaving.length && `${names(leaving)} joined, and lose${leaving.length === 1 ? 's' : ''} access when it ends.`,
    staying.length && `${names(staying)} joined, and can still open the board without it.`,
  ].filter(Boolean).join(' ');
}

function whoLeft(l) {
  const { leaving } = joinedWith(l);
  if (!l.people.length) return 'Nobody joined with it.';
  return leaving.length ? `${names(leaving)} lost access. Turning the link on again lets them back in.` : `${names(l.people)} joined, and can still open the board.`;
}

/** One share link in words: what it allows and until when, then who came in with it. Its actions are the children. */
function LinkRow({ link, title, detail, ended = false, children }) {
  const Icon = ROLE_ICON[link.role];
  return (
    <li className={ended ? 'ended' : undefined}>
      <span className="link-icon"><Icon size={17} /></span>
      <div className="who">
        <b>{title}</b>
        <span className="muted small">{detail}</span>
      </div>
      <div className="link-actions">{children}</div>
    </li>
  );
}
