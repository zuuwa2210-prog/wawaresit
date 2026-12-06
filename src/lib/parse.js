// Rule-based receipt reading from OCR / PDF text lines. Free, local, no AI service.
// Never invents values: a field is null unless a matching pattern was found; anything read with low OCR
// confidence, or with several possible values, is listed in `uncertain` and the record goes to review.

const MONTHS = { jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogo: 8, ogs: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12 };
const LOW = 85; // below this OCR confidence a value is always marked uncertain

// Amounts keep exactly the two decimals printed. Nothing is rounded or adjusted.
const AMT = /(-?\d{1,3}(?:,\d{3})+|-?\d+)[.,](\d{2})(?!\d)/g;
function amounts(text) {
  const s = text.replace(/(?<=\d)[Oo]|[Oo](?=\d)/g, '0').replace(/(?<=\d)\s+(?=[.,]\d{2}\b)/g, '');
  const out = [];
  let m; AMT.lastIndex = 0;
  while ((m = AMT.exec(s))) out.push(Math.abs(Number(m[1].replace(/,/g, '') + '.' + m[2])));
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
    if (/\b(exp|expiry|valid|sah\s*hingga|luput)\b/i.test(t)) return; // card expiry etc.
    const labelled = /\b(date|tarikh|tkh)\b/i.test(t) || /\b(date|tarikh)\b/i.test(lines[i - 1]?.text || '');
    let m;
    const re1 = /\b(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2})\b/g;
    while ((m = re1.exec(t))) { const v = validDate(+m[3], +m[2], +m[1]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/) }); }
    const re2 = /\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g;
    while ((m = re2.exec(t))) { const v = validDate(+m[1], +m[2], +m[3]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/) }); }
    const re3 = /\b(\d{1,2})\s*[-\s]?\s*(jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogo|sep|oct|okt|nov|dec|dis)[a-z]*\.?\s*[-,\s]?\s*(\d{4}|\d{2})\b/gi;
    while ((m = re3.exec(t))) { const v = validDate(+m[3], MONTHS[m[2].toLowerCase().slice(0, 3)], +m[1]); if (v) cands.push({ v, labelled, conf: lineConf(l, /\d/) }); }
  });
  const max = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const ok = cands.filter((c) => c.v >= '2015-01-01' && c.v <= max);
  if (!ok.length) return { value: null, sure: false };
  ok.sort((a, b) => (b.labelled - a.labelled) || (b.conf - a.conf));
  return { value: ok[0].v, sure: ok[0].conf >= LOW && new Set(ok.map((c) => c.v)).size === 1 };
}

export const TOTAL_RE = /(\bgrand\s*total|\btotal\s*(net|nett|amount|amt|due|payable|sales|rm|incl\w*)?|\b[tfl1i]ota[l1i!?]?(?=[\s:]|$)|\bjumlah(\s*besar|\s*bayaran|\s*keseluruhan)?|\bamount\s*(due|payable)|\bnet\s*total|\bnett?\b(?=.*\d[.,]\d{2}))/i;
const NOT_TOTAL = /\b(sub\s*-?\s*total|total\s*(qty|quantity|item|items|disc\w*|tax|sst|gst|saving\w*|point\w*|pts)|jumlah\s*(kecil|item|kuantiti)|rounding|pembundaran|cash|tunai|change|baki|tendered|diterima|received|paid\s*amount|balance|point|mata\s*ganjaran)\b/i;
function amountsAt(lines, re, not) {
  const c = [];
  lines.forEach((l, i) => {
    if (!re.test(l.text) || (not && not.test(l.text))) return;
    let a = amounts(l.text), conf = lineConf(l, /\d[.,]\d{2}/);
    if (!a.length && lines[i + 1] && !TOTAL_RE.test(lines[i + 1].text)) { a = amounts(lines[i + 1].text); conf = lineConf(lines[i + 1], /\d[.,]\d{2}/); }
    if (a.length) c.push({ v: a[a.length - 1], conf, i, text: l.text, strong: /grand|\bnett?\b|due|payable|jumlah\s*(besar|bayaran|keseluruhan)/i.test(l.text) });
  });
  return c;
}
function findTotal(lines) {
  const c = amountsAt(lines, TOTAL_RE, NOT_TOTAL);
  const cash = amountsAt(lines, /\b(cash|tunai|tendered|diterima|received)\b/i, /change|baki/i)[0];
  const change = amountsAt(lines, /\b(change|baki)\b/i)[0];
  const cands = c.map((x) => ({ amount: x.v, label: x.text.replace(AMT, '').replace(/\s+/g, ' ').trim().slice(0, 40), conf: x.conf }));
  if (cash && change && cash.v - change.v > 0) cands.push({ amount: Math.round((cash.v - change.v) * 100) / 100, label: 'cash − change', conf: Math.min(cash.conf, change.conf) });
  const distinct = [...new Set(cands.map((x) => x.amount.toFixed(2)))];
  if (!c.length) return { value: null, sure: false, candidates: cands, idx: -1 };
  const strong = c.filter((x) => x.strong);
  const pick = (strong.length ? strong : c).sort((a, b) => b.i - a.i)[0];
  return { value: pick.v, sure: pick.conf >= LOW && distinct.length === 1, candidates: distinct.length > 1 ? cands : [], idx: pick.i };
}

