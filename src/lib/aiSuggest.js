// Pure helpers for the AI suggestion (no imports, so they can be tested without a build).
// A suggestion only fills the form draft. Nothing is saved until the user taps Save or Confirm.

export const AI_FIELDS = ['receipt_date', 'invoice_no', 'category', 'merchant', 'description', 'total', 'payment_method'];

// Error codes the Edge Function can return, plus client-side codes. Anything else shows a generic message.
const KNOWN_CODES = [
  'AI_DISABLED', 'AI_LIMIT_NOT_SET', 'UNAUTHORIZED', 'FORBIDDEN', 'DAILY_LIMIT_REACHED', 'RATE_LIMITED', 'DUPLICATE_TEXT',
  'AI_INVALID_RESPONSE', 'MIRELD_TIMEOUT', 'MIRELD_UNAVAILABLE', 'AI_NOT_CONFIGURED', 'NETWORK',
  'NOT_CONFIGURED', 'TEXT_TOO_SHORT', 'TEXT_TOO_LONG', 'INTERNAL', 'CREDITS_EXHAUSTED',
];
// Server codes that have a different name in the UI. Unknown codes fall back to OTHER.
const ALIAS = { WAWA_NOT_ALLOWED: 'FORBIDDEN', MIRELD_RATE_LIMIT: 'RATE_LIMITED', MIRELD_NETWORK: 'MIRELD_UNAVAILABLE', INVALID_JSON: 'INTERNAL', BAD_REQUEST: 'INTERNAL', BODY_TOO_LARGE: 'TEXT_TOO_LONG' };
export function errorKey(code) {
  const c = ALIAS[code] || code;
  return KNOWN_CODES.includes(c) ? c : 'OTHER';
}

// The value shown in the form for one suggested field, or null when the AI has no value for it.
export function draftValue(k, v) {
  if (v === null || v === undefined || v === '') return null;
  if (k === 'total') {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(2) : null;
  }
  return String(v);
}

const same = (k, a, b) => {
  if (k === 'total') {
    const x = Number(a), y = Number(b);
    return a !== '' && a !== null && a !== undefined && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.005;
  }
  return String(a ?? '') === String(b ?? '');
};

// Replace ONE field in the draft with the suggested value. Marks it as inferred by Wawa.
export function applyField(draft, picked, suggestion, k) {
  const v = draftValue(k, suggestion?.[k]);
  if (v === null) return { draft, picked };
  return { draft: { ...draft, [k]: v }, picked: { ...picked, [k]: 'inferred' } };
}

// Fill ONLY the fields that are empty in the draft. Never overwrites what the user typed.
export function applyEmpty(draft, picked, suggestion) {
  let d = draft, p = picked;
  for (const k of AI_FIELDS) {
    const empty = d[k] === null || d[k] === undefined || String(d[k]).trim() === '';
    if (!empty) continue;
    const r = applyField(d, p, suggestion, k);
    d = r.draft; p = r.picked;
  }
  return { draft: d, picked: p };
}

// Fields where the suggestion has a value that differs from the current draft.
export function differingFields(draft, suggestion) {
  return AI_FIELDS.filter((k) => {
    const v = draftValue(k, suggestion?.[k]);
    return v !== null && !same(k, draft?.[k], v);
  });
}
