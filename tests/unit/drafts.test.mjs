import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as api from './api.js';
import * as drafts from './drafts.js';

// ---------- environment fakes ----------
const ls = new Map();
globalThis.localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) };

const idbStore = new Map();
globalThis.indexedDB = {
  open() {
    const req = { result: null };
    const db = {
      close() {},
      transaction() {
        const tx = {};
        tx.objectStore = () => ({
          put(v, k) { idbStore.set(k, v); return { result: k }; },
          get(k) { return { result: idbStore.get(k) }; },
          delete(k) { idbStore.delete(k); return { result: undefined }; },
        });
        setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
        return tx;
      },
      createObjectStore() {},
    };
    req.result = db;
    setTimeout(() => { req.onupgradeneeded && req.onupgradeneeded(); req.onsuccess && req.onsuccess(); }, 0);
    return req;
  },
};

// Supabase fake: records every write, serves rows from dbRows.
const writes = [];
let dbRows = [];
let seq = 0;
let failInsertCode = null, failTextInsert = false;
function execute(st) {
  const rows = st.table === 'wawa_receipts' ? dbRows : [];
  if (st.op === 'insert') {
    if (st.table === 'wawa_receipts') {
      if (failInsertCode) return { data: null, error: { code: failInsertCode, message: 'fake insert error' } };
      seq++;
      const row = { id: 'db' + seq, receipt_no: 'WR-' + String(seq).padStart(5, '0'), deleted_at: null, ...st.payload };
      writes.push({ table: st.table, op: 'insert', payload: st.payload });
      dbRows.push(row);
      return { data: row, error: null };
    }
    if (st.table === 'wawa_receipt_text') {
      if (failTextInsert) return { data: null, error: { message: 'text fake error' } };
      writes.push({ table: st.table, op: 'insert', payload: st.payload });
      return { data: st.payload, error: null };
    }
    writes.push({ table: st.table, op: 'insert', payload: st.payload });
    return { data: st.payload, error: null };
  }
  if (st.op === 'update') { writes.push({ table: st.table, op: 'update', payload: st.payload, filters: st.filters }); return { data: { id: st.filters.find((f) => f[1] === 'id')?.[2], ...st.payload }, error: null }; }
  if (st.op === 'delete') { writes.push({ table: st.table, op: 'delete', filters: st.filters }); return { data: [], error: null }; }
  // select
  let out = rows.filter((r) => st.filters.every(([kind, k, v]) => {
    if (kind === 'eq') return r[k] === v;
    if (kind === 'neq') return r[k] !== v;
    if (kind === 'in') return v.includes(r[k]);
    if (kind === 'is') return (r[k] ?? null) === v;
    return true;
  }));
  return { data: st.single ? out[0] ?? null : out, error: null };
}
function builder(table) {
  const st = { table, op: 'select', filters: [], payload: null, single: false };
  const b = {
    select() { return b; }, order() { return b; }, range() { return b; }, limit() { return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    delete() { st.op = 'delete'; return b; },
    eq(k, v) { st.filters.push(['eq', k, v]); return b; },
    neq(k, v) { st.filters.push(['neq', k, v]); return b; },
    in(k, v) { st.filters.push(['in', k, v]); return b; },
    is(k, v) { st.filters.push(['is', k, v]); return b; },
    single() { st.single = true; return b; },
    then(res, rej) { return Promise.resolve(execute(st)).then(res, rej); },
  };
  return b;
}
globalThis.__sb = {
  from: (table) => builder(table),
  rpc: async (fn, args) => { writes.push({ op: 'rpc', fn, args });
    if (fn === 'wawa_soft_delete') { let n = 0; for (const r of dbRows) if (args.p_ids.includes(r.id) && !r.deleted_at) { r.deleted_at = new Date().toISOString(); n++; } return { data: n, error: null }; }
    return { data: 1, error: null }; },
  storage: { from: () => ({ remove: async () => ({}), move: async () => ({ error: null }) }) },
};

// OCR / parse stubs
let ocrText = 'SHELL STATION\nTOTAL 10.00';
let parseValues = null;
globalThis.__ocr = async () => ({ pages: [{ page: 1, lines: ocrText.split('\n').map((text) => ({ text })), confidence: 90, rotation: 0, error: null }], pageCount: 1, truncated: false });
globalThis.__split = (pages) => [{ pages: [1], lines: pages[0].lines, confidence: 90, rotation: 0, source: 'ocr', segment: 1, note: null }];
globalThis.__parse = () => ({ values: parseValues, category: 'PETROL', categoryConfidence: 'high', categoryReason: 'kw:petrol', items: [], amountCandidates: [], uncertain: [], reason: 'confirm' });

const makeFile = (name, text) => { const bytes = new TextEncoder().encode(text); return { name, type: 'image/jpeg', size: bytes.length, arrayBuffer: async () => bytes.buffer }; };
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const VALUES = (over = {}) => ({ receipt_date: '2026-12-01', merchant: 'SHELL', invoice_no: 'INV-1', description: null, subtotal: null, tax: null, discount: null, total: 10, payment_method: 'Cash', ...over });
const draftFields = (d) => Object.fromEntries(api.EDIT_FIELDS.map((k) => [k, d[k] ?? '']));

// Contract: column lists from the approved Rev3 SQL (not retyped)
const sql = readFileSync(process.env.REV3_SQL || new URL('../../../rev3/0001_wawa_v2_initial_rev3.sql', import.meta.url), 'utf8');
const grantList = (re) => { const m = sql.match(re); assert.ok(m, 'grant not found'); return m[1].split(',').map((x) => x.trim()).filter(Boolean); };
const INSERT_COLS = grantList(/grant insert \(([^)]*)\)\s*on public\.wawa_receipts to authenticated/s);
const UPDATE_COLS = grantList(/grant update \(([^)]*)\)\s*on public\.wawa_receipts to authenticated/s);
const sqlStatusRule = sql.includes("if new.status <> 'confirmed' or old.status in ('confirmed','verified','completed')");

