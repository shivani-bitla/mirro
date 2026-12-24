import React, { useEffect, useRef, useState, useCallback } from 'react';
import { api, auth } from './api.js';
import Login from './ui/Login.jsx';
import Home from './ui/Home.jsx';
import Board from './ui/Board.jsx';
import Account from './ui/Account.jsx';
import { ba } from './api.js';
import { openEarly } from './board/open.js';

/** Eval and deep links: #/b/<id>?token=<jwt> signs this tab in with that token. Returns whether there was one. */
function takeLinkToken() {
  const m = location.hash.match(/[?&]token=([^&]+)/);
  if (!m) return false;
  auth.useLink(decodeURIComponent(m[1]));
  history.replaceState(null, '', location.hash.replace(/[?&]token=[^&]+/, ''));
  return true;
}
takeLinkToken(); // before the first sign-in check, which would otherwise restore an earlier account

const boardInHash = () => location.hash.match(/^#\/b\/([A-Za-z0-9_-]+)/)?.[1];
if (boardInHash()) openEarly(boardInHash());

function useHash(onLinkToken) {
  const [hash, setHash] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    let board = boardInHash();
    const on = () => {
      const signsIn = takeLinkToken();
      // not for a link within the board that is already open, such as one to a comment
      if (boardInHash() && (boardInHash() !== board || signsIn)) openEarly(boardInHash());
      board = boardInHash();
      if (signsIn) onLinkToken();
      setHash(location.hash.slice(1) || '/');
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [onLinkToken]);
  return hash;
}

export const go = (path) => { location.hash = path; };

export default function App() {
  const [user, setUser] = useState(null);
  const [checked, setChecked] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    const hadToken = Boolean(auth.token);
    let found = null, failed = null;
    try {
      // without a token: back from an OAuth provider, or a Better Auth cookie is still valid
      found = await api(hadToken ? '/auth/me' : '/auth/token');
    } catch (e) { failed = e; }
    if (mine !== latest.current) return; // a token link was opened meanwhile, and it wins
    if (hadToken && failed) {
      // only the api can say a token is no good; when it can't be reached, keep it and wait
      if (failed.status === 401) auth.drop();
      else setUnreachable(true);
      setTimeout(() => mine === latest.current && refresh(), failed.status === 401 ? 0 : 3000);
      return;
    }
    setUnreachable(false);
    if (!hadToken && found) auth.signIn(found.token);
    setUser(found?.user || null);
    if (!hadToken && found) {
      if (/^#\/auth\/done/.test(location.hash)) location.hash = sessionStorage.getItem('mirro.returnTo') || '/';
      sessionStorage.removeItem('mirro.returnTo');
    }
    setChecked(true);
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const hash = useHash(useCallback(() => { setChecked(false); refresh(); }, [refresh]));

  if (!checked) return <div className="center muted">{unreachable ? "Can't reach Mirro right now. Trying again…" : 'Loading…'}</div>;
  const share = hash.match(/^\/s\/([A-Za-z0-9_-]+)/);
  if (!user) {
    // remember where to go after an OAuth round trip (e.g. a share link)
    if (!/^\/auth\//.test(hash)) sessionStorage.setItem('mirro.returnTo', hash);
    const authErr = hash.match(/^\/auth\/error.*[?&]error=([^&]+)/);
    return <Login onAuthed={(u) => { setUser(u); const back = sessionStorage.getItem('mirro.returnTo'); if (back && back !== hash) go(back); }}
      note={share ? 'Sign in or create an account to open the shared board.' : null}
      error={authErr ? `Sign-in failed: ${decodeURIComponent(authErr[1]).replace(/_/g, ' ')}` : null} />;
  }
  if (share) return <JoinShare token={share[1]} />;
  const b = hash.match(/^\/b\/([A-Za-z0-9_-]+)/);
  const logout = async () => {
    const viaLink = Boolean(auth.linkToken);
    if (!viaLink) await ba('/sign-out', {}).catch(() => {});
    auth.drop();
    setUser(null);
    go('/');
    if (viaLink) { setChecked(false); refresh(); } // back to the person's own account, if they have one here
  };
  if (/^\/account/.test(hash)) return <Account user={user} onLogout={logout} />;
  if (/^\/auth\//.test(hash)) { go(sessionStorage.getItem('mirro.returnTo') || '/'); return null; }
  if (b) return <Board key={b[1]} boardId={b[1]} user={user} onLogout={logout} />;
  return <Home user={user} onLogout={logout} />;
}

function JoinShare({ token }) {
  const [err, setErr] = useState(null);
  useEffect(() => {
    api(`/share/${token}/join`, { method: 'POST' })
      .then(({ board_id }) => go(`/b/${board_id}`))
      .catch((e) => setErr(e.message));
  }, [token]);
  return <div className="center">{err ? <><h1>This link doesn't work</h1><p className="muted">{err}</p><a className="button" href="#/">Go to your boards</a></> : <span className="muted">Joining board…</span>}</div>;
}
