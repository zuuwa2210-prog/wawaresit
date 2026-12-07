// Tests the Edge Function logic (text and image modes) with fake dependencies. No network, no Mireld calls.
// Run: node --experimental-strip-types tests/edge/ai-extract.test.mjs   (or tests/edge/run.mjs)
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '../../supabase/functions/wawa-ai-extract/index.ts'), 'utf8');
// Drop the Deno npm import and the Deno adapter; everything before the adapter marker is pure logic.
const logic = src
  .replace(/^import .*$/m, '')
  .split('// ---- Supabase and Mireld adapter ----')[0];
const dir = mkdtempSync(join(tmpdir(), 'wawa-edge-'));
const file = join(dir, 'logic.ts');
writeFileSync(file, logic);
const m = await import(pathToFileURL(file).href);

// Tiny valid-looking headers. Only the first bytes matter to the validator.
const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]).toString('base64');
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
const jpegPage = { mime: 'image/jpeg', data: JPEG_B64 };
const pngPage = { mime: 'image/png', data: PNG_B64 };

let passed = 0;
const t = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e.message); process.exitCode = 1; } };

// ---- validateImages ----
t('accepts JPEG and PNG pages with matching bytes', () => {
  const v = m.validateImages({ images: [jpegPage, pngPage] });
  assert.equal(v.ok, true);
  assert.equal(v.images.length, 2);
});
t('rejects a PDF or other type sent as an image', () => {
  const v = m.validateImages({ images: [{ mime: 'application/pdf', data: JPEG_B64 }] });
  assert.equal(v.ok, false); assert.equal(v.code, 'UNSUPPORTED_TYPE');
});
t('rejects bytes that do not match the declared type', () => {
  const v = m.validateImages({ images: [{ mime: 'image/png', data: JPEG_B64 }] });
  assert.equal(v.ok, false); assert.equal(v.code, 'UNSUPPORTED_TYPE');
});
t('rejects more than MAX_IMAGES pages', () => {
  const v = m.validateImages({ images: Array(m.MAX_IMAGES + 1).fill(jpegPage) });
  assert.equal(v.ok, false); assert.equal(v.code, 'TOO_MANY_PAGES');
});
t('rejects an empty list and non-base64 data', () => {
  assert.equal(m.validateImages({ images: [] }).ok, false);
  assert.equal(m.validateImages({ images: [{ mime: 'image/jpeg', data: 'not base64!!' }] }).code, 'BAD_REQUEST');
});
t('rejects an oversize page image', () => {
  const v = m.validateImages({ images: [{ mime: 'image/jpeg', data: 'A'.repeat(m.MAX_IMAGE_CHARS + 4) }] });
  assert.equal(v.code, 'IMAGE_TOO_LARGE');
});

// ---- receiptsFromModel ----
t('keeps only valid page numbers, unique and sorted', () => {
  const r = m.receiptsFromModel({ receipts: [{ pages: [3, 1, 1, 9, 'x', 2] }] }, 3);
  assert.deepEqual(r[0].pages, [1, 2, 3]);
});
t('accepts a single receipt object without a receipts list', () => {
  assert.equal(m.receiptsFromModel({ supplier: 'A' }, 1).length, 1);
});

