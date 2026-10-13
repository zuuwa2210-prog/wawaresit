// Supabase Edge Function: extract-receipt
// Reads one stored receipt (image or PDF) with Claude, separately capturing the printed receipt
// and any handwritten notes on the same page, then writes the result back to wawa_receipts
// with status "review" so the user can confirm before it counts as saved.
//
// Secrets (set with `supabase secrets set ...`):
//   ANTHROPIC_API_KEY   required
//   CLAUDE_MODEL        optional, default below — use a current vision model from Anthropic's docs
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('ANTHROPIC_API_KEY');
const MODEL = Deno.env.get('CLAUDE_MODEL') || 'claude-sonnet-4-5';
const BUCKET = 'wawa-receipts';
const PAY = ['Cash', 'Bank transfer', 'Card', 'E-wallet', 'Unknown'];
const CORE = ['receipt_date', 'merchant', 'invoice_no', 'description', 'subtotal', 'tax', 'discount', 'total', 'payment_method'];
const CONFLICT_FIELDS = ['receipt_date', 'total', 'invoice_no', 'merchant'];

const nullable = (type: string, description: string) => ({ type: [type, 'null'], description });
const valuesSchema = (label: string) => ({
  type: 'object',
  description: label,
  properties: {
    receipt_date: nullable('string', 'Transaction date as YYYY-MM-DD. Malaysian dates are DD/MM/YY(YY). null if not readable.'),
    merchant: nullable('string', 'Shop / supplier name exactly as written'),
    invoice_no: nullable('string', 'Receipt, invoice or transaction number exactly as written'),
    description: nullable('string', 'What was bought / purpose, short'),
    subtotal: nullable('number', 'Amount before tax, MYR'),
    tax: nullable('number', 'SST / tax, MYR'),
    discount: nullable('number', 'Discount or subsidy, MYR, positive number'),
    total: nullable('number', 'Final amount charged / paid, MYR'),
    payment_method: nullable('string', 'One of: ' + PAY.join(', ')),
  },
});

function tool(categories: string[]) {
  return {
    name: 'record_receipt',
    description: 'Record what is visible on the receipt photo. Never guess unreadable values.',
    input_schema: {
      type: 'object',
      required: ['is_receipt', 'printed', 'has_handwriting', 'handwritten', 'category', 'category_confidence', 'uncertain_fields', 'overall_confidence'],
      properties: {
        is_receipt: { type: 'boolean', description: 'false if the image is not a receipt or invoice' },
        printed: valuesSchema('Values read ONLY from the printed receipt / invoice'),
        has_handwriting: { type: 'boolean', description: 'true if there are handwritten notes on the page next to or around the receipt' },
        handwritten: valuesSchema('Values read ONLY from handwritten notes. All null if there is no handwriting.'),
        category: { type: 'string', enum: categories },
        category_confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        project: nullable('string', 'Project or site name only if clearly written'),
        notes: nullable('string', 'Other useful text, e.g. vehicle no. Do not repeat other fields.'),
        line_items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: ['number', 'null'] },
              unit_price: { type: ['number', 'null'] },
              line_total: { type: ['number', 'null'] },
            },
          },
        },
        uncertain_fields: { type: 'array', items: { type: 'string' }, description: 'Field names you could only partly read' },
        overall_confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      },
    },
  };
}