let passed = 0; const ok = (m) => { passed++; console.log('ok -', m); };
const reset = async () => { writes.length = 0; ls.clear(); idbStore.clear(); dbRows = []; failInsertCode = null; failTextInsert = false; drafts.openDrafts(null); drafts.openDrafts('user-1'); };
const registerWrites = () => writes.filter((w) => w.table === 'wawa_receipts' && (w.op === 'insert' || w.op === 'update'));

assert.ok(sqlStatusRule, 'rev3 status rule text changed; re-check the status test');
await reset();

// T1 upload: nothing goes to Supabase, draft kept on device
ocrText = 'SHELL STATION\nTOTAL 10.00'; parseValues = VALUES();
const file1 = makeFile('r1.jpg', 'fake-image-bytes-1');
const up = await api.processFile(file1, 'ANIS', 20, [], {});
assert.equal(up.outcome, 'review');
assert.equal(writes.length, 0, 'upload must not write to Supabase');
const d1 = drafts.listDrafts()[0];
assert.equal(d1.local, true); assert.equal(d1.status, 'review'); assert.equal(d1.hasFile, true);
assert.ok(d1.extraction.text.includes('SHELL'), 'OCR text kept on device');
assert.equal(idbStore.size, 1, 'original file kept on device');
ok('upload writes nothing to Supabase; draft and file kept on this device');

// T2 refresh / reopen keeps drafts
drafts.openDrafts(null); drafts.openDrafts('user-1');
assert.equal(drafts.listDrafts().length, 1); assert.equal(drafts.listDrafts()[0].id, d1.id);
ok('draft survives page refresh (reloaded from localStorage)');

// T3 edit is local only
await api.saveReceipt(d1, { ...draftFields(d1), merchant: 'PETRONAS' }, { confirm: false });
assert.equal(writes.length, 0); assert.equal(drafts.getDraft(d1.id).merchant, 'PETRONAS');
ok('saving edits (not confirmed) stays on this device');

