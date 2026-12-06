// Browser test: Recently Deleted (restore, permanent delete with WR number) and Backup restore (check, add missing, overwrite).
// The Supabase client is a recording fake that mirrors the Rev3 RPC names and rules. It is NOT the real database.
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const JSZip = require(process.env.JSZIP_JS || 'jszip');
const BASE = process.env.WAWA_URL;
if (!BASE) { console.error('Set WAWA_URL to the served build, e.g. http://localhost:8766/index.html'); process.exit(2); }
const CAT = 'PURCHASE OF MATERIALS, TOOLS & HARDWARE';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

const rec = (no, merchant, extra = {}) => ({
  id: 'id-' + no, receipt_no: no, folder: 'ANIS', status: 'confirmed', review_reason: null, receipt_date: '2026-12-01',
  invoice_no: null, category: CAT, merchant, description: null, notes: null, total: 10, payment_method: 'Cash', currency: 'MYR',
  project: null, items: [], amount_candidates: [], field_sources: {}, original_values: {}, conflicts: [], has_handwriting: false,
  deleted_at: null, delete_reason: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
});

// Seed: one live record, two in Recently Deleted.
const SEED = [
  rec('WR-00001', 'LIVE SHOP', { total: 20 }),
  rec('WR-00002', 'OLD SHOP', { total: 12.5, deleted_at: '2026-12-05T10:00:00Z', delete_reason: 'typo' }),
  rec('WR-00003', 'GONE SHOP', { total: 7, deleted_at: '2026-12-05T11:00:00Z' }),
];

