import React, { useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Seg, StatusTag, FolderChip, Header, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { applyFilters, hasFilters, EMPTY_FILTERS } from '../lib/filters';
import { exportRegister, periodName } from '../lib/exporter';
import { COUNTED, money, fill, fmtDate, klMonth, MON, PAYS, FOLDERS, CATEGORIES, catLabel, isLegacyCat, CAT_CODE } from '../lib/format';

export default function Register({ app }) {
  const { t, lang, receipts: R, categories, filters: f, setFilters } = app;
  const [summary, setSummary] = useState(false);
  const [chk, setChk] = useState({});
  const toggle = (id) => setChk((x) => ({ ...x, [id]: !x[id] }));
  const [del, setDel] = useState(null); // array of records to delete
  const [deleting, setDeleting] = useState(false);
  const doDelete = async () => {
    setDeleting(true);
    let ok = 0, failMsg = null;
    for (const r of del) {
      try { await api.deleteReceipt(r); ok++; setChk((x) => { const n = { ...x }; delete n[r.id]; return n; }); }
      catch (e) { failMsg = e.message === 'NOT_DELETED' ? t.delBlocked : (e.message || String(e)); break; }
    }
    await app.refresh();
    setDeleting(false); setDel(null);
    if (failMsg) app.notify(fill(t.delFailed, { ok, n: del.length, e: failMsg }), 'stressed');
    else app.notify(ok === 1 ? fill(t.delOne, { id: del[0].receipt_no }) : fill(t.delMany, { n: ok }), 'neutral');
  };
  const delBtn = (r) => <button type="button" className="btn btn-ghost" aria-label={t.deleteBtn + ' ' + r.receipt_no} title={t.deleteBtn} onClick={(e) => { e.stopPropagation(); setDel([r]); }} style={{ color: 'var(--err)', fontSize: 12, padding: '6px 8px', minHeight: 44 }}>{t.deleteBtn}</button>;
  const rows = applyFilters(R, f);
  const counted = rows.filter((r) => COUNTED(r.status));
  const sum = (a) => a.reduce((x, r) => x + Number(r.total || 0), 0);
  const now = klMonth();
  const months = [...new Set(R.filter((r) => r.receipt_date).map((r) => r.receipt_date.slice(0, 7)))].sort().reverse();
  const merchants = [...new Set(R.map((r) => r.merchant).filter(Boolean))].sort();
  const projects = [...new Set(R.map((r) => r.project).filter(Boolean))].sort();
  const legacyN = R.filter((r) => isLegacyCat(r.category)).length;
  const catSum = {};
  counted.forEach((r) => { const k = catLabel(r.category) || t.catPending; catSum[k] = catSum[k] || { n: 0, v: 0 }; catSum[k].n++; catSum[k].v += Number(r.total || 0); });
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
  const selRows = rows.filter((r) => chk[r.id]);
  const allOn = rows.length > 0 && selRows.length === rows.length;
  const doExport = (list, tag) => {
    try { const name = exportRegister(list, 'xlsx', 'wawa-' + tag + '-' + periodName(list)); app.notify(fill(t.toastExport, { f: name })); }
    catch (e) { if (e.message === 'EMPTY') app.notify(t.exportEmpty, 'confused'); else app.fail(e); }
  };
  const CB = { width: 20, height: 20, accentColor: 'var(--rose)', flex: 'none', margin: 0 };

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
        {sel('cat', [...CATEGORIES.map((c) => [c.name, c.code + ' — ' + c.name]), ['__none', t.catPending], ...(legacyN ? [['__legacy', fill(t.legacyFilter, { n: legacyN })]] : [])], t.allCats)}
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
        <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => app.go('more', 'backup')}>{t.exportOptions}</button>
      </div>
      <div style={{ padding: '0 20px 10px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, flex: 1, minWidth: 150 }}><input type="checkbox" style={CB} checked={allOn} onChange={() => setChk(allOn ? {} : Object.fromEntries(rows.map((r) => [r.id, true])))} />{selRows.length ? fill(t.nSelected, { n: selRows.length }) + ' · ' + money(sum(selRows.filter((r) => COUNTED(r.status)))) : t.selectAll}</label>
        <button className="btn btn-secondary" style={{ fontSize: 12 }} disabled={!rows.length} onClick={() => doExport(rows, 'tapisan')}>{fill(t.exportFiltered, { n: rows.length })}</button>
        <button className="btn btn-primary" style={{ fontSize: 12 }} disabled={!selRows.length} onClick={() => doExport(selRows, 'dipilih')}>{fill(t.exportSelected, { n: selRows.length })}</button>
        <button className="btn btn-secondary" style={{ fontSize: 12, color: 'var(--err)' }} disabled={!selRows.length} onClick={() => setDel(selRows)}>{fill(t.deleteSelected, { n: selRows.length })}</button>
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
        <div key={r.id} style={{ display: 'flex', alignItems: 'stretch', background: chk[r.id] ? 'var(--blush)' : 'transparent' }}>
        <label style={{ display: 'flex', alignItems: 'flex-start', padding: '16px 0 0 20px', borderBottom: '1px solid var(--color-divider)', cursor: 'pointer' }}><input type="checkbox" aria-label={r.receipt_no} style={CB} checked={!!chk[r.id]} onChange={() => toggle(r.id)} /></label>
        <button className="row" style={{ display: 'block', flex: 1, minWidth: 0, paddingLeft: 12 }} onClick={() => app.open(r.id)}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}><span className="ell" style={{ flex: 1, fontWeight: 600, fontSize: 15 }}>{r.merchant || t.unknown}</span><span style={{ fontWeight: 800, fontSize: 15, textDecoration: strike(r) }}>{money(r.total)}</span></div>
          <div className="muted ell" style={{ marginTop: 2 }}>{(r.invoice_no || '—') + ' · ' + (r.description || '—')}</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, flexWrap: 'wrap', fontSize: 11 }}>
            <StatusTag status={r.status} reason={r.review_reason} t={t} /><FolderChip folder={r.folder} /><span>{fmtDate(r.receipt_date, lang)}</span><span className="muted">·</span><span>{r.category ? catLabel(r.category) : t.catPending}</span>{isLegacyCat(r.category) && <span className="tag" style={{ background: '#FFF0B3', color: '#39323A' }}>{t.legacyCat}</span>}<span className="muted">·</span><span>{r.payment_method || '—'}</span>{r.project && <><span className="muted">·</span><span>{r.project}</span></>}
          </div>
        </button>
        <div style={{ display: 'flex', alignItems: 'flex-start', padding: '8px 12px 0 0', borderBottom: '1px solid var(--color-divider)' }}>{delBtn(r)}</div>
        </div>
      ))}
      {f.view === 'grid' && rows.length > 0 && (
        <div className="table-wrap"><table className="table" style={{ minWidth: 1160, fontSize: 13 }}>
          <thead><tr><th style={{ width: 32 }}><input type="checkbox" style={CB} checked={allOn} onChange={() => setChk(allOn ? {} : Object.fromEntries(rows.map((r) => [r.id, true])))} /></th><th className="sticky">{t.date}</th><th>{t.folder}</th><th>{t.merchant}</th><th>{t.fInv}</th><th>{t.accCode}</th><th>{t.fCat}</th><th>{t.fDesc}</th><th>{t.fPay}</th><th>{t.fProject}</th><th style={{ textAlign: 'right' }}>{t.fTotal}</th><th>Status</th><th>{t.file}</th><th></th></tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id} style={{ cursor: 'pointer', background: chk[r.id] ? 'var(--blush)' : undefined }} onClick={() => app.open(r.id)}>
              <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={r.receipt_no} style={CB} checked={!!chk[r.id]} onChange={() => toggle(r.id)} /></td>
              <td className="sticky">{fmtDate(r.receipt_date, lang)}</td><td style={{ fontWeight: 800, fontSize: 11 }}>{r.folder}</td>
              <td style={{ fontWeight: 600, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.merchant || t.unknown}</td><td>{r.invoice_no || '—'}</td><td style={{ whiteSpace: 'nowrap' }}>{r.category_code || CAT_CODE[r.category] || '—'}</td><td>{r.category || t.catPending}{isLegacyCat(r.category) ? ' · ' + t.legacyCat : ''}</td>
              <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.description || '—'}</td><td>{r.payment_method || '—'}</td><td>{r.project || '—'}</td>
              <td style={{ textAlign: 'right', fontWeight: 600, textDecoration: strike(r) }}>{money(r.total)}</td><td><StatusTag status={r.status} reason={r.review_reason} t={t} /></td>
              <td className="muted" style={{ fontSize: 11, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.source_name ? r.source_name + ' · p.' + r.source_pages : r.file_name || '—'}</td>
              <td onClick={(e) => e.stopPropagation()}>{delBtn(r)}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {rows.length > f.page && <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--color-divider)' }}><button className="btn btn-secondary" onClick={() => setFilters({ page: f.page + 30 })}>{fill(t.showMore, { n: Math.min(30, rows.length - f.page) })}</button></div>}
      <div className="muted" style={{ padding: '14px 20px 8px' }}>{t.strikeNote}</div>
      {del && <Dialog title={del.length === 1 ? t.deleteTitle : fill(t.delManyTitle, { n: del.length })}
        body={<>{del.length === 1 ? fill(t.delOneBody, { id: del[0].receipt_no, m: del[0].merchant || t.unknown, a: money(del[0].total), d: fmtDate(del[0].receipt_date, lang) }) : fill(t.delManyBody, { n: del.length, a: money(sum(del)) })}
          {del.length > 1 && <div className="mono" style={{ marginTop: 8, maxHeight: 120, overflow: 'auto', fontSize: 12 }}>{del.map((r) => <div key={r.id}>{r.receipt_no} · {r.merchant || '—'} · {money(r.total)}</div>)}</div>}</>}
        actions={<><button className="btn btn-secondary" disabled={deleting} onClick={() => setDel(null)}>{t.cancel}</button><button className="btn btn-primary" disabled={deleting} style={{ background: 'var(--err)', color: '#fff' }} onClick={doDelete}>{deleting ? t.deleting : t.deleteBtn}</button></>} />}
    </>
  );
}
