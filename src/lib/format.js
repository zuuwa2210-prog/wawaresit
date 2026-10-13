export const MON = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ms: ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'],
};
export const MONL = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ms: ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'],
};
export const BULAN = ['01_Januari', '02_Februari', '03_Mac', '04_April', '05_Mei', '06_Jun', '07_Julai', '08_Ogos', '09_September', '10_Oktober', '11_November', '12_Disember'];
export const FOLDERS = ['ANIS', 'FIRDAUS'];
export const PAYS = ['Cash', 'Bank transfer', 'Card', 'E-wallet', 'Unknown'];
export const COUNTED = (s) => s === 'completed' || s === 'verified';
export const MONEY_FIELDS = ['subtotal', 'tax', 'discount', 'total'];

export const money = (n) => (n === null || n === undefined || n === '' || isNaN(n))
  ? '—'
  : 'RM ' + Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const klDate = (d = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
export const klMonth = (d = new Date()) => klDate(d).slice(0, 7);
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export function fmtDate(iso, lang, long) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return d + ' ' + (long ? MONL : MON)[lang][m - 1] + ' ' + y;
}
export function fmtMonth(ym, lang) {
  const [y, m] = ym.split('-').map(Number);
  return MONL[lang][m - 1] + ' ' + y;
}
export function fmtTime(ts, lang) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day} ${MON[lang][Number(p.month) - 1]} ${p.hour}:${p.minute}`;
}

export const fill = (s, o) => String(s).replace(/\{(\w+)\}/g, (_, k) => (o[k] !== undefined ? o[k] : ''));

export const sanitize = (s) => (s || 'Unknown').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'Unknown';

export const extOf = (path) => (path.split('.').pop() || 'jpg').toLowerCase();

// Final storage key: FOLDER/YYYY/MM_Bulan/YYYY-MM-DD_Merchant_WR-00001.ext
export function pathFor(r, folder = r.folder) {
  const d = r.receipt_date || klDate(r.uploaded_at || Date.now());
  return `${folder}/${d.slice(0, 4)}/${BULAN[Number(d.slice(5, 7)) - 1]}/${d}_${sanitize(r.merchant)}_${r.receipt_no}.${extOf(r.file_path)}`;
}
export const isPending = (path) => /^[A-Z]+\/_pending\//.test(path || '');
