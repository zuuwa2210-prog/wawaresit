import React, { useState } from 'react';
import { supabase, supabaseHost, isNetworkError } from '../lib/supabase';
import { fill } from '../lib/format';
import Wawa from '../components/Wawa';
import { Seg } from '../components/ui';

export default function Login({ t, lang, setLang }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) setErr(isNetworkError(error) ? fill(t.netErr, { h: supabaseHost }) : error.message);
    } catch (ex) {
      setErr(isNetworkError(ex) ? fill(t.netErr, { h: supabaseHost }) : (ex?.message || String(ex)));
    }
    setBusy(false);
  };
  return (
    <div className="shell" style={{ flexDirection: 'column', maxWidth: 520 }}>
      <div className="hd"><div style={{ flex: 1 }}><div className="kicker">{t.tagline}</div><h1>Wawa</h1></div>
        <Seg value={lang} onChange={setLang} options={[{ v: 'en', label: 'EN' }, { v: 'ms', label: 'BM' }]} /></div>
      <div className="speech"><Wawa mood={err ? 'confused' : 'happy'} size={72} /><p>{t.loginNote}</p></div>
      <form className="form" style={{ padding: 20 }} onSubmit={submit}>
        <div className="field"><label>{t.email}</label><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
        <div className="field"><label>{t.password}</label><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
        {err && <div style={{ color: 'var(--err)', fontSize: 13 }}>{err}</div>}
        <button className="btn btn-primary btn-wide" disabled={busy}>{busy ? t.signingIn : t.signIn}</button>
      </form>
    </div>
  );
}
