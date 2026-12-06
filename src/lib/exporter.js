import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { supabase, BUCKET } from './supabase';
import { fetchAll } from './api';
import { COUNTED, FOLDERS, CAT_CODE } from './format';

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
// Excel date serial from YYYY-MM-DD (no time zone shift)
const d = (iso) => { if (!iso) return null; const [y, m, dd] = iso.slice(0, 10).split('-').map(Number); return (Date.UTC(y, m - 1, dd) - Date.UTC(1899, 11, 30)) / 86400000; };

const STATUS_BM = { review: 'Perlu Semakan', verified: 'Disahkan', completed: 'Disahkan', failed: 'Gagal Dibaca', duplicate: 'Pendua', processing: 'Diproses', uploaded: 'Dimuat naik' };
const statusBM = (r) => (r.status === 'review' ? (r.review_reason === 'confirm' ? 'Berjaya Dibaca (belum disahkan)' : r.review_reason === 'possible_dup' ? 'Pendua Berkemungkinan' : 'Perlu Semakan') : STATUS_BM[r.status] || r.status);
const sortRows = (rows) => [...rows].sort((a, b) => String(a.receipt_date || '9999').localeCompare(String(b.receipt_date || '9999')) || String(a.receipt_no).localeCompare(String(b.receipt_no)));

function registerRows(rows) {
  return sortRows(rows).map((r, i) => ({
    Bil: i + 1, Tarikh: d(r.receipt_date), Folder: r.folder, 'Nama Vendor': r.merchant || '', 'No. Resit / Transaksi': r.invoice_no || '',
    'Kod Akaun': r.category_code || CAT_CODE[r.category] || '', Kategori: r.category || 'Perlu Semakan', Penerangan: r.description || '', 'Kaedah Pembayaran': r.payment_method || '',
    Subjumlah: n(r.subtotal), Cukai: n(r.tax), 'Jumlah (RM)': n(r.total), Nota: r.notes || '', 'Status Semakan': statusBM(r),
    'ID Wawa': r.receipt_no, Sumber: r.source_name ? `${r.source_name} (hlm. ${r.source_pages})` : (r.file_name || ''),
  }));
}

// e.g. "2026-10" for one month, "2026-01_2026-10" for a range, or today's date
export function periodName(rows) {
  const ds = rows.map((r) => r.receipt_date).filter(Boolean).sort();
  if (!ds.length) return new Date().toISOString().slice(0, 10);
  const a = ds[0].slice(0, 7), b = ds[ds.length - 1].slice(0, 7);
  return a === b ? a : a + '_' + b;
}

function sheet(data, moneyCols, dateCols, widths = {}) {
  const ws = XLSX.utils.json_to_sheet(data, { cellDates: true });
  if (data.length) ws['!autofilter'] = { ref: ws['!ref'] };
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  const headers = data.length ? Object.keys(data[0]) : [];
  headers.forEach((h, c) => {
    const fmt = moneyCols.includes(h) ? '#,##0.00' : dateCols.includes(h) ? 'dd/mm/yyyy' : null;
    if (!fmt) return;
    for (let r = 1; r <= range.e.r; r++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && cell.t === 'n') cell.z = fmt; }
  });
  ws['!cols'] = headers.map((h) => ({ wch: widths[h] || Math.max(10, Math.min(40, h.length + 4)) }));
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
    const k = r.category || 'Perlu Semakan';
    m[k] = m[k] || { 'Kod Akaun': r.category_code || CAT_CODE[k] || '', Category: k, Receipts: 0, 'Total (MYR)': 0 };
    m[k].Receipts++; m[k]['Total (MYR)'] += Number(r.total || 0);
  });
  return Object.values(m).sort((a, b) => b['Total (MYR)'] - a['Total (MYR)']);
}

const REG_MONEY = ['Subjumlah', 'Cukai', 'Jumlah (RM)'];
const REG_W = { Bil: 6, Tarikh: 12, Folder: 10, 'Nama Vendor': 34, 'No. Resit / Transaksi': 22, 'Kod Akaun': 11, Kategori: 40, Penerangan: 40, 'Kaedah Pembayaran': 16, Subjumlah: 12, Cukai: 10, 'Jumlah (RM)': 13, Nota: 30, 'Status Semakan': 28, 'ID Wawa': 10, Sumber: 30 };

