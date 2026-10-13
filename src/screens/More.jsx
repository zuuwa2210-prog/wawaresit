import React, { useEffect, useRef, useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Seg, Toggle, Header, BackBar, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { exportRegister, exportMonthly, createBackup, readBackup, restoreBackup } from '../lib/exporter';
import { applyFilters } from '../lib/filters';
import { COUNTED, money, fill, fmtMonth, fmtTime, klMonth, FOLDERS } from '../lib/format';
import { supabase } from '../lib/supabase';

export default function More({ app, sub }) {
  const { t } = app;
  if (!sub) {
    const links = [['categories', t.categories, t.catSub], ['reports', t.reports, t.repSub], ['backup', t.backup, t.bakSub], ['settings', t.settings, t.setSub]];
    return (
      <>
        <Header kicker={t.vault} title={t.moreTitle} />
        {links.map(([k, label, s], i) => (
          <button key={k} className="row" style={{ padding: '16px 20px' }} onClick={() => app.go('more', k)}>
            <span style={{ fontWeight: 800, fontSize: 12, color: 'var(--color-neutral-600)', width: 18 }}>{String(i + 1).padStart(2, '0')}</span>
            <span style={{ flex: 1 }}><span style={{ display: 'block', fontWeight: 600, fontSize: 16 }}>{label}</span><span className="muted" style={{ display: 'block' }}>{s}</span></span><Icon.chev />
          </button>
        ))}
        <div className="muted" style={{ padding: '16px 20px' }}>{t.syncNote}</div>
      </>
    );
  }
  const title = { categories: t.categories, reports: t.reports, backup: t.backup, settings: t.settings }[sub];
  return (
    <>
      <BackBar label={t.moreTitle} onBack={() => app.go('more')} title={title} />
      {sub === 'categories' && <Categories app={app} />}
      {sub === 'reports' && <Reports app={app} />}
      {sub === 'backup' && <Backup app={app} />}
      {sub === 'settings' && <Settings app={app} />}
    </>
  );
}

function Categories({ app }) {
  const { t, categories, receipts } = app;
  const [name, setName] = useState('');
  const [edit, setEdit] = useState(null);
  const [dn, setDn] = useState(''); const [dnote, setDnote] = useState('');
  const use = {}; receipts.forEach((r) => { use[r.category] = (use[r.category] || 0) + 1; });
  const run = async (fn) => { try { await fn(); app.notify(t.toastCat); await app.refresh(); } catch (e) { app.fail(e); } };
  return (
    <>
      <div className="muted" style={{ padding: '12px 20px', fontSize: 13, borderBottom: '1px solid var(--color-divider)' }}>{t.catNote}</div>
      <div style={{ padding: '12px 20px', display: 'flex', gap: 8, borderBottom: '2px solid var(--color-divider)' }}>
        <input className="input" placeholder={t.newCatPh} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary" onClick={() => { const n = name.trim(); if (!n || categories.some((c) => c.name.toLowerCase() === n.toLowerCase())) return; run(async () => { await api.addCategory(n); setName(''); }); }}>{t.add}</button>
      </div>
      {categories.map((c) => (
        <div key={c.id} style={{ padding: '10px 20px', borderBottom: '1px solid var(--color-divider)' }}>
          {edit === c.id ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input className="input" value={dn} onChange={(e) => setDn(e.target.value)} />
              <input className="input" placeholder={t.notePh} value={dnote} onChange={(e) => setDnote(e.target.value)} />
              <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary" onClick={() => run(async () => { await api.updateCategory(c, dn.trim() || c.name, dnote); setEdit(null); })}>{t.saveShort}</button><button className="btn btn-secondary" onClick={() => setEdit(null)}>{t.cancel}</button></div>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{c.name}</div><div className="muted">{[fill(t.receiptsN, { n: use[c.name] || 0 }), c.note].filter(Boolean).join(' · ')}</div></div>
              <button className="btn btn-ghost" style={{ fontSize: 13 }} onClick={() => { setEdit(c.id); setDn(c.name); setDnote(c.note || ''); }}>{t.rename}</button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function Reports({ app }) {
  const { t, lang, receipts } = app;
  const counted = receipts.filter((r) => COUNTED(r.status) && r.receipt_date);
  const agg = {};
  counted.forEach((r) => { const k = r.receipt_date.slice(0, 7); agg[k] = agg[k] || { n: 0, v: 0, ANIS: 0, FIRDAUS: 0 }; agg[k].n++; agg[k].v += Number(r.total || 0); agg[k][r.folder] += Number(r.total || 0); });
  const keys = Object.keys(agg).sort().reverse();
  const [m, setM] = useState(keys[0] || klMonth());
  const [fmt, setFmt] = useState('xlsx');
  const rc = {}; counted.filter((r) => r.receipt_date.startsWith(m)).forEach((r) => { rc[r.category || 'Uncategorized'] = (rc[r.category || 'Uncategorized'] || 0) + Number(r.total || 0); });
  const tot = Object.values(rc).reduce((a, b) => a + b, 0) || 1;
  return (
    <>
      <div className="muted" style={{ padding: '12px 20px', fontSize: 13, borderBottom: '2px solid var(--color-divider)' }}>{t.reportsNote}</div>
      <div className="table-wrap"><table className="table" style={{ fontSize: 14 }}>
        <thead><tr><th style={{ paddingLeft: 20 }}>{t.month}</th><th style={{ textAlign: 'right' }}>{t.records}</th><th style={{ textAlign: 'right' }}>ANIS</th><th style={{ textAlign: 'right' }}>FIRDAUS</th><th style={{ textAlign: 'right', paddingRight: 20 }}>{t.fTotal}</th></tr></thead>
        <tbody>{keys.map((k) => (
          <tr key={k} onClick={() => setM(k)} style={{ cursor: 'pointer', background: k === m ? 'var(--blush)' : 'transparent' }}>
            <td style={{ paddingLeft: 20, fontWeight: k === m ? 800 : 400 }}>{fmtMonth(k, lang)}</td><td style={{ textAlign: 'right' }}>{agg[k].n}</td><td style={{ textAlign: 'right' }}>{money(agg[k].ANIS)}</td><td style={{ textAlign: 'right' }}>{money(agg[k].FIRDAUS)}</td><td style={{ textAlign: 'right', paddingRight: 20, fontWeight: 600 }}>{money(agg[k].v)}</td>
          </tr>))}</tbody>
      </table></div>
      <div style={{ padding: '20px 20px 6px' }}><h6 className="t">{fill(t.catIn, { m: fmtMonth(m, lang) })}</h6></div>
      {Object.entries(rc).sort((a, b) => b[1] - a[1]).map(([k, v]) => <div key={k} style={{ display: 'flex', gap: 8, padding: '8px 20px', borderBottom: '1px solid var(--color-divider)', fontSize: 13 }}><span style={{ flex: 1 }}>{k}</span><span className="muted">{Math.round(v / tot * 100)}%</span><b style={{ minWidth: 90, textAlign: 'right' }}>{money(v)}</b></div>)}
      <div className="pad" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Seg value={fmt} onChange={setFmt} options={[{ v: 'xlsx', label: 'Excel (.xlsx)' }, { v: 'csv', label: 'CSV' }]} />
        <button className="btn btn-secondary" onClick={() => { const f = exportMonthly(receipts, fmt); app.notify(fill(t.toastExport, { f })); }}>{t.exportSummary}</button>
      </div>
    </>
  );
}

function Backup({ app }) {
  const { t, lang, receipts, filters } = app;
  const [fmt, setFmt] = useState('xlsx');
  const [scope, setScope] = useState('all');
  const [prog, setProg] = useState(null);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(null);
  const fileRef = useRef(null);
  const filtered = applyFilters(receipts, filters);
  const scopes = [['all', fill(t.scopeAll, { n: receipts.length })], ['filtered', fill(t.scopeFilt, { n: filtered.length })], ['ANIS', fill(t.scopeAnis, { n: receipts.filter((r) => r.folder === 'ANIS').length })], ['FIRDAUS', fill(t.scopeFird, { n: receipts.filter((r) => r.folder === 'FIRDAUS').length })]];
  const rowsFor = () => (scope === 'filtered' ? filtered : FOLDERS.includes(scope) ? receipts.filter((r) => r.folder === scope) : receipts);
  const doExport = () => { try { const f = exportRegister(rowsFor(), fmt, 'wawa-register' + (scope === 'all' ? '' : '-' + scope.toLowerCase())); app.notify(fill(t.toastExport, { f })); } catch (e) { app.fail(e); } };
  const doBackup = async () => {
    setResult(null); setProg(fill(t.backingUp, { d: 0, n: receipts.length }));
    try { const r = await createBackup((d, n) => setProg(fill(t.backingUp, { d, n }))); setResult(fill(t.backupDone, { f: r.name, n: r.receipts, m: r.files }) + (r.missing.length ? ' · ' + fill(t.backupMissing, { l: r.missing.join(', ') }) : '')); app.notify(fill(t.toastExport, { f: r.name })); }
    catch (e) { app.fail(e); }
    setProg(null);
  };
  const onRestoreFile = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { setPending(await readBackup(f)); } catch (err) { setResult(t.restoreInvalid); app.notify(t.restoreInvalid, 'stressed'); }
  };
  const doRestore = async () => {
    const b = pending; setPending(null);
    setProg(fill(t.restoring, { d: 0, n: b.data.receipts.length }));
    try { const r = await restoreBackup(b, (d, n) => setProg(fill(t.restoring, { d, n }))); setResult(fill(t.restoreDone, { n: r.receipts, f: r.files })); app.notify(fill(t.restoreDone, { n: r.receipts, f: r.files })); await app.refresh(); }
    catch (err) { app.fail(err); setResult(fill(t.toastError, { e: err.message })); }
    setProg(null);
  };
  return (
    <>
      <div className="muted" style={{ padding: '12px 20px', fontSize: 13, borderBottom: '2px solid var(--color-divider)' }}>{t.exportNote}</div>
      <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 12, borderBottom: '2px solid var(--color-divider)' }}>
        <h6 style={{ margin: 0 }}>{t.exportTitle}</h6>
        <Seg value={fmt} onChange={setFmt} options={[{ v: 'xlsx', label: 'Excel (.xlsx)' }, { v: 'csv', label: 'CSV' }]} />
        <div style={{ borderTop: '1px solid var(--color-divider)' }}>{scopes.map(([k, label]) => (
          <button key={k} className="row" style={{ padding: '12px 0', fontSize: 14 }} onClick={() => setScope(k)}>
            <span style={{ width: 16, height: 16, borderRadius: '50%', border: '1.5px solid ' + (scope === k ? 'var(--rose)' : 'var(--color-divider)'), background: scope === k ? 'var(--rose)' : 'transparent', boxShadow: 'inset 0 0 0 3px #fff', flex: 'none' }} />{label}
          </button>))}</div>
        <button className="btn btn-primary" style={{ padding: '12px 14px' }} onClick={doExport}>{fill(t.download, { f: fmt === 'xlsx' ? '.xlsx' : '.csv' })}</button>
      </div>
      <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h6 style={{ margin: 0 }}>{t.backupTitle}</h6>
        <div style={{ fontSize: 13, display: 'grid', gridTemplateColumns: '16px 1fr', gap: '6px 8px' }}><span>—</span><span>{t.inc1}</span><span>—</span><span>{t.inc2}</span><span>—</span><span>{t.inc3}</span></div>
        {prog && <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Wawa mood="neutral" size={40} /><span style={{ fontSize: 13, fontWeight: 600 }}>{prog}</span></div>}
        {result && !prog && <div style={{ fontSize: 13, padding: 10, background: 'var(--blush)' }}>{result}</div>}
        <button className="btn btn-secondary" disabled={!!prog} style={{ padding: '12px 14px' }} onClick={doBackup}>{t.makeBackup}</button>
        <input ref={fileRef} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={onRestoreFile} />
        <button className="btn btn-ghost" disabled={!!prog} style={{ alignSelf: 'flex-start', fontSize: 13, padding: '4px 0' }} onClick={() => fileRef.current?.click()}>{t.restore}</button>
      </div>
      {pending && <Dialog title={t.restoreTitle} wawa={<Wawa mood="confused" size={56} />}
        body={fill(t.restoreBody, { d: fmtTime(pending.manifest.created_at, lang), n: pending.data.receipts.length, f: pending.files })}
        actions={<><button className="btn btn-secondary" onClick={() => setPending(null)}>{t.cancel}</button><button className="btn btn-primary" style={{ background: '#39323A', color: '#fff' }} onClick={doRestore}>{t.restoreBtn}</button></>} />}
    </>
  );
}

function Settings({ app }) {
  const { t, lang, settings, receipts, session } = app;
  const [biz, setBiz] = useState(settings.business_name || '');
  const [hist, setHist] = useState([]);
  useEffect(() => { api.recentActivity().then(setHist).catch(() => {}); }, []);
  const save = async (key, value) => { try { await api.setSetting(key, value); app.setSettings((s) => ({ ...s, [key]: value })); app.notify(t.toastSettings); } catch (e) { app.fail(e); } };
  const counted = receipts.filter((r) => COUNTED(r.status));
  return (
    <>
      <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 12, borderBottom: '2px solid var(--color-divider)' }}>
        <div className="field"><label>{t.business}</label><input className="input" value={biz} onChange={(e) => setBiz(e.target.value)} onBlur={() => biz !== (settings.business_name || '') && save('business_name', biz)} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 8 }}>
          <div className="field"><label>{t.currency}</label><input className="input" value="MYR (RM)" readOnly /></div>
          <div className="field"><label>{t.tz}</label><input className="input" value="Asia/Kuala_Lumpur" readOnly /></div>
        </div>
        <div className="field"><label>{t.language}</label><Seg value={lang} onChange={app.setLang} options={[{ v: 'en', label: 'English' }, { v: 'ms', label: 'Bahasa Malaysia' }]} /></div>
      </div>
      <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)' }}>
        <h6 className="t">{t.foldersTitle}</h6>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', border: '1px solid var(--color-divider)' }}>
          {FOLDERS.map((f) => <div key={f} style={{ padding: '10px 12px', borderRight: '1px solid var(--color-divider)' }}><div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon.folder /><b style={{ letterSpacing: '.06em' }}>{f}</b></div><div className="muted" style={{ marginTop: 2 }}>{fill(t.receiptsN, { n: receipts.filter((r) => r.folder === f).length })} · {money(counted.filter((r) => r.folder === f).reduce((a, r) => a + Number(r.total || 0), 0))}</div></div>)}
        </div>
        <p className="muted" style={{ margin: '8px 0 0' }}>{t.foldersLocked}</p>
        <div style={{ marginTop: 14, fontSize: 12, fontWeight: 600 }}>{t.storageTitle}</div>
        <div className="mono" style={{ padding: 8, background: 'var(--color-surface)', marginTop: 4, lineHeight: 1.6 }}><div>wawa-receipts/ANIS/YYYY/MM_Bulan/YYYY-MM-DD_Peniaga_WR-00001.jpg</div><div>wawa-receipts/FIRDAUS/YYYY/MM_Bulan/…</div></div>
        <p className="muted" style={{ margin: '6px 0 0' }}>{t.storageBody}</p>
      </div>
      <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)' }}>
        <h6 className="t">{t.ocrTitle}</h6>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ width: 10, height: 10, background: 'var(--rose)', flex: 'none' }} /><b style={{ flex: 1, fontSize: 14 }}>Tesseract.js · OCR</b></div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>{t.ocrBody}</p>
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>{t.ocrLimits}</p>

      </div>
      <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field"><label>{t.uploadLimit}</label><select className="input" value={String(settings.upload_limit_mb || 20)} onChange={(e) => save('upload_limit_mb', Number(e.target.value))}><option value="10">10 MB</option><option value="20">20 MB</option></select></div>
        <h6 style={{ margin: '4px 0 0' }}>{t.dupTitle}</h6>
        {[[t.dupHash, t.dupHashSub, true, null], [t.dupTxn, t.dupTxnSub, settings.dup_txn !== false, 'dup_txn'], [t.dupInv, t.dupInvSub, settings.dup_inv !== false, 'dup_inv']].map(([l, s, on, key]) => (
          <div key={l} style={{ display: 'flex', gap: 12, alignItems: 'center' }}><span style={{ flex: 1, fontSize: 14 }}>{l}<span className="muted" style={{ display: 'block', fontSize: 11 }}>{s}</span></span><Toggle on={on} disabled={!key} onChange={(v) => key && save(key, v)} /></div>
        ))}
      </div>
      <div style={{ padding: '16px 20px 6px' }}><h6 className="t">{t.history}</h6></div>
      {hist.map((l) => <div key={l.id} style={{ display: 'grid', gridTemplateColumns: '92px minmax(0,1fr)', gap: 10, padding: '7px 20px', fontSize: 12, borderBottom: '1px solid var(--color-divider)' }}><span className="muted">{fmtTime(l.created_at, lang)}</span><span style={{ overflowWrap: 'anywhere' }}><b>{l.receipt_no}</b> {fill(t.log[l.action] || l.action, { v: l.action === 'flagged' ? (t.kinds[l.detail] || l.detail) : l.detail })}</span></div>)}
      <div className="pad" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="muted" style={{ flex: 1 }}>{fill(t.signedInAs, { e: session.user.email })}</span>
        <button className="btn btn-secondary" onClick={() => supabase.auth.signOut()}>{t.signOut}</button>
      </div>
    </>
  );
}
