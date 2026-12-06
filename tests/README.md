# Tests for the local draft workflow

These tests check the rules in Revision 3 (`0001_wawa_v2_initial_rev3.sql`):
- Uploads and OCR results stay on the device as drafts. Nothing is written to Supabase until the user confirms.
- Confirmed records are inserted with status `confirmed`, only in the columns rev3 grants.
- OCR text is stored in `wawa_receipt_text` with the SHA-256 hash that rev3 checks.
- Retry OCR works from the device copy of the file and never writes to Supabase.
- Duplicates only produce a warning. Nothing is deleted automatically.
- Deleting a register row uses `wawa_soft_delete`. Deleting a draft only removes it from the device.

## 1. Unit tests (no npm install needed)

    node tests/unit/run.mjs

Runs `src/lib/api.js` and `src/lib/drafts.js` (15 draft tests), then `src/lib/restore.js` (12 restore tests), against fake Supabase, OCR and IndexedDB.
The column and function lists are read from the rev3 SQL file, so the tests fail if the app calls an RPC or parameter that Rev3 does not have. Set `REV3_SQL=/path/to/0001_wawa_v2_initial_rev3.sql` if it is not in the default place.

## 2. Build check (no npm install needed)

    ESBUILD_JS=/path/to/esbuild/lib/main.js NODE_PATH_EXTRA=/path/to/node_modules OUT_DIR=./out node tests/build/build-check.mjs

Bundles `src/main.jsx` with esbuild. Packages that are not installed (`@supabase/supabase-js`, `tesseract.js`, `xlsx`) are replaced by stubs.
This only checks imports and syntax. It is NOT a replacement for the real build:

    npm install
    npm run build

## 3. Browser tests (needs Chrome and a served build)

Serve a build that contains `index.html`, `main.js`, `main.css` and the `public/` files, then run:

    WAWA_URL=http://localhost:8766/index.html CHROME_PATH=/usr/bin/google-chrome PUPPETEER_CORE=/path/to/puppeteer-core node tests/browser/draft-flow.cjs

It checks, in a real browser with a recording fake Supabase: a draft shows in Review, survives a refresh, is confirmed as one `confirmed` insert with its OCR text, and is removed from the device afterwards.

Recently Deleted and Backup restore (25 checks). The backup ZIP is built in the test with jszip (`JSZIP_JS` if it is not in the default place):

    WAWA_URL=http://localhost:8766/index.html CHROME_PATH=/usr/bin/google-chrome PUPPETEER_CORE=/path/to/puppeteer-core JSZIP_JS=/path/to/jszip node tests/browser/restore-and-deleted.cjs

It checks: Recently Deleted lists only soft-deleted records; permanent delete stays disabled until the WR number is typed (trimmed); restore calls `wawa_restore_deleted`; a backup is checked first and nothing is written; Overwrite needs the WR number; Add missing asks first and makes no direct table write.

`tests/browser/debug-load.cjs` is a helper that prints page errors. It is not part of the test run.

## What is NOT covered by these tests

- The real Supabase database and its triggers. Only rev3 SQL rules are mirrored in the fakes.
- OCR quality (Tesseract) and PDF rendering.
- The AI Edge Function and Mireld. These are not called by any test.
- The real Rev3 functions (`wawa_restore_*`, `wawa_purge_receipt`, `wawa_soft_delete`). The browser and unit tests mirror their names and checks in a fake. They do not run the SQL.
- Reading and writing the backup ZIP in the real browser flow beyond the checks above (`createBackup` needs the storage bucket, which Rev3 does not have).
- Restoring from a v1 or v2 backup file. Only v3 is tested.
- Visual layout on phones.
