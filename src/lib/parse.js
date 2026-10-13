// Rule-based field extraction from OCR lines. Never invents values: a field is null unless a matching
// pattern was found, and anything read with low OCR confidence is listed in `uncertain`.

const MONTHS = { jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogo: 8, ogs: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12 };
const LOW = 85; // below this OCR confidence a value is always marked uncertain

const AMT = /(-?\d{1,3}(?:,\d{3})*|-?\d+)[.,](\d{2})(?!\d)/g;
function amounts(text) {
  const s = text.replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0').replace(/(?<=\d)\s+(?=\.\d{2}\b)/g, '');
  const out = [];
  let m; AMT.lastIndex = 0;
  while ((m = AMT.exec(s))) out.push(Math.abs(parseFloat(m[1].replace(/,/g, '') + '.' + m[2])));
  return out.filter((n) => n > 0 && n < 1000000);
}
const lineConf = (l, pattern) => {
  if (!l.words?.length) return l.conf;
  const ws = l.words.filter((w) => pattern.test(w.text));
  return ws.length ? Math.min(...ws.map((w) => w.conf)) : l.conf;
};

function validDate(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function findDate(lines) {
  const cands = [];
  lines.forEach((l, i) => {
    const t = l.text;
    const labelled = /\b(date|tarikh|tkh)\b/i.test(t) || /\b(date|tarikh)\b/i.test(lines[i - 1]?.text || '');
    let m;
    const re1 = /\b(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{2}|\d{4})\b/g;
    while ((m = re1.exec(t))) { const v = validDate(+m[3], +m[2], +m[1]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/), i }); }
    const re2 = /\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g;
    while ((m = re2.exec(t))) { const v = validDate(+m[1], +m[2], +m[3]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/), i }); }
    const re3 = /\b(\d{1,2})\s*[-\s]?\s*(jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogo|sep|oct|okt|nov|dec|dis)[a-z]*\.?\s*[-,\s]?\s*(\d{2,4})\b/gi;
    while ((m = re3.exec(t))) { const v = validDate(+m[3], MONTHS[m[2].toLowerCase().slice(0, 3)], +m[1]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/), i }); }
  });
  const today = new Date(); const max = new Date(today.getTime() + 2 * 86400000).toISOString().slice(0, 10);
  const ok = cands.filter((c) => c.v >= '2015-01-01' && c.v <= max);
  if (!ok.length) return { value: null, sure: false };
  ok.sort((a, b) => (b.labelled - a.labelled) || (b.conf - a.conf));
  const distinct = new Set(ok.map((c) => c.v));
  return { value: ok[0].v, sure: ok[0].conf >= LOW && distinct.size === 1 };
}

const TOTAL_RE = /(\bgrand\s*total|\btotal\s*(net|nett|amount|amt|due|payable|sales|rm)?|\b[tfl1i]ota[l1i!?]?(?=[\s:]|$)|\bjumlah(\s*besar)?|\bamount\s*(due|payable)|\bnet\s*total|\bnett?\b(?=.*\d[.,]\d{2}))/i;
const NOT_TOTAL = /\b(sub\s*-?\s*total|total\s*(qty|quantity|item|items|disc|discount|tax|sst|gst|saving|savings)|rounding)\b/i;
function findAmount(lines, re, not) {
  const c = [];
  lines.forEach((l, i) => {
    if (!re.test(l.text) || (not && not.test(l.text))) return;
    let a = amounts(l.text);
    let conf = lineConf(l, /\d[.,]\d{2}/);
    if (!a.length && lines[i + 1]) { a = amounts(lines[i + 1].text); conf = lineConf(lines[i + 1], /\d[.,]\d{2}/); }
    if (a.length) c.push({ v: a[a.length - 1], conf, i, strong: /grand|\bnett?\b|due|payable|jumlah\s*besar/i.test(l.text) });
  });
  return c;
}
function findTotal(lines) {
  const c = findAmount(lines, TOTAL_RE, NOT_TOTAL);
  if (!c.length) {
    const paid = findAmount(lines, /\b(cash|tunai|paid|bayar|card|visa|master|tng|e-?wallet)\b/i, /change|baki/i);
    if (paid.length) return { value: paid[0].v, sure: false };
    return { value: null, sure: false };
  }
  const strong = c.filter((x) => x.strong);
  const pick = (strong.length ? strong : c).sort((a, b) => b.i - a.i)[0];
  const distinct = new Set(c.map((x) => x.v.toFixed(2)));
  return { value: pick.v, sure: pick.conf >= LOW && distinct.size === 1 };
}

