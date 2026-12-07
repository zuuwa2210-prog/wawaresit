const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
const BASE = process.env.WAWA_URL || 'http://localhost:8766/index.html';
const CAT = 'PURCHASE OF MATERIALS, TOOLS & HARDWARE';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const draft = (id, merchant) => ({
  id, local: true, folder: 'ANIS', status: 'review', review_reason: null,
  receipt_no: null, receipt_date: '2026-12-01', invoice_no: 'INV-1', category: CAT, merchant, description: null, notes: null,
  subtotal: null, tax: null, discount: null, total: 10, payment_method: 'Cash', currency: 'MYR', project: null,
  category_confidence: 'high', category_reason: 'kw:test', confidence: 'high', items: [], amount_candidates: [],
  field_sources: {}, original_values: { receipt_date: '2026-12-01', merchant, total: 10, category: CAT }, printed_values: {},
  conflicts: [], handwritten_values: null, has_handwriting: false, duplicate_of: null, error_message: null,
  source_name: 'r1.jpg', source_hash: 'hash-' + id, source_pages: '1', source_segment: 1, file_mime: 'image/jpeg', file_size: 10,
  fileKey: 'hash-' + id, hasFile: false,
  extraction: { engine: 'tesseract.js', ocr_confidence: 90, rotation: 0, uncertain_fields: [], text: 'SHELL STATION\nTOTAL 10.00' },
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
});

// Recording Supabase fake, runs inside the page. It stores every write so the test can check it.
const FAKE = () => {
  const rows = [];
  let seq = 0;
  const log = (e) => window.__writes.push(e);
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => {} },
    rpc: async (fn, args) => { if (fn === 'wawa_is_member') return { data: true }; log({ op: 'rpc', fn, args }); return { data: 1, error: null }; },
    channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {},
    storage: { from() { return { remove: async () => ({}), move: async () => ({ error: null }) }; } },
    functions: { invoke: async () => ({ data: null, error: { message: 'AI not used in this test' } }) },
    from(table) {
      const st = { op: 'select', payload: null, single: false };
      const b = {
        select() { return b; }, order() { return b; }, range() { return b; }, limit() { return b; },
        insert(p) { st.op = 'insert'; st.payload = p; return b; },
        update(p) { st.op = 'update'; st.payload = p; return b; },
        upsert(p) { st.op = 'upsert'; st.payload = p; return b; },
        eq() { return b; }, neq() { return b; }, in() { return b; }, is() { return b; },
        single() { st.single = true; return b; },
        then(res, rej) { return exec().then(res, rej); },
      };
      function exec() {
        if (st.op === 'insert' && table === 'wawa_receipts') {
          seq++;
          const now = new Date().toISOString();
          const row = { id: 'db' + seq, receipt_no: 'WR-' + String(seq).padStart(5, '0'), deleted_at: null, created_at: now, updated_at: now, uploaded_at: now, ...st.payload };
          rows.push(row); log({ table, op: 'insert', payload: st.payload });
          return Promise.resolve({ data: row, error: null });
        }
        if (st.op === 'insert') { log({ table, op: 'insert', payload: st.payload }); return Promise.resolve({ data: st.payload, error: null }); }
        if (st.op === 'update') { log({ table, op: 'update', payload: st.payload }); return Promise.resolve({ data: rows[0] ?? null, error: null }); }
        if (st.op === 'upsert') return Promise.resolve({ data: null, error: null });
        const data = table === 'wawa_receipts' ? rows : [];
        return Promise.resolve({ data: st.single ? (data[0] ?? null) : data, error: null });
      }
      return b;
    },
  };
};

(async () => {
  const errors = [];
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 1000 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.evaluateOnNewDocument((fakeSrc, seeds) => {
    localStorage.setItem('wawa.lang', 'en');
    window.__writes = [];
    window.__supabaseStub = eval('(' + fakeSrc + ')');
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('wawa.drafts.v1:u1', JSON.stringify(seeds));
      sessionStorage.setItem('seeded', '1');
    }
  }, FAKE.toString(), [draft('d_one', 'SHELL STATION')]);

  const text = () => page.evaluate(() => document.body.innerText);
  const clickText = async (sel, label) => {
    const ok = await page.evaluate((sel, label) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(label));
      if (el) { el.click(); return true; }
      return false;
    }, sel, label);
    if (!ok) throw new Error('control not found: ' + label);
    await sleep(400);
  };
  const results = [];
  const check = (name, cond, extra = '') => results.push([cond ? 'PASS' : 'FAIL', name, extra]);

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.rail', { timeout: 15000 });
  await clickText('.rail button', 'Review');
  let t = await text();
  check('Review lists the local draft', t.includes('SHELL STATION'));
  await clickText('button', 'Check and save');
  await sleep(300);
  t = await text();
  check('Detail shows the device-only notice', t.includes('Saved on this device only'));
  check('Detail labels it as Draft', t.includes('Draft'));
  check('Opening a draft writes nothing to Supabase', (await page.evaluate(() => window.__writes.length)) === 0);

  // refresh before confirm: the draft must still be there
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.rail', { timeout: 15000 });
  await clickText('.rail button', 'Review');
  check('Draft survives a page refresh', (await text()).includes('SHELL STATION'));

  // confirm
  await clickText('button', 'Check and save');
  await clickText('button', 'Confirm and save');
  await sleep(1200);
  const writes = await page.evaluate(() => window.__writes);
  const reg = writes.filter((w) => w.table === 'wawa_receipts' && w.op === 'insert');
  check('Confirm inserts exactly one register row', reg.length === 1, JSON.stringify(reg.map((w) => w.payload && w.payload.status)));
  check('Inserted row has status "confirmed"', !!reg[0] && reg[0].payload.status === 'confirmed');
  check('OCR text stored in its own table', writes.some((w) => w.table === 'wawa_receipt_text'));
  check('No write uses status review/verified/duplicate', writes.every((w) => !w.payload || !w.payload.status || w.payload.status === 'confirmed'));
  const left = await page.evaluate(() => localStorage.getItem('wawa.drafts.v1:u1'));
  check('Draft removed from this device after confirm', left === '[]', String(left));

  // two drafts after a refresh are both listed
  await page.evaluate((d) => { localStorage.setItem('wawa.drafts.v1:u1', JSON.stringify(d)); }, [draft('d_a', 'ALPHA SHOP'), draft('d_b', 'BETA SHOP')]);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.rail', { timeout: 15000 });
  await clickText('.rail button', 'Review');
  t = await text();
  check('Two drafts after refresh are both listed', t.includes('ALPHA SHOP') && t.includes('BETA SHOP'));

  console.log(results.map((r) => r.join('  ')).join('\n'));
  console.log('\nJS errors:', errors.length ? errors.join('\n') : 'none');
  await browser.close();
  const fails = results.filter((r) => r[0] === 'FAIL').length;
  process.exit(fails || errors.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(2); });
