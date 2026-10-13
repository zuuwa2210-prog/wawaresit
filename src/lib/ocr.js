// Free, in-browser receipt reading. No paid API.
// Images: Tesseract.js (open source, Apache-2.0). PDFs: pdf.js text layer, or OCR of the rendered page if the PDF is a scan.
// Language data (~15 MB) is downloaded from a public CDN the first time and then cached by the browser.
import Tesseract from 'tesseract.js';
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

let workerP = null;
let progressCb = null;
function getWorker() {
  if (!workerP) {
    workerP = Tesseract.createWorker(['eng', 'msa'], 1, {
      logger: (m) => progressCb?.(m),
    }).catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

async function toBitmap(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch (e) { return await createImageBitmap(blob); }
}

function draw(src, deg, maxSide) {
  const w = src.width, h = src.height, s = Math.min(3, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round((deg % 180 ? h : w) * s); c.height = Math.round((deg % 180 ? w : h) * s);
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.translate(c.width / 2, c.height / 2); x.rotate((deg * Math.PI) / 180);
  x.drawImage(src, (-w * s) / 2, (-h * s) / 2, w * s, h * s);
  return c;
}

function linesOf(data) {
  const out = [];
  (data.blocks || []).forEach((b) => (b.paragraphs || []).forEach((p) => (p.lines || []).forEach((l) => {
    const text = (l.text || '').replace(/\s+/g, ' ').trim();
    if (text) out.push({ text, conf: Math.round(l.confidence || 0), words: (l.words || []).map((w) => ({ text: w.text, conf: Math.round(w.confidence || 0) })) });
  })));
  if (!out.length && data.text) data.text.split('\n').map((s) => s.trim()).filter(Boolean).forEach((text) => out.push({ text, conf: Math.round(data.confidence || 0), words: [] }));
  return out;
}

// Score a quick pass: total length of confidently-read real words. Higher = correct orientation.
const score = (lines) => lines.reduce((a, l) => a + l.words.filter((w) => w.conf >= 75 && /[A-Za-z0-9]{3,}/.test(w.text)).reduce((s, w) => s + w.text.length, 0), 0);

async function recognize(canvas) {
  const w = await getWorker();
  const r = await w.recognize(canvas, {}, { blocks: true, text: true });
  return { lines: linesOf(r.data), confidence: Math.round(r.data.confidence || 0), text: r.data.text || '' };
}

async function ocrSource(src, rotation, onProgress) {
  let deg = rotation;
  if (deg === null || deg === undefined) {
    onProgress?.({ phase: 'orient', pct: 0 });
    let best = { deg: 0, s: -1 };
    for (const d of [0, 90, 270, 180]) {
      const q = await recognize(draw(src, d, 1100));
      const s = score(q.lines);
      if (s > best.s) best = { deg: d, s };
      if (d === 0 && s >= 60) break;
    }
    deg = best.deg;
  }
  onProgress?.({ phase: 'read', pct: 0 });
  const full = await recognize(draw(src, deg, 2400));
  return { ...full, rotation: deg };
}

async function readPdf(blob, rotation, onProgress) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const pages = Math.min(doc.numPages, 3);
  const lines = [];
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const rows = {};
    tc.items.forEach((it) => { if (!it.str?.trim()) return; const y = Math.round(it.transform[5] / 4); (rows[y] = rows[y] || []).push(it); });
    Object.keys(rows).map(Number).sort((a, b) => b - a).forEach((y) => {
      const text = rows[y].sort((a, b) => a.transform[4] - b.transform[4]).map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
      if (text) lines.push({ text, conf: 99, words: [] });
    });
  }
  if (lines.map((l) => l.text).join('').replace(/\s/g, '').length >= 40) {
    return { lines, confidence: 99, text: lines.map((l) => l.text).join('\n'), rotation: 0, source: 'pdf-text' };
  }
  // Scanned PDF (e.g. CamScanner image-only): render page 1 and OCR it
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 2.5 });
  const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  const r = await ocrSource(c, rotation, onProgress);
  return { ...r, source: 'pdf-ocr' };
}

// onProgress receives { phase: 'download' | 'orient' | 'read', pct }
export async function ocrFile(blob, mime, { rotation = null, onProgress } = {}) {
  progressCb = (m) => {
    if (/loading|initializ/i.test(m.status)) onProgress?.({ phase: 'download', pct: Math.round((m.progress || 0) * 100) });
    else if (/recognizing/i.test(m.status)) onProgress?.({ phase: 'read', pct: Math.round((m.progress || 0) * 100) });
  };
  try {
    if (mime === 'application/pdf') return await readPdf(blob, rotation, onProgress);
    const bmp = await toBitmap(blob);
    const r = await ocrSource(bmp, rotation, onProgress);
    return { ...r, source: 'image-ocr' };
  } finally { progressCb = null; }
}
