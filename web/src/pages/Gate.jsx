import { useState } from 'react';
import { api } from '../api.js';
import { Banner, Button, Field, Input } from '../ui.jsx';
export default function Gate({ status, onDone }) {
  const setup = status.setup; const [f, set] = useState({ name: '', username: '', password: '' }), [err, setErr] = useState(''), [busy, setBusy] = useState(false); const up = k => v => set(x => ({ ...x, [k]: v }));
  const submit = async e => { e.preventDefault(); setErr(''); if (setup && f.password.length < 8) return setErr('Use at least 8 characters for the password.'); setBusy(true); try { await api(setup ? '/auth/setup' : '/auth/login', { body: { ...f, username: f.username.trim() } }); if (setup) location.hash = '/home'; await onDone(); } catch (x) { setErr(x.message); setBusy(false); } };
  if (setup && status.canSetup === false) return <div className="gate"><div className="gate-card"><img className="logo" src="/icon.svg" alt="" /><h1>Finish setup on your PC</h1><p className="muted">Open Backroom on the computer it’s installed on and create your profile. Then come back here and sign in.</p><Button onClick={onDone}>Check again</Button></div></div>;
  return <div className="gate"><form className="gate-card" onSubmit={submit}><img className="logo" src="/icon.svg" alt="" /><div><h1>{setup ? 'Set up your Backroom' : 'Welcome back'}</h1><p className="muted" style={{ marginTop: 8 }}>{setup ? 'Create the admin profile on this computer first. Next, we’ll help you link your shops. Choose a separate Backroom password and keep it safe.' : 'Sign in to your business.'}</p></div>
    {err && <Banner kind="bad">{err}</Banner>}
    {setup && <Field label="Your name"><Input value={f.name} onChange={up('name')} autoComplete="name" required autoFocus /></Field>}
    <Field label="Username"><Input value={f.username} onChange={up('username')} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!setup} /></Field>
    <Field label="Password" hint={setup ? 'At least 8 characters' : undefined}><Input type="password" value={f.password} onChange={up('password')} autoComplete={setup ? 'new-password' : 'current-password'} required /></Field>
    <Button kind="primary" size="l" type="submit" busy={busy} block>{setup ? 'Create profile' : 'Sign in'}</Button></form></div>;
}