const PROMPT = `You are Wawa, the receipt clerk for a Malaysian waterproofing and construction business.
The image may be rotated; read it in any orientation.
The page may contain a printed receipt AND handwritten notes added by the owner (date, shop name, purpose, amount, transaction number). Read the two sources SEPARATELY:
- "printed": only what is printed on the receipt itself.
- "handwritten": only what is handwritten on the paper. All null if there is no handwriting.
Rules:
- Never invent or "fix" values. If a value is faded or unreadable, use null and add the field name to uncertain_fields.
- Do not copy a printed value into handwritten or the other way round.
- Dates: convert DD/MM/YY or DD/MM/YYYY to YYYY-MM-DD (20YY for two-digit years). If day/month order is ambiguous, use null and mark uncertain.
- total = the final amount charged or paid (e.g. "Total", "Total net", "Jumlah"), not a sum you calculate.
- Amounts are plain numbers in MYR without "RM".
- Choose the closest category from the list; use category_confidence "low" when unsure.`;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
const num = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const date = (v: unknown) => {
  const s = str(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return isNaN(+d) || d.toISOString().slice(0, 10) !== s ? null : s;
};
function clean(o: Record<string, unknown> = {}) {
  const pay = str(o.payment_method);
  return {
    receipt_date: date(o.receipt_date), merchant: str(o.merchant), invoice_no: str(o.invoice_no), description: str(o.description),
    subtotal: num(o.subtotal), tax: num(o.tax), discount: num(o.discount), total: num(o.total),
    payment_method: pay && PAY.includes(pay) ? pay : null,
  } as Record<string, string | number | null>;
}
const normText = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function differs(k: string, a: unknown, b: unknown) {
  if (a === null || b === null) return false;
  if (k === 'total') return Math.abs(Number(a) - Number(b)) > 0.009;
  if (k === 'merchant') { const x = normText(a), y = normText(b); return !(x.includes(y) || y.includes(x)); }
  return normText(a) !== normText(b);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const userClient = createClient(SB_URL, ANON, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'UNAUTHORIZED', message: 'Sign in first.' }, 401);
    const { data: isMember } = await userClient.rpc('wawa_is_member');
    if (!isMember) return json({ error: 'FORBIDDEN', message: 'This account is not a Wawa member.' }, 403);

    const body = await req.json().catch(() => ({}));
    if (body.health) return json({ configured: !!KEY, model: MODEL });
    const id = body.receipt_id;
    if (!id) return json({ error: 'BAD_REQUEST', message: 'receipt_id is missing.' }, 400);

    const admin = createClient(SB_URL, SERVICE);
    const { data: rec } = await admin.from('wawa_receipts').select('*').eq('id', id).single();
    if (!rec) return json({ error: 'NOT_FOUND', message: 'Receipt not found.' }, 404);
    const log = (action: string, detail: string) => admin.from('wawa_activity').insert({ receipt_id: id, receipt_no: rec.receipt_no, action, detail, created_by: user.id });
    const fail = async (code: string, message: string, status = 500) => {
      await admin.from('wawa_receipts').update({ status: 'failed', review_reason: code === 'NO_API_KEY' ? 'no_key' : 'failed', error_message: message }).eq('id', id);
      await log('failed', message);
      return json({ error: code, message }, status);
    };
    if (!KEY) return await fail('NO_API_KEY', 'ANTHROPIC_API_KEY is not set on the server.', 503);

    await admin.from('wawa_receipts').update({ status: 'processing', error_message: null }).eq('id', id);
    const path = rec.ai_file_path || rec.file_path;
    const mime = rec.ai_file_path ? 'image/jpeg' : rec.file_mime;
    const { data: blob } = await admin.storage.from(BUCKET).download(path);
    if (!blob) return await fail('FILE_MISSING', 'The original file could not be read from storage.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (mime.startsWith('image/') && bytes.length > 5 * 1024 * 1024) return await fail('IMAGE_TOO_LARGE', 'Image is larger than 5 MB.', 413);
    const data = encodeBase64(bytes);

    const { data: cats } = await admin.from('wawa_categories').select('name').order('sort');
    const catNames = (cats || []).map((c: { name: string }) => c.name);
    if (!catNames.includes('Uncategorized')) catNames.push('Uncategorized');

    const fileBlock = mime === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
      : { type: 'image', source: { type: 'base64', media_type: mime, data } };

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 2048,
        tools: [tool(catNames)], tool_choice: { type: 'tool', name: 'record_receipt' },
        messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: PROMPT }] }],
      }),
    });
    if (!res.ok) return await fail('CLAUDE_ERROR', `Claude API error ${res.status}. Try again later.`, 502);
    const out = await res.json();
    const tu = (out.content || []).find((c: { type: string }) => c.type === 'tool_use');
    if (!tu) return await fail('PARSE_ERROR', 'Claude did not return structured data.');
    const x = tu.input || {};

    const printed = clean(x.printed);
    const hasHand = !!x.has_handwriting;
    const hand = hasHand ? clean(x.handwritten) : clean({});
    const uncertain: string[] = Array.isArray(x.uncertain_fields) ? x.uncertain_fields.map(String) : [];

    // Merge: printed wins; handwriting fills gaps; disagreements are left for the user.
    const conflicts: { field: string; printed: unknown; handwritten: unknown }[] = [];
    const merged: Record<string, unknown> = {};
    const sources: Record<string, string> = {};
    for (const k of CORE) {
      const p = printed[k], h = hand[k];
      if (CONFLICT_FIELDS.includes(k) && differs(k, p, h)) { conflicts.push({ field: k, printed: p, handwritten: h }); merged[k] = null; sources[k] = 'conflict'; continue; }
      if (p !== null && !uncertain.includes(k)) { merged[k] = p; sources[k] = 'printed'; }
      else if (h !== null) { merged[k] = h; sources[k] = 'handwritten'; }
      else if (p !== null) { merged[k] = p; sources[k] = 'printed'; }
      else { merged[k] = null; sources[k] = 'missing'; }
    }
    if (merged.description && sources.description === 'printed') sources.description = 'inferred';
    const category = catNames.includes(x.category) ? x.category : 'Uncategorized';
    sources.category = 'inferred';
    const project = str(x.project); sources.project = project ? 'inferred' : 'missing';
    const notes = str(x.notes); sources.notes = notes ? 'inferred' : 'missing';

    let reason = 'confirm';
    const amountsDisagree = merged.subtotal !== null && merged.total !== null &&
      Math.abs((Number(merged.subtotal) + Number(merged.tax || 0) - Number(merged.discount || 0)) - Number(merged.total)) > 0.05;
    if (x.is_receipt === false) reason = 'not_receipt';
    else if (conflicts.length) reason = 'conflict';
    else if (merged.total === null || uncertain.includes('total')) reason = 'total_unclear';
    else if (!merged.receipt_date) reason = 'date_missing';
    else if (!merged.merchant) reason = 'merchant_missing';
    else if (amountsDisagree) reason = 'amounts_mismatch';
    else if (x.category_confidence === 'low' || category === 'Uncategorized') reason = 'cat_uncertain';
    else if (hasHand && Object.values(sources).includes('handwritten')) reason = 'handwritten_used';

    const first = { ...merged, category, project, notes };
    await admin.from('wawa_receipts').update({
      ...merged, category, project, notes,
      confidence: x.overall_confidence || null,
      field_sources: sources,
      original_values: first,
      printed_values: printed,
      handwritten_values: hasHand ? hand : null,
      has_handwriting: hasHand,
      conflicts,
      extraction: { model: MODEL, uncertain_fields: uncertain, category_confidence: x.category_confidence, is_receipt: x.is_receipt },
      status: 'review', review_reason: reason, error_message: null,
    }).eq('id', id);

    await admin.from('wawa_line_items').delete().eq('receipt_id', id);
    const items = Array.isArray(x.line_items) ? x.line_items.slice(0, 50) : [];
    if (items.length) {
      await admin.from('wawa_line_items').insert(items.map((it: Record<string, unknown>, i: number) => ({
        receipt_id: id, position: i, description: str(it.description), quantity: num(it.quantity), unit_price: num(it.unit_price), line_total: num(it.line_total),
      })));
    }
    const filled = Object.values(sources).filter((s) => s !== 'missing' && s !== 'conflict').length;
    await log('extracted', String(filled));
    await log('flagged', reason);
    return json({ ok: true, reason, conflicts: conflicts.length, has_handwriting: hasHand });
  } catch (e) {
    return json({ error: 'ERROR', message: String((e as Error)?.message || e) }, 500);
  }
});
