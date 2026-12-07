// wawa-ai-extract v2.1 (Mireld primary reader). Single file for the Supabase dashboard editor.
//
// Two request modes:
//   { images: [{ mime: 'image/jpeg' | 'image/png', data: '<base64>' }, ...] }  -> image mode (primary)
//   { ocr_text: '...' }                                                       -> text mode (Suggest with AI button)
//
// Contract: the function never stores images or text. It writes nothing to wawa_receipts. It returns SUGGESTIONS;
// the user reviews and confirms in the app. The Mireld key stays in Supabase Secrets.
//
// Secrets (supabase secrets set, never in code or GitHub):
//   MIRELD_API_KEY   required
//   ALLOWED_ORIGIN   recommended: the PWA origin, e.g. https://your-site.netlify.app
// Provided automatically: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';

// ------------------------------------------------------------------------------------------
// Constants (must match the rev3 SQL and the PWA)
// ------------------------------------------------------------------------------------------

// The five payment options kept for the PWA. The SQL stores payment_method as free text.
export const APP_PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'Card', 'E-Wallet', 'Unknown'];

// From the PWA: src/lib/format.js CATEGORIES and rev3 SQL section 2 (16 approved categories).
export const APPROVED_CATEGORIES: ReadonlyArray<{ code: string; name: string }> = [
  { code: '6010/0000', name: 'PURCHASE OF MATERIALS, TOOLS & HARDWARE' },
  { code: '9010/0001', name: 'SALARIES & WAGES' },
  { code: '9020/0001', name: 'WATER & ELECTRICITY' },
  { code: '9020/0002', name: 'TEL, FAX, H/P AND INTERNET' },
  { code: '9020/0005', name: 'TOLL & PARKING' },
  { code: '9020/0006', name: 'PETROL' },
  { code: '9020/0007', name: 'UPKEEP OF MOTOR VEHICLE' },
  { code: '9020/0008', name: 'OFFICE EXPENSES' },
  { code: '9020/0011', name: 'STAFF MEAL' },
  { code: '9020/0012', name: 'ROAD TAX & INSURANCE' },
  { code: '9020/0013', name: 'CRANE/SKYLIFT RENTAL' },
  { code: '9020/0015', name: 'ACCOUNTING & TAX FEE' },
  { code: '9020/0018', name: 'SUMMON & COMPOUND' },
  { code: '9040/0001', name: 'ADVERTISEMENT' },
  { code: '9040/0002', name: 'TRAVELLING & ACCOMODATION' },
  { code: '9040/0003', name: 'TRANSPORTATION' },
];

// Form fields the app uses (EDIT_FIELDS in api.js). The AI suggestion uses these names.
export const FIELD_NAMES = ['receipt_date', 'invoice_no', 'category', 'merchant', 'description', 'total', 'payment_method'] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

// Spec key names (Mireld reply) -> app field names.
const SPEC_TO_APP: Record<string, FieldName> = {
  date: 'receipt_date',
  invoice_number: 'invoice_no',
  category: 'category',
  supplier: 'merchant',
  description: 'description',
  amount: 'total',
  payment_method: 'payment_method',
};

export const MIN_TEXT_CHARS = 20;          // below this, there is nothing worth paying to read
export const MAX_TEXT_CHARS = 20000;       // the PWA stores at most 20,000 chars of OCR text
export const MAX_BODY_CHARS = 40000;       // raw body cap for text mode
export const MAX_IMAGES = 6;               // pages per image request
export const MAX_IMAGE_CHARS = 1000000;    // base64 characters per page image (about 750 KB)
export const MAX_IMAGE_BODY_CHARS = 6200000; // raw body cap for image mode
export const MAX_RECEIPTS = 10;            // receipts accepted from one reply
export const DEFAULT_TIMEOUT_MS = 30000;
export const IMAGE_TIMEOUT_MS = 90000;

