import React, { useState } from 'react';
import Wawa from '../components/Wawa';
import { Header, StatusTag, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { money, fill, fmtDate, CAT_NAMES, catLabel, isLegacyCat } from '../lib/format';

export default function Review({ app }) {
  const { t, lang, settings } = app;
  const R = app.records;   // local drafts + register rows
  const list = R.filter((r) => r.status === 'review' || r.status === 'failed').sort((a, b) => (a.source_hash === b.source_hash ? String(a.source_pages).localeCompare(String(b.source_pages), undefined, { numeric: true }) || a.source_segment - b.source_segment : b.created_at.localeCompare(a.created_at)));
  const [sel, setSel] = useState({});
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const failed = list.filter((r) => r.status === 'failed').length;
  const mood = failed ? 'stressed' : list.length ? 'confused' : 'happy';
  const byId = Object.fromEntries(R.map((r) => [r.id, r]));
  const picked = list.filter((r) => sel[r.id]);
  const allOn = list.length > 0 && picked.length === list.length;
  const prefs = { txn: settings.dup_txn !== false, inv: settings.dup_inv !== false };
  const act = async (fn, okMsg, mood = 'happy') => { try { await fn(); app.notify(okMsg, mood); app.refresh(); } catch (e) { app.fail(e); } };
  const bulk = async (kind) => {
    setBusy(true); setAsk(false);
    try {
      if (kind === 'confirm') {
        const r = await api.confirmMany(picked, prefs);   // only the drafts the user selected
        app.notify(fill(t.bulkConfirmed, { ok: r.ok, held: r.held }), r.held ? 'confused' : 'happy');
        if (r.errors?.length) app.fail(new Error(r.errors[0]));
      }
      else { const n = await api.discardMany(picked); app.notify(fill(t.bulkDiscarded, { n }), 'neutral'); }
      setSel({}); await app.refresh();
    } catch (e) { app.fail(e); }
    setBusy(false);
  };
  const PB = { fontSize: 13 };
  const missing = (r) => ['receipt_date', 'merchant', 'total', 'category'].filter((k) => (k === 'category' ? !CAT_NAMES.includes(r.category) : r[k] === null || r[k] === undefined || r[k] === ''));
  const LBL = { receipt_date: t.fDate, merchant: t.fMerchant, total: t.fTotal, category: t.fCat };

  return (
    <>
      <Header kicker={fill(t.toCheck, { n: list.length })} title={t.needsReview} />
      <div className={'speech' + (mood === 'confused' ? ' yellow' : '')} style={{ borderBottomWidth: 1 }}>
        <Wawa mood={mood} size={56} pulse={app.celebrate} /><p style={{ flex: 1 }}>{mood === 'stressed' ? t.rvStressed : mood === 'confused' ? t.rvConfused : t.rvClear}</p>
      </div>
      {list.length > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 20px', borderBottom: '2px solid var(--color-divider)', flexWrap: 'wrap', position: 'sticky', top: 0, background: 'var(--color-bg)', zIndex: 2 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, flex: 1, minWidth: 140 }}>
            <input type="checkbox" checked={allOn} onChange={() => setSel(allOn ? {} : Object.fromEntries(list.map((r) => [r.id, true])))} style={{ width: 20, height: 20, accentColor: 'var(--rose)' }} />
            {picked.length ? fill(t.nSelected, { n: picked.length }) : t.selectAll}
          </label>
          <button className="btn btn-primary" style={PB} disabled={!picked.length || busy} onClick={() => bulk('confirm')}>{t.confirmSel}</button>
          <button className="btn btn-secondary" style={PB} disabled={!picked.length || busy} onClick={() => setAsk(true)}>{t.discardSel}</button>
        </div>
      )}
      {list.length > 0 && <div className="muted" style={{ padding: '8px 20px', fontSize: 12, borderBottom: '1px solid var(--color-divider)' }}>{t.bulkNote}</div>}
      {list.map((r) => {
        const isF = r.status === 'failed';
        const reason = r.review_reason || (isF ? 'failed' : 'confirm');
        const dup = r.duplicate_of && byId[r.duplicate_of];
        const miss = missing(r);
        const unc = (r.extraction?.uncertain_fields || []).filter((k) => !miss.includes(k));
        return (
          <div key={r.id} style={{ padding: '14px 20px', borderBottom: '1px solid var(--color-divider)', display: 'flex', gap: 12, background: sel[r.id] ? 'var(--blush)' : 'transparent' }}>
            <input type="checkbox" aria-label={r.receipt_no} checked={!!sel[r.id]} onChange={() => setSel((s) => ({ ...s, [r.id]: !s[r.id] }))} style={{ width: 20, height: 20, marginTop: 2, flex: 'none', accentColor: 'var(--rose)' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <StatusTag status={r.status} reason={reason} t={t} />
                {reason !== 'confirm' && reason !== 'possible_dup' && <span className="tag" style={{ background: '#FFF0B3', color: '#39323A' }}>{t.kinds[reason] || reason}</span>}
                <span className="chip">{r.folder}</span>
                <span className="muted ell">{r.source_name ? fill(t.fromPage, { f: r.source_name, p: r.source_pages }) : r.file_name}</span>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginTop: 8 }}><span className="ell" style={{ flex: 1, fontWeight: 600, fontSize: 15 }}>{r.merchant || t.unknown}</span><b>{money(r.total)}</b></div>
              <div className="muted" style={{ marginTop: 2 }}>{fmtDate(r.receipt_date, lang)} · {r.invoice_no || '—'} · {r.category ? catLabel(r.category) : t.catPending}{isLegacyCat(r.category) ? ' · ' + t.legacyCat : ''}</div>
              {(miss.length > 0 || unc.length > 0) && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6, fontSize: 11 }}>
                {miss.map((k) => <span key={k} className="tag" style={{ background: '#FDDDE4', color: '#8A2440' }}>{fill(t.missingTag, { f: LBL[k] })}</span>)}
                {unc.map((k) => <span key={k} className="tag" style={{ background: '#FFFBEA', color: '#7A5B00', border: '1px solid #E0C64A' }}>{(t[{ receipt_date: 'fDate', merchant: 'fMerchant', invoice_no: 'fInv', total: 'fTotal', subtotal: 'fSub', tax: 'fTax', discount: 'fDisc', category: 'fCat' }[k]] || k) + ' ?'}</span>)}
              </div>}
              <div style={{ fontSize: 13, marginTop: 6 }}>{fill(t.reasons[reason] || '', { dup: dup?.receipt_no || '', err: r.error_message || '' })}</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button className="btn btn-secondary" style={PB} onClick={() => app.open(r.id)}>{t.fixApprove}</button>
                {reason === 'possible_dup' && dup && <>
                  <button className="btn btn-secondary" style={PB} onClick={() => app.open(dup.id)}>{t.openExisting}</button>
                  <button className="btn btn-secondary" style={PB} onClick={() => act(() => api.deleteReceipt(r), t.toastIgnored, 'neutral')}>{t.ignoreNew}</button>
                  <button className="btn btn-secondary" style={PB} onClick={() => act(() => api.confirmSeparate(r), t.toastSep)}>{t.separate}</button>
                </>}
                {isF && (r.local ? r.hasFile : r.file_path) && <button className="btn btn-primary" style={PB} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const res = await api.retry(r, CAT_NAMES); if (!res.ok) throw new Error(res.error); }, fill(t.toastRetryOk, { id: r.receipt_no || t.draftNo })); }}>{t.retry}</button>}
              </div>
            </div>
          </div>
        );
      })}
      {ask && <Dialog title={fill(t.discardTitle, { n: picked.length })} body={t.discardBody}
        actions={<><button className="btn btn-secondary" onClick={() => setAsk(false)}>{t.cancel}</button><button className="btn btn-primary" style={{ background: 'var(--err)', color: '#fff' }} onClick={() => bulk('discard')}>{t.discardSel}</button></>} />}
    </>
  );
}
