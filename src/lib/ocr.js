// Free, in-browser receipt reading. No paid API, nothing uploaded.
// Images: Tesseract.js (open source). PDFs: pdf.js text layer per page; pages without text (CamScanner scans)
// are rendered and read with Tesseract. Language data (~15 MB, English + Malay) is downloaded once from
// jsDelivr and cached by the browser.
import Tesseract from 'tesseract.js';
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
export const MAX_PAGES = 40;

let workerP = null;
let progressCb = null;
function getWorker() {
  if (!workerP) {
    workerP = Tesseract.createWorker(['eng', 'msa'], 1, { logger: (m) => progressCb?.(m) })
      .catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

async function toBitmap(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch (e) { return await createImageBitmap(blob); }
}

function draw(src, deg, maxSide, enhance = false) {
  const w = src.width, h = src.height, s = Math.min(3, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round((deg % 180 ? h : w) * s); c.height = Math.round((deg % 180 ? w : h) * s);
  const x = c.getContext('2d', { willReadFrequently: enhance });
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.translate(c.width / 2, c.height / 2); x.rotate((deg * Math.PI) / 180);
  x.drawImage(src, (-w * s) / 2, (-h * s) / 2, w * s, h * s);
  if (enhance) {
    // grayscale + contrast stretch: helps faded thermal print
    const d = x.getImageData(0, 0, c.width, c.height), a = d.data;
    let lo = 255, hi = 0;
    for (let i = 0; i < a.length; i += 16) { const v = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; if (v < lo) lo = v; if (v > hi) hi = v; }
    const span = Math.max(40, hi - lo);
    for (let i = 0; i < a.length; i += 4) {
      let v = ((0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]) - lo) * 255 / span;
      v = Math.max(0, Math.min(255, (v - 128) * 1.5 + 128));
      a[i] = a[i + 1] = a[i + 2] = v;
    }
    x.putImageData(d, 0, 0);
  }
  return c;
}
const release = (c) => { if (c) { c.width = 0; c.height = 0; } };

function linesOf(data) {
  const out = [];
  (data.blocks || []).forEach((b) => (b.paragraphs || []).forEach((p) => (p.lines || []).forEach((l) => {
    const text = (l.text || '').replace(/\s+/g, ' ').trim();
    if (text) out.push({ text, conf: Math.round(l.confidence || 0), words: (l.words || []).map((w) => ({ text: w.text, conf: Math.round(w.confidence || 0) })) });
  })));
  if (!out.length && data.text) data.text.split('\n').map((s) => s.trim()).filter(Boolean).forEach((text) => out.push({ text, conf: Math.round(data.confidence || 0), words: [] }));
  return out;
}
const score = (lines) => lines.reduce((a, l) => a + l.words.filter((w) => w.conf >= 75 && /[A-Za-z0-9]{3,}/.test(w.text)).reduce((s, w) => s + w.text.length, 0), 0);

async function recognize(canvas) {
  const w = await getWorker();
  const r = await w.recognize(canvas, {}, { blocks: true, text: true });
  release(canvas);
  return { lines: linesOf(r.data), confidence: Math.round(r.data.confidence || 0), text: r.data.text || '' };
}

async function ocrSource(src, rotation, onProgress) {
  let deg = rotation;
  if (deg === null || deg === undefined) {
    onProgress?.({ phase: 'orient' });
    let best = { deg: 0, s: -1 };
    for (const d of [0, 90, 270, 180]) {
      const s = score((await recognize(draw(src, d, 1100))).lines);
      if (s > best.s) best = { deg: d, s };
      if (d === 0 && s >= 60) break;
    }
    deg = best.deg;
  }
  onProgress?.({ phase: 'read', pct: 0 });
  let r = await recognize(draw(src, deg, 2400));
  if (r.confidence < 60) {
    onProgress?.({ phase: 'enhance' });
    const e = await recognize(draw(src, deg, 2400, true));
    if (score(e.lines) > score(r.lines)) r = { ...e, enhanced: true };
  }
  return { ...r, rotation: deg };
}

async function pdfPage(doc, i, rotation, onProgress) {
  const page = await doc.getPage(i);
  const tc = await page.getTextContent();
  const rows = {};
  tc.items.forEach((it) => { if (!it.str?.trim()) return; const y = Math.round(it.transform[5] / 4); (rows[y] = rows[y] || []).push(it); });
  const lines = Object.keys(rows).map(Number).sort((a, b) => b - a).map((y) => ({
    text: rows[y].sort((a, b) => a.transform[4] - b.transform[4]).map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim(), conf: 99, words: [],
  })).filter((l) => l.text);
  if (lines.map((l) => l.text).join('').replace(/\s/g, '').length >= 40) {
    page.cleanup();
    return { lines, confidence: 99, text: lines.map((l) => l.text).join('\n'), rotation: 0, source: 'pdf-text' };
  }
  const vp = page.getViewport({ scale: 2.5 });
  const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  page.cleanup();
  const r = await ocrSource(c, rotation, onProgress);
  release(c);
  return { ...r, source: 'pdf-ocr' };
}

// Returns { pages: [{ page, lines, confidence, text, rotation, source, error }], pageCount, truncated }
// onProgress receives { phase: 'download'|'orient'|'read'|'enhance', page, pages, pct }
export async function ocrFile(blob, mime, { rotation = null, onlyPages = null, onProgress } = {}) {
  let ctx = { page: 1, pages: 1 };
  const prog = (p) => onProgress?.({ ...ctx, ...p });
  progressCb = (m) => {
    if (/loading|initializ/i.test(m.status)) prog({ phase: 'download', pct: Math.round((m.progress || 0) * 100) });
    else if (/recognizing/i.test(m.status)) prog({ phase: 'read', pct: Math.round((m.progress || 0) * 100) });
  };
  try {
    if (mime !== 'application/pdf') {
      const bmp = await toBitmap(blob);
      try { return { pages: [{ page: 1, ...(await ocrSource(bmp, rotation, prog)), source: 'image-ocr' }], pageCount: 1, truncated: false }; }
      finally { bmp.close?.(); }
    }
    let doc;
    try { doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise; }
    catch (e) { throw new Error('PDF_UNREADABLE'); }
    const count = doc.numPages;
    const list = (onlyPages || Array.from({ length: Math.min(count, MAX_PAGES) }, (_, k) => k + 1));
    const pages = [];
    for (const i of list) {
      ctx = { page: i, pages: count };
      prog({ phase: 'read', pct: 0 });
      try { pages.push({ page: i, ...(await pdfPage(doc, i, rotation, prog)) }); }
      catch (e) { pages.push({ page: i, lines: [], confidence: 0, text: '', error: e?.message || String(e) }); }
    }
    await doc.destroy();
    return { pages, pageCount: count, truncated: count > MAX_PAGES && !onlyPages };
  } finally { progressCb = null; }
}
