// Calls the wawa-ai-extract Edge Function with the signed-in user's session (sent by supabase-js).
// Sends OCR TEXT ONLY. Never sends a receipt image or PDF. Never calls Mireld directly.
import { supabase } from './supabase';

export async function suggestFromOcr(ocrText) {
  if (!supabase) return { ok: false, code: 'NOT_CONFIGURED' };
  const { data: sess } = await supabase.auth.getSession();
  if (!sess?.session) return { ok: false, code: 'UNAUTHORIZED' };

  const { data, error } = await supabase.functions.invoke('wawa-ai-extract', { body: { ocr_text: ocrText } });
  if (error) {
    if (error.name === 'FunctionsFetchError') return { ok: false, code: 'NETWORK' };
    let code = 'INTERNAL';
    try {
      const body = await error.context?.json();
      if (body?.error) code = body.error;
    } catch { /* non-JSON error body: keep INTERNAL */ }
    return { ok: false, code };
  }
  if (!data?.ok || !data.suggestion) return { ok: false, code: 'INTERNAL' };
  return {
    ok: true,
    suggestion: data.suggestion,
    uncertain: Array.isArray(data.uncertain_fields) ? data.uncertain_fields : [],
    remaining: data.remaining ?? null,
  };
}
