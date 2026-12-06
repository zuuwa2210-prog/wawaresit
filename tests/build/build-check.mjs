// Bundles src/main.jsx with esbuild. Used when npm install is not possible.
// Packages that are not installed are replaced by stubs (see stubs/). Real npm build is still required: npm run build.
const esbuild = await import(process.env.ESBUILD_JS || 'esbuild');
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = process.env.OUT_DIR || path.join(here, 'out');
const stubs = path.join(here, 'stubs');
mkdirSync(stubs, { recursive: true });
// The browser test installs its own fake client through globalThis.__supabaseStub. Without it, the stub throws.
writeFileSync(path.join(stubs, 'supabase.js'), "export const createClient = (u, k, o) => (globalThis.__supabaseStub ? globalThis.__supabaseStub(u, k, o) : (() => { throw new Error('stub: install @supabase/supabase-js for a real build'); })());\n");
writeFileSync(path.join(stubs, 'tesseract.js'), "export default { createWorker: async () => { throw new Error('stub'); } };\nexport const createWorker = async () => { throw new Error('stub'); };\n");
writeFileSync(path.join(stubs, 'xlsx.js'), "export const utils = {}; export const writeFile = () => {}; export const read = () => ({ SheetNames: [], Sheets: {} });\n");
writeFileSync(path.join(stubs, 'worker.js'), "export default 'worker.js';\n");
const pick = (f) => path.join(stubs, f);
const res = await esbuild.build({
  entryPoints: [path.join(root, 'src/main.jsx')], bundle: true, format: 'esm', outdir: out, jsx: 'automatic',
  loader: { '.js': 'jsx', '.css': 'css', '.jpg': 'file', '.png': 'file' },
  nodePaths: (process.env.NODE_PATH_EXTRA || '').split(path.delimiter).filter(Boolean),
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /\?url$/ }, () => ({ path: pick('worker.js') }));
    b.onResolve({ filter: /^@supabase\/supabase-js$/ }, () => ({ path: pick('supabase.js') }));
    b.onResolve({ filter: /^tesseract\.js$/ }, () => ({ path: pick('tesseract.js') }));
    b.onResolve({ filter: /^xlsx$/ }, () => ({ path: pick('xlsx.js') }));
  } }],
  metafile: true, logLevel: 'warning',
  define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' }) },
});
console.log('bundle ok, inputs:', Object.keys(res.metafile.inputs).length);
