import React, { useEffect, useRef, useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Seg, Toggle, Header, BackBar, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { exportRegister, exportMonthly, createBackup, readBackup, periodName } from '../lib/exporter';
import { previewRestore, addMissing, overwriteOne, restoreDeleted, purgeDeleted, confirmMatches } from '../lib/restore';
import { applyFilters } from '../lib/filters';
import { COUNTED, money, fill, fmtMonth, fmtTime, klMonth, FOLDERS, CATEGORIES, catLabel, isLegacyCat } from '../lib/format';
import { supabase } from '../lib/supabase';

export default function More({ app, sub }) {
  const { t } = app;
  if (!sub) {
    const links = [['categories', t.categories, t.catSub], ['reports', t.reports, t.repSub], ['backup', t.backup, t.bakSub], ['deleted', t.recentlyDeleted, t.delSub], ['settings', t.settings, t.setSub]];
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
  const title = { categories: t.categories, reports: t.reports, backup: t.backup, deleted: t.recentlyDeleted, settings: t.settings }[sub];
  return (
    <>
      <BackBar label={t.moreTitle} onBack={() => app.go('more')} title={title} />
      {sub === 'categories' && <Categories app={app} />}
      {sub === 'reports' && <Reports app={app} />}
      {sub === 'backup' && <Backup app={app} />}
      {sub === 'deleted' && <Deleted app={app} />}
      {sub === 'settings' && <Settings app={app} />}
    </>
  );
}

function Categories({ app }) {
  const { t, receipts } = app;
  const use = {}; receipts.forEach((r) => { use[r.category] = (use[r.category] || 0) + 1; });
  const legacy = Object.entries(use).filter(([k]) => isLegacyCat(k));
  return (
    <>
      <div className="muted" style={{ padding: '12px 20px', fontSize: 13, borderBottom: '2px solid var(--color-divider)' }}>{t.catLocked}</div>
      <div className="table-wrap"><table className="table" style={{ fontSize: 13 }}>
        <thead><tr><th>{t.accCode}</th><th>{t.fCat}</th><th style={{ textAlign: 'right' }}>{t.records}</th></tr></thead>
        <tbody>{CATEGORIES.map((c) => <tr key={c.code}><td style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{c.code}</td><td>{c.name}</td><td style={{ textAlign: 'right' }}>{use[c.name] || 0}</td></tr>)}</tbody>
      </table></div>
      {legacy.length > 0 && <div style={{ padding: '14px 20px', background: '#FFFBEA', borderTop: '2px solid var(--color-divider)', fontSize: 13 }}>
        <b>{t.legacyTitle}</b><p style={{ margin: '4px 0 8px' }}>{t.legacyBody}</p>
        {legacy.map(([k, n]) => <div key={k} style={{ display: 'flex', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--color-divider)' }}><span style={{ flex: 1 }}>{k}</span><b>{n}</b></div>)}
        <button className="btn btn-secondary" style={{ marginTop: 10, fontSize: 13 }} onClick={() => { app.setFilters({ cat: '__legacy', page: 30 }); app.go('register'); }}>{t.legacyOpen}</button>
      </div>}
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
  const rc = {}; counted.filter((r) => r.receipt_date.startsWith(m)).forEach((r) => { const k = catLabel(r.category) || t.catPending; rc[k] = (rc[k] || 0) + Number(r.total || 0); });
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
  const [scope, setScope] = useState('verified');
  const [prog, setProg] = useState(null);
  const [result, setResult] = useState(null);
  const [restore, setRestore] = useState(null);      // { bundle, preview } after a backup file is checked
  const [confirmAdd, setConfirmAdd] = useState(false);
  const [overwriteFor, setOverwriteFor] = useState(null);
  const [typed, setTyped] = useState('');
  const [preview, setPreview] = useState(false);
  const fileRef = useRef(null);
  const filtered = applyFilters(receipts, filters);
  const verified = receipts.filter((r) => COUNTED(r.status));
  const scopes = [['verified', fill(t.scopeVerified, { n: verified.length })], ['all', fill(t.scopeAll, { n: receipts.length })], ['filtered', fill(t.scopeFilt, { n: filtered.length })], ['ANIS', fill(t.scopeAnis, { n: receipts.filter((r) => r.folder === 'ANIS').length })], ['FIRDAUS', fill(t.scopeFird, { n: receipts.filter((r) => r.folder === 'FIRDAUS').length })]];
  const rowsFor = () => (scope === 'verified' ? verified : scope === 'filtered' ? filtered : FOLDERS.includes(scope) ? receipts.filter((r) => r.folder === scope) : receipts);
  const doExport = () => {
    const rows = rowsFor();
    try { const f = exportRegister(rows, fmt, 'wawa-' + scope.toLowerCase() + '-' + periodName(rows)); app.notify(fill(t.toastExport, { f })); }
    catch (e) { if (e.message === 'EMPTY') app.notify(t.exportEmpty, 'confused'); else app.fail(e); }
  };
  const doBackup = async () => {
    setResult(null); setProg(fill(t.backingUp, { d: 0, n: receipts.length }));
    try { const r = await createBackup((d, n) => setProg(fill(t.backingUp, { d, n }))); setResult(fill(t.backupDone, { f: r.name, n: r.receipts, m: r.files }) + (r.missing.length ? ' · ' + fill(t.backupMissing, { l: r.missing.join(', ') }) : '')); app.notify(fill(t.toastExport, { f: r.name })); }
    catch (e) { app.fail(e); }
    setProg(null);
  };
  // Reading and checking a file writes nothing. The register changes only after the user confirms.
  const onRestoreFile = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    let bundle;
    try { bundle = await readBackup(f); } catch (err) { setRestore(null); setResult(t.restoreInvalid); app.notify(t.restoreInvalid, 'stressed'); return; }
    try { setResult(null); setRestore({ bundle, preview: await previewRestore(bundle.data.receipts) }); }
    catch (err) { app.fail(err); }
  };
  const reloadPreview = async (bundle) => setRestore({ bundle, preview: await previewRestore(bundle.data.receipts) });
  const doAdd = async () => {
    const { bundle } = restore; setConfirmAdd(false);
    setProg(fill(t.restoring, { d: 0, n: bundle.data.receipts.length }));
    try {
      const r = await addMissing(bundle.data, (d, n) => setProg(fill(t.restoring, { d, n })));
      const msg = fill(t.restAddDone, { a: r.added, e: r.existing_untouched, c: r.conflicts.length, i: r.invalid.length });
      setResult(msg); app.notify(msg); setRestore(null); await app.refresh();
    } catch (err) { app.fail(err); }
    setProg(null);
  };
  const doOverwrite = async () => {
    const rec = overwriteFor, { bundle } = restore;
    try {
      await overwriteOne(rec.id, rec.receipt_no, bundle.data.receipts.find((x) => x.id === rec.id), typed);
      app.notify(fill(t.restOverDone, { id: rec.receipt_no }));
      setOverwriteFor(null); setTyped('');
      await app.refresh(); await reloadPreview(bundle);
    } catch (err) { app.fail(err); }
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
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => setPreview(!preview)}>{preview ? t.pvHide : t.pvShow}</button>
          <button className="btn btn-primary" style={{ padding: '12px 14px' }} onClick={doExport}>{fill(t.download, { f: fmt === 'xlsx' ? '.xlsx' : '.csv' })}</button>
        </div>
        {preview && (() => { const rows = rowsFor(); const tot = rows.filter((r) => COUNTED(r.status)).reduce((a, r) => a + Number(r.total || 0), 0); return (
          <div style={{ border: '2px solid var(--color-divider)' }}>
            <div style={{ padding: '8px 12px', background: 'var(--blush)', fontSize: 13, display: 'flex', gap: 8, flexWrap: 'wrap' }}><b style={{ flex: 1 }}>{fill(t.pvTitle, { n: rows.length })}</b><span>{t.selTotal}: <b>{money(tot)}</b></span></div>
            <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}><table className="table" style={{ fontSize: 12, minWidth: 900 }}>
              <thead><tr><th>ID</th><th>{t.folder}</th><th>{t.date}</th><th>{t.merchant}</th><th>{t.fInv}</th><th>{t.fCat}</th><th>{t.fDesc}</th><th>{t.fPay}</th><th style={{ textAlign: 'right' }}>{t.fTotal}</th><th>Status</th></tr></thead>
              <tbody>{rows.slice(0, 200).map((r) => <tr key={r.id}><td>{r.receipt_no}</td><td>{r.folder}</td><td>{r.receipt_date || '—'}</td><td>{r.merchant || '—'}</td><td>{r.invoice_no || '—'}</td><td>{r.category || '—'}</td><td>{r.description || '—'}</td><td>{r.payment_method || '—'}</td><td style={{ textAlign: 'right' }}>{money(r.total)}</td><td>{t.st[r.status] || r.status}</td></tr>)}</tbody>
            </table></div>
            {rows.length > 200 && <div className="muted" style={{ padding: '6px 12px' }}>{fill(t.pvMore, { n: rows.length - 200 })}</div>}
            {fmt === 'xlsx' && <div className="muted" style={{ padding: '6px 12px', borderTop: '1px solid var(--color-divider)' }}>{t.pvSheets}</div>}
          </div>); })()}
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
      {restore && <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 10, borderTop: '2px solid var(--color-divider)' }}>
        <h6 style={{ margin: 0 }}>{t.restPrevTitle}</h6>
        <div style={{ fontSize: 13 }}>{fill(t.restPrevBody, { d: fmtTime(restore.bundle.manifest.created_at, lang), n: restore.bundle.data.receipts.length, s: restore.preview.new, same: restore.preview.identical, diff: restore.preview.different.length, c: restore.preview.conflicts.length, i: restore.preview.invalid.length })}</div>
        {restore.bundle.files > 0 && <div className="muted" style={{ fontSize: 12 }}>{fill(t.restNoFiles, { f: restore.bundle.files })}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" style={{ padding: '12px 14px' }} disabled={!!prog || restore.preview.new === 0} onClick={() => setConfirmAdd(true)}>{fill(t.restAddBtn, { n: restore.preview.new })}</button>
          <button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => setRestore(null)}>{t.cancel}</button>
        </div>
        {restore.preview.different.length > 0 && <>
          <div style={{ fontWeight: 700, fontSize: 13 }}>{fill(t.restDiffTitle, { n: restore.preview.different.length })}</div>
          <div className="muted" style={{ fontSize: 12 }}>{t.restDiffNote}</div>
          {restore.preview.different.map((d) => <div key={d.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--color-divider)' }}>
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}><b>{d.receipt_no}</b> · {d.fields.join(', ')}</span>
            <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => { setTyped(''); setOverwriteFor(d); }}>{t.restOverBtn}</button>
          </div>)}
        </>}
        {restore.preview.conflicts.length > 0 && <div style={{ fontSize: 12 }}><b>{fill(t.restConflicts, { n: restore.preview.conflicts.length })}</b>{restore.preview.conflicts.map((c, i) => <div key={i} className="muted">{c.receipt_no}: {c.reason}</div>)}</div>}
        {restore.preview.invalid.length > 0 && <div style={{ fontSize: 12 }}><b>{fill(t.restInvalidN, { n: restore.preview.invalid.length })}</b>{restore.preview.invalid.map((c, i) => <div key={i} className="muted">{c.receipt_no || '—'}: {c.reason}</div>)}</div>}
      </div>}
      {confirmAdd && restore && <Dialog title={t.restAddTitle} wawa={<Wawa mood="confused" size={56} />}
        body={fill(t.restAddBody, { n: restore.preview.new, same: restore.preview.identical, diff: restore.preview.different.length })}
        actions={<><button className="btn btn-secondary" onClick={() => setConfirmAdd(false)}>{t.cancel}</button><button className="btn btn-primary" style={{ background: '#39323A', color: '#fff' }} onClick={doAdd}>{t.restAddConfirm}</button></>} />}
      {overwriteFor && <Dialog title={fill(t.restOverTitle, { id: overwriteFor.receipt_no })} wawa={<Wawa mood="confused" size={56} />}
        body={<><div>{fill(t.restOverBody, { f: overwriteFor.fields.join(', ') })}</div>
          <div className="field" style={{ marginTop: 12 }}><label>{fill(t.typeWr, { id: overwriteFor.receipt_no })}</label><input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></div></>}
        actions={<><button className="btn btn-secondary" onClick={() => { setOverwriteFor(null); setTyped(''); }}>{t.cancel}</button><button className="btn btn-primary" style={{ background: '#39323A', color: '#fff' }} disabled={!confirmMatches(overwriteFor.receipt_no, typed)} onClick={doOverwrite}>{t.restOverConfirm}</button></>} />}
    </>
  );
}

