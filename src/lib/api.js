import { supabase, BUCKET } from './supabase';
import { pathFor, isPending, FOLDERS, MONEY_FIELDS } from './format';
import { ocrFile } from './ocr';
import { parseReceipt } from './parse';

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

export async function logActivity(rec, action, detail = '') {
  await supabase.from('wawa_activity').insert({ receipt_id: rec?.id ?? null, receipt_no: rec?.receipt_no ?? null, action, detail: String(detail) });
}

export async function findByHash(hash) {
  const { data } = await supabase.from('wawa_receipts').select('id,receipt_no').eq('file_hash', hash).maybeSingle();
  return data;
}

const CORE = ['receipt_date', 'merchant', 'invoice_no', 'description', 'subtotal', 'tax', 'discount', 'total', 'payment_method'];

// Read a stored receipt with free in-browser OCR, then save the suggested values for the user to check.
// Nothing is marked confirmed here; the record always goes to "review".
export async function readAndSave(rec, blob, categoryNames, { rotation = null, onProgress } = {}) {
  try {
    const ocr = await ocrFile(blob, rec.file_mime, { rotation, onProgress });
    const p = parseReceipt(ocr.lines, categoryNames);
    const sources = {};
    CORE.forEach((k) => { sources[k] = p.values[k] === null ? 'missing' : (k === 'description' ? 'inferred' : 'printed'); });
    sources.category = 'inferred'; sources.project = 'missing'; sources.notes = 'missing';
    const conf = ocr.confidence >= 85 ? 'high' : ocr.confidence >= 60 ? 'medium' : 'low';
    const upd = {
      ...p.values, category: p.category, field_sources: sources, original_values: { ...p.values, category: p.category },
      printed_values: p.values, conflicts: [], confidence: conf, status: 'review', review_reason: p.reason, error_message: null,
      extraction: { engine: 'tesseract.js', source: ocr.source, ocr_confidence: ocr.confidence, rotation: ocr.rotation, uncertain_fields: p.uncertain, category_confidence: p.categoryConfidence, text: (ocr.text || '').slice(0, 20000) },
    };
    must(await supabase.from('wawa_receipts').update(upd).eq('id', rec.id));
    await logActivity(rec, 'extracted', String(CORE.filter((k) => p.values[k] !== null).length));
    await logActivity(rec, 'flagged', p.reason);
    return { ok: true, reason: p.reason };
  } catch (e) {
    const msg = 'OCR: ' + (e?.message || String(e));
    await supabase.from('wawa_receipts').update({ status: 'failed', review_reason: 'failed', error_message: msg }).eq('id', rec.id);
    await logActivity(rec, 'failed', msg);
    return { ok: false, error: msg };
  }
}

export async function uploadReceipt(file, folder, limitMb, categoryNames, { rotation = null, onStage, onProgress } = {}) {
  if (!FOLDERS.includes(folder)) throw new Error('FOLDER_REQUIRED');
  const kind = fileKind(file);
  if (!kind) return { outcome: 'bad' };
  if (file.size > limitMb * 1048576) return { outcome: 'big' };
  const hash = await sha256(file);
  const existing = await findByHash(hash);
  if (existing) return { outcome: 'dup', existing };

  onStage?.('uploading');
  const path = `${folder}/_pending/${crypto.randomUUID()}.${kind.ext}`;
  must(await supabase.storage.from(BUCKET).upload(path, file, { contentType: kind.type, upsert: false }));
  const { data: rec, error } = await supabase.from('wawa_receipts').insert({
    folder, status: 'processing', file_path: path, file_name: file.name, file_hash: hash, file_mime: kind.type, file_size: file.size,
  }).select().single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    if (error.code === '23505') return { outcome: 'dup', existing: await findByHash(hash) };
    throw error;
  }
  await logActivity(rec, 'uploaded', file.name);
  onStage?.('reading', rec);
  const res = await readAndSave(rec, file, categoryNames, { rotation, onProgress });
  return { outcome: res.ok ? 'review' : 'failed', record: rec, reason: res.reason, error: res.error };
}