// Receipt / invoice / transaction no. Only taken from a labelled line, never from card, phone, terminal,
// approval or bank reference numbers.
const INV_LABEL = /\b(invoice|inv|receipt|resit|bill|doc(?:ument)?|[a-z]?\s?ansact\w*\s*(?:ion|ton)?|transaction|txn|trans|order|slip|no\.?\s*siri|cheque)\s*(?:no\.?|number|num|nbr|#)?\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-\/]{3,})/gi;
const NOT_INV = /\b(co\.?\s*no|company|reg(istration)?|tel|phone|h\/?p|fax|gst\s*id|sst\s*(id|no|reg)|tin|card|kad|visa|master|debit|credit|tid|mid|terminal|approval|appr|auth\w*|trace|stan|batch|rrn|aid|acc(ount)?|akaun|bank\s*ref|ref\s*bank|fpx|ibg)\b/i;
function findInvoice(lines) {
  const c = [];
  lines.forEach((l) => {
    if (NOT_INV.test(l.text)) return;
    let m; INV_LABEL.lastIndex = 0;
    while ((m = INV_LABEL.exec(l.text))) {
      const v = m[2].replace(/[.,:!]+$/, '');
      const digits = (v.match(/\d/g) || []).length;
      if (digits < 3 || /^[*xX]+\d+$/.test(v)) continue;
      const label = m[1].toLowerCase();
      const pri = /invoice|inv|bill|doc/.test(label) ? 3 : /receipt|resit|slip|siri/.test(label) ? 2 : 1;
      c.push({ v, pri, digits, conf: lineConf(l, /\d{3,}/) });
    }
  });
  if (!c.length) return { value: null, sure: false };
  c.sort((a, b) => (b.pri - a.pri) || (b.digits - a.digits) || (b.conf - a.conf));
  const distinct = new Set(c.filter((x) => x.digits >= 6).map((x) => x.v));
  return { value: c[0].v, sure: c[0].conf >= LOW && distinct.size <= 1 };
}

const BRANDS = ['petronas', 'shell', 'caltex', 'bhp', 'petron', 'five petroleum', 'mr diy', 'mr. diy', '7-eleven', '99 speedmart', 'tesco', 'lotus', 'aeon', 'giant', 'mydin', 'econsave', 'kk mart', 'family mart', 'familymart', 'ace hardware', 'ikea', 'lalamove', 'grab', 'touch n go', 'tnb', 'tenaga nasional', 'maxis', 'celcom', 'digi', 'unifi', 'shopee', 'lazada', 'mcdonald', 'kfc', 'tealive', 'zus', 'sika', 'jotun', 'nippon', 'bosch', 'makita'];
const BIZ = /\b(sdn\.?\s*bhd|bhd|enterprise|ent\.?|trading|station|stesen|hardware|kedai|restoran|restaurant|cafe|store|mart|supply|supplies|resources|industries|marketing|motor|auto|workshop|building|materials|petroleum|plt)\b/i;
const ADDR = /\b(jalan|jln|lebuhraya|taman|tmn|lorong|lot|km\s*\d+|kampung|kg|persiaran|bandar|seksyen|no\.?\s*\d+)\b|\b\d{5}\b/i;
const NOISE = /\b(tax\s*invoice|invois|receipt|resit|invoice|tel|fax|phone|co\.?\s*no|reg|gst|sst|www|http|email|cashier|kasyer|thank|terima\s*kasih|welcome|selamat|date|time|tarikh|masa|address|alamat)\b/i;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function findMerchant(lines, text) {
  const low = text.toLowerCase();
  const brand = BRANDS.find((b) => new RegExp('\\b' + escRe(b) + '\\b').test(low));
  const top = lines.slice(0, 8).filter((l) => {
    const letters = (l.text.match(/[A-Za-z]/g) || []).length;
    return letters >= 4 && letters / l.text.replace(/\s/g, '').length > 0.6 && !NOISE.test(l.text) && !ADDR.test(l.text);
  });
  const biz = top.find((l) => BIZ.test(l.text) && l.conf >= 50);
  const pick = biz || top.find((l) => l.conf >= 60) || null;
  const clean = (s) => s.replace(/[^A-Za-z0-9&().,'\- ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (pick) {
    let v = clean(pick.text);
    if (brand && brand.length > 2 && !v.toLowerCase().includes(brand)) v = brand.toUpperCase() + ' — ' + v;
    return { value: v, sure: pick.conf >= LOW };
  }
  if (brand) return { value: brand.toUpperCase(), sure: false };
  return { value: null, sure: false };
}

function findPayment(text) {
  if (/\b(cash|tunai)\b/i.test(text)) return 'Cash';
  if (/\b(tng|touch\s*'?n\s*go|e-?wallet|grab\s*pay|boost|shopee\s*pay|duitnow|qr\s*pay)\b/i.test(text)) return 'E-wallet';
  if (/\b(visa|master\s*card|mastercard|debit|credit|kad|card|amex|mydebit)\b/i.test(text)) return 'Card';
  if (/\b(fpx|ibg|transfer|online\s*banking|bank\s*in)\b/i.test(text)) return 'Bank transfer';
  return null;
}

const SKIP_ITEM = /\b(cash|tunai|change|baki|paid|card|visa|rounding|pembundaran|tendered|balance|point|tel|fax|gst|sst|tax|cukai|co\.?\s*no|reg|date|tarikh|time|masa|invoice|receipt|resit)\b/i;
function findItems(lines, totalIdx) {
  const end = totalIdx > 0 ? totalIdx : lines.length;
  return lines.slice(0, end)
    .filter((l) => amounts(l.text).length && /[A-Za-z]{3,}/.test(l.text) && !TOTAL_RE.test(l.text) && !NOT_TOTAL.test(l.text) && !SKIP_ITEM.test(l.text) && l.conf >= 55)
    .map((l) => {
      const a = amounts(l.text);
      const description = l.text.replace(AMT, ' ').replace(/\b(rm|x|qty|@|pcs|unit)\b/gi, ' ').replace(/[^A-Za-z0-9 \-/&.]/g, ' ').replace(/\s+/g, ' ').trim();
      return { description, amount: a[a.length - 1] };
    })
    .filter((x) => x.description.length >= 3)
    .slice(0, 30);
}
const FUEL = /\b(ron\s?9[57]|ron\s?100|diesel|techron|primax|v-?power|euro\s?5|petrol)\b/i;
function describe(lines, items) {
  const fuel = lines.find((l) => FUEL.test(l.text));
  if (fuel) {
    const m = fuel.text.match(/(\d{1,3}[.,]\d{2,3})\s*l\b/i);
    return (fuel.text.match(FUEL) || [''])[0].toUpperCase().replace(/\s+/g, ' ') + (m ? ' ' + m[1].replace(',', '.') + ' L' : '');
  }
  return items.length ? items.slice(0, 3).map((i) => i.description).join(', ').slice(0, 120) : null;
}

// ---- Categories: keyword rules (BM + English), weighted by where the word appears, plus vendor history ----
// Keys are the approved category names (see CATEGORIES in format.js).
export const CATEGORY_RULES = [
  ['PETROL', ['petronas', 'shell', 'caltex', 'bhp', 'petron', 'five petroleum', 'ron95', 'ron 95', 'ron97', 'ron 97', 'diesel', 'techron', 'primax', 'v-power', 'petrol', 'minyak petrol', 'bahan api', 'fuel', 'euro 5', 'prepayment', 'pump']],
  ['STAFF MEAL', ['restoran', 'restaurant', 'cafe', 'kafe', 'kopitiam', 'nasi', 'mee', 'mi goreng', 'teh', 'kopi', 'makan', 'food', 'mamak', 'kfc', 'mcdonald', 'tealive', 'zus', 'bakery', 'roti', 'ayam', 'minuman', 'air mineral', 'mineral water', 'drink', 'lunch', 'tengah hari', 'sarapan', 'burger', 'pizza', 'catering']],
  ['PURCHASE OF MATERIALS, TOOLS & HARDWARE', ['hardware', 'simen', 'cement', 'pasir', 'sand', 'batu', 'aggregate', 'bata', 'brick', 'konkrit', 'concrete', 'plywood', 'papan', 'besi', 'rebar', 'jubin', 'tile', 'paip', 'pipe', 'pvc', 'cat ', 'paint', 'skru', 'screw', 'paku', 'nail', 'bolt', 'nut', 'wire', 'dawai', 'silicone', 'gam', 'glue', 'tape', 'building material', 'mr diy', 'ace hardware',
    'waterproof', 'kalis air', 'membrane', 'membran', 'sika', 'bitumen', 'torch on', 'torch-on', 'pu coating', 'polyurethane', 'cementitious', 'sealant', 'primer', 'acrylic coating', 'roof coating', 'aquaproof', 'flintkote', 'crystalline',
    'spanar', 'spanner', 'drill', 'gerudi', 'grinder', 'bosch', 'makita', 'hammer', 'tukul', 'blade', 'mata pisau', 'cutting disc', 'ladder', 'tangga', 'trowel', 'kulir', 'roller', 'brush', 'berus', 'toolbox', 'glove', 'sarung tangan', 'helmet', 'scaffold']],
  ['UPKEEP OF MOTOR VEHICLE', ['tayar', 'tyre', 'tire', 'bateri kereta', 'car battery', 'battery', 'bateri', 'servis', 'service kereta', 'engine oil', 'minyak hitam', 'minyak enjin', 'oil filter', 'brake', 'brek', 'alat ganti', 'spare part', 'workshop', 'bengkel', 'alignment', 'balancing', 'wiper', 'coolant', 'aircond kereta', 'motor parts', 'car wash', 'cuci kereta']],
  ['TOLL & PARKING', ['toll', ' tol ', 'tol plaza', 'plus malaysia', 'parking', 'parkir', 'letak kereta', 'smart tag', 'touch n go', "touch 'n go", 'tng', 'rfid', 'lpt', 'duke', 'sprint', 'besraya']],
  ['WATER & ELECTRICITY', ['tnb', 'tenaga nasional', 'air selangor', 'syabas', 'indah water', 'elektrik', 'electricity', 'water bill', 'bil air', 'bil elektrik', 'sesb', 'saj']],
  ['OFFICE EXPENSES', ['stationery', 'alat tulis', 'print', 'cetak', 'photocopy', 'fotostat', 'kertas', 'paper', 'a4', 'toner', 'ink', 'dakwat', 'pen ', 'stapler', 'office', 'pejabat', 'binding']],
  ['TRANSPORTATION', ['lalamove', 'grab express', 'j&t', 'poslaju', 'pos laju', 'ninja van', 'courier', 'kurier', 'delivery', 'penghantaran', 'transport', 'lori sewa', 'lorry', 'grab car', 'e-hailing', 'teksi', 'taxi', 'bas ', 'ktm', 'lrt', 'mrt']],
  ['TEL, FAX, H/P AND INTERNET', ['maxis', 'celcom', 'digi', 'unifi', 'u mobile', 'yes 4g', 'prepaid', 'reload', 'top up', 'topup', 'postpaid', 'internet', 'broadband', 'hotlink', 'tune talk', 'fax']],
  ['CRANE/SKYLIFT RENTAL', ['crane', 'kren', 'skylift', 'sky lift', 'boom lift', 'scissor lift', 'lori kren', 'mobile crane', 'gondola']],
  ['ACCOUNTING & TAX FEE', ['accountant', 'akauntan', 'accounting', 'perakaunan', 'audit', 'tax agent', 'ejen cukai', 'tax fee', 'yuran cukai', 'tax filing', 'borang b', 'borang c', 'lhdn', 'bookkeeping']],
  ['SALARIES & WAGES', ['gaji', 'salary', 'salaries', 'wages', 'upah', 'payroll', 'slip gaji', 'pay slip', 'payslip', 'elaun', 'overtime']],
  ['ROAD TAX & INSURANCE', ['road tax', 'roadtax', 'cukai jalan', 'insurans', 'insurance', 'takaful', 'jpj', 'myeg', 'lkm', 'renewal insurance']],
  ['SUMMON & COMPOUND', ['saman', 'summon', 'kompaun', 'compound', 'pdrm', 'denda', 'notis saman']],
  ['ADVERTISEMENT', ['iklan', 'advertisement', 'advertising', 'facebook ads', 'meta ads', 'google ads', 'banner', 'bunting', 'signboard', 'papan tanda', 'flyer', 'risalah', 'mudah.my', 'promosi']],
  ['TRAVELLING & ACCOMODATION', ['hotel', 'homestay', 'inn', 'lodging', 'penginapan', 'airasia', 'malaysia airlines', 'firefly', 'flight', 'tiket penerbangan', 'boarding pass', 'resort', 'agoda', 'booking.com']],
];
const FALLBACK = null; // no confident match → empty category = "Perlu Semakan"
const hits = (text, words) => words.filter((w) => text.includes(w));
export const vendorKey = (s) => String(s || '').toLowerCase().replace(/sdn\.?\s*bhd|bhd|enterprise|trading|plt/g, '').replace(/[^a-z0-9]/g, '').slice(0, 24);

// history: { [vendorKey]: { category, n } } built from the user's confirmed records
export function suggestCategory({ lines, items, merchant }, categoryNames, history = {}) {
  const names = new Set(categoryNames);
  const head = ' ' + [merchant || '', ...lines.slice(0, 6).map((l) => l.text)].join(' ').toLowerCase() + ' ';
  const itemText = ' ' + items.map((i) => i.description).join(' ').toLowerCase() + ' ';
  const all = ' ' + lines.map((l) => l.text).join(' ').toLowerCase() + ' ';
  const scored = CATEGORY_RULES.filter(([c]) => names.has(c)).map(([c, words]) => {
    const hi = hits(itemText, words), hh = hits(head, words), ha = hits(all, words);
    return { c, s: hi.length * 3 + hh.length * 2 + ha.length, words: [...new Set([...hi, ...hh, ...ha])].map((w) => w.trim()) };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  const top = scored[0], second = scored[1];
  // Fuel station selling something other than fuel (engine oil, food): item words win over the vendor name.
  const hist = history[vendorKey(merchant)];
  if (hist && names.has(hist.category)) {
    const strongOther = top && top.c !== hist.category && hits(itemText, CATEGORY_RULES.find(([c]) => c === top.c)[1]).length >= 2;
    if (!strongOther) return { value: hist.category, confidence: 'high', reason: `history:${hist.n}` };
  }
  if (!top) return { value: FALLBACK, confidence: 'low', reason: 'none' };
  const confidence = top.s >= 3 && (!second || second.s * 2 <= top.s) ? 'high' : top.s >= 2 && (!second || second.s < top.s) ? 'medium' : 'low';
  // not confident → leave empty for the user (Perlu Semakan) but keep the hint in the reason
  if (confidence === 'low') return { value: FALLBACK, confidence, reason: 'hint:' + top.c + ':' + top.words.slice(0, 3).join(', ') };
  return { value: top.c, confidence, reason: 'kw:' + top.words.slice(0, 4).join(', ') };
}

export function parseReceipt(lines, categoryNames = [], history = {}) {
  const text = lines.map((l) => l.text).join('\n');
  const total = findTotal(lines);
  const sub = amountsAt(lines, /\b(sub\s*-?\s*total|jumlah\s*kecil)\b/i)[0];
  const tax = amountsAt(lines, /\b(sst|gst|service\s*tax|sales\s*tax|tax|cukai)\b/i, /tax\s*invoice|invois\s*cukai|incl|inclusive|termasuk|\bid\b|reg|no\b|total|jumlah/i)[0];
  const disc = amountsAt(lines, /\b(discount|diskaun|disc|subsidy|subsidi|rebate|rebat|voucher|baucar)\b/i)[0];
  const date = findDate(lines);
  const inv = findInvoice(lines);
  const merch = findMerchant(lines, text);
  const items = findItems(lines, total.idx);
  const cat = suggestCategory({ lines, items, merchant: merch.value }, categoryNames, history);
  const values = {
    receipt_date: date.value, merchant: merch.value, invoice_no: inv.value, description: describe(lines, items),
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
  if (cat.confidence === 'low') uncertain.push('category');
  const mean = lines.length ? lines.reduce((a, l) => a + l.conf, 0) / lines.length : 0;
  const sumOk = values.subtotal === null || values.total === null || Math.abs(values.subtotal + (values.tax || 0) - (values.discount || 0) - values.total) <= 0.05;
  let reason = 'confirm';
  if (text.replace(/\s/g, '').length < 25 || mean < 40) reason = 'ocr_low';
  else if (values.total === null || uncertain.includes('total')) reason = 'total_unclear';
  else if (!values.receipt_date || uncertain.includes('receipt_date')) reason = 'date_missing';
  else if (!values.merchant || uncertain.includes('merchant')) reason = 'merchant_missing';
  else if (!sumOk) reason = 'amounts_mismatch';
  else if (cat.confidence === 'low') reason = 'cat_uncertain';
  else if (uncertain.length) reason = 'uncertain';
  return { values, uncertain, items, amountCandidates: total.candidates, category: cat.value, categoryConfidence: cat.confidence, categoryReason: cat.reason, reason, meanConfidence: Math.round(mean) };
}

// ---- Find the receipts inside a multi-page PDF ----
// A page may hold several receipts (CamScanner page with 2-3 slips), and one receipt may run over two pages.
// Split rule: after a TOTAL line, a later header line (business name / "tax invoice" / "receipt") starts a new receipt.
// Merge rule: a page with no total followed by a page with no header is treated as one receipt.
// Every split or merge is flagged so the user checks it.
const HEADER = (l) => BIZ.test(l.text) || /\b(tax\s*invoice|invois\s*cukai|official\s*receipt|resit\s*rasmi|cash\s*(sale|bill)|receipt|resit)\b/i.test(l.text) || BRANDS.some((b) => l.text.toLowerCase().includes(b));
const hasTotal = (ls) => ls.some((l) => TOTAL_RE.test(l.text) && !NOT_TOTAL.test(l.text) && amounts(l.text).length);
const hasHeader = (ls) => ls.slice(0, 6).some(HEADER);

export function splitReceipts(pages) {
  const segs = [];
  for (const p of pages) {
    if (p.error || !p.lines?.length || p.lines.map((l) => l.text).join('').replace(/\s/g, '').length < 25) continue;
    const parts = [];
    let cur = [], seenTotal = false;
    p.lines.forEach((l, i) => {
      if (seenTotal && HEADER(l) && cur.length >= 3 && !TOTAL_RE.test(l.text)) {
        const rest = p.lines.slice(i, i + 25);
        if (hasTotal(rest) || rest.length >= 6) { parts.push(cur); cur = []; seenTotal = false; }
      }
      cur.push(l);
      if (TOTAL_RE.test(l.text) && !NOT_TOTAL.test(l.text) && amounts(l.text).length) seenTotal = true;
    });
    if (cur.length) parts.push(cur);
    parts.forEach((lines, k) => segs.push({ pages: [p.page], segment: k + 1, lines, confidence: p.confidence, rotation: p.rotation, source: p.source, note: parts.length > 1 ? 'multi' : null }));
  }
  // merge continuation pages
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && prev.pages[prev.pages.length - 1] === s.pages[0] - 1 && s.segment === 1 && !hasTotal(prev.lines) && !hasHeader(s.lines)) {
      prev.lines = [...prev.lines, ...s.lines];
      prev.pages = [...prev.pages, ...s.pages];
      prev.confidence = Math.round((prev.confidence + s.confidence) / 2);
      prev.note = 'merged';
      continue;
    }
    out.push({ ...s });
  }
  return out;
}
