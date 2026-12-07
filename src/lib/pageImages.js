// Turns a receipt photo or PDF into JPEG page images for Mireld AI. Runs in the browser, in memory only.
// Nothing here is written to disk, IndexedDB or Supabase. PDFs are rendered page by page to JPEG.
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

export const AI_MAX_PAGES = 6;                 // more pages than this are read on this device instead
export const AI_MAX_PAYLOAD_CHARS = 4500000;   // total base64 characters for one request (server accepts 6.2M)
// First try good quality. If the file is still too big, try a smaller and more compressed version.
const PASSES = [{ maxSide: 1400, quality: 0.8 }, { maxSide: 1100, quality: 0.6 }];

const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};
const release = (c) => { c.width = 0; c.height = 0; };
// Returns the base64 part of a JPEG data URL.
const jpegBase64 = (canvas, quality) => canvas.toDataURL('image/jpeg', quality).split(',')[1];

async function bitmapOf(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { return await createImageBitmap(blob); }
}

async function renderImage(blob, rotation, maxSide, quality) {
  const bmp = await bitmapOf(blob);
  try {
    const deg = rotation || 0;
    const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = bmp.width * s, h = bmp.height * s;
    const c = makeCanvas(deg % 180 ? h : w, deg % 180 ? w : h);
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);            // transparent PNG areas become white
    x.translate(c.width / 2, c.height / 2);
    x.rotate((deg * Math.PI) / 180);
    x.drawImage(bmp, -w / 2, -h / 2, w, h);
    const data = jpegBase64(c, quality);
    release(c);
    return [{ data }];
  } finally { bmp.close?.(); }
}

async function renderPdf(blob, rotation, maxSide, quality) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  try {
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = maxSide / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale, rotation: ((page.rotate || 0) + (rotation || 0)) % 360 });
      const c = makeCanvas(vp.width, vp.height);
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: x, viewport: vp }).promise;
      out.push({ data: jpegBase64(c, quality) });
      release(c);
      page.cleanup();
    }
    return out;
  } finally { await doc.destroy(); }
}

// Returns { pages: [{ mime, data }] } or { error } with one of:
// PDF_UNREADABLE, TOO_MANY_PAGES, RENDER_FAILED, TOO_LARGE.
export async function pagesForAi(file, kind, rotation = null) {
  const isPdf = kind.type === 'application/pdf';
  if (isPdf) {
    let count;
    try {
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      count = doc.numPages;
      await doc.destroy();
    } catch { return { error: 'PDF_UNREADABLE' }; }
    if (count > AI_MAX_PAGES) return { error: 'TOO_MANY_PAGES' };
  }
  for (const pass of PASSES) {
    let pages;
    try {
      pages = isPdf
        ? await renderPdf(file, rotation, pass.maxSide, pass.quality)
        : await renderImage(file, rotation, pass.maxSide, pass.quality);
    } catch { return { error: 'RENDER_FAILED' }; }
    const total = pages.reduce((a, p) => a + p.data.length, 0);
    if (total <= AI_MAX_PAYLOAD_CHARS) {
      return { pages: pages.map((p) => ({ mime: 'image/jpeg', data: p.data })) };
    }
  }
  return { error: 'TOO_LARGE' };
}
