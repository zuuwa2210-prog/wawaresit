import React, { useEffect, useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, StatusTag, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { money, fill, fmtDate, fmtTime, PAYS, FOLDERS, MONEY_FIELDS, isPending } from '../lib/format';
import { BUCKET } from '../lib/supabase';

const LABEL = { receipt_date: 'fDate', merchant: 'fMerchant', invoice_no: 'fInv', category: 'fCat', description: 'fDesc', subtotal: 'fSub', tax: 'fTax', discount: 'fDisc', total: 'fTotal', payment_method: 'fPay', project: 'fProject', notes: 'fNotes' };
const SHOW = (k, v, lang) => (v === null || v === undefined || v === '' ? '—' : MONEY_FIELDS.includes(k) ? money(v) : k === 'receipt_date' ? fmtDate(v, lang, true) : String(v));
const draftOf = (r) => Object.fromEntries(api.EDIT_FIELDS.map((k) => [k, r[k] ?? '']));
const HAND = [['receipt_date', 'handDate', 'date'], ['merchant', 'handMerchant', 'text'], ['description', 'handDesc', 'text'], ['total', 'handTotal', 'number'], ['invoice_no', 'handInv', 'text']];
const CONFLICT_FIELDS = ['receipt_date', 'total', 'invoice_no', 'merchant'];
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function differs(k, a, b) {
  if (a === null || a === undefined || a === '' || b === null || b === undefined || String(b).trim() === '') return false;
  if (k === 'total') return Math.abs(Number(a) - Number(b)) > 0.009;
  if (k === 'merchant') { const x = norm(a), y = norm(b); return !(x.includes(y) || y.includes(x)); }
  return norm(a) !== norm(b);
}

export default function Detail({ app, id }) {
  const { t, lang, receipts, categories, settings } = app;
  const rec = receipts.find((r) => r.id === id);
  const [url, setUrl] = useState(null);
  const [items, setItems] = useState([]);
  const [log, setLog] = useState([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [picked, setPicked] = useState({});
  const [choice, setChoice] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dialog, setDialog] = useState(null);
  const [hand, setHand] = useState({});
  const [showHand, setShowHand] = useState(false);
  const [showText, setShowText] = useState(false);
  const catNames = categories.map((c) => c.name);
  const [viewer, setViewer] = useState(false);

  const reviewing = rec?.status === 'review';
  useEffect(() => { if (rec) { setDraft(draftOf(rec)); setEditing(rec.status === 'review'); setChoice({}); setPicked({}); setHand(rec.handwritten_values || {}); setShowHand(!!rec.has_handwriting); } }, [rec?.id, rec?.updated_at]);
  useEffect(() => { if (rec) api.signedUrl(rec.file_path).then(setUrl); }, [rec?.file_path]);
  useEffect(() => { if (rec) { api.lineItems(rec.id).then(setItems).catch(() => {}); api.activityFor(rec.id).then(setLog).catch(() => {}); } }, [rec?.id, rec?.updated_at]);

  if (!rec) return <div className="pad"><button className="btn btn-ghost" onClick={app.back}><Icon.back />{t.back}</button><p>—</p></div>;

  const pv0 = rec.printed_values || {};
  const conflicts = showHand ? CONFLICT_FIELDS.filter((k) => differs(k, pv0[k], hand[k])).map((k) => ({ field: k, printed: pv0[k], handwritten: k === 'total' ? Number(hand[k]) : hand[k] })) : [];
  const uncertain = rec.status === 'review' ? (rec.extraction?.uncertain_fields || []) : [];
  const onHand = (k) => (e) => {
    const v = e.target.value;
    setHand((h) => ({ ...h, [k]: v }));
    const p = pv0[k];
    if ((p === null || p === undefined || p === '') && (String(draft[k] ?? '') === '' || picked[k] === 'handwritten')) {
      setDraft((d) => ({ ...d, [k]: v }));
      setPicked((x) => (v ? { ...x, [k]: 'handwritten' } : (({ [k]: _, ...rest }) => rest)(x)));
    }
  };
  const unresolved = conflicts.filter((c) => !choice[c.field] || (choice[c.field] === 'own' && String(draft[c.field] ?? '').trim() === ''));
  const isPdf = rec.file_mime === 'application/pdf';
  const reason = rec.review_reason || (rec.status === 'failed' ? 'failed' : null);
  const dup = rec.duplicate_of && receipts.find((r) => r.id === rec.duplicate_of);
  const other = rec.folder === 'ANIS' ? 'FIRDAUS' : 'ANIS';
  const prefs = { txn: settings.dup_txn !== false, inv: settings.dup_inv !== false };
  const set = (k) => (e) => { setDraft((d) => ({ ...d, [k]: e.target.value })); setErr(''); };

  const pick = (c, which) => {
    setChoice((x) => ({ ...x, [c.field]: which }));
    if (which === 'own') { setDraft((d) => ({ ...d, [c.field]: '' })); setPicked((p) => { const n = { ...p }; delete n[c.field]; return n; }); return; }
    setDraft((d) => ({ ...d, [c.field]: c[which] ?? '' }));
    setPicked((p) => ({ ...p, [c.field]: which }));
  };

  async function save(confirm) {
    if (confirm && unresolved.length) { setErr(t.chooseAll); return; }
    if (String(draft.total ?? '').trim() === '' || isNaN(parseFloat(draft.total))) { setErr(t.totalRequired); return; }
    setBusy(true); setErr('');
    try {
      const out = await api.saveReceipt(rec, draft, { confirm, prefs, sources: picked, handwritten: showHand ? hand : null });
      if (confirm) app.notify(out.status === 'verified' ? t.toastConfirmed : fill(t.toastFlagged, { r: t.kinds[out.review_reason] }), out.status === 'verified' ? 'happy' : 'confused');
      else app.notify(t.toastSaved);
      await app.refresh();
      if (!reviewing) setEditing(false);
    } catch (e) { app.fail(e); }
    setBusy(false);
  }
  const act = async (fn, msg, mood = 'happy', after) => { setDialog(null); try { await fn(); app.notify(msg, mood); await app.refresh(); after?.(); } catch (e) { app.fail(e); } };

  const fieldRow = (k) => {
    const v = rec[k];
    const src = rec.field_sources?.[k] || (v === null || v === undefined || v === '' ? 'missing' : 'inferred');
    const o = rec.original_values?.[k];
    const showWas = src === 'corrected' && o !== undefined && String(o ?? '') !== String(v ?? '');
    return (
      <div key={k} className="kv">
        <div className="muted" style={{ paddingTop: 1 }}>{t[LABEL[k]]}</div>
        <div><div style={{ fontWeight: k === 'total' ? 800 : 500, color: v == null || v === '' ? 'var(--color-neutral-500)' : 'inherit', overflowWrap: 'anywhere' }}>{SHOW(k, v, lang)}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>{(k !== 'notes' || v) && <span className={'src ' + src}>{t.src[src]}</span>}{showWas && <span className="muted" style={{ fontSize: 11 }}>{fill(t.wawaRead, { v: SHOW(k, o, lang) })}</span>}</div></div>
      </div>
    );
  };
  const input = (k, type = 'text') => (
    <div className="field" key={k}><label>{t[LABEL[k]]}{picked[k] ? ' · ' + t.src[picked[k]] : ''}{uncertain.includes(k) && !picked[k] ? <span className="tag" style={{ background: '#FFF0B3', color: '#39323A', marginLeft: 6 }}>{t.uncertainTag}</span> : null}</label>
      <input className="input" type={type} step={type === 'number' ? '0.01' : undefined} inputMode={type === 'number' ? 'decimal' : undefined} value={draft[k] ?? ''} onChange={set(k)}
        style={unresolved.some((c) => c.field === k) ? { borderColor: 'var(--rose)', borderWidth: 2 } : uncertain.includes(k) && !picked[k] ? { borderColor: '#E0C64A', borderWidth: 2, background: '#FFFBEA' } : undefined} /></div>
  );
  const pv = rec.printed_values || {}, hv = rec.handwritten_values || {};
  const readKeys = ['receipt_date', 'merchant', 'invoice_no', 'description', 'total', 'payment_method'];

  return (
    <>
      <div style={{ padding: 'calc(2px + env(safe-area-inset-top)) 12px 12px', borderBottom: '2px solid var(--color-divider)' }}>
        <button className="btn btn-ghost" onClick={app.back} style={{ color: 'var(--color-text)', fontSize: 14, gap: 4 }}><Icon.back />{t.back}</button>
        <div style={{ padding: '6px 8px 0' }}><StatusTag status={rec.status} t={t} />
          <h2 style={{ fontSize: 24, margin: '8px 0 2px' }}>{rec.merchant || t.unknown}</h2>
          <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-.02em', textDecoration: rec.status === 'failed' || rec.status === 'duplicate' ? 'line-through' : 'none' }}>{money(rec.total)}</div>
          <div className="muted">{fmtDate(rec.receipt_date, lang, true)} · {rec.receipt_no}</div></div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 20px', borderBottom: '1px solid var(--color-divider)', flexWrap: 'wrap' }}>
        <Icon.folder /><span className="muted">{t.folder}</span><b style={{ letterSpacing: '.06em', flex: 1 }}>{rec.folder}</b>
        <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => setDialog('move')}>{fill(t.moveTo, { f: other })}</button>
      </div>
      {reason && (rec.status === 'review' || rec.status === 'failed') && (
        <div style={{ padding: '12px 20px', background: 'var(--butter)', fontSize: 13, display: 'flex', gap: 12, alignItems: 'center', borderBottom: '1px solid var(--color-divider)' }}>
          <Wawa mood={rec.status === 'failed' ? 'stressed' : reason === 'confirm' ? 'happy' : 'confused'} size={40} />
          <div style={{ flex: 1 }}><b>{t.why}</b> {fill(t.reasons[reason] || '', { dup: dup?.receipt_no || '', err: rec.error_message || '' })}</div>
        </div>
      )}
      <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)' }}>
        <button onClick={() => setViewer(true)} style={{ display: 'block', width: '100%', padding: 0, border: '1px solid var(--color-divider)', background: '#fff', cursor: 'zoom-in', height: 220, overflow: 'hidden' }}>
          {url && !isPdf ? <img src={url} alt={rec.file_name} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }} />
            : <div style={{ height: '100%', display: 'flex', alignItems: 'flex-end', padding: 14, boxSizing: 'border-box', backgroundImage: 'repeating-linear-gradient(0deg,transparent 0 13px,var(--color-neutral-300) 13px 14px)' }}><span style={{ fontSize: 13, fontWeight: 600, background: '#fff', padding: '2px 4px' }}>{t.original} {isPdf ? 'PDF' : ''} · {rec.file_name}</span></div>}
        </button>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {isPdf ? <a className="btn btn-secondary" style={{ fontSize: 13 }} href={url || '#'} target="_blank" rel="noreferrer">{t.openPdf}</a>
            : <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => setViewer(true)}>{t.openFull}</button>}
          <span className="muted" style={{ fontSize: 11 }}>{t.neverAltered}</span>
        </div>
        <div className="label" style={{ marginTop: 12 }}>{t.storedAt}</div>
        <div className="mono" style={{ padding: 8, background: 'var(--color-surface)', marginTop: 4 }}>{BUCKET}/{rec.file_path}</div>
        {!rec.receipt_date && !isPending(rec.file_path) && <div style={{ fontSize: 11, color: '#8A2440', marginTop: 4 }}>{t.provisional}</div>}
      </div>

      {rec.printed_values && (
        <>
          <div style={{ padding: '14px 20px 0', display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}><h6 className="t" style={{ flex: 1 }}>{t.readTitle}</h6>
            {rec.extraction && <span className="muted">{fill(t.ocrMeta, { c: rec.extraction.ocr_confidence ?? '—', r: rec.extraction.rotation ?? 0 })}</span>}</div>
          <div className="cmp">
            <div><b>{t.fromPrinted}</b><dl>{readKeys.map((k) => <React.Fragment key={k}><dt>{t[LABEL[k]]}</dt><dd>{SHOW(k, pv[k], lang)}{uncertain.includes(k) && pv[k] != null ? ' ?' : ''}</dd></React.Fragment>)}</dl></div>
            <div><b>{t.fromHand}</b>{showHand && Object.values(hand).some((v) => String(v ?? '').trim()) ? <dl>{readKeys.map((k) => <React.Fragment key={k}><dt>{t[LABEL[k]]}</dt><dd>{SHOW(k, hand[k] === '' ? null : hand[k], lang)}</dd></React.Fragment>)}</dl> : <p className="muted" style={{ margin: '6px 0 0' }}>{t.noHand}</p>}</div>
          </div>
          {rec.extraction?.text != null && <div style={{ padding: '8px 20px', borderTop: '1px solid var(--color-divider)' }}>
            <button className="btn btn-ghost" style={{ fontSize: 12, padding: 0 }} onClick={() => setShowText(!showText)}>{showText ? t.hideOcrText : t.ocrText}</button>
            {showText && <pre className="mono" style={{ whiteSpace: 'pre-wrap', background: 'var(--color-surface)', padding: 8, margin: '6px 0 0', maxHeight: 220, overflow: 'auto' }}>{rec.extraction.text || '—'}</pre>}
          </div>}
        </>
      )}

      {editing ? (
        <>
          <div style={{ padding: '14px 20px', borderTop: '2px solid var(--color-divider)', background: showHand ? 'var(--butter)' : 'transparent' }}>
            {!showHand ? <button className="btn btn-secondary" onClick={() => setShowHand(true)}>✎ {t.handAdd}</button> : <>
              <h6 className="t">{t.handTitle}</h6>
              <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>{t.handNote}</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 10 }}>
                {HAND.map(([k, lab, type]) => <div key={k} className="field"><label>{t[lab]}</label><input className="input" type={type} step={type === 'number' ? '0.01' : undefined} inputMode={type === 'number' ? 'decimal' : undefined} value={hand[k] ?? ''} onChange={onHand(k)} style={{ background: '#fff' }} /></div>)}
              </div>
            </>}
          </div>
          {conflicts.length > 0 && <div style={{ paddingTop: 14, borderTop: '2px solid var(--color-divider)' }}>{conflicts.map((c) => (
            <div key={c.field} className="conflict">
              <b>{fill(t.conflictTitle, { f: t[LABEL[c.field]] })}</b>
              <div className="opts">
                <button className="btn btn-secondary" aria-pressed={choice[c.field] === 'printed'} onClick={() => pick(c, 'printed')}>{fill(t.usePrinted, { v: SHOW(c.field, c.printed, lang) })}</button>
                <button className="btn btn-secondary" aria-pressed={choice[c.field] === 'handwritten'} onClick={() => pick(c, 'handwritten')}>{fill(t.useHand, { v: SHOW(c.field, c.handwritten, lang) })}</button>
                <button className="btn btn-secondary" aria-pressed={choice[c.field] === 'own'} onClick={() => pick(c, 'own')}>{t.enterOwn}</button>
              </div>
            </div>))}</div>}
          <div className="muted" style={{ padding: '14px 20px 6px' }}>{t.editNote}</div>
          <div className="form">
            {input('merchant')}{input('receipt_date', 'date')}{input('invoice_no')}{input('description')}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>{input('subtotal', 'number')}{input('tax', 'number')}{input('discount', 'number')}{input('total', 'number')}</div>
            <div className="field"><label>{t.fCat}</label><select className="input" value={draft.category || ''} onChange={set('category')}><option value="">—</option>{categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}</select></div>
            <div className="field"><label>{t.fPay}</label><select className="input" value={draft.payment_method || ''} onChange={set('payment_method')}><option value="">—</option>{PAYS.map((p) => <option key={p} value={p}>{p}</option>)}</select></div>
            {input('project')}{input('notes')}
            {err && <div style={{ fontSize: 13, color: 'var(--err)' }}>{err}</div>}
          </div>
          <div style={{ display: 'flex', gap: 8, padding: '18px 20px 12px' }}>
            <button className="btn btn-primary" disabled={busy} style={{ flex: 1, padding: '12px 14px' }} onClick={() => save(reviewing)}>{busy ? t.saving : reviewing ? t.confirmSave : t.save}</button>
            {!reviewing && <button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => { setEditing(false); setDraft(draftOf(rec)); }}>{t.cancel}</button>}
          </div>
          {reviewing && <div style={{ padding: '0 20px 12px' }}><button className="btn btn-ghost" style={{ fontSize: 13, padding: 0 }} disabled={busy} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const r = await api.retry(rec, catNames, { rotation: ((rec.extraction?.rotation || 0) + 90) % 360 }); if (!r.ok) throw new Error(r.error); }, fill(t.toastRetryOk, { id: rec.receipt_no })); }}>↻ {t.rereadRot}</button></div>}
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, padding: '14px 20px', borderBottom: '1px solid var(--color-divider)', borderTop: '2px solid var(--color-divider)', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" style={{ fontSize: 13 }} onClick={() => setEditing(true)}>{t.edit}</button>
            {rec.status === 'failed' && <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const r = await api.retry(rec, catNames); if (!r.ok) throw new Error(r.error); }, fill(t.toastRetryOk, { id: rec.receipt_no })); }}>{t.retryProc}</button>}
          </div>
          {api.EDIT_FIELDS.map(fieldRow)}
          <div className="kv"><div className="muted">{t.fConf}</div><div>{t.conf[rec.confidence] || '—'}</div></div>
          <div className="kv"><div className="muted">{t.fCreated}</div><div>{fmtTime(rec.uploaded_at, lang)} · {rec.file_name}</div></div>
        </>
      )}
      {reason === 'possible_dup' && dup && (
        <div style={{ display: 'flex', gap: 8, padding: '12px 20px', flexWrap: 'wrap', borderBottom: '1px solid var(--color-divider)' }}>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => app.open(dup.id)}>{t.openExisting}</button>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => act(() => api.markDuplicate(rec, dup.receipt_no), t.toastDup, 'neutral')}>{t.markDup}</button>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => act(() => api.confirmSeparate(rec), t.toastSep)}>{t.separate}</button>
        </div>
      )}
      {items.length > 0 && <><div style={{ padding: '16px 20px 6px' }}><h6 className="t">{t.lineItems}</h6></div>
        {items.map((it) => <div key={it.id} style={{ display: 'flex', gap: 8, padding: '8px 20px', borderBottom: '1px solid var(--color-divider)', fontSize: 13 }}><span style={{ flex: 1 }}>{it.description || '—'}</span><span className="muted">{it.quantity ?? '—'} × {money(it.unit_price)}</span><b style={{ minWidth: 78, textAlign: 'right' }}>{money(it.line_total)}</b></div>)}</>}
      <div style={{ padding: '18px 20px 6px' }}><h6 className="t">{t.activity}</h6></div>
      {log.map((l) => <div key={l.id} style={{ display: 'grid', gridTemplateColumns: '92px minmax(0,1fr)', gap: 10, padding: '7px 20px', fontSize: 12, borderBottom: '1px solid var(--color-divider)' }}><span className="muted">{fmtTime(l.created_at, lang)}</span><span style={{ overflowWrap: 'anywhere' }}>{fill(t.log[l.action] || l.action, { v: l.action === 'flagged' ? (t.kinds[l.detail] || l.detail) : l.detail })}</span></div>)}
      <div style={{ padding: 20 }}><button className="btn btn-ghost btn-danger" style={{ fontSize: 13, padding: 0 }} onClick={() => setDialog('delete')}>{t.deleteLink}</button></div>

      {viewer && <div className="viewer"><div style={{ display: 'flex', alignItems: 'center', padding: '8px 16px', color: '#f3f2f2', gap: 10 }}><span className="ell" style={{ flex: 1, fontSize: 13 }}>{rec.file_name}</span><button className="btn" style={{ color: '#f3f2f2', border: '1px solid #7d7979' }} onClick={() => setViewer(false)}>{t.close}</button></div>
        <div style={{ flex: 1, minHeight: 0, padding: 16 }}>{isPdf ? <iframe title="PDF" src={url} /> : <img src={url} alt={rec.file_name} />}</div></div>}
      {dialog === 'delete' && <Dialog title={t.deleteTitle} body={fill(t.deleteBody, { id: rec.receipt_no, f: rec.file_name })}
        actions={<><button className="btn btn-secondary" onClick={() => setDialog(null)}>{t.cancel}</button><button className="btn btn-primary" style={{ background: 'var(--err)', color: '#fff' }} onClick={() => act(() => api.deleteReceipt(rec), t.toastDeleted, 'neutral', app.back)}>{t.deleteBtn}</button></>} />}
      {dialog === 'move' && <Dialog title={fill(t.moveTitle, { f: other })} body={fill(t.moveBody, { id: rec.receipt_no, a: rec.folder, b: other })}
        actions={<><button className="btn btn-secondary" onClick={() => setDialog(null)}>{t.cancel}</button><button className="btn btn-primary" onClick={() => act(() => api.moveFolder(rec, other), fill(t.toastMoved, { f: other }))}>{t.moveBtn}</button></>} />}
    </>
  );
}
