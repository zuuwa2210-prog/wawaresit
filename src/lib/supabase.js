import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const configured = Boolean(url && key && !url.includes('YOUR-PROJECT'));
export const supabase = configured
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;
export const BUCKET = 'wawa-receipts';

// Host only (never the key), so the screen can show which project the build points at.
export const supabaseHost = (() => { try { return new URL(url).host; } catch { return 'not set'; } })();

// Browsers report a failed network request as "Load failed" (Safari) or "Failed to fetch" (Chrome).
export const isNetworkError = (e) => /load failed|failed to fetch|networkerror|network request failed/i.test(String(e?.message ?? e ?? ''));