// Estimate only: Mireld credits per token multiplier. Used only when Mireld returns token counts.
export const CREDIT_RATE: Record<string, number> = {
  'mercury-3': 0.2,
  'solar-mini-4.5': 0.2,
  'step-3.7-flash': 0.2,
  'deepseek-v4.1-flash': 0.2,
  'minimax-m3.1-flash': 0.2,
  'gemini-3.8-flash': 0.2,
};

const RULES = `Use exactly these keys: date, invoice_number, category, account_code, supplier, description, amount, payment_method, uncertain_fields
Rules:
- date: YYYY-MM-DD. Malaysian receipts write day first (DD/MM/YY or DD/MM/YYYY). "" if not shown.
- invoice_number: copy the receipt, invoice or transaction number exactly as printed. Never a card number, approval code or phone number. "" if not shown.
- category: copy ONE name from this list exactly, or "" if unsure:
  PURCHASE OF MATERIALS, TOOLS & HARDWARE; SALARIES & WAGES; WATER & ELECTRICITY; TEL, FAX, H/P AND INTERNET; TOLL & PARKING; PETROL; UPKEEP OF MOTOR VEHICLE; OFFICE EXPENSES; STAFF MEAL; ROAD TAX & INSURANCE; CRANE/SKYLIFT RENTAL; ACCOUNTING & TAX FEE; SUMMON & COMPOUND; ADVERTISEMENT; TRAVELLING & ACCOMODATION; TRANSPORTATION
- account_code: the code for the category you chose (for example 9020/0006 for PETROL), or "".
- supplier: shop, company or recipient name as printed. "" if not shown.
- description: short plain description of what was bought, based only on what is written. "" if unclear.
- amount: a number with no currency text: the FINAL total actually paid. Not subtotal, tax, cash tendered, change or card balance. null if unclear.
- payment_method: one of Cash, Bank Transfer, Card, E-Wallet, Unknown. Use Bank Transfer for DuitNow, FPX or online transfer. Use Card for debit or credit card. Use E-Wallet for TNG, GrabPay, Boost or ShopeePay. Use Unknown if the method is not printed.
- uncertain_fields: array of key names you are not sure about, including every key you left empty or null.
Never invent information that is not in the text or the image.`;

export const SYSTEM_PROMPT = `You extract Malaysian receipt data from OCR text. The OCR text may contain reading errors.
Reply with ONE JSON object and nothing else.
${RULES}`;

export const IMAGE_SYSTEM_PROMPT = `You read Malaysian receipts and invoices from page images. The pages are given in order (page 1 first).
One page can hold one receipt, and one file can hold several receipts. Find each distinct receipt.
Reply with ONE JSON object and nothing else: {"receipts": [ ... ]}, with one object per receipt. Each object uses these keys too:
pages: the 1-based page numbers that receipt is on, as an array of numbers.
${RULES}`;

// ------------------------------------------------------------------------------------------
// Types
// ------------------------------------------------------------------------------------------

export interface Suggestion {
  receipt_date: string | null;
  invoice_no: string | null;
  category: string | null;
  category_code: string | null;
  merchant: string | null;
  description: string | null;
  total: number | null;
  payment_method: string | null;
}

export type Outcome = 'ok' | 'invalid' | 'error' | 'timeout';

export interface BeginResult {
  allowed: boolean;
  reason?: string;          // 'disabled' | 'duplicate' | 'limit'
  usage_id?: number;
  model?: string;
  used?: number;
  limit?: number;
  remaining?: number;
}

