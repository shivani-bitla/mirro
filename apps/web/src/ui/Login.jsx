import React, { useEffect, useState } from 'react';
import { api, auth, ba, startSocial } from '../api.js';

const ICONS = { google: 'G', github: 'GH', facebook: 'f', microsoft: 'M' };

export default function Login({ onAuthed, note, error }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [err, setErr] = useState(error || null);
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState([]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => { api('/auth/providers').then((r) => setProviders(r.providers)).catch(() => {}); }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      // Better Auth sets its session cookie; we then trade it for Mirro's token
      if (mode === 'login') await ba('/sign-in/email', { email: form.email, password: form.password });
      else await ba('/sign-up/email', { email: form.email, password: form.password, name: form.name || form.email.split('@')[0] });
      const { token, user } = await api('/auth/token');
      auth.token = token;
      onAuthed(user);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  const social = async (provider) => {
    setErr(null);
    try { await startSocial('/sign-in/social', provider, '/#/auth/done'); } catch (e) { setErr(e.message); }
  };

  return (
    <div className="auth">
      <form className="card auth-card" onSubmit={submit}>
        <div className="logo big">Mirro</div>
        <p className="muted">Infinite whiteboard for retros, brainstorms and system design, with an AI facilitator.</p>
        {note && <p className="note">{note}</p>}
        {providers.length > 0 && (
          <div className="social">
            {providers.map((p) => (
              <button type="button" key={p.id} className={`social-btn ${p.id}`} onClick={() => social(p.id)}>
                <span className="sicon">{ICONS[p.id]}</span> Continue with {p.label}
              </button>
            ))}
            <div className="or"><span>or with email</span></div>
          </div>
        )}
        {mode === 'register' && <input placeholder="Your name" value={form.name} onChange={set('name')} required />}
        <input type="email" placeholder="Email" value={form.email} onChange={set('email')} required autoFocus />
        <input type="password" placeholder="Password (8+ characters)" minLength={8} value={form.password} onChange={set('password')} required />
        {err && <div className="error">{err}</div>}
        <button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