// Re-read the original file from Storage (e.g. after a failure, or with a different rotation).
export async function retry(rec, categoryNames, { rotation = null, onProgress } = {}) {
  await logActivity(rec, 'retry', rotation === null ? '' : rotation + '°');
  await supabase.from('wawa_receipts').update({ status: 'processing', error_message: null }).eq('id', rec.id);
  const { data: blob, error } = await supabase.storage.from(BUCKET).download(rec.file_path);
  if (error || !blob) {
    const msg = 'File: ' + (error?.message || 'not found');
    await supabase.from('wawa_receipts').update({ status: 'failed', review_reason: 'failed', error_message: msg }).eq('id', rec.id);
    return { ok: false, error: msg };
  }
  return readAndSave(rec, blob, categoryNames, { rotation, onProgress });
}

const sameText = (a, b) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export async function findPossibleDuplicate(m, prefs = {}) {
  const rows = must(await supabase.from('wawa_receipts').select('id,receipt_no,merchant,receipt_date,total,invoice_no,status').neq('id', m.id).in('status', ['completed', 'verified', 'review']));
  const mm = sameText(m.merchant);
  return rows.find((r) => {
    const rm = sameText(r.merchant);
    const merchantOk = !mm || !rm || mm.includes(rm) || rm.includes(mm);
    if (prefs.inv !== false && m.invoice_no && r.invoice_no && sameText(m.invoice_no) === sameText(r.invoice_no) && merchantOk) return true;
    return prefs.txn !== false && mm && rm && merchantOk && r.receipt_date === m.receipt_date && r.total !== null && Number(r.total) === Number(m.total);
  }) || null;
}

function normalize(k, v) {
  if (v === undefined) return undefined;
  if (MONEY_FIELDS.includes(k)) { if (v === '' || v === null) return null; const n = Math.round(parseFloat(v) * 100) / 100; return Number.isFinite(n) ? n : null; }
  if (typeof v === 'string') { const s = v.trim(); return s === '' ? null : s; }
  return v;
}

// Save edits. confirm=true is the user's "Confirm and save" from the review form.
// sources lets the form say where a value came from (e.g. user picked the handwritten value).
export async function saveReceipt(rec, draft, { confirm = false, prefs = {}, sources: picked = {}, handwritten } = {}) {
  const changes = {};
  const sources = { ...(rec.field_sources || {}) };
  for (const k of EDIT_FIELDS) {
    const nv = normalize(k, draft[k]);
    if (nv === undefined) continue;
    const ov = rec[k] ?? null;
    if (String(nv ?? '') !== String(ov ?? '')) { changes[k] = nv; sources[k] = picked[k] || 'corrected'; }
    else if (picked[k]) sources[k] = picked[k];
  }
  const merged = { ...rec, ...changes };
  let status = rec.status, reason = rec.review_reason, dupOf = rec.duplicate_of;
  if (confirm) {
    status = 'verified'; reason = null; dupOf = null;
    if (!merged.receipt_date) { status = 'review'; reason = 'date_missing'; }
    const dup = await findPossibleDuplicate(merged, prefs);
    if (dup) { status = 'review'; reason = 'possible_dup'; dupOf = dup.id; }
  }
  let file_path = rec.file_path;
  const shouldFile = confirm || !isPending(rec.file_path);
  const target = pathFor(merged);
  if (shouldFile && target !== rec.file_path) {
    must(await supabase.storage.from(BUCKET).move(rec.file_path, target));
    file_path = target;
  }
  const upd = { ...changes, field_sources: sources, status, review_reason: reason, duplicate_of: dupOf, file_path };
  if (confirm) upd.conflicts = [];
  if (handwritten !== undefined) {
    const hv = Object.fromEntries(Object.entries(handwritten || {}).map(([k, v]) => [k, normalize(k, v)]).filter(([, v]) => v !== null && v !== undefined));
    upd.handwritten_values = Object.keys(hv).length ? hv : null;
    upd.has_handwriting = Object.keys(hv).length > 0;
  }
  const { data, error } = await supabase.from('wawa_receipts').update(upd).eq('id', rec.id).select().single();
  if (error) {
    if (file_path !== rec.file_path) await supabase.storage.from(BUCKET).move(file_path, rec.file_path);
    throw error;
  }
  if (Object.keys(changes).length) await logActivity(rec, 'corrected', Object.keys(changes).join(', '));
  if (file_path !== rec.file_path) await logActivity(rec, 'refiled', file_path);
  if (confirm) await logActivity(rec, status === 'verified' ? 'confirmed' : 'flagged', reason || '');
  return data;
}

