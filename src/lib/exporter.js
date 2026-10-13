import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { supabase, BUCKET } from './supabase';
import { fetchAll } from './api';
import { COUNTED, FOLDERS } from './format';

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const d = (iso) => (iso ? new Date(iso.slice(0, 10) + 'T00:00:00') : null);

function registerRows(rows) {
  return rows.map((r) => ({
    'Receipt ID': r.receipt_no, Folder: r.folder, Date: d(r.receipt_date), Merchant: r.merchant || '',
    'Receipt / invoice no.': r.invoice_no || '', Category: r.category || '', Description: r.description || '',
    'Subtotal (MYR)': n(r.subtotal), 'Tax / SST (MYR)': n(r.tax), 'Discount (MYR)': n(r.discount), 'Total (MYR)': n(r.total),
    Payment: r.payment_method || '', Project: r.project || '', Status: r.status, Notes: r.notes || '',
    'Original file': r.file_name, 'Stored at': `${BUCKET}/${r.file_path}`, Uploaded: new Date(r.uploaded_at),
  }));
}

function sheet(data, moneyCols, dateCols) {
  const ws = XLSX.utils.json_to_sheet(data, { cellDates: true });
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  const headers = data.length ? Object.keys(data[0]) : [];
  headers.forEach((h, c) => {
    const fmt = moneyCols.includes(h) ? '#,##0.00' : dateCols.includes(h) ? 'dd/mm/yyyy' : null;
    if (!fmt) return;
    for (let r = 1; r <= range.e.r; r++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell) cell.z = fmt; }
  });
  ws['!cols'] = headers.map((h) => ({ wch: Math.max(10, Math.min(40, h.length + 4)) }));
  return ws;
}

export function monthlySummary(rows) {
  const m = {};
  rows.filter((r) => COUNTED(r.status) && r.receipt_date).forEach((r) => {
    const k = r.receipt_date.slice(0, 7);
    m[k] = m[k] || { Month: k, Receipts: 0, 'ANIS (MYR)': 0, 'FIRDAUS (MYR)': 0, 'Total (MYR)': 0 };
    m[k].Receipts++; m[k]['Total (MYR)'] += Number(r.total || 0); m[k][r.folder + ' (MYR)'] += Number(r.total || 0);
  });
  return Object.values(m).sort((a, b) => a.Month.localeCompare(b.Month));
}
function categorySummary(rows) {
  const m = {};
  rows.filter((r) => COUNTED(r.status)).forEach((r) => {
    const k = r.category || 'Uncategorized';
    m[k] = m[k] || { Category: k, Receipts: 0, 'Total (MYR)': 0 };
    m[k].Receipts++; m[k]['Total (MYR)'] += Number(r.total || 0);
  });
  return Object.values(m).sort((a, b) => b['Total (MYR)'] - a['Total (MYR)']);
}

const REG_MONEY = ['Subtotal (MYR)', 'Tax / SST (MYR)', 'Discount (MYR)', 'Total (MYR)'];

export function exportRegister(rows, fmt, base = 'wawa-register') {
  const data = registerRows(rows);
  if (fmt === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(sheet(data, [], ['Date']));
    downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), base + '.csv');
    return base + '.csv';
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet(data, REG_MONEY, ['Date', 'Uploaded']), 'Register');
  XLSX.utils.book_append_sheet(wb, sheet(monthlySummary(rows), ['ANIS (MYR)', 'FIRDAUS (MYR)', 'Total (MYR)'], []), 'Monthly summary');
  XLSX.utils.book_append_sheet(wb, sheet(categorySummary(rows), ['Total (MYR)'], []), 'By category');
  XLSX.writeFile(wb, base + '.xlsx', { cellDates: true });
  return base + '.xlsx';
}

export function exportMonthly(rows, fmt) {
  const data = monthlySummary(rows);
  const base = 'wawa-monthly-summary';
  if (fmt === 'csv') {
    downloadBlob(new Blob(['\ufeff' + XLSX.utils.sheet_to_csv(sheet(data, [], []))], { type: 'text/csv;charset=utf-8' }), base + '.csv');
    return base + '.csv';
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet(data, ['ANIS (MYR)', 'FIRDAUS (MYR)', 'Total (MYR)'], []), 'Monthly summary');
  XLSX.utils.book_append_sheet(wb, sheet(categorySummary(rows), ['Total (MYR)'], []), 'By category');
  XLSX.writeFile(wb, base + '.xlsx');
  return base + '.xlsx';
}

