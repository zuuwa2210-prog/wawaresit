import { supabase } from './supabase';

// Restore and Recently Deleted. Every change goes through the wawa_* functions in Rev3.
// The app never upserts, inserts or deletes history rows directly (Rev3 grants do not allow it).

// Limits enforced by the Rev3 functions.
export const RECEIPT_BATCH = 500;
export const ITEM_BATCH = 4000;      // wawa_restore_add_missing accepts up to 5000 line items per call
export const ACTIVITY_BATCH = 5000;

// Supabase errors are plain objects. Turn them into Error objects so the screens can show error.message.
const must = ({ data, error }) => {
  if (error) throw error instanceof Error ? error : Object.assign(new Error(error.message || String(error)), { code: error.code });
  return data;
};

// The user must type the WR number exactly (the Rev3 functions trim it and compare it).
export const confirmMatches = (receiptNo, typed) => !!receiptNo && String(typed ?? '').trim() === receiptNo;

// Compare a backup with the register. Nothing is written.
export async function previewRestore(receipts) {
  return must(await supabase.rpc('wawa_restore_preview', { p_receipts: receipts }));
}

// Group the backup into calls. A receipt's line items must go in the same call as the receipt,
// because the function only attaches items to records it adds in that call.
function planBatches(data) {
  const itemsBy = new Map();
  (data.line_items || []).forEach((x) => { if (!itemsBy.has(x.receipt_id)) itemsBy.set(x.receipt_id, []); itemsBy.get(x.receipt_id).push(x); });
  const batches = [];
  let cur = null;
  for (const r of data.receipts) {
    const n = (itemsBy.get(r.id) || []).length;
    if (!cur || cur.receipts.length >= RECEIPT_BATCH || (cur.items + n > ITEM_BATCH && cur.receipts.length)) {
      cur = { receipts: [], ids: new Set(), items: 0 };
      batches.push(cur);
    }
    cur.receipts.push(r); cur.ids.add(r.id); cur.items += n;
  }
  return { batches, itemsBy };
}

// Add missing records only. Existing records (same id, same WR number or same source page) are never changed or deleted.
// Returns what happened, so the user can see it.
export async function addMissing(data, onProgress) {
  const { batches, itemsBy } = planBatches(data);
  const batchOf = new Map();
  batches.forEach((b, i) => b.ids.forEach((id) => batchOf.set(id, i)));
  // History rows go with their record. Rows that do not point to a backup record go with the first call.
  const actBy = batches.map(() => []);
  (data.activity || []).forEach((a) => { const i = batchOf.has(a.receipt_id) ? batchOf.get(a.receipt_id) : 0; actBy[i].push(a); });
  const textsBy = batches.map((b) => (data.receipt_text || []).filter((t) => b.ids.has(t.receipt_id)));

  const out = { added: 0, existing_untouched: 0, conflicts: [], invalid: [], ocr_texts: 0, line_items: 0, activity_imported: 0, duplicate_links: 0 };
  let done = 0;
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    const items = [...b.ids].flatMap((id) => itemsBy.get(id) || []);
    const acts = actBy[i];
    // The first call carries the receipts; extra history chunks follow with an empty receipt list.
    const calls = Math.max(1, Math.ceil(acts.length / ACTIVITY_BATCH));
    for (let k = 0; k < calls; k++) {
      const res = must(await supabase.rpc('wawa_restore_add_missing', {
        p_receipts: k === 0 ? b.receipts : [],
        p_texts: k === 0 ? textsBy[i] : [],
        p_line_items: k === 0 ? items : [],
        p_activity: acts.slice(k * ACTIVITY_BATCH, (k + 1) * ACTIVITY_BATCH),
      }));
      out.added += res.added || 0;
      out.existing_untouched += res.existing_untouched || 0;
      out.conflicts.push(...(res.conflicts || []));
      out.invalid.push(...(res.invalid || []));
      out.ocr_texts += res.ocr_texts || 0;
      out.line_items += res.line_items || 0;
      out.activity_imported += res.activity_imported || 0;
      out.duplicate_links += res.duplicate_links || 0;
    }
    done += b.receipts.length;
    onProgress?.(done, data.receipts.length);
  }
  return out;
}

// Replace one record with its backup version. The WR number must be typed. The current version is kept in history first.
export async function overwriteOne(id, receiptNo, record, typed) {
  if (!confirmMatches(receiptNo, typed)) throw new Error('WAWA_CONFIRMATION_MISMATCH');
  must(await supabase.rpc('wawa_restore_overwrite', { p_id: id, p_record: record, p_confirm: String(typed).trim() }));
}

// Recently Deleted: bring a soft-deleted record back to the register.
export async function restoreDeleted(ids) {
  const n = must(await supabase.rpc('wawa_restore_deleted', { p_ids: ids }));
  if (!n) throw new Error('NOT_RESTORED');
  return n;
}

// Permanent delete. Only for records already in Recently Deleted. The WR number must be typed.
// Rev3 keeps a snapshot in the history before it removes the row.
export async function purgeDeleted(id, receiptNo, typed) {
  if (!confirmMatches(receiptNo, typed)) throw new Error('WAWA_CONFIRMATION_MISMATCH');
  must(await supabase.rpc('wawa_purge_receipt', { p_id: id, p_confirm: String(typed).trim() }));
}
