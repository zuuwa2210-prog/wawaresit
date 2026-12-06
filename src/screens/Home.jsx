import React, { useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Seg, StatusTag } from '../components/ui';
import { COUNTED, money, fill, fmtDate, klMonth, addMonths, MON, FOLDERS , catLabel } from '../lib/format';

export default function Home({ app }) {
  const { t, lang, settings } = app;
  const R = app.records;   // local drafts + register rows (drafts are only counted for review)
  const [range, setRange] = useState('month');
  const [folder, setFolder] = useState('');
  const now = klMonth();
  const since = range === 'month' ? now : range === '3m' ? addMonths(now, -2) : '0000';
  const counted = R.filter((r) => COUNTED(r.status));
  const inRange = counted.filter((r) => r.receipt_date && r.receipt_date.slice(0, 7) >= since && (!folder || r.folder === folder));
  const sum = (a) => a.reduce((x, r) => x + Number(r.total || 0), 0);
  const reviewList = R.filter((r) => r.status === 'review');
  const failed = R.filter((r) => r.status === 'failed');
  const months = [-5, -4, -3, -2, -1, 0].map((i) => addMonths(now, i));
  const byMonth = Object.fromEntries(months.map((k) => [k, sum(counted.filter((r) => (!folder || r.folder === folder) && (r.receipt_date || '').startsWith(k)))]));
  const maxM = Math.max(1, ...Object.values(byMonth));
  const cats = {};
  inRange.forEach((r) => { const k = catLabel(r.category) || t.catPending; cats[k] = (cats[k] || 0) + Number(r.total || 0); });
  const catArr = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const recent = [...R].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5);
  const mood = failed.length ? 'stressed' : 'happy';
  const msg = !R.length ? t.hiEmpty : failed.length ? fill(t.hiStressed, { n: failed.length }) : (reviewList.length ? fill(t.hiHappy, { n: reviewList.length }) : t.hiAllClear);

  return (
    <>
      <div className="hd">
        <div style={{ flex: 1, minWidth: 0 }}><div className="kicker">{settings.business_name || 'Wawa Receipt Vault'}</div><h1 style={{ fontSize: 34 }}>Wawa</h1><div className="muted" style={{ fontSize: 13 }}>{t.tagline}</div></div>
        <Seg value={lang} onChange={app.setLang} options={[{ v: 'en', label: 'EN' }, { v: 'ms', label: 'BM' }]} />
      </div>
      <div className="speech"><Wawa mood={mood} size={72} pulse={app.celebrate} /><div style={{ flex: 1, minWidth: 0 }}><p>{msg}</p>
        {(reviewList.length + failed.length) > 0 && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '4px 0', color: 'var(--color-accent-700)' }} onClick={() => app.go('review')}>{t.openReview} →</button>}</div></div>
      <div className="pad" style={{ paddingBottom: 0 }}><button className="btn btn-primary btn-wide" onClick={() => app.go('upload')}><Icon.upload />{t.uploadPdf}</button>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}><button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => app.go('register')}>{t.registerTitle}</button><button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => app.go('more', 'backup')}>{t.exportExcel}</button></div></div>
      <div className="pad" style={{ paddingBottom: 0 }}><Seg value={folder} onChange={setFolder} options={[{ v: '', label: t.bothFolders }, ...FOLDERS.map((f) => ({ v: f, label: f }))]} /></div>
      <div className="lines">{[['month', t.thisMonth], ['3m', t.m3], ['all', t.all]].map(([k, l]) => <button key={k} aria-pressed={range === k} onClick={() => setRange(k)}>{l}</button>)}</div>
      <div className="grid2">
        <div className="cell"><div className="label">{t.recorded}</div><div className="big">{money(sum(inRange))}</div><div className="muted">{fill(t.receiptsN, { n: inRange.length })}</div></div>
        <div className="cell"><div className="label">{t.totalReceipts}</div><div className="big">{folder ? R.filter((r) => r.folder === folder).length : R.length}</div><div className="muted">{t.inRegister}</div></div>
      </div>
      <div className="grid2">
        {FOLDERS.map((f) => {
          const rr = counted.filter((r) => r.folder === f && r.receipt_date && r.receipt_date.slice(0, 7) >= since);
          return (
            <button key={f} className="cell" style={{ background: folder === f ? 'var(--blush)' : 'none' }} onClick={() => setFolder(folder === f ? '' : f)}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon.folder /><span style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.08em' }}>{f}</span></div>
              <div style={{ fontSize: 19, fontWeight: 800, marginTop: 6 }}>{money(sum(rr))}</div><div className="muted">{fill(t.receiptsN, { n: rr.length })}</div>
            </button>
          );
        })}
      </div>
      <div className="grid2">
        <button className="cell" style={{ background: 'var(--butter)' }} onClick={() => app.go('review')}><div style={{ fontSize: 28, fontWeight: 800 }}>{reviewList.length}</div><div style={{ fontSize: 13, fontWeight: 600 }}>{t.awaiting}</div><div className="muted">{fill(t.notInTotals, { v: money(sum(reviewList)) })}</div></button>
        <button className="cell" onClick={() => app.go('review')}><div style={{ fontSize: 28, fontWeight: 800, color: failed.length ? 'var(--err)' : 'inherit' }}>{failed.length}</div><div style={{ fontSize: 13, fontWeight: 600 }}>{t.failedJobs}</div><div className="muted">{t.filesKept}</div></button>
      </div>
      <div className="pad"><h6 className="t" style={{ marginBottom: 14 }}>{t.trend}</h6>
        <div className="bars">{months.map((k) => { const v = byMonth[k]; return (
          <div key={k}><div className="muted" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>{v ? (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v)) : ''}</div><div style={{ height: Math.max(2, Math.round(v / maxM * 96)), background: k === now ? 'var(--rose)' : 'var(--color-accent)' }} /></div>); })}</div>
        <div style={{ display: 'flex', gap: 10, paddingTop: 6 }}>{months.map((k) => <div key={k} style={{ flex: 1, fontSize: 11, fontWeight: k === now ? 800 : 400 }}>{MON[lang][Number(k.slice(5)) - 1]}</div>)}</div>
      </div>
      <div className="sec"><h6>{t.byCat}</h6>
        {catArr.map(([name, v]) => (
          <div key={name} style={{ padding: '8px 0', borderBottom: '1px solid var(--color-divider)' }}>
            <div style={{ display: 'flex', gap: 8, fontSize: 13 }}><span style={{ flex: 1 }}>{name}</span><span style={{ fontWeight: 600 }}>{money(v)}</span></div>
            <div className="meter"><div style={{ width: Math.round(v / catArr[0][1] * 100) + '%' }} /></div>
          </div>
        ))}
        {!catArr.length && <div className="muted" style={{ fontSize: 13, padding: '8px 0' }}>{t.nothingYet}</div>}
      </div>
      <div className="sec" style={{ display: 'flex', alignItems: 'baseline', marginTop: 12 }}><h6 style={{ flex: 1, margin: 0 }}>{t.recent}</h6><button className="btn btn-ghost" style={{ fontSize: 13 }} onClick={() => app.go('register')}>{t.openRegister}</button></div>
      {recent.map((r) => (
        <button key={r.id} className="row" style={{ borderTop: '1px solid var(--color-divider)', borderBottom: 0 }} onClick={() => app.open(r.id)}>
          <div style={{ flex: 1, minWidth: 0 }}><div className="ell" style={{ fontWeight: 600, fontSize: 14 }}>{r.merchant || t.unknown}</div><div className="muted">{fmtDate(r.receipt_date, lang)} · {r.folder} · {r.category || '—'}</div></div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}><div style={{ fontWeight: 600, fontSize: 14 }}>{money(r.total)}</div><StatusTag status={r.status} t={t} /></div>
        </button>
      ))}
      <p className="muted" style={{ padding: '16px 20px 8px', margin: 0, borderTop: '2px solid var(--color-divider)' }}>{t.dashNote}</p>
    </>
  );
}
