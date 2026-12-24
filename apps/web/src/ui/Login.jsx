import React, { useEffect, useRef, useState } from 'react';
import { api, auth, ba, signUp, startSocial } from '../api.js';
import { BrandIcon, Logo } from './icons.jsx';
import LoginScene from './LoginScene.jsx';
import { Invitation } from './ShareLink.jsx';

/** `invite` is a working share link: the page then leads with the board, and signing in opens it. */
export default function Login({ onAuthed, note, error, invite }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [err, setErr] = useState(error || null);
  const [busy, setBusy] = useState(false);
  const [place, setPlace] = useState(null); // in line, when many people sign up at once
  const attempt = useRef(0);
  const [providers, setProviders] = useState([]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const isLogin = mode === 'login';

  useEffect(() => () => { attempt.current++; }, []);
  useEffect(() => { api('/auth/providers').then((r) => setProviders(r.providers)).catch(() => {}); }, []);

  const submit = async (e) => {
    e.preventDefault();
    const mine = ++attempt.current;
    const left = () => mine !== attempt.current;
    setBusy(true);
    setErr(null);
    try {
      // Better Auth sets its session cookie; we then trade it for Mirro's token
      if (isLogin) await ba('/sign-in/email', { email: form.email, password: form.password });
      else if (!(await signUp({ email: form.email, password: form.password, name: form.name || form.email.split('@')[0] }, { onPlace: setPlace, left }))) return;
      const { token, user } = await api('/auth/token');
      auth.signIn(token);
      onAuthed(user);
    } catch (e2) {
      if (!left()) setErr(e2.message);
    } finally {
      if (!left()) { setBusy(false); setPlace(null); }
    }
  };

  const switchMode = () => {
    attempt.current++; // also gives up a place in line
    setBusy(false);
    setPlace(null);
    setErr(null);
    setMode(isLogin ? 'register' : 'login');
  };

  const social = async (provider) => {
    setErr(null);
    try { await startSocial('/sign-in/social', provider, '/#/auth/done'); } catch (e) { setErr(e.message); }
  };

  return (
    <div className="auth">
      <div className="auth-side">
        <Logo size={28} />
        <form className="auth-form" onSubmit={submit}>
          {invite ? (
            <>
              <Invitation link={invite} />
              <p className="muted">Mirro is a shared whiteboard. {isLogin ? 'Sign in' : 'Create an account'} to open the board.</p>
            </>
          ) : (
            <div>
              <h1>{isLogin ? 'Sign in to Mirro' : 'Create your account'}</h1>
              <p className="muted">A shared whiteboard for retros, brainstorms and system design.</p>
            </div>
          )}
          {note && <p className="note">{note}</p>}
          {providers.length > 0 && (
            <>
              <div className="social">
                {providers.map((p) => (
                  <button type="button" key={p.id} aria-label={`Continue with ${p.label}`} onClick={() => social(p.id)}>
                    <BrandIcon id={p.id} />{p.label}
                  </button>
                ))}
              </div>
              <div className="or"><span>or use your email</span></div>
            </>
          )}
          {!isLogin && <label className="field">Name<input autoComplete="name" value={form.name} onChange={set('name')} readOnly={busy} required /></label>}
          <label className="field">Email<input type="email" autoComplete="email" value={form.email} onChange={set('email')} readOnly={busy} required autoFocus /></label>
          <label className="field">Password
            <input type="password" autoComplete={isLogin ? 'current-password' : 'new-password'} minLength={8} value={form.password} onChange={set('password')} readOnly={busy} required />
            {!isLogin && <span className="hint">At least 8 characters</span>}
          </label>
          {err && <div className="error" role="alert">{err}</div>}
          {place && <div className="note" role="status"><b>You're number {place} in line.</b> Lots of people are joining at once. Keep this page open and you'll be let in automatically.</div>}
          <button className="primary large" disabled={busy}>{place ? 'Waiting in line…' : busy ? 'One moment…' : `${isLogin ? 'Sign in' : 'Create account'}${invite ? ' and open the board' : ''}`}</button>
          <p className="muted switch">
            {isLogin ? 'New to Mirro?' : 'Already have an account?'}{' '}
            <button type="button" className="link" onClick={switchMode}>
              {isLogin ? 'Create an account' : 'Sign in'}
            </button>
          </p>
        </form>
      </div>
      <LoginScene />
    </div>
  );
}
