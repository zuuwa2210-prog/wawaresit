import { supabase, BUCKET } from './supabase';
import { FOLDERS, MONEY_FIELDS, isApproved, COUNTED } from './format';
import { ocrFile } from './ocr';
import { parseReceipt, splitReceipts, vendorKey } from './parse';
import { listDrafts, putDraft, updateDraft, removeDraft, isDraftId, putFile, getFile } from './drafts';
import { readImagesWithAi } from './ai';
import { pagesForAi } from './pageImages';

const ALLOWED = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
export const EDIT_FIELDS = ['receipt_date', 'merchant', 'invoice_no', 'category', 'description', 'subtotal', 'tax', 'discount', 'total', 'payment_method', 'project', 'notes'];

const must = ({ data, error }) => { if (error) throw error; return data; };

export function fileKind(file) {
  let type = file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!ALLOWED[type]) type = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : '';
  return ALLOWED[type] ? { type, ext: ALLOWED[type] } : null;
}

export async function sha256(file) {
  const h = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Text(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const newDraftId = () => 'd_' + (globalThis.crypto?.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const findBySource = async (hash) => {
  const { data } = await supabase.from('wawa_receipts').select('id,receipt_no,deleted_at').eq('source_hash', hash).limit(1);
  return data?.[0] || null;
};

// Vendor → category learnt from confirmed records (rev3 and legacy words).
export function vendorHistory(receipts) {
  const m = {};
  receipts.filter((r) => COUNTED(r.status) && r.merchant && r.category).forEach((r) => {
    const k = vendorKey(r.merchant); if (!k) return;
    m[k] = m[k] || {}; m[k][r.category] = (m[k][r.category] || 0) + 1;
  });
  const out = {};
  for (const [k, cats] of Object.entries(m)) { const [category, n] = Object.entries(cats).sort((a, b) => b[1] - a[1])[0]; out[k] = { category, n }; }
  return out;
}

const pagesLabel = (p) => (p.length > 1 ? p[0] + '-' + p[p.length - 1] : String(p[0]));

// Mireld AI reading (primary, only when the user allowed it on the Upload screen). Returns { result } when the
// receipts were saved as local drafts, or { code } when AI could not be used and the device should read the file.
async function readWithAi(file, kind, rotation, folder, categoryNames, hash, onProgress) {
  onProgress?.({ phase: 'ai-prepare' });
  const pre = await pagesForAi(file, kind, rotation);
  if (pre.error) return { code: pre.error };
  onProgress?.({ phase: 'ai-send' });
  const r = await readImagesWithAi(pre.pages);
  if (!r.ok) return { code: r.code };
  if (!r.receipts.length) return { code: 'AI_NO_RECEIPT' };

  // The original file stays on this device (IndexedDB) for "Read again", same as the device path.
  let hasFile = false;
  try { await putFile(hash, file); hasFile = true; } catch { hasFile = false; }

  const now = new Date().toISOString();
  const allPages = pre.pages.map((_, i) => i + 1);
  const saved = [];
  r.receipts.forEach((rc, idx) => {
    const s = rc.suggestion || {};
    const uncertain = Array.isArray(rc.uncertain_fields) ? rc.uncertain_fields : [];
    const pages = Array.isArray(rc.pages) && rc.pages.length ? rc.pages : allPages;
    const val = (k) => (s[k] === undefined || s[k] === null || s[k] === '' ? null : s[k]);
    const values = {
      receipt_date: val('receipt_date'), merchant: val('merchant'), invoice_no: val('invoice_no'), description: val('description'),
      subtotal: null, tax: null, discount: null, total: val('total'), payment_method: val('payment_method'),
    };
    const category = val('category');
    const sources = {};
    ['receipt_date', 'merchant', 'invoice_no', 'description', 'total', 'payment_method'].forEach((k) => { sources[k] = values[k] === null ? 'missing' : 'inferred'; });
    sources.subtotal = 'missing'; sources.tax = 'missing'; sources.discount = 'missing';
    sources.category = 'inferred'; sources.project = 'missing'; sources.notes = 'missing';
    const reason = uncertain.length ? 'check' : 'confirm';
    const draft = {
      id: newDraftId(), local: true, folder, status: 'review', review_reason: reason, ...values, category,
      receipt_no: null, currency: 'MYR', project: null, notes: null,
      category_confidence: category ? 'high' : 'low', category_reason: category ? 'mireld' : 'not suggested',
      items: [], amount_candidates: [],
      field_sources: sources, original_values: { ...values, category }, printed_values: values, conflicts: [], handwritten_values: null, has_handwriting: false,
      confidence: uncertain.length ? 'low' : 'medium',
      source_name: file.name || 'Camera.jpg', source_hash: hash, source_pages: pagesLabel(pages), source_segment: idx + 1,
      file_mime: kind.type, file_size: file.size, fileKey: hash, hasFile, duplicate_of: null, error_message: null,
      extraction: { engine: 'mireld', mode: 'image', uncertain_fields: uncertain, page_count: pre.pages.length, pages, text: '' },
      created_at: now, updated_at: now,
    };
    putDraft(draft);
    saved.push({ id: draft.id, receipt_no: null, reason });
  });
  return {
    result: {
      outcome: 'review', engine: 'mireld', pageCount: pre.pages.length, truncated: false, pagesRead: pre.pages.length,
      failedPages: [], blankPages: [], saved, skipped: 0,
    },
  };
}

// Read a PDF/photo and keep each receipt in it as a LOCAL draft.
// With aiImages on, Mireld reads the page images first. Otherwise, or if Mireld cannot be used, the file is read on this device (Tesseract.js).
// Nothing is written to Supabase here. The original file is kept on this device (IndexedDB) until confirm or discard.
export async function processFile(file, folder, limitMb, categoryNames, history, { rotation = null, onlyPages = null, force = false, aiImages = false, onProgress } = {}) {
  if (!FOLDERS.includes(folder)) throw new Error('FOLDER_REQUIRED');
  const kind = fileKind(file);
  if (!kind) return { outcome: 'bad' };
  if (file.size > limitMb * 1048576) return { outcome: 'big' };
  const hash = await sha256(file);
  if (!force) {
    const local = listDrafts().find((d) => d.source_hash === hash);
    if (local) return { outcome: 'dup', existing: { id: local.id, receipt_no: 'Draft' } };
    const existing = await findBySource(hash);
    if (existing) return { outcome: 'dup', existing: { id: existing.id, receipt_no: existing.receipt_no, deleted: !!existing.deleted_at } };
  }
  let aiFallback = null;
  if (aiImages && !onlyPages) {
    const ai = await readWithAi(file, kind, rotation, folder, categoryNames, hash, onProgress).catch((e) => ({ code: 'RENDER_FAILED', detail: e }));
    if (ai.result) return ai.result;
    aiFallback = ai.code;
  }
  let ocr;
  try { ocr = await ocrFile(file, kind.type, { rotation, onlyPages, onProgress }); }
  catch (e) { return { outcome: 'failed', error: e.message === 'PDF_UNREADABLE' ? 'PDF_UNREADABLE' : 'OCR: ' + (e?.message || e) }; }
  const failedPages = ocr.pages.filter((p) => p.error).map((p) => p.page);
  const blankPages = ocr.pages.filter((p) => !p.error && p.lines.map((l) => l.text).join('').replace(/\s/g, '').length < 25).map((p) => p.page);
  const segs = splitReceipts(ocr.pages);

  // Keep the original file on this device so "Read again" works later. If the browser cannot store it, drafts still work without retry.
  let hasFile = false;
  try { await putFile(hash, file); hasFile = true; } catch { hasFile = false; }

  const now = new Date().toISOString();
  const saved = [];
  for (const sg of segs) {
    const p = parseReceipt(sg.lines, categoryNames, history);
    const sources = {};
    const CORE = ['receipt_date', 'merchant', 'invoice_no', 'description', 'subtotal', 'tax', 'discount', 'total', 'payment_method'];
    CORE.forEach((k) => { sources[k] = p.values[k] === null ? 'missing' : (k === 'description' ? 'inferred' : 'printed'); });
    sources.category = 'inferred'; sources.project = 'missing'; sources.notes = 'missing';
    const reason = sg.note && p.reason === 'confirm' ? 'split_check' : p.reason;
    const text = sg.lines.map((l) => l.text).join('\n').slice(0, 20000);
    const draft = {
      id: newDraftId(), local: true, folder, status: 'review', review_reason: reason, ...p.values, category: p.category,
      receipt_no: null, currency: 'MYR', project: null, notes: null,
      category_confidence: p.categoryConfidence, category_reason: p.categoryReason,
      items: p.items, amount_candidates: p.amountCandidates,
      field_sources: sources, original_values: { ...p.values, category: p.category }, printed_values: p.values, conflicts: [], handwritten_values: null, has_handwriting: false,
      confidence: sg.confidence >= 85 ? 'high' : sg.confidence >= 60 ? 'medium' : 'low',
      source_name: file.name || 'Camera.jpg', source_hash: hash, source_pages: pagesLabel(sg.pages), source_segment: sg.segment,
      file_mime: kind.type, file_size: file.size, fileKey: hash, hasFile, duplicate_of: null, error_message: null,
      extraction: { engine: 'tesseract.js', source: sg.source, ocr_confidence: sg.confidence, rotation: sg.rotation, uncertain_fields: p.uncertain, split: sg.note, page_count: ocr.pageCount, text },
      created_at: now, updated_at: now,
    };
    putDraft(draft);
    saved.push({ id: draft.id, receipt_no: null, reason });
  }
  return { outcome: saved.length ? 'review' : (failedPages.length ? 'failed' : 'empty'), engine: 'tesseract', aiFallback, pageCount: ocr.pageCount, truncated: ocr.truncated, pagesRead: ocr.pages.length, failedPages, blankPages, saved, skipped: 0 };
}

// Read again (OCR) a local draft from its stored file. Only the device is updated. Supabase is not touched.
async function retryDraft(rec, categoryNames, { rotation = null, onProgress } = {}) {
  if (!rec.hasFile) return { ok: false, error: 'NO_FILE' };
  const blob = await getFile(rec.fileKey).catch(() => null);
  if (!blob) return { ok: false, error: 'NO_FILE' };
  try {
    const ocr = await ocrFile(blob, rec.file_mime, { rotation, onProgress });
    const lines = ocr.pages.flatMap((p) => p.lines);
    const p = parseReceipt(lines, categoryNames);
    updateDraft(rec.id, {
      ...p.values, category: p.category, category_confidence: p.categoryConfidence, category_reason: p.categoryReason,
      items: p.items, amount_candidates: p.amountCandidates, printed_values: p.values, original_values: { ...p.values, category: p.category },
      status: 'review', review_reason: p.reason, error_message: null,
      extraction: { engine: 'tesseract.js', ocr_confidence: ocr.pages[0]?.confidence, rotation: ocr.pages[0]?.rotation, uncertain_fields: p.uncertain, text: lines.map((l) => l.text).join('\n').slice(0, 20000) },
    });
    return { ok: true };
  } catch (e) { return { ok: false, error: 'OCR: ' + (e?.message || e) }; }
}

// Legacy register rows (restored from v1.x backups) could be re-read from Storage. Rev3 does not allow the app to change their status back to review, so this is not offered for register rows.
export async function retry(rec, categoryNames, opts = {}) {
  if (rec.local) return retryDraft(rec, categoryNames, opts);
  return { ok: false, error: 'LEGACY_RECORD' };
}

const sameText = (a, b) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export async function findPossibleDuplicate(m, prefs = {}) {
  // A local draft id (d_...) is not a uuid: never send it to Supabase. Only exclude a real register row.
  const selfId = m.id && !isDraftId(m.id) ? m.id : null;
  let q = supabase.from('wawa_receipts').select('id,receipt_no,merchant,receipt_date,total,invoice_no,status');
  if (selfId) q = q.neq('id', selfId);
  const rows = must(await q.in('status', ['confirmed', 'completed', 'verified', 'review']).is('deleted_at', null));
  const mm = sameText(m.merchant);
  const merchantOk = (r) => { const rm = sameText(r.merchant); return !mm || !rm || mm.includes(rm) || rm.includes(mm); };
  if (prefs.inv !== false && m.invoice_no) {
    const byInv = rows.find((r) => r.invoice_no && sameText(r.invoice_no) === sameText(m.invoice_no) && merchantOk(r));
    if (byInv) return byInv;
  }
  if (prefs.txn === false) return null;
  return rows.find((r) => mm && sameText(r.merchant) && merchantOk(r) && r.receipt_date === m.receipt_date && r.total !== null && Number(r.total) === Number(m.total)
    && !(m.invoice_no && r.invoice_no && sameText(m.invoice_no) !== sameText(r.invoice_no))) || null;
}

function normalize(k, v) {
  if (v === undefined) return undefined;
  if (MONEY_FIELDS.includes(k)) { if (v === '' || v === null) return null; const n = Math.round(parseFloat(v) * 100) / 100; return Number.isFinite(n) ? n : null; }
  if (typeof v === 'string') { const s = v.trim(); return s === '' ? null : s; }
  return v;
}

// Work out the field changes from the form. Returns the changed values and the new field sources.
function diff(rec, draft, picked) {
  const changes = {};
  const sources = { ...(rec.field_sources || {}) };
  for (const k of EDIT_FIELDS) {
    const nv = normalize(k, draft[k]);
    if (nv === undefined) continue;
    const ov = rec[k] ?? null;
    if (String(nv ?? '') !== String(ov ?? '')) { changes[k] = nv; sources[k] = picked[k] || 'corrected'; }
    else if (picked[k]) sources[k] = picked[k];
  }
  return { changes, sources };
}

// What blocks a confirmation (same rules as the rev3 insert trigger).
function missingFor(m) {
  if (!m.receipt_date) return 'date_missing';
  if (!m.merchant) return 'merchant_missing';
  if (m.total === null || m.total === undefined) return 'total_unclear';
  if (Number(m.total) < 0) return 'amounts_mismatch';
  if (!isApproved(m.category)) return 'cat_uncertain';
  return null;
}

// Save edits. confirm=true is the user's "Confirm and save".
//   Draft (local): edits stay on this device. Only a confirmed record is inserted into Supabase, with status "confirmed".
//   Register row: edits are updated in place; the status does not change.
// Returns the saved record, plus: saved (inserted), held (not confirmed yet), needsDecision (possible duplicate, user must choose).
export async function saveReceipt(rec, draft, { confirm = false, prefs = {}, sources: picked = {}, handwritten, force = false } = {}) {
  const { changes, sources } = diff(rec, draft, picked);
  const hv = handwritten === undefined ? {} : (() => {
    const v = Object.fromEntries(Object.entries(handwritten || {}).map(([k, x]) => [k, normalize(k, x)]).filter(([, x]) => x !== null && x !== undefined));
    return { handwritten_values: Object.keys(v).length ? v : null, has_handwriting: Object.keys(v).length > 0 };
  })();

  if (rec.local) return saveDraft(rec, { changes, sources, hv, confirm, prefs, force });

  // Register row (confirmed, or legacy). The status is never changed here.
  const upd = { ...changes, field_sources: sources, ...hv };
  if (confirm) {
    const merged = { ...rec, ...changes };
    const why = missingFor(merged);
    if (why) throw new Error(why);
    const dup = await findPossibleDuplicate(merged, prefs);
    if (dup && !force) return { ...rec, needsDecision: true, reason: 'possible_dup', duplicate_of: dup.id };
    if (!COUNTED(rec.status)) upd.status = 'confirmed';
    upd.review_reason = null;
  }
  return must(await supabase.from('wawa_receipts').update(upd).eq('id', rec.id).select().single());
}

async function saveDraft(rec, { changes, sources, hv, confirm, prefs, force }) {
  const merged = { ...rec, ...changes };
  const base = { ...changes, field_sources: sources, ...hv };
  if (!confirm) return updateDraft(rec.id, base);

  const why = missingFor(merged);
  if (why) return { ...updateDraft(rec.id, { ...base, status: 'review', review_reason: why, duplicate_of: null }), held: true, reason: why };

  if (!force) {
    const dup = await findPossibleDuplicate(merged, prefs);
    if (dup) return { ...updateDraft(rec.id, { ...base, status: 'review', review_reason: 'possible_dup', duplicate_of: dup.id }), needsDecision: true, reason: 'possible_dup' };
  }

  // Insert the confirmed record. Only the columns that rev3 allows the app to write are sent.
  const row = {
    folder: merged.folder, status: 'confirmed', review_reason: null,
    receipt_date: merged.receipt_date, invoice_no: merged.invoice_no ?? null, category: merged.category, merchant: merged.merchant,
    description: merged.description ?? null, notes: merged.notes ?? null, total: merged.total, payment_method: merged.payment_method ?? null,
    subtotal: merged.subtotal ?? null, tax: merged.tax ?? null, discount: merged.discount ?? null, currency: 'MYR', project: merged.project ?? null,
    confidence: merged.confidence ?? null, category_confidence: merged.category_confidence ?? null, category_reason: merged.category_reason ?? null,
    items: merged.items || [], amount_candidates: merged.amount_candidates || [], field_sources: merged.field_sources || {},
    original_values: merged.original_values || {}, printed_values: merged.printed_values ?? null,
    handwritten_values: merged.handwritten_values ?? null, conflicts: [], has_handwriting: !!merged.has_handwriting,
    extraction: { engine: merged.extraction?.engine, source: merged.extraction?.source, ocr_confidence: merged.extraction?.ocr_confidence, rotation: merged.extraction?.rotation, uncertain_fields: merged.extraction?.uncertain_fields || [], split: merged.extraction?.split ?? null, page_count: merged.extraction?.page_count ?? null },
    source_name: merged.source_name, source_hash: merged.source_hash, source_pages: merged.source_pages, source_segment: merged.source_segment || 1,
    file_mime: merged.file_mime ?? null, file_size: merged.file_size ?? null, duplicate_of: null, error_message: null,
  };
  const { data, error } = await supabase.from('wawa_receipts').insert(row).select().single();
  if (error) {
    if (error.code === '23505') throw new Error('DUPLICATE_SOURCE');   // this receipt segment is in the register or in Recently Deleted
    throw error;
  }

  // OCR text goes to its own table, with a SHA-256 hash that rev3 checks.
  let textError = null;
  const text = merged.extraction?.text;
  if (text) {
    try {
      const { error: tErr } = await supabase.from('wawa_receipt_text').insert({ receipt_id: data.id, ocr_text: text, text_hash: await sha256Text(text) });
      if (tErr) throw tErr;
    } catch (e) { textError = e.message || String(e); }
  }

  await removeDraft(rec.id);
  return { ...data, saved: true, textError };
}

// Confirm several drafts. Only the drafts passed in are considered.
// Drafts with missing fields or a possible duplicate stay as drafts, with the reason shown.
export async function confirmMany(recs, prefs = {}) {
  let ok = 0, held = 0; const errors = [];
  for (const r of recs) {
    try {
      const out = await saveReceipt(r, Object.fromEntries(EDIT_FIELDS.map((k) => [k, r[k] ?? ''])), { confirm: true, prefs });
      if (out.saved) ok++; else held++;
    } catch (e) { held++; errors.push(e.message || String(e)); }
  }
  return { ok, held, errors };
}

export async function discardMany(recs) {
  let n = 0;
  for (const r of recs) { await deleteReceipt(r); n++; }
  return n;
}

export async function moveFolder(rec, to) {
  if (rec.local) return updateDraft(rec.id, { folder: to });
  let file_path = rec.file_path || null;
  if (file_path) { const target = file_path.replace(/^[A-Z]+\//, to + '/'); const r = await supabase.storage.from(BUCKET).move(file_path, target); if (!r.error) file_path = target; }
  return must(await supabase.from('wawa_receipts').update({ folder: to, file_path }).eq('id', rec.id).select().single());
}

// "Keep as separate": the user decided this is NOT a duplicate. Confirm it without the duplicate check.
export async function confirmSeparate(rec) {
  if (rec.local) return saveReceipt(rec, Object.fromEntries(EDIT_FIELDS.map((k) => [k, rec[k] ?? ''])), { confirm: true, force: true });
  return must(await supabase.from('wawa_receipts').update({ review_reason: null, duplicate_of: null }).eq('id', rec.id).select().single());
}

// Delete. A draft is removed from this device only. A register row is soft-deleted (rev3 wawa_soft_delete), which can be restored.
export async function deleteReceipt(rec) {
  if (rec.local) { await removeDraft(rec.id); return; }
  const n = must(await supabase.rpc('wawa_soft_delete', { p_ids: [rec.id], p_reason: null }));
  if (!n) throw new Error('NOT_DELETED');
}

export async function fetchAll(table, select = '*', order = 'created_at', ascending = false) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = must(await supabase.from(table).select(select).order(order, { ascending }).range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
// Every register row, including Recently Deleted ones. The caller splits them (see App.jsx).
export const listAllReceipts = () => fetchAll('wawa_receipts');
// Soft-deleted rows are left out of the register and all totals.
export const listReceipts = async () => (await listAllReceipts()).filter((r) => !r.deleted_at);
export const listCategories = () => fetchAll('wawa_categories', '*', 'sort', true);
export async function getSettings() {
  const rows = must(await supabase.from('wawa_settings').select('*'));
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
// Settings are written only through the Rev3 RPC wawa_set_setting, which checks the signed-in member and validates the value.
// Direct table writes are not granted to the app (wawa_settings is read-only for authenticated users).
export async function setSetting(key, value) {
  must(await supabase.rpc('wawa_set_setting', { p_key: key, p_value: value }));
}
export const lineItems = async (id) => (isDraftId(id) ? [] : must(await supabase.from('wawa_line_items').select('*').eq('receipt_id', id).order('position')));
export const activityFor = async (id) => (isDraftId(id) ? [] : must(await supabase.from('wawa_activity').select('*').eq('receipt_id', id).order('created_at', { ascending: false })));
export const recentActivity = async () => must(await supabase.from('wawa_activity').select('*').order('created_at', { ascending: false }).limit(12));

// Categories are a fixed approved list (format.js CATEGORIES, seeded by migration 0003). No add/rename/delete.

export async function signedUrl(path) {
  if (!path) return null;
  const { data } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
  return data?.signedUrl || null;
}

