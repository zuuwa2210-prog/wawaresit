# Wawa Receipt Vault v2.1 (Mireld AI Edition)

One project, one deploy to Netlify. It connects to the Supabase project **wawaresit**. **Mireld AI is the primary receipt reader** (through the Edge Function **wawa-ai-extract**). Tesseract.js on the device is the fallback when Mireld is off, out of credit, or fails.

## What is in this folder

| Path | What it is |
|---|---|
| `src/`, `public/`, `index.html`, `vite.config.js`, `package.json`, `netlify.toml` | The web app (PWA). Netlify builds this. |
| `supabase/migrations/0001_wawa_v2_initial_rev3.sql` | Revision 3 schema. **Already applied to wawaresit. Do not run it again.** |
| `supabase/functions/wawa-ai-extract/index.ts` | The Edge Function, one file. v2.1 adds page-image reading. **The version on wawaresit is the v2.0 text-only one until you paste this file into the dashboard and deploy it (see below).** |
| `supabase/ops/` | Check and maintenance scripts. `00`, `02`, `04`, `06` are read-only. `03` turns AI on. `05` changes function privileges. Run only with approval. |
| `supabase/archive-v1/` | Old v1 migrations. Not used. Do not run. |
| `tests/` | Tests (unit, Edge Function logic, build check, browser). Not used by Netlify. |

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

## Sign-in troubleshooting

**"Wawa cannot reach Supabase (...)" or "Load failed" after sign-in**

The browser never reached the Supabase project. Check the host shown in the message:
1. Netlify > Site configuration > Environment variables. `VITE_SUPABASE_URL` must be exactly `https://huuldzmljeeubvstzare.supabase.co` (project **wawaresit**, no trailing slash, no spaces). Other project names or typos will fail this way.
2. Netlify builds the variables in at build time. After changing them, click **Trigger deploy > Clear cache and deploy site**.
3. Hard-refresh the page (or open it in a private window) so the old service worker cache is not used.

**"This account is not allowed to use Wawa yet"**

Sign-in worked, but the account is not a member. Run this once in the Supabase SQL Editor for project **wawaresit** (replace the email and name; this is the approved manual step 2 of Rev3):

    insert into public.wawa_members (user_id, display_name)
    select id, 'Anis' from auth.users where email = 'your-email@example.com'
    on conflict do nothing;

Then sign out and sign in again.

## Turning AI ON (manual steps, owner only)

The code in this package is ready. The database and Supabase function are NOT changed by this package. Do these steps yourself, in this order:

1. **Deploy the Edge Function** (Supabase dashboard > Edge Functions > `wawa-ai-extract` > edit). Replace the code with `supabase/functions/wawa-ai-extract/index.ts` from this folder and deploy. Secrets stay as they are. Do not paste the Mireld key in chat.
2. **Set the daily limit to the highest value allowed.** Rev3 refuses all AI requests while no number is set, so AI cannot be ON without one. `100000` is the largest value the ops script allows, which is effectively no limit. In the Supabase SQL Editor (wawaresit):

       select public.wawa_set_setting('ai_daily_limit', '100000'::jsonb);

3. **Turn AI on** (run in a signed-in member session, as in `supabase/ops/03`):

       select public.wawa_set_setting('ai_enabled', 'true'::jsonb);

4. **Redeploy the website** on Netlify (the new Upload screen and credit pop-up are in the build).

To turn AI OFF at any time: `select public.wawa_set_setting('ai_enabled', 'false'::jsonb);`

What users see:
- The Upload screen has an AI reading checkbox, on by default. Users can switch it off on their own device.
- When Mireld credit has run out or is not enough, a pop-up tells the user. The file is then read on the device, and nothing is saved without confirmation.
- Other AI problems (switched off, timeout, unreadable reply) show a short note on the job card and fall back to the device reader.

Rules that still apply:
- The Mireld key lives only in Supabase Secrets. It is never in the browser, Netlify or GitHub.
- Images and PDFs are not stored in Supabase or in the Edge Function.
- Only one record's OCR text is sent when a user taps Suggest with AI.

## Mireld image reading (v2.1)

How an upload works now:

1. The file is read in the browser (JPG, JPEG, PNG, or PDF with up to **6 pages**). Each page becomes a JPEG, in memory only.
2. The pages go to `wawa-ai-extract` with the user's session. The function checks the sign-in and membership, reserves one daily slot, and makes one call to Mireld.
3. Mireld returns one entry per receipt it finds (a file can hold several). Each entry is shown as a **local draft** with the values filled in and every uncertain field flagged.
4. The user checks each draft in **Needs Review** and confirms. Only then is a record saved to Supabase.

If Mireld cannot be used (AI off, daily limit, timeout, error, more than 6 pages, pages too large), the file is read on the device with Tesseract.js, and the Upload card says why.

**Deploying the v2.1 Edge Function (needs your approval, not done by this package):**
1. Supabase dashboard > Edge Functions > `wawa-ai-extract` > edit. Replace the code with `supabase/functions/wawa-ai-extract/index.ts` from this folder, then deploy.
2. Secrets stay the same (`MIRELD_API_KEY`, `ALLOWED_ORIGIN`). Do not paste the key in chat.
3. AI stays OFF in the database until the approved steps in `supabase/ops/`.

**Not verified yet (read this before relying on it):**
- The **image format** for `mercury-3` is taken from the usual chat-completions pattern (`image_url` parts with a base64 JPEG data URL). I could not find Mireld's own documentation for image input, so this format has **not been tested against Mireld**. Make one test call with a single page only after approval, and check the reply. If Mireld rejects it, the function returns an error and the device reader takes over, so nothing is lost, but the AI result will not appear.
- Credit use per page image is **not measured**. Image input can use far more credits than text. Watch the usage in the Mireld portal after the first uploads.
- Mireld's **credit-exhausted signal is not verified**. The function treats HTTP 402, or a 403/429 whose text mentions credit, quota, balance or insufficient, as "credits exhausted". If Mireld signals it differently, the pop-up will not show; the error appears as a generic AI failure instead. Check the first real out-of-credit reply and adjust `isCreditError` in the function.
- Mireld's token counts are used only if the reply includes them; the credit figure is an estimate.

## Before you turn AI on: privilege check

The AI RPCs `wawa_ai_begin` and `wawa_ai_finish` must be callable by `service_role` only. An earlier check showed they may also be granted to `authenticated` on wawaresit.

1. Run `supabase/ops/04-diagnose-ai-privileges-READONLY.sql` in SQL Editor (read-only) and check the output.
2. If `authenticated` or `anon` can run them, run `05-fix-ai-function-privileges.sql` (needs approval), then `06-verify-final-privileges-READONLY.sql`.

## Data flow (summary)

- Upload: Mireld reads page images when allowed (default on). Otherwise, or on failure, Tesseract.js reads the file in the browser. Files stay on the device as drafts until the user confirms.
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
- Mireld image input is **unverified** (see above). PDF rendering and the Upload screen were checked only with fakes, not in a live browser against Mireld.

## Local checks (optional, after `npm install`)

    npm run build
    node tests/unit/run.mjs
    node --experimental-strip-types tests/edge/ai-extract.test.mjs
