import React, { useEffect, useState, useCallback } from 'react';
import { ArrowLeft, KeyRound } from 'lucide-react';
import { api, ba, startSocial } from '../api.js';
import { Avatar } from './kit.jsx';
import { BrandIcon, Logo } from './icons.jsx';
import { askConfirm } from './overlays.jsx';

const LABELS = { credential: 'Email and password', google: 'Google', github: 'GitHub', facebook: 'Facebook', microsoft: 'Microsoft' };
const MethodIcon = ({ id }) => (id === 'credential' ? <span className="brand-icon"><KeyRound size={18} /></span> : <BrandIcon id={id} />);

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
  const unlinked = providers.filter((p) => !linked.has(p.id));
  const link = async (provider) => {
    try { await startSocial('/link-social', provider, '/#/account?linked=1', '/#/account'); } catch (e) { setMsg(e.message); }
  };
  const unlink = async (a) => {
    const name = LABELS[a.providerId] || a.providerId;
    if (!(await askConfirm({ title: `Remove ${name}?`, body: `You won't be able to sign in with ${name} until you link it again.`, action: 'Remove' }))) return;
    try {
      await ba('/unlink-account', { providerId: a.providerId, accountId: a.accountId });
      setMsg(`${name} removed.`);
      load();
    } catch (e) { setMsg(e.message); }
  };

  return (
    <div className="account-page">
      <header className="account-top">
        <a href="#/" aria-label="Mirro home"><Logo /></a>
        <div className="spacer" />
        <button onClick={onLogout}>Sign out</button>
      </header>
      <main className="account">
        <a className="back" href="#/"><ArrowLeft size={16} />All boards</a>
        <div className="profile">
          <Avatar id={user.id} name={user.name} size={64} />
          <div><h1>{user.name}</h1><p className="muted">@{user.handle} · {user.email}</p></div>
        </div>
        <h2>Ways to sign in</h2>
        <p className="muted">Link more than one account and any of them opens this same Mirro user, with the same workspaces and boards.</p>
        {msg && <div className="note">{msg}</div>}
        {accounts === null ? <p className="muted">Loading…</p> : (
          <ul className="methods">
            {accounts.map((a) => (
              <li key={a.id}>
                <MethodIcon id={a.providerId} />
                <span className="who"><b>{LABELS[a.providerId] || a.providerId}</b><span className="muted small">Linked {new Date(a.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</span></span>
                <button disabled={accounts.length < 2} title={accounts.length < 2 ? 'You need at least one way to sign in' : undefined} onClick={() => unlink(a)}>Remove</button>
              </li>
            ))}
            {unlinked.map((p) => (
              <li key={p.id}>
                <MethodIcon id={p.id} />
                <span className="who"><b>{p.label}</b><span className="muted small">Not linked</span></span>
                <button aria-label={`Link ${p.label}`} onClick={() => link(p.id)}>Link</button>
              </li>
            ))}
          </ul>
        )}
        {!providers.length && <p className="muted small">Google, GitHub, Facebook and Microsoft sign-in aren't set up on this server yet.</p>}
      </main>
    </div>
  );
}
