import React, { useEffect, useState, useCallback } from 'react';
import { api, auth } from './api.js';
import Login from './ui/Login.jsx';
import Home from './ui/Home.jsx';
import Board from './ui/Board.jsx';
import Account from './ui/Account.jsx';
import { ba } from './api.js';

function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const on = () => setHash(location.hash.slice(1) || '/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export const go = (path) => { location.hash = path; };

export default function App() {
  const hash = useHash();
  const [user, setUser] = useState(null);
  const [checked, setChecked] = useState(false);

  const refresh = useCallback(async () => {
    if (!auth.token) {
      // back from an OAuth provider (or a Better Auth cookie still valid): get a Mirro token
      try {
        const { token, user } = await api('/auth/token');
        auth.token = token;
        setUser(user);
        if (/^#\/auth\/done/.test(location.hash)) location.hash = sessionStorage.getItem('mirro.returnTo') || '/';
        sessionStorage.removeItem('mirro.returnTo');
      } catch { setUser(null); }
      setChecked(true);
      return;
    }
    try {
      const { user } = await api('/auth/me');
      setUser(user);
    } catch {
      auth.token = null;
      setUser(null);
    }
    setChecked(true);
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  // eval / deep-link helper: #/b/<id>?token=<jwt> signs in with a token
  useEffect(() => {
    const m = hash.match(/[?&]token=([^&]+)/);
    if (m) {
      auth.token = decodeURIComponent(m[1]);
      location.hash = hash.replace(/[?&]token=[^&]+/, '');
      refresh();
    }
  }, [hash, refresh]);

  if (!checked) return <div className="center muted">Loading…</div>;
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
  const logout = async () => { await ba('/sign-out', {}).catch(() => {}); auth.token = null; setUser(null); go('/'); };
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