export function exportRegister(rows, fmt, base = 'wawa-register') {
  if (!rows.length) throw new Error('EMPTY');
  const data = registerRows(rows);
  if (fmt === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(sheet(data, [], ['Tarikh']));
    downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), base + '.csv');
    return base + '.csv';
  }
  const wb = XLSX.utils.book_new();
  const ws = sheet(data, REG_MONEY, ['Tarikh'], REG_W);
  // total row under the data, as a real Excel formula over the confirmed rows' amounts
  const last = data.length + 1, col = XLSX.utils.encode_col(Object.keys(data[0]).indexOf('Jumlah (RM)'));
  XLSX.utils.sheet_add_aoa(ws, [['', '', '', 'JUMLAH (semua baris)']], { origin: 'A' + (last + 2) });
  ws[col + (last + 2)] = { t: 'n', v: Math.round(rows.reduce((a, r) => a + Number(r.total || 0), 0) * 100) / 100, f: `SUBTOTAL(9,${col}2:${col}${last})`, z: '#,##0.00' };
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: last + 1, c: Object.keys(data[0]).length - 1 } });
  XLSX.utils.book_append_sheet(wb, ws, 'Master Register');
  XLSX.utils.book_append_sheet(wb, sheet(monthlySummary(rows), ['ANIS (MYR)', 'FIRDAUS (MYR)', 'Total (MYR)'], []), 'Ringkasan bulanan');
  XLSX.utils.book_append_sheet(wb, sheet(categorySummary(rows), ['Total (MYR)'], [], { Category: 32 }), 'Mengikut kategori');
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

// ---- Backup: one ZIP with all records (text), including Recently Deleted ones. ----
// Files: only old records that still have a stored file (v1.x). Rev3 has no file storage, so these are listed, not restored.
export async function createBackup(onProgress) {
  const receipts = await fetchAll('wawa_receipts');
  const texts = await fetchAll('wawa_receipt_text', '*', 'created_at', true);
  const items = await fetchAll('wawa_line_items', '*', 'id', true);
  const categories = await fetchAll('wawa_categories', '*', 'sort', true);
  const activity = await fetchAll('wawa_activity', '*', 'created_at', true);
  const { data: settings } = await supabase.from('wawa_settings').select('*');
  const zip = new JSZip();
  const missing = [];
  const withFile = receipts.filter((r) => r.file_path);
  let done = 0;
  for (const r of withFile) {
    const { data: blob } = await supabase.storage.from(BUCKET).download(r.file_path);
    if (blob) zip.file('files/' + r.file_path, blob); else missing.push(r.receipt_no);
    onProgress?.(++done, withFile.length);
  }
  const manifest = {
    app: 'wawa-receipt-vault', version: 3, created_at: new Date().toISOString(),
    counts: { receipts: receipts.length, deleted: receipts.filter((r) => r.deleted_at).length, ocr_texts: texts.length, files: withFile.length - missing.length },
    missing_files: missing,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('data/receipts.json', JSON.stringify(receipts));
  zip.file('data/receipt_text.json', JSON.stringify(texts));
  zip.file('data/line_items.json', JSON.stringify(items));
  zip.file('data/categories.json', JSON.stringify(categories));
  zip.file('data/activity.json', JSON.stringify(activity));
  zip.file('data/settings.json', JSON.stringify(settings || []));
  const blob = await zip.generateAsync({ type: 'blob' });
  const name = `wawa-backup-${new Date().toISOString().slice(0, 10)}.zip`;
  downloadBlob(blob, name);
  return { name, ...manifest.counts, missing };
}

// Reads and checks a backup file. Nothing is written here. Versions 1 to 3 are accepted.
export async function readBackup(file) {
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch (e) { throw new Error('INVALID'); }
  const read = async (p) => { const f = zip.file(p); if (!f) throw new Error('INVALID'); return JSON.parse(await f.async('string')); };
  const manifest = await read('manifest.json');
  if (manifest.app !== 'wawa-receipt-vault' || ![1, 2, 3].includes(manifest.version)) throw new Error('INVALID');
  const data = {
    receipts: await read('data/receipts.json'),
    receipt_text: zip.file('data/receipt_text.json') ? await read('data/receipt_text.json') : [],   // not in v1/v2 backups
    line_items: await read('data/line_items.json'), categories: await read('data/categories.json'),
    activity: await read('data/activity.json'), settings: await read('data/settings.json'),
  };
  if (!Array.isArray(data.receipts) || data.receipts.some((r) => !r.id || !r.receipt_no || !FOLDERS.includes(r.folder))) throw new Error('INVALID');
  if (new Set(data.receipts.map((r) => r.id)).size !== data.receipts.length) throw new Error('INVALID');
  const files = data.receipts.filter((r) => r.file_path && zip.file('files/' + r.file_path)).length;
  return { zip, manifest, data, files };
}