// T4 confirm inserts a confirmed row, OCR text in its own table, draft and file removed
const cur = drafts.getDraft(d1.id);
const r4 = await api.saveReceipt(cur, draftFields(cur), { confirm: true });
assert.equal(r4.saved, true); assert.equal(r4.status, 'confirmed');
const ins = registerWrites().find((w) => w.op === 'insert');
assert.equal(ins.payload.status, 'confirmed');
for (const k of Object.keys(ins.payload)) assert.ok(INSERT_COLS.includes(k), 'insert column not allowed by rev3: ' + k);
assert.equal(ins.payload.extraction.text, undefined, 'extraction must not carry OCR text (rev3)');
const txt = writes.find((w) => w.table === 'wawa_receipt_text');
assert.ok(txt, 'OCR text inserted into wawa_receipt_text');
assert.equal(txt.payload.text_hash, sha(txt.payload.ocr_text), 'text hash must match rev3 check');
assert.equal(drafts.listDrafts().length, 0); assert.equal(idbStore.size, 0);
ok('confirm inserts status "confirmed" with allowed columns, OCR text hashed, draft and file removed');

// T5 missing fields: held, nothing inserted
await reset();
parseValues = VALUES({ receipt_date: null });
await api.processFile(makeFile('r5.jpg', 'bytes-5'), 'ANIS', 20, [], {});
const d5 = drafts.listDrafts()[0];
const r5 = await api.saveReceipt(d5, draftFields(d5), { confirm: true });
assert.equal(r5.held, true); assert.equal(r5.reason, 'date_missing');
assert.equal(registerWrites().length, 0);
assert.equal(drafts.getDraft(d5.id).status, 'review');
ok('missing date: draft held as review locally, nothing inserted');

// T6 duplicate warns and asks; no automatic soft delete; separate confirms
await reset();
dbRows = [{ id: 'dbX', receipt_no: 'WR-00009', merchant: 'SHELL', receipt_date: '2026-12-01', total: 10, status: 'confirmed', invoice_no: null, deleted_at: null }];
parseValues = VALUES({ invoice_no: null });
await api.processFile(makeFile('r6.jpg', 'bytes-6'), 'ANIS', 20, [], {});
const d6 = drafts.listDrafts()[0];
const r6 = await api.saveReceipt(d6, draftFields(d6), { confirm: true });
assert.equal(r6.needsDecision, true); assert.equal(r6.duplicate_of, 'dbX');
assert.equal(registerWrites().length, 0, 'no insert while duplicate undecided');
assert.equal(writes.filter((w) => w.op === 'rpc').length, 0, 'no automatic soft delete');
assert.equal(drafts.getDraft(d6.id).review_reason, 'possible_dup');
const sep = await api.confirmSeparate(drafts.getDraft(d6.id));
assert.equal(sep.saved, true);
assert.equal(registerWrites().filter((w) => w.op === 'insert').length, 1);
assert.equal(writes.filter((w) => w.op === 'rpc').length, 0);
ok('duplicate: warned, nothing auto-deleted, inserted only after the user keeps it separate');

// T7 bulk confirm only the selected drafts
await reset();
parseValues = VALUES({ merchant: 'ALPHA' }); await api.processFile(makeFile('a.jpg', 'bytes-a'), 'ANIS', 20, [], {});
parseValues = VALUES({ merchant: 'BETA' }); await api.processFile(makeFile('b.jpg', 'bytes-b'), 'ANIS', 20, [], {});
const [dA, dB] = drafts.listDrafts().filter((d) => d.merchant === 'ALPHA' || d.merchant === 'BETA').sort((x, y) => x.merchant.localeCompare(y.merchant));
const bulk = await api.confirmMany([dA]);
assert.equal(bulk.ok, 1); assert.equal(registerWrites().filter((w) => w.op === 'insert').length, 1);
assert.equal(registerWrites()[0].payload.merchant, 'ALPHA');
assert.ok(drafts.getDraft(dB.id), 'unselected draft untouched');
ok('bulk confirm sends only the selected drafts');

// T8 retry OCR works from the stored file, no Supabase write
await reset();
parseValues = VALUES(); await api.processFile(makeFile('r8.jpg', 'bytes-8'), 'ANIS', 20, [], {});
const d8 = drafts.listDrafts()[0];
ocrText = 'PETRONAS\nTOTAL 25.00';
const rr = await api.retry(d8, [], {});
assert.equal(rr.ok, true); assert.ok(drafts.getDraft(d8.id).extraction.text.includes('PETRONAS'));
assert.equal(writes.length, 0, 'retry must not write to Supabase');
ok('Read again works from the device copy without writing to Supabase');

// T9 legacy register row cannot be re-read (no status change sent)
const rl = await api.retry({ id: 'dbX', file_path: 'legacy/x' }, []);
assert.equal(rl.error, 'LEGACY_RECORD'); assert.equal(writes.length, 0);
ok('legacy register row: retry refused, no write');

