import React, { useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Seg, StatusTag, FolderChip, Header } from '../components/ui';
import { applyFilters, hasFilters, EMPTY_FILTERS } from '../lib/filters';
import { COUNTED, money, fill, fmtDate, klMonth, MON, PAYS, FOLDERS } from '../lib/format';

export default function Register({ app }) {
  const { t, lang, receipts: R, categories, filters: f, setFilters } = app;
  const [summary, setSummary] = useState(false);
  const rows = applyFilters(R, f);
  const counted = rows.filter((r) => COUNTED(r.status));
  const sum = (a) => a.reduce((x, r) => x + Number(r.total || 0), 0);
  const now = klMonth();
  const months = [...new Set(R.filter((r) => r.receipt_date).map((r) => r.receipt_date.slice(0, 7)))].sort().reverse();
  const merchants = [...new Set(R.map((r) => r.merchant).filter(Boolean))].sort();
  const projects = [...new Set(R.map((r) => r.project).filter(Boolean))].sort();
  const usedCats = categories.filter((c) => R.some((r) => r.category === c.name));
  const catSum = {};
  counted.forEach((r) => { const k = r.category || 'Uncategorized'; catSum[k] = catSum[k] || { n: 0, v: 0 }; catSum[k].n++; catSum[k].v += Number(r.total || 0); });
  const sel = (key, opts, all) => (
    <select className="input" value={f[key]} onChange={(e) => setFilters({ [key]: e.target.value, page: 30 })}>
      <option value="">{all}</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  const sortBtn = (key, label) => {
    const on = f.sortKey === key;
    return <button key={key} onClick={() => setFilters({ sortKey: key, sortDir: on ? -f.sortDir : (key === 'merchant' ? 1 : -1) })}
      style={{ border: '1px solid var(--color-divider)', background: on ? 'var(--color-accent)' : 'transparent', color: 'var(--color-text)', padding: '5px 9px', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>{label}{on ? (f.sortDir < 0 ? ' ↓' : ' ↑') : ''}</button>;
  };
  const strike = (r) => (r.status === 'failed' || r.status === 'duplicate' ? 'line-through' : 'none');
  const shown = rows.slice(0, f.page);

  return (
    <>
      <Header kicker={t.master} title={t.registerTitle} left={<Wawa mood="neutral" size={40} />}
        right={<Seg value={f.view} onChange={(v) => setFilters({ view: v })} options={[{ v: 'cards', label: t.cards }, { v: 'grid', label: t.grid }]} />} />
      <div style={{ padding: '12px 20px 0' }}><Seg value={f.folder} onChange={(v) => setFilters({ folder: v, page: 30 })} options={[{ v: '', label: t.bothFolders }, ...FOLDERS.map((x) => ({ v: x, label: x }))]} /></div>
      <div style={{ padding: '8px 20px 0', position: 'relative' }}>
        <span style={{ position: 'absolute', left: 31, top: 21, opacity: 0.6 }}><Icon.search /></span>
        <input className="input" style={{ paddingLeft: 34 }} placeholder={t.search} value={f.q} onChange={(e) => setFilters({ q: e.target.value, page: 30 })} />
      </div>
      <div style={{ padding: '8px 20px 0', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
        {sel('month', months.map((k) => [k, MON[lang][Number(k.slice(5)) - 1] + ' ' + k.slice(0, 4)]), t.allMonths)}
        {sel('cat', usedCats.map((c) => [c.name, c.name]), t.allCats)}
        {sel('status', ['review', 'verified', 'completed', 'failed', 'duplicate', 'processing'].map((s) => [s, t.st[s]]), t.allStatus)}
        {sel('pay', PAYS.map((p) => [p, p]), t.allPay)}
        {sel('merchant', merchants.map((m) => [m, m]), t.allMerch)}
        {sel('project', [...projects.map((p) => [p, p]), ['__none', t.noProject]], t.allProj)}
        <label className="field" style={{ margin: 0 }}><span className="muted">{t.dateFrom}</span><input className="input" type="date" value={f.from} onChange={(e) => setFilters({ from: e.target.value })} /></label>
        <label className="field" style={{ margin: 0 }}><span className="muted">{t.dateTo}</span><input className="input" type="date" value={f.to} onChange={(e) => setFilters({ to: e.target.value })} /></label>
      </div>
      <div style={{ padding: '10px 20px', display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
        <span className="muted">{t.sort}</span>{sortBtn('date', t.date)}{sortBtn('merchant', t.merchant)}{sortBtn('amount', t.amount)}
        <span style={{ flex: 1 }} />
        {hasFilters(f) && <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => setFilters({ ...EMPTY_FILTERS, view: f.view })}>{t.clear}</button>}
        <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => app.go('more', 'backup')}>{t.exportThis}</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '.8fr 1.1fr 1.1fr', borderTop: '2px solid var(--color-divider)', borderBottom: '2px solid var(--color-divider)' }}>
        <div style={{ padding: '10px 0 10px 20px' }}><div className="label" style={{ fontSize: 10 }}>{t.records}</div><div style={{ fontWeight: 800, fontSize: 17 }}>{rows.length}</div></div>
        <div style={{ padding: '10px 12px', borderLeft: '1px solid var(--color-divider)' }}><div className="label" style={{ fontSize: 10 }}>{t.selTotal}</div><div style={{ fontWeight: 800, fontSize: 17 }}>{money(sum(counted))}</div></div>
        <div style={{ padding: '10px 12px', borderLeft: '1px solid var(--color-divider)' }}><div className="label" style={{ fontSize: 10 }}>{t.monthTotal}</div><div style={{ fontWeight: 800, fontSize: 17 }}>{money(sum(counted.filter((r) => (r.receipt_date || '').startsWith(now))))}</div></div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid var(--color-divider)' }}>
        {FOLDERS.map((x) => <div key={x} style={{ padding: '8px 12px 8px 20px', fontSize: 12, borderRight: '1px solid var(--color-divider)', display: 'flex', gap: 6 }}><b style={{ letterSpacing: '.06em' }}>{x}</b><span className="muted" style={{ flex: 1 }}>{rows.filter((r) => r.folder === x).length}</span><b>{money(sum(counted.filter((r) => r.folder === x)))}</b></div>)}
      </div>
      <button className="row" onClick={() => setSummary(!summary)} style={{ fontSize: 13 }}><span style={{ flex: 1, fontWeight: 600 }}>{t.catSummary}</span><span style={{ color: 'var(--color-accent-700)' }}>{summary ? t.hide : t.show}</span></button>
      {summary && <div style={{ padding: '4px 20px 10px', background: 'var(--color-surface)', borderBottom: '2px solid var(--color-divider)' }}>
        {Object.entries(catSum).sort((a, b) => b[1].v - a[1].v).map(([k, o]) => <div key={k} style={{ display: 'flex', gap: 8, fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--color-divider)' }}><span style={{ flex: 1 }}>{k}</span><span className="muted">{o.n}</span><b style={{ minWidth: 90, textAlign: 'right' }}>{money(o.v)}</b></div>)}
      </div>}
      {!rows.length && (
        <div style={{ padding: '32px 20px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          <Wawa mood={R.length ? 'confused' : 'happy'} size={72} />
          <h4 style={{ margin: '6px 0 0' }}>{R.length ? t.noMatchTitle : t.emptyTitle}</h4>
          <p className="muted" style={{ fontSize: 14 }}>{R.length ? t.noMatchBody : t.emptyBody}</p>
          {!R.length && <button className="btn btn-primary" onClick={() => app.go('upload')}>{t.uploadReceipt}</button>}
        </div>
      )}
      {f.view === 'cards' && shown.map((r) => (
        <button key={r.id} className="row" style={{ display: 'block' }} onClick={() => app.open(r.id)}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}><span className="ell" style={{ flex: 1, fontWeight: 600, fontSize: 15 }}>{r.merchant || t.unknown}</span><span style={{ fontWeight: 800, fontSize: 15, textDecoration: strike(r) }}>{money(r.total)}</span></div>
          <div className="muted ell" style={{ marginTop: 2 }}>{(r.invoice_no || '—') + ' · ' + (r.description || '—')}</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, flexWrap: 'wrap', fontSize: 11 }}>
            <StatusTag status={r.status} t={t} /><FolderChip folder={r.folder} /><span>{fmtDate(r.receipt_date, lang)}</span><span className="muted">·</span><span>{r.category || '—'}</span><span className="muted">·</span><span>{r.payment_method || '—'}</span>{r.project && <><span className="muted">·</span><span>{r.project}</span></>}
          </div>
        </button>
      ))}
      {f.view === 'grid' && rows.length > 0 && (
        <div className="table-wrap"><table className="table" style={{ minWidth: 1160, fontSize: 13 }}>
          <thead><tr><th className="sticky">{t.date}</th><th>{t.folder}</th><th>{t.merchant}</th><th>{t.fInv}</th><th>{t.fCat}</th><th>{t.fDesc}</th><th>{t.fPay}</th><th>{t.fProject}</th><th style={{ textAlign: 'right' }}>{t.fTotal}</th><th>Status</th><th>{t.file}</th></tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => app.open(r.id)}>
              <td className="sticky">{fmtDate(r.receipt_date, lang)}</td><td style={{ fontWeight: 800, fontSize: 11 }}>{r.folder}</td>
              <td style={{ fontWeight: 600, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.merchant || t.unknown}</td><td>{r.invoice_no || '—'}</td><td>{r.category || '—'}</td>
              <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.description || '—'}</td><td>{r.payment_method || '—'}</td><td>{r.project || '—'}</td>
              <td style={{ textAlign: 'right', fontWeight: 600, textDecoration: strike(r) }}>{money(r.total)}</td><td><StatusTag status={r.status} t={t} /></td>
              <td style={{ color: 'var(--color-accent-700)', fontWeight: 600 }}>{t.view} {r.file_path.split('.').pop().toUpperCase()}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {rows.length > f.page && <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--color-divider)' }}><button className="btn btn-secondary" onClick={() => setFilters({ page: f.page + 30 })}>{fill(t.showMore, { n: Math.min(30, rows.length - f.page) })}</button></div>}
      <div className="muted" style={{ padding: '14px 20px 8px' }}>{t.strikeNote}</div>
    </>
  );
}
