import React from 'react';
import Wawa from '../components/Wawa';
import { Header } from '../components/ui';
import * as api from '../lib/api';
import { money, fill, fmtDate } from '../lib/format';

export default function Review({ app }) {
  const { t, lang, receipts: R } = app;
  const list = R.filter((r) => r.status === 'review' || r.status === 'failed').sort((a, b) => b.created_at.localeCompare(a.created_at));
  const failed = list.filter((r) => r.status === 'failed').length;
  const mood = failed ? 'stressed' : list.length ? 'confused' : 'happy';
  const byId = Object.fromEntries(R.map((r) => [r.id, r]));
  const act = async (fn, okMsg, mood = 'happy') => { try { await fn(); app.notify(okMsg, mood); app.refresh(); } catch (e) { app.fail(e); } };
  const PB = { fontSize: 13 };

  return (
    <>
      <Header kicker={fill(t.toCheck, { n: list.length })} title={t.needsReview} />
      <div className={'speech' + (mood === 'confused' ? ' yellow' : '')} style={{ borderBottomWidth: 1 }}>
        <Wawa mood={mood} size={56} pulse={app.celebrate} /><p style={{ flex: 1 }}>{mood === 'stressed' ? t.rvStressed : mood === 'confused' ? t.rvConfused : t.rvClear}</p>
      </div>
      {list.map((r) => {
        const isF = r.status === 'failed';
        const reason = r.review_reason || (isF ? 'failed' : 'confirm');
        const dup = r.duplicate_of && byId[r.duplicate_of];
        return (
          <div key={r.id} style={{ padding: '14px 20px', borderBottom: '1px solid var(--color-divider)' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="tag" style={{ background: isF ? '#FDDDE4' : '#FFF0B3', color: isF ? '#8A2440' : '#39323A' }}>{t.kinds[reason] || reason}</span>
              <span className="chip">{r.folder}</span>
              <span className="muted">{fmtDate(r.receipt_date, lang)} · {r.file_name}</span>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginTop: 8 }}><span style={{ flex: 1, fontWeight: 600, fontSize: 15 }}>{r.merchant || t.unknown}</span><b>{money(r.total)}</b></div>
            <div style={{ fontSize: 13, marginTop: 4 }}>{fill(t.reasons[reason] || '', { dup: dup?.receipt_no || '', err: r.error_message || '' })}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" style={PB} onClick={() => app.open(r.id)}>{t.fixApprove}</button>
              {reason === 'possible_dup' && dup && <>
                <button className="btn btn-secondary" style={PB} onClick={() => app.open(dup.id)}>{t.openExisting}</button>
                <button className="btn btn-secondary" style={PB} onClick={() => act(() => api.markDuplicate(r, dup.receipt_no), t.toastDup, 'neutral')}>{t.markDup}</button>
                <button className="btn btn-secondary" style={PB} onClick={() => act(() => api.confirmSeparate(r), t.toastSep)}>{t.separate}</button>
              </>}
              {isF && <button className="btn btn-primary" style={PB} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const res = await api.retry(r, app.categories.map((c) => c.name)); if (!res.ok) throw new Error(res.error); }, fill(t.toastRetryOk, { id: r.receipt_no })); }}>{t.retry}</button>}
            </div>
          </div>
        );
      })}
    </>
  );
}