// Recording fake, runs inside the page.
const FAKE = () => {
  const rows = JSON.parse(JSON.stringify(window.__seed));
  const log = (e) => window.__writes.push(e);
  const byId = (id) => rows.find((r) => r.id === id);
  const rpc = (fn, args) => {
    log({ op: 'rpc', fn, args });
    if (fn === 'wawa_is_member') return { data: true, error: null };
    if (fn === 'wawa_restore_deleted') {
      let n = 0; args.p_ids.forEach((id) => { const r = byId(id); if (r && r.deleted_at) { r.deleted_at = null; n++; } });
      return { data: n, error: null };
    }
    if (fn === 'wawa_purge_receipt') {
      const r = byId(args.p_id);
      if (!r) return { data: null, error: { message: 'WAWA_NOT_FOUND' } };
      if (!r.deleted_at) return { data: null, error: { message: 'WAWA_NOT_SOFT_DELETED' } };
      if (String(args.p_confirm || '').trim() !== r.receipt_no) return { data: null, error: { message: 'WAWA_CONFIRMATION_MISMATCH' } };
      rows.splice(rows.indexOf(r), 1);
      return { data: null, error: null };
    }
    if (fn === 'wawa_restore_preview') {
      const out = { new: 0, identical: 0, different: [], conflicts: [], invalid: [] };
      for (const b of args.p_receipts) {
        const x = byId(b.id);
        if (!x) { if (rows.some((r) => r.receipt_no === b.receipt_no)) out.conflicts.push({ receipt_no: b.receipt_no, reason: 'WR number used by another record' }); else out.new++; continue; }
        const fields = ['total', 'merchant'].filter((k) => String(x[k]) !== String(b[k]));
        if (fields.length) out.different.push({ id: b.id, receipt_no: b.receipt_no, fields }); else out.identical++;
      }
      return { data: out, error: null };
    }
    if (fn === 'wawa_restore_add_missing') {
      let added = 0;
      for (const b of args.p_receipts) { if (!byId(b.id) && !rows.some((r) => r.receipt_no === b.receipt_no)) { rows.push({ ...b }); added++; } }
      return { data: { added, existing_untouched: 0, conflicts: [], invalid: [], ocr_texts: 0, line_items: 0, activity_imported: 0, duplicate_links: 0 }, error: null };
    }
    if (fn === 'wawa_restore_overwrite') {
      const x = byId(args.p_id);
      if (!x) return { data: null, error: { message: 'WAWA_NOT_FOUND' } };
      if (String(args.p_confirm || '').trim() !== x.receipt_no) return { data: null, error: { message: 'WAWA_CONFIRMATION_MISMATCH' } };
      Object.assign(x, { total: args.p_record.total, merchant: args.p_record.merchant });
      return { data: null, error: null };
    }
    if (fn === 'wawa_soft_delete') { let n = 0; args.p_ids.forEach((id) => { const r = byId(id); if (r && !r.deleted_at) { r.deleted_at = new Date().toISOString(); n++; } }); return { data: n, error: null }; }
    return { data: null, error: null };
  };
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1', email: 't@example.com' } } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => {} },
    rpc: async (fn, args) => rpc(fn, args || {}),
    channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {},
    storage: { from() { return { remove: async () => ({}), move: async () => ({ error: null }), download: async () => ({ data: null, error: null }) }; } },
    functions: { invoke: async () => ({ data: null, error: { message: 'AI off in this test' } }) },
    from(table) {
      const st = { op: 'select' };
      const b = {
        select() { return b; }, order() { return b; }, range() { return b; }, limit() { return b; }, eq() { return b; }, neq() { return b; }, in() { return b; }, is() { return b; },
        single() { st.single = true; return b; },
        insert(p) { st.op = 'insert'; st.payload = p; return b; }, update(p) { st.op = 'update'; st.payload = p; return b; }, upsert(p) { st.op = 'upsert'; st.payload = p; return b; },
        delete() { st.op = 'delete'; return b; },
        then(res, rej) {
          if (st.op !== 'select') log({ table, op: st.op, payload: st.payload });
          const data = table === 'wawa_receipts' ? rows.map((r) => ({ ...r })) : [];
          return Promise.resolve({ data: st.single ? data[0] ?? null : data, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
};

async function makeBackup(file, receipts) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({ app: 'wawa-receipt-vault', version: 3, created_at: '2026-12-06T08:00:00Z', counts: {}, missing_files: [] }));
  zip.file('data/receipts.json', JSON.stringify(receipts));
  zip.file('data/receipt_text.json', JSON.stringify([]));
  zip.file('data/line_items.json', JSON.stringify([]));
  zip.file('data/categories.json', JSON.stringify([]));
  zip.file('data/activity.json', JSON.stringify([]));
  zip.file('data/settings.json', JSON.stringify([]));
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

(async () => {
  const errors = [];
  const check = (name, cond, extra = '') => results.push([cond ? 'PASS' : 'FAIL', name, extra]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wawa-browser-'));
  const backupNew = await makeBackup(path.join(dir, 'new.zip'), [rec('WR-00009', 'NEW FROM BACKUP', { id: 'id-9' })]);
  const backupMixed = await makeBackup(path.join(dir, 'mixed.zip'), [
    rec('WR-00001', 'LIVE SHOP', { total: 99 }),   // same id, different total → Overwrite list
    rec('WR-00008', 'EXTRA SHOP', { id: 'id-8' }),  // new → Add missing
  ]);

  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 1000 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.evaluateOnNewDocument((fakeSrc, seed) => {
    localStorage.setItem('wawa.lang', 'en');
    window.__writes = [];
    window.__seed = seed;
    window.__supabaseStub = eval('(' + fakeSrc + ')');
  }, FAKE.toString(), SEED);

  const text = () => page.evaluate(() => document.body.textContent);   // textContent keeps the wording (CSS may uppercase headings)
  const clickExact = async (label, scope = 'button') => {
    const ok = await page.evaluate((label, scope) => {
      const el = [...document.querySelectorAll(scope)].find((e) => e.textContent.trim() === label && !e.disabled);
      if (el) { el.click(); return true; } return false;
    }, label, scope);
    if (!ok) throw new Error('control not found: ' + label);
    await sleep(500);
  };
  const clickIncludes = async (label, scope = 'button') => {
    const ok = await page.evaluate((label, scope) => {
      const el = [...document.querySelectorAll(scope)].find((e) => e.textContent.trim().includes(label) && !e.disabled);
      if (el) { el.click(); return true; } return false;
    }, label, scope);
    if (!ok) throw new Error('control not found: ' + label);
    await sleep(500);
  };
  const writes = () => page.evaluate(() => window.__writes);
  const rpcCalls = async (fn) => (await writes()).filter((w) => w.op === 'rpc' && w.fn === fn);

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.rail', { timeout: 15000 });

  // ---------- Recently Deleted ----------
  await clickExact('More', '.rail button');
  await clickIncludes('Recently Deleted');
  let t = await text();
  check('Recently Deleted lists soft-deleted records', t.includes('OLD SHOP') && t.includes('GONE SHOP'));
  check('Recently Deleted does not list live records', !t.includes('LIVE SHOP'));
  check('Deleted rows show their WR number', t.includes('WR-00002') && t.includes('WR-00003'));

  // permanent delete needs the WR number
  await page.evaluate(() => { const rows = [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Delete permanently…'); rows[0].click(); });   // newest deletion first: GONE SHOP (WR-00003)
  await sleep(500);
  const confirmDisabled = () => page.evaluate(() => { const b = [...document.querySelectorAll('.dialog button')].find((x) => x.textContent.trim() === 'Delete permanently'); return b ? b.disabled : null; });
  check('Permanent delete dialog opens for the chosen record', (await text()).includes('Delete WR-00003 permanently?'));
  check('Permanent delete is disabled before the WR number is typed', (await confirmDisabled()) === true);
  await page.type('.dialog input', 'WR-00002');
  check('Wrong WR number keeps permanent delete disabled', (await confirmDisabled()) === true);
  await page.evaluate(() => { const i = document.querySelector('.dialog input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('.dialog input', ' WR-00003 ');
  const typedNow = await page.evaluate(() => document.querySelector('.dialog input').value);
  check('Typed WR number (trimmed) enables permanent delete', (await confirmDisabled()) === false, JSON.stringify(typedNow));
  await clickExact('Delete permanently', '.dialog button');
  await sleep(600);
  t = await text();
  check('Permanently deleted record leaves the list', !t.includes('GONE SHOP'));
  const purge = await rpcCalls('wawa_purge_receipt');
  check('Permanent delete calls wawa_purge_receipt with the WR number', purge.length === 1 && purge[0].args.p_confirm === 'WR-00003', JSON.stringify(purge.map((p) => p.args)));

  // restore brings it back to the register
  await clickExact('Restore');
  await sleep(600);
  const restores = await rpcCalls('wawa_restore_deleted');
  check('Restore calls wawa_restore_deleted with the record id', restores.length === 1 && restores[0].args.p_ids[0] === 'id-WR-00002', JSON.stringify(restores.map((p) => p.args)));
  t = await text();
  check('Restored record leaves Recently Deleted', !t.includes('OLD SHOP') || t.includes('No deleted') || t.includes('Nothing here'));
  await clickExact('Register', '.rail button');
  t = await text();
  check('Restored record is back in the main register', t.includes('OLD SHOP'));

  // ---------- Backup: check, add missing, overwrite ----------
  await clickExact('More', '.rail button');
  await clickIncludes('Backup and Export');
  const input = await page.$('input[type=file]');
  await input.uploadFile(backupMixed);
  try { await page.waitForFunction(() => document.body.textContent.includes('Backup check'), { timeout: 10000 }); }
  catch (e) { throw new Error('Backup check did not appear. Page says: ' + (await text()).slice(-500).replace(/\n/g, ' | ')); }
  t = await text();
  check('Backup check shows the new and different counts', t.includes('New: 1') && t.includes('Different: 1'), t.slice(t.indexOf('Backup check'), t.indexOf('Backup check') + 200));
  check('Backup check writes nothing yet', (await rpcCalls('wawa_restore_add_missing')).length === 0);
  check('Different record is listed with its WR number', t.includes('Different from this backup (1)') && t.includes('WR-00001'));

  // Overwrite needs the WR number
  await clickExact('Overwrite…');
  await sleep(400);
  const overDisabled = () => page.evaluate(() => { const b = [...document.querySelectorAll('.dialog button')].find((x) => x.textContent.trim() === 'Overwrite'); return b ? b.disabled : null; });
  check('Overwrite dialog keeps the action disabled until WR number typed', (await overDisabled()) === true);
  await page.type('.dialog input', 'WR-00001');
  await clickExact('Overwrite', '.dialog button');
  await sleep(700);
  const over = await rpcCalls('wawa_restore_overwrite');
  check('Overwrite calls wawa_restore_overwrite with the WR number', over.length === 1 && over[0].args.p_confirm === 'WR-00001' && over[0].args.p_id === 'id-WR-00001', JSON.stringify(over.map((o) => o.args.p_id)));

  // Add missing asks first, then adds only the missing record
  t = await text();
  check('Add missing button shows how many records are new', t.includes('Add 1 missing record(s)'));
  await clickIncludes('Add 1 missing record(s)');
  check('Add missing asks for confirmation first', (await text()).includes('Add missing records?'));
  check('Add missing makes no call before confirmation', (await rpcCalls('wawa_restore_add_missing')).length === 0);
  await clickExact('Add missing', '.dialog button');
  await sleep(800);
  const adds = await rpcCalls('wawa_restore_add_missing');
  check('Add missing calls wawa_restore_add_missing once (the function skips records already here)', adds.length === 1 && adds[0].args.p_receipts.length === 2, 'receipts sent: ' + (adds[0] ? adds[0].args.p_receipts.length : 0));
  const direct = (await writes()).filter((w) => w.op !== 'rpc' && w.table === 'wawa_receipts');
  check('No direct table writes during restore', direct.length === 0, JSON.stringify(direct.map((d) => d.op)));

  // ---------- JS errors ----------
  console.log(results.map((r) => r.join('  ')).join('\n'));
  console.log('\nJS errors:', errors.length ? errors.join('\n') : 'none');
  await browser.close();
  const fails = results.filter((r) => r[0] === 'FAIL').length;
  process.exit(fails || errors.length ? 1 : 0);
})().catch((e) => { console.error(results.map((r) => r.join('  ')).join('\n')); console.error('TEST CRASH', e.message); process.exit(2); });