// ---- normalizeModelObject ----
t('image mode: day-first date and RM amount are read without OCR grounding', () => {
  const { suggestion } = m.normalizeModelObject({ date: '04/12/2026', amount: 'RM 1,234.50', category: 'PETROL', supplier: 'Shell' }, '', false);
  assert.equal(suggestion.receipt_date, '2026-12-04');
  assert.equal(suggestion.total, 1234.5);
  assert.equal(suggestion.category, 'PETROL');
  assert.equal(suggestion.category_code, '9020/0006');
  assert.equal(suggestion.merchant, 'Shell');
});
t('image mode: card-like invoice number is rejected', () => {
  const { suggestion } = m.normalizeModelObject({ invoice_number: '4111 1111 1111 1111' }, '', false);
  assert.equal(suggestion.invoice_no, null);
});
t('image mode: payment synonyms map to the five app options', () => {
  assert.equal(m.normalizeModelObject({ payment_method: 'DuitNow' }, '', false).suggestion.payment_method, 'Bank Transfer');
  assert.equal(m.normalizeModelObject({ payment_method: 'Touch n Go' }, '', false).suggestion.payment_method, 'E-Wallet');
  assert.equal(m.normalizeModelObject({ payment_method: 'Bitcoin' }, '', false).suggestion.payment_method, null);
});
t('image mode: an empty field is listed for review', () => {
  const { uncertain } = m.normalizeModelObject({ date: '2026-12-04' }, '', false);
  assert.ok(uncertain.includes('merchant'));
  assert.ok(uncertain.includes('total'));
  assert.ok(!uncertain.includes('receipt_date'));
});
t('text mode still refuses an amount that is not in the OCR text', () => {
  const { suggestion } = m.normalizeModelObject({ amount: 99.9 }, 'TOTAL 12.50 thank you', true);
  assert.equal(suggestion.total, null);
});
t('text mode still accepts a grounded amount', () => {
  const { suggestion } = m.normalizeModelObject({ amount: 12.5 }, 'TOTAL 12.50 thank you', true);
  assert.equal(suggestion.total, 12.5);
});

