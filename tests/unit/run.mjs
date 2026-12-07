// Runs the unit tests against the real src/lib modules (no npm install needed).
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, '../../src/lib');
const dir = mkdtempSync(join(tmpdir(), 'wawa-unit-'));
for (const f of ['format.js', 'drafts.js']) copyFileSync(join(lib, f), join(dir, f));
// Modules that import other modules without the .js extension are rewritten for Node ESM.
const fixImports = (src) => src.replace(/from '\.\/([a-zA-Z]+)';/g, "from './$1.js';");
writeFileSync(join(dir, 'api.js'), fixImports(readFileSync(join(lib, 'api.js'), 'utf8')));
writeFileSync(join(dir, 'restore.js'), fixImports(readFileSync(join(lib, 'restore.js'), 'utf8')));
writeFileSync(join(dir, 'supabase.js'), 'export const supabase = new Proxy({}, { get: (_t, p) => globalThis.__sb[p] });\nexport const BUCKET = "wawa-receipts";\n');
writeFileSync(join(dir, 'ocr.js'), 'export const ocrFile = (...a) => globalThis.__ocr(...a);\n');
writeFileSync(join(dir, 'parse.js'), 'export const parseReceipt = (...a) => globalThis.__parse(...a);\nexport const splitReceipts = (...a) => globalThis.__split(...a);\nexport const vendorKey = (m) => String(m || "").toLowerCase().replace(/[^a-z]/g, "");\n');
// v2.1: the real ai.js runs against a fake supabase client (globalThis.__sb). Page rendering needs pdf.js and a
// browser canvas, so it is replaced by a stub (globalThis.__pagesForAi).
writeFileSync(join(dir, 'ai.js'), fixImports(readFileSync(join(lib, 'ai.js'), 'utf8')));
writeFileSync(join(dir, 'pageImages.js'), 'export const AI_MAX_PAGES = 6;\nexport const pagesForAi = (...a) => globalThis.__pagesForAi(...a);\n');
writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
copyFileSync(join(here, 'drafts.test.mjs'), join(dir, 'test.mjs'));
copyFileSync(join(here, 'restore.test.mjs'), join(dir, 'restore-test.mjs'));
copyFileSync(join(here, 'ai-read.test.mjs'), join(dir, 'ai-read-test.mjs'));
// Rev3 SQL is used by the contract tests (column and function names). Default: the rev3 folder next to the project.
const rev3 = process.env.REV3_SQL || join(here, '../../../../rev3/0001_wawa_v2_initial_rev3.sql');
const env = { ...process.env, REV3_SQL: rev3, SRC_LIB: lib };
let status = 0;
for (const f of ['test.mjs', 'restore-test.mjs', 'ai-read-test.mjs']) {
  const r = spawnSync(process.execPath, [join(dir, f)], { stdio: 'inherit', env });
  status = status || (r.status ?? 1);
}
process.exit(status);
