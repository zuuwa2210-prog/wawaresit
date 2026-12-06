# Wawa Receipt Vault v2.0 (Mireld AI Edition)

One project, one deploy to Netlify. It connects to the Supabase project **wawaresit** and uses the Edge Function **wawa-ai-extract** for Mireld suggestions.

## What is in this folder

| Path | What it is |
|---|---|
| `src/`, `public/`, `index.html`, `vite.config.js`, `package.json`, `netlify.toml` | The web app (PWA). Netlify builds this. |
| `supabase/migrations/0001_wawa_v2_initial_rev3.sql` | Revision 3 schema. **Already applied to wawaresit. Do not run it again.** |
| `supabase/functions/wawa-ai-extract/index.ts` | The Edge Function, one file. **Already deployed on wawaresit.** Kept here for reference and redeploys. |
| `supabase/ops/` | Check and maintenance scripts. `00`, `02`, `04`, `06` are read-only. `03` turns AI on. `05` changes function privileges. Run only with approval. |
| `supabase/archive-v1/` | Old v1 migrations. Not used. Do not run. |
| `tests/` | Tests. Not used by Netlify. |

Not included on purpose: the destructive reset script from v1, the Mireld test scripts, and any real API key. The Mireld key lives only in Supabase.

## Environment variables for Netlify

Set these in **Netlify > Site configuration > Environment variables** before the first build.

| Name | Value | Secret? |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://huuldzmljeeubvstzare.supabase.co` | No |
| `VITE_SUPABASE_ANON_KEY` | the legacy anon key of wawaresit (in `.env.example`) | No (public by design; security comes from RLS) |

Notes:
- Only these two are read by the browser. **Do not add `MIRELD_API_KEY` to Netlify.** It is not needed there.
- Vite reads them at build time. If you change them, trigger a new deploy.
- `NODE_VERSION=20` is already set in `netlify.toml`.

## Secrets for Supabase (Edge Function only)

Set these in Supabase for project **wawaresit** (Edge Functions > Secrets). Do not paste them in chat.

| Name | Value | Status |
|---|---|---|
| `MIRELD_API_KEY` | your Mireld key | Needed for AI. Set it once. |
| `ALLOWED_ORIGIN` | your Netlify address, e.g. `https://your-site.netlify.app` | Recommended. Without it, the function accepts any origin (`*`). |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically.

## Deploy in one go (no terminal)

1. **Netlify (choose one):**
   - **A. From Git (recommended, Netlify builds it):** put this folder in a new, private GitHub repository you own, then in Netlify choose Add new site > Import an existing project. Build command `npm run build` and publish folder `dist` are already in `netlify.toml`.
   - **B. Build here, drop the result:** a dragged source folder is NOT built by Netlify and will not work. Instead, on your computer run `npm install` then `npm run build` (with the two `VITE_` variables in a `.env` file), and drag the generated `dist` folder onto Netlify (Deploys > Deploy manually).
2. Add the two `VITE_` variables above, then deploy.
3. Copy your Netlify address. In Supabase, set `ALLOWED_ORIGIN` to that address (step above).
4. Open the site, log in with a member account, and check **Home** and **Register** load.

## Current state of the AI (important)

- The function `wawa-ai-extract` is deployed, but **AI is OFF** in the database (`ai_enabled = false`, no daily limit set). Nothing calls Mireld and no credits are spent until you turn it on.
- Turning AI on needs two decisions from you: the **daily limit** (number of requests) and a go-ahead to start paying for Mireld. Run `supabase/ops/03-ENABLE-AI-DO-NOT-RUN-until-approved.sql` only after that.
- To stop AI at any time: `select public.wawa_set_setting('ai_enabled', 'false'::jsonb);`
- AI only sees the **OCR text** of one receipt. It never receives the image or PDF. Its suggestion is shown for review; nothing is saved until the user confirms.

## Before you turn AI on: privilege check

The AI RPCs `wawa_ai_begin` and `wawa_ai_finish` must be callable by `service_role` only. An earlier check showed they may also be granted to `authenticated` on wawaresit.

1. Run `supabase/ops/04-diagnose-ai-privileges-READONLY.sql` in SQL Editor (read-only) and check the output.
2. If `authenticated` or `anon` can run them, run `05-fix-ai-function-privileges.sql` (needs approval), then `06-verify-final-privileges-READONLY.sql`.

## Data flow (summary)

- Upload and OCR (Tesseract.js) run in the browser. Files stay on the device as drafts until the user confirms.
- Confirmed records go to Supabase with status `confirmed`. OCR text goes to `wawa_receipt_text`.
- Delete moves a record to **Recently Deleted**. Restore and permanent delete (needs the WR number) are in More > Recently Deleted.
- Backup and restore use the Rev3 RPCs (`wawa_restore_*`). Add missing is the default. Overwrite needs the WR number, per record.

## Known limits and what is NOT verified

- **Not built here.** The sandbox has no network, so `npm install` and `npm run build` were not run. Netlify's build is the first real build. If it fails, send the log.
- **Not tested against the live database.** Tests use fakes that mirror the Rev3 rules. The live triggers and RPC privileges still need the checks above.
- **Tesseract** downloads its language data from a CDN on first use. The first OCR needs internet access.
- **Old file backups** (v1 stored files) are listed but not restored. Rev3 has no file storage.
- **No `package-lock.json`** is included. Netlify installs the latest matching versions. Pin them after the first successful build if you want reproducible builds.
- **`xlsx`** is installed from the SheetJS CDN, as in v1.2.0.
- **Mobile layout** has not been checked on a phone.
- The duplicate `cat_uncertain` key in `src/i18n.js` is from v1 and was left unchanged. It only causes a build warning.

## Local checks (optional, after `npm install`)

    npm run build
    node tests/unit/run.mjs
