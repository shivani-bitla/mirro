// A share link from the side of the person who got it: the invitation they see before
// signing in, joining, what the link gives them once they are on the board, and what to do
// when it has ended. The owner's side is ShareDialog.jsx.
import React, { useEffect, useState } from 'react';
import { ChevronDown, Clock, Eye, Link2Off, MessageSquare, PencilLine } from 'lucide-react';
import { api } from '../api.js';
import Login from './Login.jsx';
import { Logo } from './icons.jsx';
import { Avatar, Menu, ROLE_CAN, dayAndTime, roleLabel, timeLeft } from './kit.jsx';
import { toast } from './overlays.jsx';

export const ROLE_ICON = { editor: PencilLine, commenter: MessageSquare, viewer: Eye };
const SOON_MS = 3600_000;

/** The page at #/s/<token>. Signed-out people see what they were invited to; signed-in people go to the board. */
export default function ShareLink({ token, user, onAuthed }) {
  const [link, setLink] = useState(null); // what the link offers, once the api has said
  const [refused, setRefused] = useState(null);
  const [signIn, setSignIn] = useState(false);

  useEffect(() => {
    api(`/share/${token}`).then(setLink)
      .catch((e) => setLink({ state: e.code === 'invalid_link' ? 'invalid' : 'unknown' }));
  }, [token]);
  useEffect(() => {
    if (!user) return;
    api(`/share/${token}/join`, { method: 'POST' })
      .then(({ board_id: id, joined, limited_to: role }) => {
        location.replace(`#/b/${id}${joined ? '?joined' : ''}`); // replaces this page, so Back doesn't join again
        if (role) toast(`You ${roleLabel(role).toLowerCase()} here. An owner set that for you, so the link doesn't change it.`);
      })
      .catch(setRefused);
  }, [token, user]);

  if (!link || (user && !refused)) return <div className="center muted">Opening the link…</div>;
  const ended = link.state !== 'working' && link.state !== 'unknown';
  if (user) return <LinkEnded link={ended ? link : { state: 'unknown', message: refused.message }} user={user} />;
  if (ended && !signIn) return <LinkEnded link={link} onSignIn={() => setSignIn(true)} />;
  return (
    <Login onAuthed={onAuthed} invite={link.state === 'working' ? link : null}
      note={link.state === 'working' ? null : 'Sign in or create an account to open the shared board.'} />
  );
}

/** Who shared what, and on which terms. Takes the place of the heading on the sign-in page. */
export function Invitation({ link }) {
  const Icon = ROLE_ICON[link.role];
  return (
    <div className="invitation">
      <p className="invited-by"><Avatar name={link.shared_by} size={28} /><span><b>{link.shared_by || 'Someone'}</b> invited you to a board</span></p>
      <h1>{link.board_title}</h1>
      <ul>
        <li><Icon size={18} /><span>You can {ROLE_CAN[link.role]}.</span></li>
        {link.ends_at && <li><Clock size={18} /><span>Until {dayAndTime(link.ends_at)}<span className="muted"> ({timeLeft(link.ends_at)})</span></span></li>}
      </ul>
    </div>
  );
}

/** On a board opened through a link: the role, how long it lasts, and how to keep it. Open on the first visit. */
export function LinkAccess({ role, access, user, startOpen }) {
  const { shared_by: by, expires_at: end } = access;
  const soon = end && new Date(end) - Date.now() < SOON_MS;
  return (
    <Menu align="left" className="link-access" startOpen={startOpen} trigger={(p) => (
      <button {...p} type="button" className={`pill ${soon ? 'soon' : ''}`}>
        <span className="pill-role">{roleLabel(role)}{end && <span className="wide-only"> ·</span>}</span>
        {end && <span className={soon ? undefined : 'wide-only'}>{timeLeft(end)}</span>}<ChevronDown size={13} />
      </button>
    )}>
      {() => (
        <>
          <b>{by || 'The owner'} shared this board with you by link</b>
          <p>You can {ROLE_CAN[role]}.</p>
          {end && <p>This ends {dayAndTime(end)}, in {timeLeft(end).replace(' left', '')}.</p>}
          {end && <p className="muted">To keep it for longer, ask {by || 'the owner'} to press Keep access next to your name{user.email ? ` (${user.email})` : ''}.</p>}
        </>
      )}
    </Menu>
  );
}

const TITLE = {
  expired: 'This link has expired',
  revoked: 'This link was turned off',
  invalid: "This link doesn't lead to a board",
  unknown: "This link can't be opened right now",
};

/** A link that no longer works. Someone who had joined with it (`joined`) also learns which board it was. */
export function LinkEnded({ link, user, joined = false, onSignIn }) {
  const by = link.shared_by || 'the owner';
  const known = link.state === 'expired' || link.state === 'revoked';
  return (
    <div className="account-page">
      <header className="account-top"><a href="#/" aria-label="All boards"><Logo /></a></header>
      <main className="account link-ended">
        {link.state === 'expired' ? <Clock size={28} /> : <Link2Off size={28} />}
        <h1>{joined ? <>Your access to {link.board_title} has ended</> : TITLE[link.state]}</h1>
        {known && (
          <>
            <p>
              {joined ? 'You joined with a share link from ' : 'It opened a board from '}<b>{by}</b>.{' '}
              {link.state === 'expired' ? 'It expired' : 'It was turned off'} on {dayAndTime(link.ends_at)}.
              {joined && link.role !== 'viewer' && ' What you added is still on the board.'}
            </p>
            <p><b>To get {joined ? 'back ' : ''}in,</b> ask {by} for a new link, or to invite you by email{user?.email ? <> at {user.email}</> : null}.</p>
          </>
        )}
        {link.state === 'invalid' && <p>Part of it may be missing, or the board may have been deleted. Copy the whole link again, or ask the person who sent it.</p>}
        {link.state === 'unknown' && <p>{link.message}</p>}
        {user
          ? <a className="button" href="#/">Go to your boards</a>
          : <p className="muted">Already have access to the board? <button type="button" className="link" onClick={onSignIn}>Sign in</button></p>}
      </main>
    </div>
  );
}
