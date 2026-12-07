// Calls the wawa-ai-extract Edge Function with the signed-in user's session (sent by supabase-js).
// Mireld is the primary receipt reader: page IMAGES (JPEG) are sent for upload reading, and OCR TEXT only for
// the "Suggest with AI" button. The browser never calls Mireld directly and never holds the Mireld key.
import { supabase } from './supabase';

async function callFunction(body) {
  if (!supabase) return { ok: false, code: 'NOT_CONFIGURED' };
  const { data: sess } = await supabase.auth.getSession();
  if (!sess?.session) return { ok: false, code: 'UNAUTHORIZED' };

  const { data, error } = await supabase.functions.invoke('wawa-ai-extract', { body });
  if (error) {
    if (error.name === 'FunctionsFetchError') return { ok: false, code: 'NETWORK' };
    let code = 'INTERNAL';
    try {
      const b = await error.context?.json();
      if (b?.error) code = b.error;
    } catch { /* non-JSON error body: keep INTERNAL */ }
    return { ok: false, code };
  }
  if (!data?.ok) return { ok: false, code: 'INTERNAL' };
  return { ok: true, data };
}

// Text mode: one suggestion from OCR text (Suggest with AI button).
export async function suggestFromOcr(ocrText) {
  const r = await callFunction({ ocr_text: ocrText });
  if (!r.ok) return r;
  if (!r.data.suggestion) return { ok: false, code: 'INTERNAL' };
  return {
    ok: true,
    suggestion: r.data.suggestion,
    uncertain: Array.isArray(r.data.uncertain_fields) ? r.data.uncertain_fields : [],
    remaining: r.data.remaining ?? null,
  };
}

// Image mode: pages is [{ mime: 'image/jpeg', data: '<base64>' }] in page order.
// Returns receipts: [{ pages: [1-based page numbers], suggestion, uncertain_fields }].
export async function readImagesWithAi(pages) {
  const r = await callFunction({ images: pages });
  if (!r.ok) return r;
  return {
    ok: true,
    receipts: Array.isArray(r.data.receipts) ? r.data.receipts : [],
    remaining: r.data.remaining ?? null,
  };
}
