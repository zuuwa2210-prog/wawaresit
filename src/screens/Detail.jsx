import React, { useEffect, useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, StatusTag, Dialog } from '../components/ui';
import * as api from '../lib/api';
import { suggestFromOcr } from '../lib/ai';
import { getFile } from '../lib/drafts';
import { AI_FIELDS, errorKey, applyField, applyEmpty, draftValue } from '../lib/aiSuggest';
import { money, fill, fmtDate, fmtTime, PAYS, MONEY_FIELDS, CATEGORIES, CAT_NAMES, catLabel, isLegacyCat, COUNTED } from '../lib/format';

const LABEL = { receipt_date: 'fDate', merchant: 'fMerchant', invoice_no: 'fInv', category: 'fCat', description: 'fDesc', subtotal: 'fSub', tax: 'fTax', discount: 'fDisc', total: 'fTotal', payment_method: 'fPay', project: 'fProject', notes: 'fNotes' };
const SHOW = (k, v, lang) => (v === null || v === undefined || v === '' ? '—' : MONEY_FIELDS.includes(k) ? money(v) : k === 'receipt_date' ? fmtDate(v, lang, true) : k === 'category' ? catLabel(v) : String(v));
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
  const { t, lang, categories, settings } = app;
  const receipts = app.records;   // local drafts + register rows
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
  const [showText, setShowText] = useState(true);
  const catNames = CAT_NAMES;
  const [viewer, setViewer] = useState(false);
  const [ai, setAi] = useState(null);   // { status: 'loading'|'ready'|'error', suggestion, uncertain, code }
  const [creditPopup, setCreditPopup] = useState(false);

  const reviewing = rec?.status === 'review';
  useEffect(() => { if (rec) { setDraft(draftOf(rec)); setEditing(rec.status === 'review'); setChoice({}); setPicked({}); setHand(rec.handwritten_values || {}); setShowHand(!!rec.has_handwriting); } }, [rec?.id, rec?.updated_at]);
  // Preview: a draft's file comes from this device; a register row's file (legacy) comes from Storage.
  useEffect(() => {
    if (!rec) return;
    if (rec.local) {
      if (!rec.hasFile) { setUrl(null); return; }
      let alive = true, obj = null;
      getFile(rec.fileKey).then((b) => { if (b && alive) { obj = URL.createObjectURL(b); setUrl(obj); } }).catch(() => {});
      return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
    }
    api.signedUrl(rec.file_path).then(setUrl);
  }, [rec?.id, rec?.file_path, rec?.hasFile]);
  useEffect(() => { setAi(null); }, [rec?.id]);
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
  const hasFile = rec.local ? !!rec.hasFile : !!rec.file_path;
  const dup = rec.duplicate_of && receipts.find((r) => r.id === rec.duplicate_of);
  const other = rec.folder === 'ANIS' ? 'FIRDAUS' : 'ANIS';
  const prefs = { txn: settings.dup_txn !== false, inv: settings.dup_inv !== false };
  const set = (k) => (e) => { setDraft((d) => ({ ...d, [k]: e.target.value })); setErr(''); };
  // AI suggestion: runs only when the user taps the button. It fills the form, but does NOT save.
  async function askAi() {
    setAi({ status: 'loading' });
    const r = await suggestFromOcr(rec.extraction?.text || '');
    if (r.code === 'CREDITS_EXHAUSTED') setCreditPopup(true);
    setAi(r.ok ? { status: 'ready', suggestion: r.suggestion, uncertain: r.uncertain } : { status: 'error', code: errorKey(r.code) });
  }
  const useAiField = (k) => { const n = applyField(draft, picked, ai.suggestion, k); setDraft(n.draft); setPicked(n.picked); setErr(''); };
  const useAiEmpty = () => { const n = applyEmpty(draft, picked, ai.suggestion); setDraft(n.draft); setPicked(n.picked); setErr(''); };

  const pick = (c, which) => {
    setChoice((x) => ({ ...x, [c.field]: which }));
    if (which === 'own') { setDraft((d) => ({ ...d, [c.field]: '' })); setPicked((p) => { const n = { ...p }; delete n[c.field]; return n; }); return; }
    setDraft((d) => ({ ...d, [c.field]: c[which] ?? '' }));
    setPicked((p) => ({ ...p, [c.field]: which }));
  };

  // Map save errors to a clear message (device storage full, duplicate segment, missing fields).
  const errText = (e) => {
    const m = e?.message || '';
    if (m === 'DUPLICATE_SOURCE') return new Error(t.dupSourceMsg);
    if (m === 'DRAFT_STORAGE_FULL') return new Error(t.draftFull);
    if (m === 'DRAFTS_NOT_READY') return new Error(t.draftsNotReady);
    if (t.kinds[m]) return new Error(fill(t.saveMissing, { k: t.kinds[m] }));
    return e;
  };
  async function save(confirm) {
    if (confirm && unresolved.length) { setErr(t.chooseAll); return; }
    if (String(draft.total ?? '').trim() === '' || isNaN(parseFloat(draft.total))) { setErr(t.totalRequired); return; }
    setBusy(true); setErr('');
    try {
      const out = await api.saveReceipt(rec, draft, { confirm, prefs, sources: picked, handwritten: showHand ? hand : null });
      await app.refresh();
      if (out.saved) {
        // Draft confirmed and sent to the register. Open the saved record.
        if (out.textError) app.notify(fill(t.textSaveWarn, { e: out.textError }), 'confused');
        else app.notify(t.toastConfirmed);
        setBusy(false);
        app.open(out.id);
        return;
      }
      if (out.needsDecision) app.notify(fill(t.toastFlagged, { r: t.kinds.possible_dup }), 'confused');
      else if (confirm) app.notify(out.held ? fill(t.toastFlagged, { r: t.kinds[out.reason] || out.reason }) : fill(t.toastFlagged, { r: t.kinds[out.review_reason] }), 'confused');
      else app.notify(t.toastSaved);
      if (!reviewing) setEditing(false);
    } catch (e) { app.fail(errText(e)); }
    setBusy(false);
  }
  // "Keep as separate": confirm without the duplicate check, then open the saved record.
  async function separate() {
    setDialog(null);
    try {
      const out = await api.confirmSeparate(rec);
      await app.refresh();
      app.notify(t.toastSep);
      if (out?.saved) app.open(out.id);
    } catch (e) { app.fail(errText(e)); }
  }
  const act = async (fn, msg, mood = 'happy', after) => { setDialog(null); try { await fn(); app.notify(msg, mood); await app.refresh(); after?.(); } catch (e) { app.fail(e.message === 'NOT_DELETED' ? new Error(t.delBlocked) : errText(e)); } };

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
        <div style={{ padding: '6px 8px 0' }}><StatusTag status={rec.status} reason={rec.review_reason} t={t} />
          <h2 style={{ fontSize: 24, margin: '8px 0 2px' }}>{rec.merchant || t.unknown}</h2>
          <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-.02em', textDecoration: rec.status === 'failed' || rec.status === 'duplicate' ? 'line-through' : 'none' }}>{money(rec.total)}</div>
          <div className="muted">{fmtDate(rec.receipt_date, lang, true)} · {rec.receipt_no || t.draftNo}</div></div>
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
      {rec.local && <div style={{ padding: '10px 20px', background: 'var(--butter)', fontSize: 13, borderBottom: '1px solid var(--color-divider)' }}>{t.draftNote}</div>}
      {hasFile ? (
        <div className="pad" style={{ borderBottom: '2px solid var(--color-divider)' }}>
          <button onClick={() => setViewer(true)} style={{ display: 'block', width: '100%', padding: 0, border: '1px solid var(--color-divider)', background: '#fff', cursor: 'zoom-in', height: 220, overflow: 'hidden' }}>
            {url && !isPdf ? <img src={url} alt={rec.file_name} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }} />
              : <div style={{ height: '100%', display: 'flex', alignItems: 'flex-end', padding: 14, boxSizing: 'border-box', backgroundImage: 'repeating-linear-gradient(0deg,transparent 0 13px,var(--color-neutral-300) 13px 14px)' }}><span style={{ fontSize: 13, fontWeight: 600, background: '#fff', padding: '2px 4px' }}>{t.original} {isPdf ? 'PDF' : ''} · {rec.file_name}</span></div>}
          </button>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {isPdf ? <a className="btn btn-secondary" style={{ fontSize: 13 }} href={url || '#'} target="_blank" rel="noreferrer">{t.openPdf}</a>
              : <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => setViewer(true)}>{t.openFull}</button>}
            {!rec.local && <span className="muted" style={{ fontSize: 11 }}>{t.legacyFile}</span>}
          </div>
        </div>
      ) : (
        <div style={{ padding: '12px 20px', borderBottom: '2px solid var(--color-divider)', fontSize: 13 }}>
          <div className="label">{t.sourceTitle}</div>
          <div style={{ marginTop: 4, fontWeight: 600, overflowWrap: 'anywhere' }}>{rec.source_name ? fill(t.fromPageSeg, { f: rec.source_name, p: rec.source_pages, s: rec.source_segment }) : '—'}</div>
          {rec.extraction?.split && <div style={{ marginTop: 4, color: '#7A5B00' }}>{t['split_' + rec.extraction.split]}</div>}
          <div className="muted" style={{ marginTop: 4 }}>{rec.local ? t.draftNoFile : t.notStored}</div>
        </div>
      )}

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
          <div style={{ padding: '6px 20px 14px', borderBottom: '1px solid var(--color-divider)' }}>
            <button className="btn btn-secondary" style={{ fontSize: 13 }} disabled={!rec.extraction?.text || ai?.status === 'loading' || busy} onClick={askAi}>✨ {ai?.status === 'loading' ? t.aiLoading : t.aiAsk}</button>
            {!rec.extraction?.text && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{t.aiNoOcr}</div>}
            {ai?.status === 'error' && <div role="alert" style={{ fontSize: 13, color: 'var(--err)', marginTop: 8 }}>{t['aiErr_' + ai.code] || t.aiErr_OTHER}</div>}
            {creditPopup && <Dialog title={t.creditTitle} body={t.creditBody} wawa={<Wawa mood="stressed" size={56} />} actions={<button className="btn btn-primary" onClick={() => setCreditPopup(false)}>OK</button>} />}
            {ai?.status === 'ready' && <div style={{ marginTop: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{t.aiTitle}</div>
              <div className="muted" style={{ fontSize: 12, margin: '2px 0 8px' }}>{t.aiNote}</div>
              {AI_FIELDS.filter((k) => draftValue(k, ai.suggestion[k]) !== null).map((k) => (
                <div key={k} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'center', fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--color-divider)' }}>
                  <div><div className="muted" style={{ fontSize: 11 }}>{t[LABEL[k]]}</div><div style={{ overflowWrap: 'anywhere' }}>{SHOW(k, ai.suggestion[k], lang)}{ai.uncertain.includes(k) ? ' ?' : ''}</div></div>
                  <div className="muted" style={{ overflowWrap: 'anywhere', fontSize: 12 }}>{t.aiNow}: {draft[k] ? SHOW(k, draft[k], lang) : '—'}</div>
                  <button className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => useAiField(k)}>{t.aiUse}</button>
                </div>))}
              {AI_FIELDS.every((k) => draftValue(k, ai.suggestion[k]) === null) && <div className="muted" style={{ fontSize: 13 }}>{t.aiNothing}</div>}
              <button className="btn btn-secondary" style={{ fontSize: 12, marginTop: 8 }} onClick={useAiEmpty}>{t.aiFillEmpty}</button>
            </div>}
          </div>
          <div className="form">
            {input('merchant')}{input('receipt_date', 'date')}{input('invoice_no')}{input('description')}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>{input('subtotal', 'number')}{input('tax', 'number')}{input('discount', 'number')}{input('total', 'number')}</div>
            {reviewing && (rec.amount_candidates || []).length > 1 && <div style={{ padding: '10px 12px', background: '#FFFBEA', border: '1px solid #E0C64A', fontSize: 13 }}>
              <b>{t.candTitle}</b><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {rec.amount_candidates.map((c, i) => <button key={i} className="btn btn-secondary" aria-pressed={Number(draft.total) === c.amount} style={{ fontSize: 12, background: Number(draft.total) === c.amount ? 'var(--color-accent)' : '#fff' }} onClick={() => { setDraft((d) => ({ ...d, total: c.amount.toFixed(2) })); setPicked((p) => ({ ...p, total: 'printed' })); }}>{money(c.amount)} · {c.label === 'cash − change' ? t.cashMinusChange : c.label || '—'}</button>)}
              </div></div>}
            {isLegacyCat(draft.category) && <div style={{ padding: '8px 10px', background: '#FFFBEA', border: '1px solid #E0C64A', fontSize: 13 }}>{fill(t.legacyNotice, { c: draft.category })}</div>}
            <div className="field"><label>{t.fCat}{rec.category_confidence && draft.category === rec.original_values?.category ? ' · ' + t.catConf[rec.category_confidence] : ''}</label><select className="input" value={draft.category || ''} onChange={set('category')} style={reviewing && rec.category_confidence === 'low' && draft.category === rec.original_values?.category ? { borderColor: '#E0C64A', borderWidth: 2, background: '#FFFBEA' } : undefined}><option value="">{t.catPending}</option>{isLegacyCat(draft.category) && <option value={draft.category} disabled>{fill(t.legacyOpt, { c: draft.category })}</option>}{CATEGORIES.map((c) => <option key={c.code} value={c.name}>{c.code} — {c.name}</option>)}</select>
              {rec.category_reason && draft.category === rec.original_values?.category && <span className="muted" style={{ fontSize: 11 }}>{rec.category_reason.startsWith('history:') ? fill(t.catWhyHist, { n: rec.category_reason.slice(8) }) : rec.category_reason.startsWith('kw:') ? fill(t.catWhyKw, { w: rec.category_reason.slice(3) }) : rec.category_reason.startsWith('hint:') ? fill(t.catWhyHint, { c: catLabel(rec.category_reason.split(':')[1]), w: rec.category_reason.split(':').slice(2).join(':') }) : t.catWhyNone}</span>}</div>
            <div className="field"><label>{t.fPay}</label><select className="input" value={draft.payment_method || ''} onChange={set('payment_method')}><option value="">—</option>{draft.payment_method && !PAYS.includes(draft.payment_method) && <option value={draft.payment_method} disabled>{draft.payment_method} ({t.legacyPay})</option>}{PAYS.map((p) => <option key={p} value={p}>{p}</option>)}</select></div>
            {input('project')}{input('notes')}
            {err && <div style={{ fontSize: 13, color: 'var(--err)' }}>{err}</div>}
          </div>
          <div style={{ display: 'flex', gap: 8, padding: '18px 20px 12px' }}>
            <button className="btn btn-primary" disabled={busy} style={{ flex: 1, padding: '12px 14px' }} onClick={() => save(reviewing)}>{busy ? t.saving : reviewing ? t.confirmSave : t.save}</button>
            {!reviewing && <button className="btn btn-secondary" style={{ padding: '12px 14px' }} onClick={() => { setEditing(false); setDraft(draftOf(rec)); }}>{t.cancel}</button>}
          </div>
          {reviewing && rec.local && hasFile && <div style={{ padding: '0 20px 12px' }}><button className="btn btn-ghost" style={{ fontSize: 13, padding: 0 }} disabled={busy} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const r = await api.retry(rec, catNames, { rotation: ((rec.extraction?.rotation || 0) + 90) % 360 }); if (!r.ok) throw new Error(r.error); }, fill(t.toastRetryOk, { id: rec.receipt_no })); }}>↻ {t.rereadRot}</button></div>}
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, padding: '14px 20px', borderBottom: '1px solid var(--color-divider)', borderTop: '2px solid var(--color-divider)', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" style={{ fontSize: 13 }} onClick={() => setEditing(true)}>{t.edit}</button>
            {rec.status === 'failed' && rec.local && hasFile && <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => { app.notify(t.toastRetry, 'neutral'); act(async () => { const r = await api.retry(rec, catNames); if (!r.ok) throw new Error(r.error); }, fill(t.toastRetryOk, { id: rec.receipt_no })); }}>{t.retryProc}</button>}
          </div>
          {api.EDIT_FIELDS.map(fieldRow)}
          <div className="kv"><div className="muted">{t.fConf}</div><div>{t.conf[rec.confidence] || '—'}</div></div>
          <div className="kv"><div className="muted">{t.fCreated}</div><div>{fmtTime(rec.created_at, lang)}{rec.updated_at !== rec.created_at ? ' · ' + fill(t.updatedAt, { d: fmtTime(rec.updated_at, lang) }) : ''}</div></div>
        </>
      )}
      {reason === 'possible_dup' && dup && (
        <div style={{ display: 'flex', gap: 8, padding: '12px 20px', flexWrap: 'wrap', borderBottom: '1px solid var(--color-divider)' }}>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => app.open(dup.id)}>{t.openExisting}</button>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => act(() => api.deleteReceipt(rec), t.toastIgnored, 'neutral', app.back)}>{t.ignoreNew}</button>
          <button className="btn btn-secondary" style={{ fontSize: 13 }} onClick={separate}>{t.separate}</button>
        </div>
      )}
      {(rec.items || []).length > 0 && <><div style={{ padding: '16px 20px 6px' }}><h6 className="t">{t.lineItems}</h6><div className="muted" style={{ fontSize: 11 }}>{t.itemsNote}</div></div>
        {rec.items.map((it, i) => <div key={i} style={{ display: 'flex', gap: 8, padding: '8px 20px', borderBottom: '1px solid var(--color-divider)', fontSize: 13 }}><span style={{ flex: 1, overflowWrap: 'anywhere' }}>{it.description || '—'}</span><b style={{ minWidth: 78, textAlign: 'right' }}>{money(it.amount)}</b></div>)}</>}
      {items.length > 0 && <><div style={{ padding: '16px 20px 6px' }}><h6 className="t">{t.lineItems}</h6></div>
        {items.map((it) => <div key={it.id} style={{ display: 'flex', gap: 8, padding: '8px 20px', borderBottom: '1px solid var(--color-divider)', fontSize: 13 }}><span style={{ flex: 1 }}>{it.description || '—'}</span><span className="muted">{it.quantity ?? '—'} × {money(it.unit_price)}</span><b style={{ minWidth: 78, textAlign: 'right' }}>{money(it.line_total)}</b></div>)}</>}
      <div style={{ padding: '18px 20px 6px' }}><h6 className="t">{t.activity}</h6></div>
      {log.map((l) => <div key={l.id} style={{ display: 'grid', gridTemplateColumns: '92px minmax(0,1fr)', gap: 10, padding: '7px 20px', fontSize: 12, borderBottom: '1px solid var(--color-divider)' }}><span className="muted">{fmtTime(l.created_at, lang)}</span><span style={{ overflowWrap: 'anywhere' }}>{fill(t.log[l.action] || l.action, { v: l.action === 'flagged' ? (t.kinds[l.detail] || l.detail) : l.detail })}</span></div>)}
      <div style={{ padding: 20 }}><button className="btn btn-ghost btn-danger" style={{ fontSize: 13, padding: 0 }} onClick={() => setDialog('delete')}>{t.deleteLink}</button></div>

      {viewer && <div className="viewer"><div style={{ display: 'flex', alignItems: 'center', padding: '8px 16px', color: '#f3f2f2', gap: 10 }}><span className="ell" style={{ flex: 1, fontSize: 13 }}>{rec.file_name}</span><button className="btn" style={{ color: '#f3f2f2', border: '1px solid #7d7979' }} onClick={() => setViewer(false)}>{t.close}</button></div>
        <div style={{ flex: 1, minHeight: 0, padding: 16 }}>{isPdf ? <iframe title="PDF" src={url} /> : <img src={url} alt={rec.file_name} />}</div></div>}
      {dialog === 'delete' && <Dialog title={t.deleteTitle} body={fill(t.delOneBody, { id: rec.receipt_no || t.draftNo, m: rec.merchant || t.unknown, a: money(rec.total), d: fmtDate(rec.receipt_date, lang) })}
        actions={<><button className="btn btn-secondary" onClick={() => setDialog(null)}>{t.cancel}</button><button className="btn btn-primary" style={{ background: 'var(--err)', color: '#fff' }} onClick={() => act(() => api.deleteReceipt(rec), t.toastDeleted, 'neutral', app.back)}>{t.deleteBtn}</button></>} />}
      {dialog === 'move' && <Dialog title={fill(t.moveTitle, { f: other })} body={fill(t.moveBody, { id: rec.receipt_no || t.draftNo, a: rec.folder, b: other })}
        actions={<><button className="btn btn-secondary" onClick={() => setDialog(null)}>{t.cancel}</button><button className="btn btn-primary" onClick={() => act(() => api.moveFolder(rec, other), fill(t.toastMoved, { f: other }))}>{t.moveBtn}</button></>} />}
    </>
  );
}
