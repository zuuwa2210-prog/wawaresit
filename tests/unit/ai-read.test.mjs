// Tests the Mireld-first upload path in api.processFile with fakes: no network, no Supabase writes, no paid calls.
// The real ai.js runs against a fake supabase client (globalThis.__sb); page rendering is faked (globalThis.__pagesForAi).
import assert from 'node:assert/strict';
import * as api from './api.js';
import * as drafts from './drafts.js';

// ---------- environment fakes (same shape as drafts.test.mjs) ----------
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

const calls = { invoke: [], writes: 0 };
const fakeSession = { auth: { getSession: async () => ({ data: { session: { access_token: 'x' } } }) } };
let invokeReply = null;
const rpcCalls = [];
let rpcReply = async () => ({ data: null, error: null });
globalThis.__sb = {
  ...fakeSession,
  rpc: async (fn, args) => { rpcCalls.push({ fn, args }); return rpcReply(); },
  functions: { invoke: async (name, opts) => { calls.invoke.push({ name, body: opts.body }); return invokeReply(); } },
  // Reads (the duplicate check) return no rows. Any write is counted so a test can prove nothing reached Supabase.
  from() {
    const write = () => { calls.writes++; return Promise.resolve({ data: null, error: null }); };
    const q = {
      select() { return q; }, eq() { return q; },
      limit() { return Promise.resolve({ data: [], error: null }); },
      insert: write, upsert: write, update: write, delete: write,
    };
    return q;
  },
};
globalThis.__ocr = async () => ({ pages: [], pageCount: 1, truncated: false });
globalThis.__split = () => [];
globalThis.__parse = () => ({ values: {}, category: null, categoryConfidence: 'low', categoryReason: 'none', items: [], amountCandidates: [], uncertain: [], reason: 'ocr_low' });
globalThis.__pagesForAi = async () => ({ pages: [{ mime: 'image/jpeg', data: 'QUJD' }] });

const CATS = ['PETROL', 'OFFICE EXPENSES'];
const file = (name = 'resit.jpg', type = 'image/jpeg') => ({
  name, type, size: 1200,
  arrayBuffer: async () => new TextEncoder().encode(name + Math.random()).buffer,
});
// The app calls openDrafts(userId) at sign-in; drafts cannot be saved before that. Reset the store per test.
const cleanDrafts = () => { localStorage.removeItem('wawa.drafts.v1:tester'); drafts.openDrafts('tester'); };

let passed = 0;
const run = async (name, fn) => {
  try { await fn(); passed++; console.log('ok  ', name); }
  catch (e) { console.error('FAIL', name, '\n', e.stack || e.message); process.exitCode = 1; }
};

await run('Mireld reads the page: a draft is saved locally with the AI values and no table write', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: {
    ok: true, mode: 'image', remaining: 49,
    receipts: [{ pages: [1], suggestion: { receipt_date: '2026-12-04', invoice_no: null, category: 'PETROL', category_code: '9020/0006', merchant: 'Shell', description: 'fuel', total: 50, payment_method: 'Card' }, uncertain_fields: ['invoice_no'] }],
  }, error: null });
  const res = await api.processFile(file(), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.outcome, 'review');
  assert.equal(res.engine, 'mireld');
  assert.equal(res.saved.length, 1);
  assert.equal(res.saved[0].reason, 'check');
  const d = drafts.listDrafts().find((x) => x.id === res.saved[0].id);
  assert.equal(d.merchant, 'Shell');
  assert.equal(d.total, 50);
  assert.equal(d.receipt_date, '2026-12-04');
  assert.equal(d.category, 'PETROL');
  assert.equal(d.payment_method, 'Card');
  assert.equal(d.extraction.engine, 'mireld');
  assert.deepEqual(d.extraction.uncertain_fields, ['invoice_no']);
  assert.equal(calls.writes, 0, 'nothing written to Supabase');
  assert.equal(calls.invoke[0].name, 'wawa-ai-extract');
  assert.ok(Array.isArray(calls.invoke[0].body.images), 'image mode body');
  assert.equal(calls.invoke[0].body.ocr_text, undefined, 'no OCR text sent in image mode');
});