function Deleted({ app }) {
  const { t, lang, deleted } = app;
  const [purge, setPurge] = useState(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = [...deleted].sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)));
  const restore = async (r) => {
    setBusy(true);
    try { await restoreDeleted([r.id]); app.notify(fill(t.delRestored, { id: r.receipt_no })); await app.refresh(); }
    catch (e) { app.fail(e); }
    setBusy(false);
  };
  const doPurge = async () => {
    const r = purge; setBusy(true);
    try { await purgeDeleted(r.id, r.receipt_no, typed); app.notify(fill(t.delPurged, { id: r.receipt_no })); setPurge(null); setTyped(''); await app.refresh(); }
    catch (e) { app.fail(e); }
    setBusy(false);
  };
  return (
    <>
      <div className="muted" style={{ padding: '12px 20px', fontSize: 13, borderBottom: '2px solid var(--color-divider)' }}>{t.delNote}</div>
      {rows.length === 0 && <div className="pad muted">{t.delEmpty}</div>}
      {rows.map((r) => (
        <div key={r.id} style={{ padding: '12px 20px', borderBottom: '1px solid var(--color-divider)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <b>{r.receipt_no}</b><span className="muted">{r.folder}</span><span style={{ flex: 1 }}>{r.merchant || t.unknown}</span><b>{money(r.total)}</b>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>{r.receipt_date || '—'} · {fill(t.delOn, { d: fmtTime(r.deleted_at, lang) })}{r.delete_reason ? ' · ' + r.delete_reason : ''}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" style={{ fontSize: 13 }} disabled={busy} onClick={() => restore(r)}>{t.delRestoreBtn}</button>
            <button className="btn btn-ghost" style={{ fontSize: 13, color: 'var(--err)' }} disabled={busy} onClick={() => { setTyped(''); setPurge(r); }}>{t.delPurgeBtn}</button>
          </div>
        </div>
      ))}
      {purge && <Dialog title={fill(t.delPurgeTitle, { id: purge.receipt_no })} wawa={<Wawa mood="confused" size={56} />}
        body={<><div>{t.delPurgeBody}</div>
          <div className="field" style={{ marginTop: 12 }}><label>{fill(t.typeWr, { id: purge.receipt_no })}</label><input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></div></>}
        actions={<><button className="btn btn-secondary" onClick={() => { setPurge(null); setTyped(''); }}>{t.cancel}</button><button className="btn btn-primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={busy || !confirmMatches(purge.receipt_no, typed)} onClick={doPurge}>{t.delPurgeConfirm}</button></>} />}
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
      <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h6 style={{ margin: '4px 0 0' }}>{t.aiSetTitle}</h6>
        <div style={{ fontSize: 13 }}>{settings.ai_enabled === true ? t.aiStatusOn : t.aiStatusOff}</div>
        <div className="field"><label>{t.aiLimitLabel}</label>
          <input className="input" type="number" inputMode="numeric" min="1" max="100000" step="1" key={String(settings.ai_daily_limit)} defaultValue={settings.ai_daily_limit ?? ''}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isInteger(v) && v >= 1 && v <= 100000 && v !== settings.ai_daily_limit) save('ai_daily_limit', v);
              else e.target.value = settings.ai_daily_limit ?? '';   // never send an empty or invalid value (empty would switch AI off)
            }} />
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t.aiLimitSub}</p>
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