// ---- handle() with fake dependencies ----
const ORIGIN = 'https://wawa.example';
const okMireld = (content, usage = { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 }) => ({
  status: 200, retryAfter: null, body: JSON.stringify({ choices: [{ message: { content } }], usage }),
});
function deps(over = {}) {
  const calls = { begin: 0, finish: [], mireld: [] };
  const d = {
    allowedOrigin: ORIGIN,
    mireldConfigured: true,
    readSettings: async () => ({ enabled: true, limit: 100000 }),
    userContext: async () => ({ userId: 'u1', isMember: true }),
    begin: async () => { calls.begin++; return { allowed: true, usage_id: 7, model: 'mercury-3', remaining: 49 }; },
    finish: async (a) => { calls.finish.push(a); },
    callMireld: async (model, messages) => { calls.mireld.push({ model, messages }); return okMireld(JSON.stringify({ receipts: [{ pages: [1], supplier: 'Shell', date: '04/12/2026', amount: 50, category: 'PETROL', payment_method: 'Card', uncertain_fields: [] }] })); },
    ...over,
  };
  return { d, calls };
}
const post = (body, auth = 'Bearer abc') => new Request('https://x.test/wawa-ai-extract', {
  method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

await (async () => {
  const run = async (name, fn) => { try { await fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e.message); process.exitCode = 1; } };

  await run('image mode: sends image_url parts and returns receipts', async () => {
    const { d, calls } = deps();
    const res = await m.handle(post({ images: [jpegPage, pngPage] }), d);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'image');
    assert.equal(body.receipts[0].suggestion.merchant, 'Shell');
    assert.equal(body.receipts[0].suggestion.receipt_date, '2026-12-04');
    const parts = calls.mireld[0].messages[1].content;
    assert.equal(parts.filter((p) => p.type === 'image_url').length, 2);
    assert.ok(parts[1].image_url.url.startsWith('data:image/jpeg;base64,'));
    assert.equal(calls.mireld[0].model, 'mercury-3');
    assert.equal(calls.finish[0].outcome, 'ok');
  });

  await run('image mode: bad type is refused before a daily slot is used', async () => {
    const { d, calls } = deps();
    const res = await m.handle(post({ images: [{ mime: 'image/png', data: JPEG_B64 }] }), d);
    assert.equal(res.status, 415);
    assert.equal(calls.begin, 0);
  });

  await run('image mode: AI switched off returns AI_DISABLED and never calls Mireld', async () => {
    const { d, calls } = deps({ begin: async () => ({ allowed: false, reason: 'disabled' }) });
    const res = await m.handle(post({ images: [jpegPage] }), d);
    const body = await res.json();
    assert.equal(body.error, 'AI_DISABLED');
    assert.equal(calls.mireld.length, 0);
  });

  await run('image mode: daily limit returns DAILY_LIMIT_REACHED', async () => {
    const { d } = deps({ begin: async () => ({ allowed: false, reason: 'limit' }) });
    const body = await (await m.handle(post({ images: [jpegPage] }), d)).json();
    assert.equal(body.error, 'DAILY_LIMIT_REACHED');
  });

  await run('image mode: Mireld 429 is passed on as RATE_LIMITED with a finish record', async () => {
    const { d, calls } = deps({ callMireld: async () => ({ status: 429, body: '', retryAfter: '30' }) });
    const res = await m.handle(post({ images: [jpegPage] }), d);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('Retry-After'), '30');
    assert.equal(calls.finish[0].error_code, 'MIRELD_RATE_LIMIT');
  });

  await run('image mode: unreadable reply returns AI_INVALID_RESPONSE', async () => {
    const { d } = deps({ callMireld: async () => okMireld('sorry, I cannot help') });
    const body = await (await m.handle(post({ images: [jpegPage] }), d)).json();
    assert.equal(body.error, 'AI_INVALID_RESPONSE');
  });

  await run('Mireld credit exhausted (402) returns CREDITS_EXHAUSTED and records it', async () => {
    const { d, calls } = deps({ callMireld: async () => ({ status: 402, body: 'payment required', retryAfter: null }) });
    const res = await m.handle(post({ images: [jpegPage] }), d);
    const body = await res.json();
    assert.equal(res.status, 402);
    assert.equal(body.error, 'CREDITS_EXHAUSTED');
    assert.equal(calls.finish[0].error_code, 'MIRELD_CREDITS_EXHAUSTED');
  });

  await run('a 403 that mentions insufficient credit is also CREDITS_EXHAUSTED, a plain 403 is not', async () => {
    assert.equal(m.isCreditError(403, '{"error":"insufficient credits"}'), true);
    assert.equal(m.isCreditError(403, 'forbidden'), false);
    assert.equal(m.isCreditError(429, 'too many requests'), false);
  });

  await run('ai_enabled true but no daily limit: AI_LIMIT_NOT_SET, and no slot or Mireld call', async () => {
    const { d, calls } = deps({ readSettings: async () => ({ enabled: true, limit: null }) });
    const body = await (await m.handle(post({ images: [jpegPage] }), d)).json();
    assert.equal(body.error, 'AI_LIMIT_NOT_SET');
    assert.equal(calls.begin, 0);
    assert.equal(calls.mireld.length, 0);
  });

  await run('ai_enabled false: AI_DISABLED from the fresh setting, not from a cached value', async () => {
    const { d, calls } = deps({ readSettings: async () => ({ enabled: false, limit: 100000 }) });
    const body = await (await m.handle(post({ ocr_text: 'SHELL 04/12/2026 TOTAL 50.00 CARD' }), d)).json();
    assert.equal(body.error, 'AI_DISABLED');
    assert.equal(calls.begin, 0);
  });

  await run('settings read fails: INTERNAL, no Mireld call', async () => {
    const { d, calls } = deps({ readSettings: async () => { throw new Error('x'); } });
    const res = await m.handle(post({ images: [jpegPage] }), d);
    assert.equal(res.status, 500);
    assert.equal(calls.mireld.length, 0);
  });

  await run('no Bearer token: UNAUTHORIZED and no Mireld call', async () => {
    const { d, calls } = deps();
    const res = await m.handle(post({ images: [jpegPage] }, ''), d);
    assert.equal(res.status, 401);
    assert.equal(calls.mireld.length, 0);
  });

  await run('text mode: still works and keeps the old response shape', async () => {
    const { d, calls } = deps({ callMireld: async (model, messages) => { calls.mireld.push({ model, messages }); return okMireld(JSON.stringify({ date: '04/12/2026', supplier: 'Shell', amount: 50, category: 'PETROL', payment_method: 'Card' })); } });
    const body = await (await m.handle(post({ ocr_text: 'SHELL 04/12/2026 TOTAL 50.00 CARD' }), d)).json();
    assert.equal(body.mode, 'text');
    assert.equal(body.suggestion.total, 50);
    assert.equal(typeof calls.mireld[0].messages[1].content, 'string');
  });

  await run('missing key: AI_NOT_CONFIGURED and no slot used', async () => {
    const { d, calls } = deps({ mireldConfigured: false });
    const body = await (await m.handle(post({ images: [jpegPage] }), d)).json();
    assert.equal(body.error, 'AI_NOT_CONFIGURED');
    assert.equal(calls.begin, 0);
  });

  console.log(`\n${passed} checks run.`);
})();
