import React, { useEffect, useState, useCallback } from 'react';
import { api, ba, startSocial } from '../api.js';

const LABELS = { credential: 'Email and password', google: 'Google', github: 'GitHub', facebook: 'Facebook', microsoft: 'Microsoft' };

/** Linked sign-in methods: several providers can sign in to the same Mirro user. */
export default function Account({ user, onLogout }) {
  const [accounts, setAccounts] = useState(null);
  const [providers, setProviders] = useState([]);
  const [msg, setMsg] = useState(() => {
    const m = location.hash.match(/[?&]error=([^&]+)/);
    return m ? `Linking failed: ${decodeURIComponent(m[1]).replace(/_/g, ' ')}` : location.hash.includes('linked=1') ? 'Account linked.' : null;
  });

  const load = useCallback(async () => {
    try {
      setAccounts(await ba('/list-accounts', undefined, 'GET'));
    } catch {
      setAccounts([]);
      setMsg('Your sign-in session expired. Sign out and in again to manage linked accounts.');
    }
  }, []);
  useEffect(() => {
    load();
    api('/auth/providers').then((r) => setProviders(r.providers)).catch(() => {});
  }, [load]);

  const linked = new Set((accounts || []).map((a) => a.providerId));
  const link = async (provider) => {
    try { await startSocial('/link-social', provider, '/#/account?linked=1', '/#/account'); } catch (e) { setMsg(e.message); }
  };
  const unlink = async (a) => {
    if (!confirm(`Remove ${LABELS[a.providerId] || a.providerId} as a way to sign in?`)) return;
    try {
      await ba('/unlink-account', { providerId: a.providerId, accountId: a.accountId });
      setMsg('Removed.');
      load();
    } catch (e) { setMsg(e.message); }
  };

  return (
    <div className="home">
      <header className="topbar">
        <a className="logo" href="#/">Mirro</a>
        <div className="spacer" />
        <button onClick={onLogout}>Sign out</button>
      </header>
      <main className="boards account">
        <h2>Your account</h2>
        <p>{user.name} <span className="muted">@{user.handle} · {user.email}</span></p>
        <h3>Ways to sign in</h3>
        <p className="muted small">Link several accounts to this one Mirro user. You can then sign in with any of them and land in the same workspaces.</p>
        {msg && <div className="note small">{msg}</div>}
        {accounts === null ? <div className="muted">Loading…</div> : (
          <div className="linked">
            {accounts.map((a) => (
              <div key={a.id} className="row member">
                <b>{LABELS[a.providerId] || a.providerId}</b>
                <span className="muted small">linked {new Date(a.createdAt).toLocaleDateString()}</span>
                <div className="spacer" />
                <button className="link" disabled={accounts.length < 2} title={accounts.length < 2 ? 'You need at least one way to sign in' : ''} onClick={() => unlink(a)}>Remove</button>
              </div>
            ))}
          </div>
        )}
        {providers.filter((p) => !linked.has(p.id)).length > 0 && (
          <>
            <h4>Link another account</h4>
            <div className="row">
              {providers.filter((p) => !linked.has(p.id)).map((p) => <button key={p.id} onClick={() => link(p.id)}>Link {p.label}</button>)}
            </div>
          </>
        )}
        {!providers.length && <p className="muted small">No social sign-in providers are configured on this server yet.</p>}
      </main>
    </div>
  );
}