export interface FinishArgs {
  usage_id: number;
  outcome: Outcome;
  http_status: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  credits_reported: number | null;
  credits_estimated: number | null;
  error_code: string | null;
  duration_ms: number;
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface ChatMessage { role: 'system' | 'user'; content: string | ContentPart[] }

export interface ImageIn { mime: 'image/jpeg' | 'image/png'; data: string }

export interface MirelReply { status: number; body: string; retryAfter: string | null }

export interface Deps {
  allowedOrigin: string;
  mireldConfigured: boolean;
  // Verifies the Supabase JWT with the user's own client and checks wawa_is_member().
  // Returns null when the token is missing or invalid.
  userContext(authHeader: string): Promise<{ userId: string; isMember: boolean } | null>;
  // Reads ai_enabled and ai_daily_limit from wawa_settings on EVERY request (no cache).
  readSettings(): Promise<{ enabled: boolean; limit: number | null }>;
  // Calls wawa_ai_begin(p_user, p_text_hash, p_force=false) with the service key.
  begin(userId: string, textHash: string): Promise<BeginResult>;
  // Calls wawa_ai_finish with the named arguments. May throw; the caller will log and continue.
  finish(args: FinishArgs): Promise<void>;
  // POST to Mireld. Must respect `signal`. Must not retry.
  callMireld(model: string, messages: ChatMessage[], signal: AbortSignal): Promise<MirelReply>;
  timeoutMs?: number;
}

// ------------------------------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------------------------------

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const compact = (s: string) => s.toLowerCase().replace(/\s+/g, '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function str(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t.slice(0, max);
}

function jsonResponse(status: number, body: unknown, origin: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Content-Type': 'application/json',
      ...extra,
    },
  });
}

function errorResponse(status: number, code: string, message: string, origin: string, extra: Record<string, string> = {}): Response {
  return jsonResponse(status, { ok: false, error: code, message }, origin, extra);
}

// ------------------------------------------------------------------------------------------
// Input validation
// ------------------------------------------------------------------------------------------

type Bad = { ok: false; status: number; code: string; message: string };

export function validateInput(body: unknown): { ok: true; text: string } | Bad {
  if (!isObj(body)) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'Send a JSON object with ocr_text.' };
  const text = body.ocr_text;
  if (typeof text !== 'string') return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'ocr_text must be a string.' };
  if (text.trim().length < MIN_TEXT_CHARS) return { ok: false, status: 400, code: 'TEXT_TOO_SHORT', message: 'OCR text is too short to process.' };
  if (text.length > MAX_TEXT_CHARS) return { ok: false, status: 413, code: 'TEXT_TOO_LONG', message: `OCR text is longer than ${MAX_TEXT_CHARS} characters.` };
  return { ok: true, text };
}

// Checks each page image: type, size, base64 shape, and that the bytes really are that image type.
export function validateImages(body: unknown): { ok: true; images: ImageIn[] } | Bad {
  if (!isObj(body) || !Array.isArray(body.images) || body.images.length < 1) {
    return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'images must be a list with at least one page.' };
  }
  if (body.images.length > MAX_IMAGES) {
    return { ok: false, status: 413, code: 'TOO_MANY_PAGES', message: `AI reads at most ${MAX_IMAGES} pages at once.` };
  }
  const images: ImageIn[] = [];
  for (const im of body.images) {
    if (!isObj(im)) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'Each image must be an object.' };
    const mime = im.mime;
    const data = im.data;
    if (mime !== 'image/jpeg' && mime !== 'image/png') {
      return { ok: false, status: 415, code: 'UNSUPPORTED_TYPE', message: 'Only JPEG and PNG pages can be read by AI.' };
    }
    if (typeof data !== 'string' || data.length === 0) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'Image data is missing.' };
    if (data.length > MAX_IMAGE_CHARS) return { ok: false, status: 413, code: 'IMAGE_TOO_LARGE', message: 'One page image is too large.' };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'Image data must be base64.' };
    let head = '';
    try { head = atob(data.slice(0, 12)); } catch { head = ''; }
    const isJpeg = head.startsWith('\xFF\xD8\xFF');
    const isPng = head.startsWith('\x89PNG');
    if ((mime === 'image/jpeg' && !isJpeg) || (mime === 'image/png' && !isPng)) {
      return { ok: false, status: 415, code: 'UNSUPPORTED_TYPE', message: 'Image data does not match its type.' };
    }
    images.push({ mime, data });
  }
  return { ok: true, images };
}

