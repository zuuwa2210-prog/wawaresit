// Restore and Recently Deleted: checks against the real src/lib/restore.js with a fake RPC client.
// The fake only records calls. It does not apply Rev3 rules, so the contract checks below read the SQL file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const REV3_SQL = process.env.REV3_SQL;
const SRC_DIR = process.env.SRC_LIB;           // set by run.mjs: the copied src/lib folder
const sql = readFileSync(REV3_SQL, 'utf8');
const restoreSrc = readFileSync(new URL('./restore.js', import.meta.url), 'utf8');   // copied next to this file

// ---------- Rev3 contract: function names and parameter names ----------
// Parse "create or replace function public.NAME( p_a type, p_b type default x ) returns|language"
const sigs = new Map();
for (const m of sql.matchAll(/create or replace function public\.(\w+)\(([\s\S]*?)\)\s*(?:returns|language)/g)) {
  const params = m[2].split(',').map((p) => p.trim().split(/\s+/)[0]).filter((x) => x.startsWith('p_'));
  sigs.set(m[1], params);
}

// ---------- fake RPC client ----------
const calls = [];
let fail = null;            // { name, error } to make one function fail
let deletedCount = 1;
globalThis.__sb = {
  rpc: async (name, args) => {
    calls.push({ name, args });
    if (fail && fail.name === name) return { data: null, error: { message: fail.error } };
    if (name === 'wawa_restore_add_missing') {
      return { data: { added: args.p_receipts.length, existing_untouched: 0, conflicts: [], invalid: [], ocr_texts: args.p_texts.length, line_items: args.p_line_items.length, activity_imported: args.p_activity.length, duplicate_links: 0 }, error: null };
    }
    if (name === 'wawa_restore_deleted') return { data: deletedCount, error: null };
    if (name === 'wawa_restore_preview') return { data: { new: args.p_receipts.length, identical: 0, different: [], conflicts: [], invalid: [] }, error: null };
    return { data: null, error: null };
  },
};

const { addMissing, previewRestore, overwriteOne, restoreDeleted, purgeDeleted, confirmMatches, RECEIPT_BATCH, ACTIVITY_BATCH } = await import('./restore.js');

let passed = 0;
const t = async (name, fn) => {
  calls.length = 0; fail = null; deletedCount = 1;
  await fn();
  passed++; console.log('ok -', name);
};

