import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { supabase, configured, supabaseHost, isNetworkError } from './lib/supabase';
import * as api from './lib/api';
import { openDrafts, listDrafts, subscribe } from './lib/drafts';
import { makeT } from './i18n';
import { fill } from './lib/format';
import { EMPTY_FILTERS } from './lib/filters';
import Wawa from './components/Wawa';
import { Icon } from './components/ui';
import Login from './screens/Login';
import Home from './screens/Home';
import Upload from './screens/Upload';
import Register from './screens/Register';
import Review from './screens/Review';
import Detail from './screens/Detail';
import More from './screens/More';

export default function App() {
  const [lang, setLangState] = useState(() => localStorage.getItem('wawa.lang') || 'ms');
  const setLang = (l) => { localStorage.setItem('wawa.lang', l); setLangState(l); };
  const t = useMemo(() => makeT(lang), [lang]);

  const [session, setSession] = useState(undefined);
  const [member, setMember] = useState(null);
  const [memberErr, setMemberErr] = useState(null);
  const [memberTry, setMemberTry] = useState(0);
  const [receipts, setReceipts] = useState([]);
  const [deleted, setDeleted] = useState([]);   // Recently Deleted (soft-deleted register rows)
  const [categories, setCategories] = useState([]);
  const [settings, setSettings] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [apiStatus, setApiStatus] = useState(null);
  const [nav, setNav] = useState({ tab: 'home', sub: null, detailId: null, prev: 'home' });
  const [filters, setFiltersState] = useState(EMPTY_FILTERS);
  const [toast, setToast] = useState(null);
  const [celebrate, setCelebrate] = useState(0);
  const toastTimer = useRef(null);
  const [, bumpDrafts] = useReducer((x) => x + 1, 0);

  // Local drafts (this device only). Re-render whenever a draft changes.
  useEffect(() => subscribe(bumpDrafts), []);
  useEffect(() => { openDrafts(session?.user?.id || null); }, [session?.user?.id]);

  useEffect(() => {
    if (!configured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setMember(null); return; }
    setMemberErr(null);
    supabase.rpc('wawa_is_member').then(({ data, error }) => {
      if (error) { setMemberErr(isNetworkError(error) ? fill(t.netErr, { h: supabaseHost }) : (error.message || String(error))); return; }
      setMember(!!data);
    });
  }, [session, memberTry]);

  const refresh = useCallback(async () => {
    try {
      const [all, c, s] = await Promise.all([api.listAllReceipts(), api.listCategories(), api.getSettings()]);
      setReceipts(all.filter((x) => !x.deleted_at)); setDeleted(all.filter((x) => x.deleted_at));
      setCategories(c); setSettings(s); setLoadError(null);
    } catch (e) { setLoadError(isNetworkError(e) ? fill(t.netErr, { h: supabaseHost }) : (e.message || String(e))); }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!member) return;
    refresh();
    let timer;
    const ch = supabase.channel('wawa-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wawa_receipts' }, () => { clearTimeout(timer); timer = setTimeout(refresh, 400); })
      .subscribe();
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => { supabase.removeChannel(ch); window.removeEventListener('focus', onFocus); clearTimeout(timer); };
  }, [member, refresh]);

  const notify = useCallback((msg, mood = 'happy') => {
    clearTimeout(toastTimer.current);
    setToast({ msg, mood });
    if (mood === 'happy') setCelebrate(Date.now());
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);
  const fail = useCallback((e) => notify(fill(t.toastError, { e: e?.message || String(e) }), 'stressed'), [notify, t]);

  const go = (tab, sub = null) => { setNav((n) => ({ ...n, tab, sub, detailId: null })); window.scrollTo(0, 0); };
  const open = (id) => { setNav((n) => ({ tab: 'detail', sub: n.sub, detailId: id, prev: n.tab === 'detail' ? n.prev : n.tab })); window.scrollTo(0, 0); };
  const back = () => { setNav((n) => ({ ...n, tab: n.prev, detailId: null })); window.scrollTo(0, 0); };
  const setFilters = (patch) => setFiltersState((f) => ({ ...f, ...patch }));

  if (!configured) return <Centered><Wawa mood="confused" size={96} /><p style={{ maxWidth: 420 }}>{t.configMissing}</p></Centered>;
  if (session === undefined) return <Centered><Wawa mood="neutral" size={72} /><p>{t.loading}</p></Centered>;
  if (!session) return <Login t={t} lang={lang} setLang={setLang} />;
  if (memberErr) return <Centered><Wawa mood="stressed" size={72} /><p style={{ maxWidth: 420 }}>{memberErr}</p>
      <button className="btn btn-primary" onClick={() => setMemberTry((n) => n + 1)}>{t.retryLoad}</button></Centered>;
  if (member === null) return <Centered><Wawa mood="neutral" size={72} /><p>{t.loading}</p></Centered>;
  if (member === false) return (
    <Centered><Wawa mood="confused" size={96} /><p style={{ maxWidth: 420 }}>{t.notMember}</p>
      <button className="btn btn-secondary" onClick={() => supabase.auth.signOut()}>{t.signOut}</button></Centered>
  );

  // records = local drafts + register rows. Used by Review, Detail and Home.
  // receipts (active register rows only) is still used by Register, More, exports and totals. deleted = Recently Deleted.
  const records = [...listDrafts(), ...receipts];
  const reviewCount = records.filter((r) => r.status === 'review' || r.status === 'failed').length;
  const app = { t, lang, setLang, session, receipts, deleted, records, categories, settings, setSettings, refresh, notify, fail, celebrate, apiStatus, setApiStatus, go, open, back, nav, filters, setFilters, reviewCount };
  const cur = nav.tab === 'detail' ? nav.prev : nav.tab;
  const tabs = [['home', t.home], ['register', t.register], ['upload', t.upload], ['review', t.review], ['more', t.more]];

  let screen;
  if (!loaded) screen = <Centered inline><Wawa mood="neutral" size={64} /><p>{t.loading}</p></Centered>;
  else if (loadError) screen = <Centered inline><Wawa mood="stressed" size={72} /><p>{fill(t.errLoad, { e: loadError })}</p><button className="btn btn-primary" onClick={refresh}>{t.retryLoad}</button></Centered>;
  else if (nav.tab === 'detail' && nav.detailId) screen = <Detail app={app} id={nav.detailId} />;
  else if (nav.tab === 'upload') screen = <Upload app={app} />;
  else if (nav.tab === 'register') screen = <Register app={app} />;
  else if (nav.tab === 'review') screen = <Review app={app} />;
  else if (nav.tab === 'more') screen = <More app={app} sub={nav.sub} />;
  else screen = <Home app={app} />;

  return (
    <div className="shell">
      <nav className="rail" aria-label="Main">
        <div className="brand"><Wawa mood="neutral" size={40} /><div><div style={{ fontWeight: 800, fontSize: 18 }}>Wawa</div><div className="muted">{t.tagline}</div></div></div>
        {tabs.map(([k, label]) => (
          <button key={k} className={cur === k ? 'on' : ''} onClick={() => go(k)}>
            {k === 'upload' ? <Icon.plus size={16} /> : null}{label}{k === 'review' && reviewCount > 0 ? <span className="chip" style={{ marginLeft: 'auto', background: 'var(--rose)', color: '#fff', borderColor: 'var(--rose)' }}>{reviewCount}</span> : null}
          </button>
        ))}
      </nav>
      <main className="main">{screen}</main>
      <nav className="tabbar" aria-label="Main">
        {tabs.map(([k, label]) => (
          <button key={k} className={'tab' + (cur === k ? ' on' : '')} onClick={() => go(k)}>
            {k === 'upload' ? <span className="plus"><Icon.plus /></span> : <span className="bar" />}
            <span>{label}</span>
            {k === 'review' && reviewCount > 0 && <span className="badge">{reviewCount}</span>}
          </button>
        ))}
      </nav>
      {toast && <div className="toast" role="status"><Wawa mood={toast.mood} size={32} pulse={celebrate} /><span style={{ flex: 1 }}>{toast.msg}</span></div>}
    </div>
  );
}

function Centered({ children, inline }) {
  return <div style={{ minHeight: inline ? '60vh' : '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 12, padding: 24, maxWidth: 520, margin: '0 auto', background: inline ? 'transparent' : 'var(--color-bg)' }}>{children}</div>;
}
