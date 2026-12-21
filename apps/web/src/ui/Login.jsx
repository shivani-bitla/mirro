import React, { useState } from 'react';
import { api, auth } from '../api.js';

export default function Login({ onAuthed, note }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const { token, user } = await api(`/auth/${mode}`, { method: 'POST', body: form });
      auth.token = token;
      onAuthed(user);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <form className="card auth-card" onSubmit={submit}>
        <div className="logo big">Mirro</div>
        <p className="muted">Infinite whiteboard for retros, brainstorms and system design, with an AI facilitator.</p>
        {note && <p className="note">{note}</p>}
        {mode === 'register' && <input placeholder="Your name" value={form.name} onChange={set('name')} required />}
        <input type="email" placeholder="Email" value={form.email} onChange={set('email')} required autoFocus />
        <input type="password" placeholder="Password (6+ characters)" value={form.password} onChange={set('password')} required />
        {err && <div className="error">{err}</div>}
        <button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