// Pull the JSON object out of the model reply. Accepts code fences or prose around the object.
export function parseModelJson(content: string): Record<string, unknown> | null {
  const t = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    const v = JSON.parse(t.slice(s, e + 1));
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

// Image mode: one object per receipt. Accepts {"receipts":[...]} or a single receipt object.
export function receiptsFromModel(obj: Record<string, unknown>, pageCount: number): Array<Record<string, unknown> & { pages: number[] }> {
  const list = Array.isArray(obj.receipts) ? obj.receipts : [obj];
  return list.filter(isObj).slice(0, MAX_RECEIPTS).map((r) => {
    const pages = Array.isArray(r.pages)
      ? [...new Set(r.pages.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= pageCount))].sort((a, b) => a - b)
      : [];
    return { ...r, pages };
  });
}

// ------------------------------------------------------------------------------------------
// Field normalisation. Text mode grounds every value against the OCR text. Image mode has no
// text to ground against, so values are only format-checked and the user must check them on the image.
// ------------------------------------------------------------------------------------------

export function parseDate(raw: string | null): string | null {
  if (!raw) return null;
  let y: number, m: number, d: number;
  let mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else {
    mt = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/.exec(raw);   // Malaysian day-first order
    if (!mt) return null;
    d = +mt[1]; m = +mt[2]; y = mt[3].length === 2 ? 2000 + +mt[3] : +mt[3];
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function groundedDate(iso: string, ocr: string): boolean {
  const [y, m, d] = iso.split('-').map(Number);
  const has = (n: number) => new RegExp(`(^|\\D)0?${n}(\\D|$)`).test(ocr);
  return has(d) && has(m) && (has(y) || has(y % 100));
}

function groundedAmount(n: number, ocr: string): boolean {
  const fixed = n.toFixed(2);
  const forms = new Set<string>([fixed, fixed.replace('.', ',')]);
  const [whole, frac] = fixed.split('.');
  forms.add(whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + frac);
  forms.add(whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + frac);
  if (Number.isInteger(n)) forms.add(String(n));
  for (const f of forms) {
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^0-9.,])${esc}(?![0-9])`).test(ocr)) return true;
  }
  return false;
}

function parseAmount(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') {
    const t = v.replace(/RM/gi, '').replace(/\s/g, '').replace(/,(?=\d{3}(\D|$))/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    n = Number(t);
  } else return null;
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

const CATEGORY_BY_NAME = new Map(APPROVED_CATEGORIES.map((c) => [c.name.toUpperCase(), c]));
const CATEGORY_BY_CODE = new Map(APPROVED_CATEGORIES.map((c) => [c.code, c]));

function resolveCategory(v: unknown): { name: string; code: string } | null {
  const s = str(v, 200);
  if (!s) return null;
  const hit = CATEGORY_BY_NAME.get(s.replace(/\s+/g, ' ').toUpperCase()) || CATEGORY_BY_CODE.get(s);
  return hit ? { name: hit.name, code: hit.code } : null;
}

const PAYMENT_SYNONYMS: Array<[RegExp, string]> = [
  [/duitnow|online\s*transfer|fpx|bank|transfer/i, 'Bank Transfer'],
  [/credit\s*card|debit\s*card|visa|master\s*card|mastercard|card/i, 'Card'],
  [/e-?\s*wallet|tng|touch\s*'?n\s*go|grabpay|boost|shopeepay/i, 'E-Wallet'],
];

function resolvePayment(v: unknown): string | null {
  const s = str(v, 50);
  if (!s) return null;
  const exact = APP_PAYMENT_METHODS.find((p) => p.toLowerCase() === s.toLowerCase());
  if (exact) return exact;
  for (const [re, name] of PAYMENT_SYNONYMS) if (re.test(s)) return name;
  return null;
}

export interface Normalized { suggestion: Suggestion; uncertain: FieldName[] }

// ground = true: text mode, every value must appear in `ocr`. ground = false: image mode, format checks only.
export function normalizeModelObject(raw: Record<string, unknown>, ocr: string, ground = true): Normalized {
  const uncertain = new Set<FieldName>();
  const flagged = Array.isArray(raw.uncertain_fields) ? raw.uncertain_fields : [];
  for (const u of flagged) {
    const k = String(u);
    if ((FIELD_NAMES as readonly string[]).includes(k)) uncertain.add(k as FieldName);
    else if (SPEC_TO_APP[k]) uncertain.add(SPEC_TO_APP[k]);
  }

  let receipt_date = parseDate(str(raw.date, 20));
  if (receipt_date && ground && !groundedDate(receipt_date, ocr)) receipt_date = null;

  let invoice_no = str(raw.invoice_number, 100);
  if (invoice_no) {
    const digitsOnly = invoice_no.replace(/[\s-]/g, '');
    const notCard = !/^\d{12,19}$/.test(digitsOnly);
    if (!notCard || compact(invoice_no).length < 3 || (ground && !compact(ocr).includes(compact(invoice_no)))) invoice_no = null;
  }

  const cat = resolveCategory(raw.category);

  let merchant = str(raw.supplier, 300);
  if (merchant && ground) {
    const ocrN = norm(ocr);
    const words = merchant.split(/\s+/).map(norm).filter((w) => w.length >= 3);
    if (!words.some((w) => ocrN.includes(w))) merchant = null;
  }

  const description = str(raw.description, 2000);

  let total = parseAmount(raw.amount);
  if (total !== null && ground && !groundedAmount(total, ocr)) total = null;

  const payment_method = resolvePayment(raw.payment_method);
  if (payment_method === 'Unknown') uncertain.add('payment_method');

  const suggestion: Suggestion = {
    receipt_date,
    invoice_no,
    category: cat ? cat.name : null,
    category_code: cat ? cat.code : null,
    merchant,
    description,
    total,
    payment_method,
  };

  const values: Record<FieldName, unknown> = {
    receipt_date, invoice_no, category: cat ? cat.name : null, merchant, description, total, payment_method,
  };
  for (const f of FIELD_NAMES) if (values[f] === null || values[f] === '') uncertain.add(f);

  return { suggestion, uncertain: FIELD_NAMES.filter((f) => uncertain.has(f)) };
}

export function estimateCredits(model: string, input: number | null, output: number | null): number | null {
  const rate = CREDIT_RATE[model];
  if (rate === undefined || typeof input !== 'number' || typeof output !== 'number') return null;
  return Math.ceil(input * rate) + Math.ceil(output * rate);
}

export function isCreditError(status: number, body: string): boolean {
  if (status === 402) return true;
  return (status === 403 || status === 429) && /credit|quota|balance|insufficient|billing|payment required/i.test(body || '');
}

export function buildTextMessages(text: string): ChatMessage[] {
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `OCR TEXT:\n${text}` },
  ];
}

// Image mode. Each page is sent as an image_url part with a base64 data URL.
export function buildImageMessages(images: ImageIn[]): ChatMessage[] {
  const parts: ContentPart[] = [
    { type: 'text', text: `Read the receipt(s) on these ${images.length} page image(s). Page 1 is first.` },
    ...images.map((im) => ({ type: 'image_url' as const, image_url: { url: `data:${im.mime};base64,${im.data}` } })),
  ];
  return [
    { role: 'system', content: IMAGE_SYSTEM_PROMPT },
    { role: 'user', content: parts },
  ];
}

// ------------------------------------------------------------------------------------------
// Request handler
// ------------------------------------------------------------------------------------------

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const origin = deps.allowedOrigin;
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    } });
  }
  if (req.method !== 'POST') return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Use POST.', origin, { Allow: 'POST, OPTIONS' });

  // 1. Authenticate with the user's JWT and check membership BEFORE anything else.
  const authHeader = req.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+/i.test(authHeader)) return errorResponse(401, 'UNAUTHORIZED', 'Sign in first.', origin);
  let ctx: { userId: string; isMember: boolean } | null;
  try { ctx = await deps.userContext(authHeader); }
  catch { return errorResponse(500, 'INTERNAL', 'Could not check membership.', origin); }
  if (!ctx) return errorResponse(401, 'UNAUTHORIZED', 'Sign in again.', origin);
  if (!ctx.isMember) return errorResponse(403, 'FORBIDDEN', 'This account is not a Wawa member.', origin);

  // 2. Parse and validate the body. The mode is decided by which key is present.
  const raw = await req.text();
  if (raw.length > MAX_IMAGE_BODY_CHARS) return errorResponse(413, 'BODY_TOO_LARGE', 'Request is too large.', origin);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return errorResponse(400, 'BAD_REQUEST', 'Body is not valid JSON.', origin); }

  const imageMode = isObj(body) && 'images' in body;
  let text = '';
  let images: ImageIn[] = [];
  if (imageMode) {
    const v = validateImages(body);
    if (!v.ok) return errorResponse(v.status, v.code, v.message, origin);
    images = v.images;
  } else {
    if (raw.length > MAX_BODY_CHARS) return errorResponse(413, 'BODY_TOO_LARGE', 'Request is too large.', origin);
    const v = validateInput(body);
    if (!v.ok) return errorResponse(v.status, v.code, v.message, origin);
    text = v.text;
  }

  // 3. Key must be configured before a daily slot is reserved, so a config error never costs a slot.
  if (!deps.mireldConfigured) return errorResponse(503, 'AI_NOT_CONFIGURED', 'AI is not configured on the server.', origin);

  // 4a. Read the current switch and limit. They are checked here so the message matches the real cause.
  let st: { enabled: boolean; limit: number | null };
  try { st = await deps.readSettings(); }
  catch { return errorResponse(500, 'INTERNAL', 'Could not read AI settings.', origin); }
  if (!st.enabled) return errorResponse(403, 'AI_DISABLED', 'AI is switched off. Enter the details manually.', origin);
  if (st.limit === null) return errorResponse(403, 'AI_LIMIT_NOT_SET', 'The AI daily limit is not set yet. Ask the admin to set ai_daily_limit.', origin);

  // 4b. Atomic reservation through wawa_ai_begin (daily limit, duplicate content, on/off switch).
  const hash = await sha256Hex(imageMode ? images.map((i) => i.data).join('|') : text);
  let begin: BeginResult;
  try { begin = await deps.begin(ctx.userId, hash); }
  catch (e) {
    const code = String((e as Error)?.message || '');
    if (code.includes('WAWA_NOT_ALLOWED')) return errorResponse(403, 'FORBIDDEN', 'This account is not a Wawa member.', origin);
    return errorResponse(500, 'INTERNAL', 'Could not start the AI request.', origin);
  }
  if (!begin.allowed) {
    if (begin.reason === 'disabled') return errorResponse(403, 'AI_DISABLED', 'AI is switched off. Enter the details manually.', origin);
    if (begin.reason === 'limit') return errorResponse(429, 'DAILY_LIMIT_REACHED', 'Today’s AI limit has been reached. Enter the details manually.', origin);
    if (begin.reason === 'duplicate') return errorResponse(409, 'DUPLICATE_TEXT', 'This content was already processed today.', origin);
    return errorResponse(500, 'INTERNAL', 'AI request was not allowed.', origin);
  }
  const usageId = begin.usage_id as number;
  const model = begin.model || 'mercury-3';

  const started = Date.now();
  const finishSafe = async (a: Omit<FinishArgs, 'usage_id' | 'duration_ms'>) => {
    try { await deps.finish({ usage_id: usageId, duration_ms: Date.now() - started, ...a }); }
    catch (e) { console.error('wawa_ai_finish failed', String((e as Error)?.message || '').slice(0, 80)); }
  };
  const none = { input_tokens: null, output_tokens: null, total_tokens: null, credits_reported: null, credits_estimated: null };

  // 5. One call to Mireld. No retries.
  const messages = imageMode ? buildImageMessages(images) : buildTextMessages(text);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? (imageMode ? IMAGE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS));
  let reply: MirelReply;
  try {
    reply = await deps.callMireld(model, messages, ctrl.signal);
  } catch {
    clearTimeout(timer);
    if (ctrl.signal.aborted) {
      await finishSafe({ outcome: 'timeout', http_status: null, error_code: 'MIRELD_TIMEOUT', ...none });
      return errorResponse(504, 'MIRELD_TIMEOUT', 'AI took too long. Enter the details manually.', origin);
    }
    await finishSafe({ outcome: 'error', http_status: null, error_code: 'MIRELD_NETWORK', ...none });
    return errorResponse(502, 'MIRELD_UNAVAILABLE', 'AI is unavailable. Enter the details manually.', origin);
  }
  clearTimeout(timer);

  // Credits used up or not enough. Mireld's exact signal is not verified; 402, or a 403/429 whose text mentions credit, is treated as this.
  if (isCreditError(reply.status, reply.body)) {
    await finishSafe({ outcome: 'error', http_status: reply.status, error_code: 'MIRELD_CREDITS_EXHAUSTED', ...none });
    return errorResponse(402, 'CREDITS_EXHAUSTED', 'Mireld AI credit has run out or is not enough. Enter the details manually, or ask the admin to top up the Mireld credit.', origin);
  }

  if (reply.status === 429) {
    await finishSafe({ outcome: 'error', http_status: 429, error_code: 'MIRELD_RATE_LIMIT', ...none });
    return errorResponse(429, 'RATE_LIMITED', 'AI is busy. Try again later or enter the details manually.', origin,
      reply.retryAfter ? { 'Retry-After': reply.retryAfter } : {});
  }
  if (reply.status < 200 || reply.status > 299) {
    await finishSafe({ outcome: 'error', http_status: reply.status, error_code: `MIRELD_HTTP_${reply.status}`, ...none });
    return errorResponse(502, 'MIRELD_UNAVAILABLE', 'AI is unavailable. Enter the details manually.', origin);
  }

  // 6. Read the reply. Token counts are used only if Mireld returns them.
  let parsed: any;
  try { parsed = JSON.parse(reply.body); } catch { parsed = null; }
  const content = parsed?.choices?.[0]?.message?.content;
  const usage = parsed?.usage && typeof parsed.usage === 'object' ? parsed.usage : null;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const input = num(usage?.prompt_tokens), output = num(usage?.completion_tokens), total = num(usage?.total_tokens);
  const credits = estimateCredits(model, input, output);
  const tokens = { input_tokens: input, output_tokens: output, total_tokens: total, credits_reported: null, credits_estimated: credits };
  const usageOut = { input_tokens: input, output_tokens: output, total_tokens: total, credits_estimated: credits, credits_note: 'estimate; reported credits not returned by Mireld' };

  const obj = typeof content === 'string' ? parseModelJson(content) : null;
  if (!obj) {
    await finishSafe({ outcome: 'invalid', http_status: reply.status, error_code: 'INVALID_JSON', ...tokens });
    return errorResponse(422, 'AI_INVALID_RESPONSE', 'AI reply could not be read. Enter the details manually.', origin);
  }

  // 7a. Image mode: one entry per receipt. Empty receipts are dropped.
  if (imageMode) {
    const receipts = receiptsFromModel(obj, images.length)
      .map((r) => {
        const { suggestion, uncertain } = normalizeModelObject(r, '', false);
        return { pages: r.pages, suggestion, uncertain_fields: uncertain };
      })
      .filter((r) => Object.values(r.suggestion).some((v) => v !== null && v !== ''));
    await finishSafe({ outcome: 'ok', http_status: reply.status, error_code: null, ...tokens });
    return jsonResponse(200, {
      ok: true, mode: 'image', model, receipts, usage: usageOut, remaining: begin.remaining ?? null,
    }, origin);
  }

  // 7b. Text mode: one suggestion, grounded in the OCR text.
  const { suggestion, uncertain } = normalizeModelObject(obj, text, true);
  await finishSafe({ outcome: 'ok', http_status: reply.status, error_code: null, ...tokens });
  return jsonResponse(200, {
    ok: true, mode: 'text', model, suggestion, uncertain_fields: uncertain, usage: usageOut, remaining: begin.remaining ?? null,
  }, origin);
}

// ---- Supabase and Mireld adapter ----
// Thin Deno adapter. All logic and checks are above. Only this part uses Deno and npm imports.

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const MIRELD_KEY = Deno.env.get('MIRELD_API_KEY') || '';
const MIRELD_URL = 'https://api.mireld.my/v1/chat/completions';
const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') || '*';

// Service-role client: used ONLY to call wawa_ai_begin / wawa_ai_finish (EXECUTE granted in rev3).
const service = createClient(SB_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve((req) => handle(req, {
  allowedOrigin: ALLOWED_ORIGIN,
  mireldConfigured: MIRELD_KEY.length > 0,

  async userContext(authHeader: string) {
    const token = authHeader.replace(/^Bearer\s+/i, '');
    const user = createClient(SB_URL, ANON, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await user.auth.getUser(token);
    if (error || !data?.user) return null;
    const { data: isMember, error: mErr } = await user.rpc('wawa_is_member');
    if (mErr) throw new Error('MEMBER_CHECK');
    return { userId: data.user.id, isMember: isMember === true };
  },

  async readSettings() {
    const { data, error } = await service.from('wawa_settings').select('key,value').in('key', ['ai_enabled', 'ai_daily_limit']);
    if (error) throw new Error('SETTINGS_READ');
    const map = new Map<string, unknown>((data || []).map((r: { key: string; value: unknown }) => [r.key, r.value]));
    const lim = map.get('ai_daily_limit');
    return {
      enabled: map.get('ai_enabled') === true,
      limit: typeof lim === 'number' && Number.isInteger(lim) && lim >= 1 ? lim : null,
    };
  },

  async begin(userId: string, textHash: string) {
    const { data, error } = await service.rpc('wawa_ai_begin', {
      p_user: userId, p_text_hash: textHash, p_force: false,
    });
    if (error) throw new Error(String(error.message || '').includes('WAWA_NOT_ALLOWED') ? 'WAWA_NOT_ALLOWED' : 'RPC_BEGIN');
    return data;
  },

  async finish(a: FinishArgs) {
    const { error } = await service.rpc('wawa_ai_finish', {
      p_usage_id: a.usage_id,
      p_outcome: a.outcome,
      p_http_status: a.http_status,
      p_input_tokens: a.input_tokens,
      p_output_tokens: a.output_tokens,
      p_total_tokens: a.total_tokens,
      p_credits_reported: a.credits_reported,
      p_credits_estimated: a.credits_estimated,
      p_error_code: a.error_code,
      p_duration_ms: a.duration_ms,
    });
    if (error) throw new Error('RPC_FINISH');
  },

  // Exactly one POST to Mireld: Bearer auth, body {model, messages}. No retries.
  async callMireld(model: string, messages: ChatMessage[], signal: AbortSignal): Promise<MirelReply> {
    const res = await fetch(MIRELD_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MIRELD_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages }),
      signal,
    });
    return { status: res.status, body: await res.text(), retryAfter: res.headers.get('Retry-After') };
  },
}));