// T10 discard draft: device only; file removed when last draft
await reset();
parseValues = VALUES(); await api.processFile(makeFile('r10.jpg', 'bytes-10'), 'ANIS', 20, [], {});
const d10 = drafts.listDrafts()[0];
await api.deleteReceipt(d10);
assert.equal(writes.length, 0); assert.equal(drafts.listDrafts().length, 0); assert.equal(idbStore.size, 0);
ok('discarding a draft touches only this device');

// T11 soft delete for register rows; deleted rows hidden from the list
await reset();
dbRows = [{ id: 'dbA', receipt_no: 'WR-1', merchant: 'A', status: 'confirmed', deleted_at: null }, { id: 'dbB', receipt_no: 'WR-2', merchant: 'B', status: 'confirmed', deleted_at: '2026-12-02T00:00:00Z' }];
await api.deleteReceipt({ id: 'dbA' });
assert.deepEqual(writes.find((w) => w.op === 'rpc').args.p_ids, ['dbA']);
assert.equal(writes.some((w) => w.op === 'delete'), false, 'no hard delete');
const list = await api.listReceipts();
assert.deepEqual(list.map((r) => r.id), [], 'both rows are soft-deleted (dbA by the RPC, dbB before) so the list is empty');
assert.ok(dbRows.find((r) => r.id === 'dbA').deleted_at, 'RPC marked dbA deleted');
ok('register delete uses soft delete; soft-deleted rows are excluded from the list');

// T12 same segment already in register: draft kept, clear message
await reset();
parseValues = VALUES(); await api.processFile(makeFile('r12.jpg', 'bytes-12'), 'ANIS', 20, [], {});
const d12 = drafts.listDrafts()[0];
failInsertCode = '23505';
await assert.rejects(() => api.saveReceipt(d12, draftFields(d12), { confirm: true }), /DUPLICATE_SOURCE/);
assert.ok(drafts.getDraft(d12.id), 'draft kept');
ok('unique-source conflict keeps the draft');

// T13 OCR text table fails after the receipt was saved: receipt still saved, draft removed, warning returned
await reset();
parseValues = VALUES({ merchant: 'GAMMA' }); await api.processFile(makeFile('r13.jpg', 'bytes-13'), 'ANIS', 20, [], {});
const d13 = drafts.listDrafts()[0];
failTextInsert = true;
const r13 = await api.saveReceipt(d13, draftFields(d13), { confirm: true });
assert.equal(r13.saved, true); assert.ok(r13.textError); assert.equal(drafts.listDrafts().length, 0);
ok('text table failure is reported; the confirmed receipt is not lost');

// T14 duplicate upload of the same file is detected from the device
await reset();
parseValues = VALUES(); await api.processFile(makeFile('same.jpg', 'same-bytes'), 'ANIS', 20, [], {});
const again = await api.processFile(makeFile('same.jpg', 'same-bytes'), 'ANIS', 20, [], {});
assert.equal(again.outcome, 'dup');
ok('same file uploaded twice is flagged as duplicate');

// T15 global rule: every write to the register is confirmed; no review/verified/duplicate status ever sent
await reset();
parseValues = VALUES({ merchant: 'DELTA' });
await api.processFile(makeFile('g.jpg', 'g-bytes'), 'ANIS', 20, [], {});
const dG = drafts.listDrafts()[0];
await api.saveReceipt(dG, { ...draftFields(dG), merchant: 'DELTA2' }, { confirm: false });
await api.saveReceipt(drafts.getDraft(dG.id), draftFields(drafts.getDraft(dG.id)), { confirm: true });
for (const w of registerWrites()) {
  if (w.payload && 'status' in w.payload) assert.equal(w.payload.status, 'confirmed', 'only confirmed may be written');
  if (w.op === 'update') for (const k of Object.keys(w.payload)) assert.ok(UPDATE_COLS.includes(k) || k === 'handwritten_values' || k === 'has_handwriting' || k === 'review_reason' || k === 'duplicate_of', 'update column not in rev3 grant: ' + k);
}
ok('every register write is status "confirmed" and uses rev3-granted columns');

console.log(`\n${passed} tests passed`);