// ---- Backup: one ZIP with all records + every original file ----
export async function createBackup(onProgress) {
  const receipts = await fetchAll('wawa_receipts');
  const items = await fetchAll('wawa_line_items', '*', 'id', true);
  const categories = await fetchAll('wawa_categories', '*', 'sort', true);
  const activity = await fetchAll('wawa_activity', '*', 'created_at', true);
  const { data: settings } = await supabase.from('wawa_settings').select('*');
  const zip = new JSZip();
  const missing = [];
  let done = 0;
  for (const r of receipts) {
    const { data: blob } = await supabase.storage.from(BUCKET).download(r.file_path);
    if (blob) zip.file('files/' + r.file_path, blob); else missing.push(r.receipt_no);
    onProgress?.(++done, receipts.length);
  }
  const manifest = { app: 'wawa-receipt-vault', version: 1, created_at: new Date().toISOString(), counts: { receipts: receipts.length, files: receipts.length - missing.length }, missing_files: missing };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('data/receipts.json', JSON.stringify(receipts));
  zip.file('data/line_items.json', JSON.stringify(items));
  zip.file('data/categories.json', JSON.stringify(categories));
  zip.file('data/activity.json', JSON.stringify(activity));
  zip.file('data/settings.json', JSON.stringify(settings || []));
  const blob = await zip.generateAsync({ type: 'blob' });
  const name = `wawa-backup-${new Date().toISOString().slice(0, 10)}.zip`;
  downloadBlob(blob, name);
  return { name, ...manifest.counts, missing };
}

export async function readBackup(file) {
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch (e) { throw new Error('INVALID'); }
  const read = async (p) => { const f = zip.file(p); if (!f) throw new Error('INVALID'); return JSON.parse(await f.async('string')); };
  const manifest = await read('manifest.json');
  if (manifest.app !== 'wawa-receipt-vault' || manifest.version !== 1) throw new Error('INVALID');
  const data = {
    receipts: await read('data/receipts.json'), line_items: await read('data/line_items.json'),
    categories: await read('data/categories.json'), activity: await read('data/activity.json'), settings: await read('data/settings.json'),
  };
  if (!Array.isArray(data.receipts) || data.receipts.some((r) => !r.id || !FOLDERS.includes(r.folder) || !r.file_path || !r.file_hash)) throw new Error('INVALID');
  const files = data.receipts.filter((r) => zip.file('files/' + r.file_path)).length;
  return { zip, manifest, data, files };
}

const RECEIPT_COLS = ['id', 'receipt_no', 'folder', 'status', 'review_reason', 'receipt_date', 'merchant', 'invoice_no', 'category', 'description', 'subtotal', 'tax', 'discount', 'total', 'currency', 'payment_method', 'project', 'notes', 'confidence', 'field_sources', 'original_values', 'printed_values', 'handwritten_values', 'conflicts', 'has_handwriting', 'extraction', 'file_path', 'file_name', 'file_hash', 'file_mime', 'file_size', 'error_message', 'uploaded_at', 'created_at'];

export async function restoreBackup(b, onProgress) {
  const { zip, data } = b;
  let done = 0, files = 0;
  const total = data.receipts.length;
  for (const r of data.receipts) {
    const f = zip.file('files/' + r.file_path);
    if (f) {
      const blob = await f.async('blob');
      const { error } = await supabase.storage.from(BUCKET).upload(r.file_path, blob, { contentType: r.file_mime || undefined, upsert: true });
      if (error) throw error;
      files++;
    }
    onProgress?.(++done, total);
  }
  if (data.categories.length) {
    const { error } = await supabase.from('wawa_categories').upsert(data.categories.map((c) => ({ name: c.name, note: c.note || '', sort: c.sort || 0 })), { onConflict: 'name' });
    if (error) throw error;
  }
  const rows = data.receipts.map((r) => Object.fromEntries(RECEIPT_COLS.filter((k) => k in r).map((k) => [k, r[k]])));
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from('wawa_receipts').upsert(rows.slice(i, i + 200), { onConflict: 'id' });
    if (error) throw error;
  }
  // duplicate_of second pass (self references)
  for (const r of data.receipts.filter((x) => x.duplicate_of)) {
    await supabase.from('wawa_receipts').update({ duplicate_of: r.duplicate_of }).eq('id', r.id);
  }
  const ids = data.receipts.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    await supabase.from('wawa_line_items').delete().in('receipt_id', chunk);
    await supabase.from('wawa_activity').delete().in('receipt_id', chunk);
  }
  const li = data.line_items.filter((x) => ids.includes(x.receipt_id)).map(({ id, ...x }) => x);
  for (let i = 0; i < li.length; i += 500) { const { error } = await supabase.from('wawa_line_items').insert(li.slice(i, i + 500)); if (error) throw error; }
  const act = data.activity.filter((x) => ids.includes(x.receipt_id)).map(({ id, ...x }) => x);
  for (let i = 0; i < act.length; i += 500) { const { error } = await supabase.from('wawa_activity').insert(act.slice(i, i + 500)); if (error) throw error; }
  if (data.settings.length) await supabase.from('wawa_settings').upsert(data.settings.map(({ key, value }) => ({ key, value })));
  await supabase.rpc('wawa_sync_receipt_seq');
  return { receipts: rows.length, files };
}