const INV_LABEL = /\b(invoice|inv|receipt|resit|bill|doc(?:ument)?|[a-z]?\s?ansact\w*\s*(?:ion|ton)?|transaction|txn|trans|ref(?:erence)?|order|slip|cheque)\s*(?:no\.?|number|num|nbr|#)?\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-\/]{3,})/gi;
function findInvoice(lines) {
  const c = [];
  lines.forEach((l) => {
    if (/\b(co\.?\s*no|company|reg|tel|phone|fax|gst\s*id|sst\s*(id|no)|tin)\b/i.test(l.text)) return;
    let m; INV_LABEL.lastIndex = 0;
    while ((m = INV_LABEL.exec(l.text))) {
      const v = m[2].replace(/[.,:!]+$/, '');
      const digits = (v.match(/\d/g) || []).length;
      if (digits < 3) continue;
      const label = m[1].toLowerCase();
      const pri = /invoice|inv|bill|doc/.test(label) ? 3 : /receipt|resit|slip/.test(label) ? 2 : 1;
      c.push({ v, pri, digits, conf: lineConf(l, /\d{3,}/) });
    }
  });
  if (!c.length) return { value: null, sure: false };
  c.sort((a, b) => (b.pri - a.pri) || (b.digits - a.digits) || (b.conf - a.conf));
  const distinct = new Set(c.filter((x) => x.digits >= 6).map((x) => x.v));
  return { value: c[0].v, sure: c[0].conf >= LOW && distinct.size <= 1 };
}

const BRANDS = ['petronas', 'shell', 'caltex', 'bhp', 'petron', 'five petroleum', 'mr diy', 'mr. diy', '7-eleven', '99 speedmart', 'tesco', 'lotus', 'aeon', 'giant', 'mydin', 'econsave', 'kk mart', 'family mart', 'familymart', 'ace hardware', 'ikea', 'lalamove', 'grab', 'touch n go', 'plus', 'tnb', 'tenaga nasional', 'maxis', 'celcom', 'digi', 'unifi', 'tm', 'shopee', 'lazada', 'mcdonald', 'kfc', 'tealive', 'zus', 'sika', 'jotun', 'nippon'];
const BIZ = /\b(sdn\.?\s*bhd|bhd|enterprise|ent\.?|trading|station|stesen|hardware|kedai|restoran|restaurant|cafe|store|mart|supply|supplies|resources|industries|marketing|motor|auto|workshop|building|materials|petroleum)\b/i;
const ADDR = /\b(jalan|jln|lebuhraya|taman|tmn|lorong|lot|km\s*\d+|kampung|kg|persiaran|bandar|seksyen|no\.?\s*\d+)\b|\b\d{5}\b/i;
const NOISE = /\b(tax\s*invoice|invois|receipt|resit|invoice|tel|fax|phone|co\.?\s*no|reg|gst|sst|www|http|email|cashier|kasyer|thank|terima\s*kasih|welcome|selamat|date|time|tarikh|masa|address|alamat)\b/i;
function findMerchant(lines, text) {
  const low = text.toLowerCase();
  const brand = BRANDS.find((b) => new RegExp('\\b' + b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(low));
  const top = lines.slice(0, 8).filter((l) => {
    const letters = (l.text.match(/[A-Za-z]/g) || []).length;
    return letters >= 4 && letters / l.text.replace(/\s/g, '').length > 0.6 && !NOISE.test(l.text) && !ADDR.test(l.text);
  });
  const biz = top.find((l) => BIZ.test(l.text) && l.conf >= 50);
  const pick = biz || top.find((l) => l.conf >= 60) || null;
  const clean = (s) => s.replace(/[^A-Za-z0-9&().,'\- ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (pick) {
    let v = clean(pick.text);
    const brandName = brand && brand.length > 2 ? brand.toUpperCase() : null;
    if (brandName && !v.toLowerCase().includes(brand)) v = brandName + ' — ' + v;
    return { value: v, sure: pick.conf >= 85, brand };
  }
  if (brand) return { value: brand.toUpperCase(), sure: false, brand };
  return { value: null, sure: false, brand: null };
}

function findPayment(text) {
  if (/\b(cash|tunai)\b/i.test(text)) return 'Cash';
  if (/\b(tng|touch\s*'?n\s*go|e-?wallet|grab\s*pay|boost|shopee\s*pay|duitnow|qr\s*pay)\b/i.test(text)) return 'E-wallet';
  if (/\b(visa|master\s*card|mastercard|debit|credit|kad|card|amex|mydebit)\b/i.test(text)) return 'Card';
  if (/\b(fpx|ibg|transfer|online\s*banking|bank\s*in)\b/i.test(text)) return 'Bank transfer';
  return null;
}

const FUEL = /\b(ron\s?9[57]|ron\s?100|diesel|techron|primax|v-?power|euro\s?5|petrol)\b/i;
function findDescription(lines, totalIdx) {
  const fuel = lines.find((l) => FUEL.test(l.text));
  if (fuel) {
    const m = fuel.text.match(/(\d{1,3}[.,]\d{2,3})\s*l\b/i);
    const kind = (fuel.text.match(FUEL) || [''])[0];
    return kind.toUpperCase().replace(/\s+/g, ' ') + (m ? ' ' + m[1].replace(',', '.') + ' L' : '');
  }
  const end = totalIdx > 0 ? totalIdx : lines.length;
  const items = lines.slice(0, end).filter((l) => amounts(l.text).length && /[A-Za-z]{3,}/.test(l.text) && !TOTAL_RE.test(l.text) && !NOT_TOTAL.test(l.text) && !/\b(cash|tunai|change|baki|paid|card|visa|rounding)\b/i.test(l.text) && !NOISE.test(l.text) && l.conf >= 60)
    .map((l) => l.text.replace(AMT, '').replace(/\b(rm|x|qty|@)\b/gi, '').replace(/[^A-Za-z0-9 \-/]/g, ' ').replace(/\s+/g, ' ').trim()).filter((s) => s.length >= 3);
  return items.length ? items.slice(0, 3).join(', ').slice(0, 120) : null;
}

const CAT_RULES = [
  ['Petrol and Diesel', /\b(petronas|shell|caltex|bhp|petron|ron\s?9[57]|diesel|techron|primax|v-?power|petrol|minyak)\b/i, 'high'],
  ['Tolls and Parking', /\b(toll|tol|plus\s*malaysia|parking|letak\s*kereta|lpt|duke|smart\s*tag)\b/i, 'high'],
  ['Waterproofing Materials', /\b(waterproof|membrane|sika|bitumen|sealant|kalis\s*air|torch\s*on|primer|coating|polyurethane|pu\s*coat|cementitious)\b/i, 'medium'],
  ['Construction Materials', /\b(cement|simen|sand|pasir|aggregate|batu|brick|bata|concrete|konkrit|plywood|rebar|besi|tile|jubin)\b/i, 'medium'],
  ['Hardware and Supplies', /\b(hardware|pvc|pipe|paip|screw|skru|nail|paku|tape|silicone|glue|gam|bolt)\b/i, 'medium'],
  ['Tools and Equipment', /\b(drill|grinder|bosch|makita|tool|alat|hammer|blade|disc|ladder|tangga)\b/i, 'medium'],
  ['Meals and Refreshments', /\b(restoran|restaurant|cafe|kopitiam|nasi|mee|teh|kopi|makan|food|mamak|kfc|mcdonald|tealive|zus|bakery)\b/i, 'medium'],
  ['Telephone and Internet', /\b(maxis|celcom|digi|unifi|u\s*mobile|yes\s*4g|prepaid|reload|postpaid|internet|broadband)\b/i, 'high'],
  ['Utilities', /\b(tnb|tenaga\s*nasional|air\s*selangor|syabas|indah\s*water|elektrik|electricity|water\s*bill)\b/i, 'high'],
  ['Transport and Delivery', /\b(lalamove|grab\s*express|j&t|poslaju|pos\s*laju|ninja\s*van|courier|delivery|penghantaran|lorry|lori)\b/i, 'medium'],
  ['Vehicle Maintenance', /\b(tyre|tayar|service\s*kereta|workshop|bengkel|engine\s*oil|minyak\s*hitam|battery|bateri|motor\s*parts)\b/i, 'medium'],
  ['Printing and Stationery', /\b(print|cetak|photocopy|fotostat|stationery|alat\s*tulis|binding)\b/i, 'medium'],
  ['Office Supplies', /\b(office|pejabat|paper|kertas|toner|ink|dakwat)\b/i, 'low'],
  ['Bank Charges', /\b(bank\s*charge|service\s*charge\s*bank|caj\s*bank)\b/i, 'medium'],
  ['Travel and Accommodation', /\b(hotel|homestay|inn|lodging|penginapan|airasia|flight)\b/i, 'medium'],
];
function findCategory(text, names) {
  for (const [cat, re, conf] of CAT_RULES) if (re.test(text) && names.includes(cat)) return { value: cat, conf };
  return { value: 'Uncategorized', conf: 'low' };
}

export function parseReceipt(lines, categoryNames = []) {
  const text = lines.map((l) => l.text).join('\n');
  const total = findTotal(lines);
  const totalIdx = lines.findIndex((l) => TOTAL_RE.test(l.text) && !NOT_TOTAL.test(l.text));
  const sub = findAmount(lines, /\bsub\s*-?\s*total\b/i)[0];
  const tax = findAmount(lines, /\b(sst|gst|service\s*tax|sales\s*tax|tax|cukai)\b/i, /tax\s*invoice|invois\s*cukai|incl|inclusive|termasuk|\bid\b|reg/i)[0];
  const disc = findAmount(lines, /\b(discount|diskaun|disc|subsidy|subsidi|rebate|rebat|voucher|baucar)\b/i)[0];
  const date = findDate(lines);
  const inv = findInvoice(lines);
  const merch = findMerchant(lines, text);
  const cat = findCategory(text, categoryNames);
  const values = {
    receipt_date: date.value, merchant: merch.value, invoice_no: inv.value, description: findDescription(lines, totalIdx),
    subtotal: sub ? sub.v : null, tax: tax ? tax.v : null, discount: disc ? disc.v : null, total: total.value, payment_method: findPayment(text),
  };
  const uncertain = [];
  if (values.total !== null && !total.sure) uncertain.push('total');
  if (values.receipt_date && !date.sure) uncertain.push('receipt_date');
  if (values.invoice_no && !inv.sure) uncertain.push('invoice_no');
  if (values.merchant && !merch.sure) uncertain.push('merchant');
  if (sub && sub.conf < LOW) uncertain.push('subtotal');
  if (tax && tax.conf < LOW) uncertain.push('tax');
  if (disc && disc.conf < LOW) uncertain.push('discount');
  const mean = lines.length ? lines.reduce((a, l) => a + l.conf, 0) / lines.length : 0;
  const sumOk = values.subtotal === null || values.total === null || Math.abs(values.subtotal + (values.tax || 0) - (values.discount || 0) - values.total) <= 0.05;
  let reason = 'confirm';
  if (text.replace(/\s/g, '').length < 25 || mean < 40) reason = 'ocr_low';
  else if (values.total === null || uncertain.includes('total')) reason = 'total_unclear';
  else if (!values.receipt_date || uncertain.includes('receipt_date')) reason = 'date_missing';
  else if (!values.merchant) reason = 'merchant_missing';
  else if (!sumOk) reason = 'amounts_mismatch';
  else if (cat.conf === 'low') reason = 'cat_uncertain';
  else if (uncertain.length) reason = 'uncertain';
  return { values, uncertain, category: cat.value, categoryConfidence: cat.conf, reason, meanConfidence: Math.round(mean) };
}