await run('a confident AI result with no empty fields is marked confirm', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: { ok: true, receipts: [{ pages: [1], suggestion: { receipt_date: '2026-12-04', invoice_no: 'INV-1', category: 'PETROL', category_code: '9020/0006', merchant: 'Shell', description: 'fuel', total: 50, payment_method: 'Card' }, uncertain_fields: [] }] }, error: null });
  const res = await api.processFile(file('b.jpg'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.saved[0].reason, 'confirm');
});

await run('AI switched off: the file is read on the device and aiFallback says why', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: null, error: { name: 'FunctionsHttpError', context: { json: async () => ({ error: 'AI_DISABLED' }) } } });
  const res = await api.processFile(file('c.jpg'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.aiFallback, 'AI_DISABLED');
  assert.equal(res.engine, 'tesseract');
});

await run('daily limit reached falls back to the device reader', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: null, error: { name: 'FunctionsHttpError', context: { json: async () => ({ error: 'DAILY_LIMIT_REACHED' }) } } });
  const res = await api.processFile(file('d.jpg'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.aiFallback, 'DAILY_LIMIT_REACHED');
});

await run('a PDF over the page limit is not sent to AI; the device reads it', async () => {
  cleanDrafts();
  const before = calls.invoke.length;
  invokeReply = async () => { throw new Error('must not be called'); };
  globalThis.__pagesForAi = async () => ({ error: 'TOO_MANY_PAGES' });
  const res = await api.processFile(file('e.pdf', 'application/pdf'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.aiFallback, 'TOO_MANY_PAGES');
  assert.equal(calls.invoke.length, before, 'no server call when pages are over the limit');
  globalThis.__pagesForAi = async () => ({ pages: [{ mime: 'image/jpeg', data: 'QUJD' }] });
});

await run('AI off by the user: no call to the server at all', async () => {
  cleanDrafts();
  const before = calls.invoke.length;
  invokeReply = async () => { throw new Error('must not be called'); };
  const res = await api.processFile(file('f.jpg'), 'ANIS', 20, CATS, [], { aiImages: false });
  assert.equal(calls.invoke.length, before);
  assert.ok(!res.aiFallback, 'no fallback code when AI was not asked for');
});

await run('Read again (onlyPages) always uses the device reader', async () => {
  cleanDrafts();
  const before = calls.invoke.length;
  invokeReply = async () => { throw new Error('must not be called'); };
  await api.processFile(file('g.jpg'), 'ANIS', 20, CATS, [], { aiImages: true, onlyPages: [1] });
  assert.equal(calls.invoke.length, before);
});

await run('credits used up: the code reaches Upload so the popup can show, and the file is still read on the device', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: null, error: { name: 'FunctionsHttpError', context: { json: async () => ({ error: 'CREDITS_EXHAUSTED' }) } } });
  const res = await api.processFile(file('k.jpg'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.aiFallback, 'CREDITS_EXHAUSTED');
  assert.equal(res.engine, 'tesseract');
});

await run('the server refusing an unreadable reply shows as a fallback, not a crash', async () => {
  cleanDrafts();
  invokeReply = async () => ({ data: { ok: true, receipts: [] }, error: null });
  const res = await api.processFile(file('h.jpg'), 'ANIS', 20, CATS, [], { aiImages: true });
  assert.equal(res.aiFallback, 'AI_NO_RECEIPT');
});

await run('setSetting uses the Rev3 RPC wawa_set_setting and makes no table write', async () => {
  rpcCalls.length = 0;
  const before = calls.writes;
  await api.setSetting('ai_daily_limit', 100000);
  assert.deepEqual(rpcCalls[0], { fn: 'wawa_set_setting', args: { p_key: 'ai_daily_limit', p_value: 100000 } });
  assert.equal(calls.writes, before);
});

await run('setSetting shows the RPC refusal instead of hiding it', async () => {
  rpcReply = async () => ({ data: null, error: { message: 'WAWA_NOT_ALLOWED' } });
  await assert.rejects(() => api.setSetting('ai_daily_limit', 100000), (e) => e.message === 'WAWA_NOT_ALLOWED');
  rpcReply = async () => ({ data: null, error: null });
});

console.log(`\n${passed} AI upload checks run.`);