export async function moveFolder(rec, to) {
  const target = isPending(rec.file_path) ? rec.file_path.replace(/^[A-Z]+\//, to + '/') : pathFor(rec, to);
  must(await supabase.storage.from(BUCKET).move(rec.file_path, target));
  let ai = rec.ai_file_path;
  if (ai) { const nai = ai.replace(/^[A-Z]+\//, to + '/'); const r = await supabase.storage.from(BUCKET).move(ai, nai); ai = r.error ? ai : nai; }
  const data = must(await supabase.from('wawa_receipts').update({ folder: to, file_path: target, ai_file_path: ai }).eq('id', rec.id).select().single());
  await logActivity(rec, 'moved', `${rec.file_path} → ${target}`);
  return data;
}

export async function markDuplicate(rec, ofNo) {
  must(await supabase.from('wawa_receipts').update({ status: 'duplicate', review_reason: null }).eq('id', rec.id));
  await logActivity(rec, 'dup', ofNo || '');
}
export async function confirmSeparate(rec) {
  must(await supabase.from('wawa_receipts').update({ status: 'verified', review_reason: null, duplicate_of: null }).eq('id', rec.id));
  await logActivity(rec, 'sep');
}
export async function deleteReceipt(rec) {
  must(await supabase.storage.from(BUCKET).remove([rec.file_path, rec.ai_file_path].filter(Boolean)));
  must(await supabase.from('wawa_receipts').delete().eq('id', rec.id));
  await logActivity({ id: null, receipt_no: rec.receipt_no }, 'deleted', rec.file_name);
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
export const listReceipts = () => fetchAll('wawa_receipts');
export const listCategories = () => fetchAll('wawa_categories', '*', 'sort', true);
export async function getSettings() {
  const rows = must(await supabase.from('wawa_settings').select('*'));
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
export async function setSetting(key, value) {
  must(await supabase.from('wawa_settings').upsert({ key, value, updated_at: new Date().toISOString() }));
}
export const lineItems = async (id) => must(await supabase.from('wawa_line_items').select('*').eq('receipt_id', id).order('position'));
export const activityFor = async (id) => must(await supabase.from('wawa_activity').select('*').eq('receipt_id', id).order('created_at', { ascending: false }));
export const recentActivity = async () => must(await supabase.from('wawa_activity').select('*').order('created_at', { ascending: false }).limit(12));

export async function addCategory(name) {
  const max = must(await supabase.from('wawa_categories').select('sort').neq('name', 'Uncategorized').order('sort', { ascending: false }).limit(1));
  must(await supabase.from('wawa_categories').insert({ name, sort: (max[0]?.sort || 0) + 1 }));
}
export async function updateCategory(cat, name, note) {
  must(await supabase.from('wawa_categories').update({ name, note }).eq('id', cat.id));
  if (name !== cat.name) must(await supabase.from('wawa_receipts').update({ category: name }).eq('category', cat.name));
}

export async function signedUrl(path) {
  const { data } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
  return data?.signedUrl || null;
}
