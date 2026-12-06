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
export const PAYS = ['Cash', 'Bank Transfer', 'Card', 'E-Wallet', 'Unknown'];
// Rev3 statuses that count in totals. 'verified' and 'completed' are legacy words for 'confirmed'.
export const CONFIRMED_STATUSES = ['confirmed', 'verified', 'completed'];
export const COUNTED = (s) => CONFIRMED_STATUSES.includes(s);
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


// The only expense categories that can be selected (account code + name, exactly as approved).
// EPF, SOCSO, OWNER SALARY and DEPRECIATION OF FIXED ASSETS are deliberately not included.
// An empty category means "Perlu Semakan" (not decided yet); it is not an account code.
export const CATEGORIES = [
  { code: '6010/0000', name: 'PURCHASE OF MATERIALS, TOOLS & HARDWARE' },
  { code: '9010/0001', name: 'SALARIES & WAGES' },
  { code: '9020/0001', name: 'WATER & ELECTRICITY' },
  { code: '9020/0002', name: 'TEL, FAX, H/P AND INTERNET' },
  { code: '9020/0005', name: 'TOLL & PARKING' },
  { code: '9020/0006', name: 'PETROL' },
  { code: '9020/0007', name: 'UPKEEP OF MOTOR VEHICLE' },
  { code: '9020/0008', name: 'OFFICE EXPENSES' },
  { code: '9020/0011', name: 'STAFF MEAL' },
  { code: '9020/0012', name: 'ROAD TAX & INSURANCE' },
  { code: '9020/0013', name: 'CRANE/SKYLIFT RENTAL' },
  { code: '9020/0015', name: 'ACCOUNTING & TAX FEE' },
  { code: '9020/0018', name: 'SUMMON & COMPOUND' },
  { code: '9040/0001', name: 'ADVERTISEMENT' },
  { code: '9040/0002', name: 'TRAVELLING & ACCOMODATION' },
  { code: '9040/0003', name: 'TRANSPORTATION' },
];
export const CAT_NAMES = CATEGORIES.map((c) => c.name);
export const CAT_CODE = Object.fromEntries(CATEGORIES.map((c) => [c.name, c.code]));
export const isApproved = (name) => !!name && name in CAT_CODE;
export const isLegacyCat = (name) => !!name && !(name in CAT_CODE);
export const catLabel = (name) => (!name ? '' : CAT_CODE[name] ? CAT_CODE[name] + ' — ' + name : name);