// ---------- 1. contract with Rev3 ----------
await t('every RPC used by restore.js exists in Rev3 with the same parameter names', () => {
  const names = [...restoreSrc.matchAll(/rpc\('(\w+)'/g)].map((m) => m[1]);
  assert.ok(names.length >= 5, 'expected at least 5 rpc calls');
  for (const n of names) assert.ok(sigs.has(n), 'missing in Rev3: ' + n);
  // parameter keys used in the source must exist in the SQL signature
  const used = [...restoreSrc.matchAll(/\b(p_\w+):/g)].map((m) => m[1]);
  for (const k of used) {
    const owners = [...sigs.entries()].filter(([, ps]) => ps.includes(k)).map(([n]) => n);
    assert.ok(owners.length, 'parameter not in Rev3: ' + k);
  }
  assert.deepEqual(sigs.get('wawa_restore_add_missing'), ['p_receipts', 'p_texts', 'p_line_items', 'p_activity']);
  assert.deepEqual(sigs.get('wawa_restore_overwrite'), ['p_id', 'p_record', 'p_confirm']);
  assert.deepEqual(sigs.get('wawa_purge_receipt'), ['p_id', 'p_confirm']);
  assert.deepEqual(sigs.get('wawa_restore_deleted'), ['p_ids']);
});

await t('restore.js and exporter.js never write to tables directly', () => {
  const exporterSrc = readFileSync(SRC_DIR + '/exporter.js', 'utf8');
  for (const [label, src] of [['restore.js', restoreSrc], ['exporter.js', exporterSrc]]) {
    assert.ok(!/\.from\('wawa_/.test(src) || label === 'exporter.js', label + ' must not query wawa tables directly');
    assert.ok(!/\.(upsert|insert|delete|update)\(/.test(src), label + ' must not insert, upsert, update or delete directly');
    assert.ok(!/from\('wawa_(receipts|line_items|activity|receipt_text)'\)\s*\.(upsert|insert|delete|update)/.test(src), label + ' writes to a wawa table');
  }
});

// ---------- 2. add missing: batching ----------
const mkRec = (i) => ({ id: 'r' + i, receipt_no: 'WR-' + String(i).padStart(5, '0'), folder: 'ANIS' });
await t('add missing: at most 500 receipts per call, items and text stay with their receipt', async () => {
  const receipts = Array.from({ length: 1200 }, (_, i) => mkRec(i));
  const line_items = receipts.filter((r, i) => i % 3 === 0).map((r) => ({ receipt_id: r.id, description: 'x', position: 0 }));
  const receipt_text = receipts.map((r) => ({ receipt_id: r.id, ocr_text: 'a', text_hash: 'h' }));
  const progress = [];
  const out = await addMissing({ receipts, line_items, receipt_text, activity: [] }, (d, n) => progress.push([d, n]));
  const adds = calls.filter((c) => c.name === 'wawa_restore_add_missing');
  assert.equal(adds.length, 3);
  for (const c of adds) assert.ok(c.args.p_receipts.length <= RECEIPT_BATCH);
  // every item and text went in the same call as its receipt
  for (const c of adds) {
    const ids = new Set(c.args.p_receipts.map((r) => r.id));
    for (const li of c.args.p_line_items) assert.ok(ids.has(li.receipt_id));
    for (const tx of c.args.p_texts) assert.ok(ids.has(tx.receipt_id));
  }
  assert.equal(out.added, 1200);
  assert.equal(out.line_items, line_items.length);
  assert.equal(out.ocr_texts, receipts.length);
  assert.deepEqual(progress.at(-1), [1200, 1200]);
});

await t('add missing: history rows go with their receipt; extra history chunks follow with no receipts', async () => {
  const receipts = [mkRec(1), mkRec(2)];
  const activity = [];
  for (let i = 0; i < ACTIVITY_BATCH + 10; i++) activity.push({ receipt_id: 'r2', receipt_no: 'WR-00002', action: 'corrected', created_at: 'x' + i });
  activity.push({ receipt_id: null, receipt_no: 'WR-99999', action: 'purged', created_at: 'y' });
  await addMissing({ receipts, line_items: [], receipt_text: [], activity }, () => {});
  const adds = calls.filter((c) => c.name === 'wawa_restore_add_missing');
  assert.equal(adds.length, 2);
  assert.equal(adds[0].args.p_receipts.length, 2);
  assert.equal(adds[1].args.p_receipts.length, 0);
  assert.ok(adds.every((c) => c.args.p_activity.length <= ACTIVITY_BATCH));
  const total = adds.reduce((n, c) => n + c.args.p_activity.length, 0);
  assert.equal(total, activity.length);
  // the row with no receipt is sent exactly once, in some call
  const nulls = adds.reduce((n, c) => n + c.args.p_activity.filter((a) => a.receipt_id === null).length, 0);
  assert.equal(nulls, 1);
});

await t('add missing: a failing call stops with the error (nothing is deleted)', async () => {
  fail = { name: 'wawa_restore_add_missing', error: 'WAWA_BATCH_TOO_LARGE' };
  await assert.rejects(() => addMissing({ receipts: [mkRec(1)], line_items: [], receipt_text: [], activity: [] }, () => {}), /WAWA_BATCH_TOO_LARGE/);
  assert.ok(!calls.some((c) => /delete|upsert/.test(c.name)));
});

// ---------- 3. preview ----------
await t('preview sends the backup receipts and writes nothing', async () => {
  const res = await previewRestore([mkRec(1), mkRec(2)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'wawa_restore_preview');
  assert.equal(calls[0].args.p_receipts.length, 2);
  assert.equal(res.new, 2);
});

// ---------- 4. overwrite and permanent delete need the WR number ----------
await t('WR number match: trimmed, exact, case-sensitive', () => {
  assert.equal(confirmMatches('WR-00001', 'WR-00001'), true);
  assert.equal(confirmMatches('WR-00001', '  WR-00001 '), true);
  assert.equal(confirmMatches('WR-00001', 'wr-00001'), false);
  assert.equal(confirmMatches('WR-00001', ''), false);
  assert.equal(confirmMatches('WR-00001', undefined), false);
  assert.equal(confirmMatches(null, 'x'), false);
});

await t('overwrite: wrong or missing WR number sends nothing', async () => {
  await assert.rejects(() => overwriteOne('r1', 'WR-00001', { id: 'r1' }, 'WR-00002'), /MISMATCH/);
  assert.equal(calls.length, 0);
});

await t('overwrite: matching WR number calls wawa_restore_overwrite with the backup record', async () => {
  await overwriteOne('r1', 'WR-00001', { id: 'r1', total: 5 }, ' WR-00001 ');
  assert.equal(calls[0].name, 'wawa_restore_overwrite');
  assert.deepEqual(calls[0].args, { p_id: 'r1', p_record: { id: 'r1', total: 5 }, p_confirm: 'WR-00001' });
});

await t('permanent delete: needs the WR number; calls wawa_purge_receipt only when it matches', async () => {
  await assert.rejects(() => purgeDeleted('r1', 'WR-00001', 'WR-9'), /MISMATCH/);
  assert.equal(calls.length, 0);
  await purgeDeleted('r1', 'WR-00001', 'WR-00001');
  assert.deepEqual(calls[0], { name: 'wawa_purge_receipt', args: { p_id: 'r1', p_confirm: 'WR-00001' } });
});

// ---------- 5. Recently Deleted restore ----------
await t('restore from Recently Deleted calls wawa_restore_deleted with the id list', async () => {
  const n = await restoreDeleted(['r1']);
  assert.equal(n, 1);
  assert.deepEqual(calls[0], { name: 'wawa_restore_deleted', args: { p_ids: ['r1'] } });
});

await t('restore from Recently Deleted reports an error when Rev3 restores nothing', async () => {
  deletedCount = 0;
  await assert.rejects(() => restoreDeleted(['r1']), /NOT_RESTORED/);
});

console.log(`\n${passed} restore tests passed`);
