import { isLegacyCat } from './format';
export const EMPTY_FILTERS = { q: '', month: '', from: '', to: '', cat: '', status: '', pay: '', project: '', merchant: '', folder: '', sortKey: 'date', sortDir: -1, view: 'cards', page: 30 };

export function applyFilters(rows, f) {
  const q = f.q.trim().toLowerCase();
  const out = rows.filter((r) => {
    if (q && ![r.merchant, r.invoice_no, r.description, r.notes, r.receipt_no].join(' ').toLowerCase().includes(q)) return false;
    if (f.month && !(r.receipt_date || '').startsWith(f.month)) return false;
    if (f.from && (!r.receipt_date || r.receipt_date < f.from)) return false;
    if (f.to && (!r.receipt_date || r.receipt_date > f.to)) return false;
    if (f.cat === '__legacy') { if (!isLegacyCat(r.category)) return false; }
    else if (f.cat === '__none') { if (r.category) return false; }
    else if (f.cat && r.category !== f.cat) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.pay && r.payment_method !== f.pay) return false;
    if (f.merchant && r.merchant !== f.merchant) return false;
    if (f.folder && r.folder !== f.folder) return false;
    if (f.project === '__none' && r.project) return false;
    if (f.project && f.project !== '__none' && r.project !== f.project) return false;
    return true;
  });
  const d = f.sortDir;
  out.sort((a, b) => {
    let x, y;
    if (f.sortKey === 'amount') { x = Number(a.total || 0); y = Number(b.total || 0); }
    else if (f.sortKey === 'merchant') { x = (a.merchant || '~').toLowerCase(); y = (b.merchant || '~').toLowerCase(); }
    else { x = a.receipt_date || a.uploaded_at.slice(0, 10); y = b.receipt_date || b.uploaded_at.slice(0, 10); }
    return x < y ? -d : x > y ? d : 0;
  });
  return out;
}
export const hasFilters = (f) => !!(f.q || f.month || f.from || f.to || f.cat || f.status || f.pay || f.project || f.merchant || f.folder);
