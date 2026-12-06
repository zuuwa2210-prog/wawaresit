-- =====================================================================================
-- Wawa Receipt Vault v2.0 (Mireld AI Edition) — migration 0001_wawa_v2_initial
-- FILE REVISION: rev3 (6 Dec 2026)  — supersedes the first draft (476 lines) and rev2
-- Target: Supabase project "wawaresit" ONLY (empty project, inspected read-only 6 Dec 2026).
-- Status: FOR REVIEW. Not executed on Supabase.
--
-- -------------------------------------------------------------------------------------
-- SAFETY
--   * Additive. No DROP, no TRUNCATE, no ALTER ... DROP anywhere in this file.
--   * DELETE appears only inside public.wawa_purge_receipt() (deliberate, confirmed permanent
--     deletion of an already soft-deleted record, after a full audit snapshot).
--   * Every object is guarded (IF NOT EXISTS / ON CONFLICT DO NOTHING / CREATE OR REPLACE),
--     so a second run changes nothing.
--   * One transaction: if any statement fails, nothing is kept.
--   * No Storage bucket, no Realtime publication, no Edge Function, no secrets.
--
-- -------------------------------------------------------------------------------------
-- STATUS WORKFLOW (final)
--   Device only (never in Supabase):  Upload -> OCR -> Mireld (optional) -> Draft -> Review
--   On "Confirm and save":            row is INSERTED with status = 'confirmed'   (the only
--                                     status the v2 app can write; enforced by trigger)
--   Edit later:                       stays 'confirmed'; every change audited ('corrected')
--   Delete:                           soft delete via wawa_soft_delete()   -> Recently Deleted
--   Restore:                          wawa_restore_deleted()               -> back in register
--   Permanent delete:                 wawa_purge_receipt(id, 'WR-xxxxx')   -> snapshot + removal
--
--   Legacy statuses ('uploaded','processing','review','completed','verified','failed',
--   'duplicate') exist ONLY in records restored from v1.x backups. They are kept exactly as
--   saved. A legacy unconfirmed record can be changed to 'confirmed' by the user (audited).
--
--   COUNTED = is_counted column (generated, cannot be edited):
--       deleted_at IS NULL AND status IN ('confirmed','verified','completed')
--   Dashboard, Master Register and Excel exports all use is_counted, so they always agree.
--   ('verified' and 'completed' were v1.x words for the same thing as 'confirmed'.)
--
-- -------------------------------------------------------------------------------------
-- WHO CAN DO WHAT
--   anon                   : nothing (no table or function access)
--   authenticated, NOT a member : can call wawa_is_member() only; RLS returns 0 rows everywhere
--   authenticated member   : read Wawa data; insert confirmed transactions; edit allowed fields;
--                            soft delete / restore / purge / settings / restore-from-backup
--                            ONLY through the wawa_* functions below (all audited)
--   service_role (Edge Function only, server-side): NO table access; may only call
--                            wawa_ai_begin() / wawa_ai_finish() (atomic daily AI limit)
--   Activity history       : written only by database triggers and wawa_* functions;
--                            members can read it, nobody can edit or delete it through the API
-- =====================================================================================

begin;

create extension if not exists pgcrypto with schema extensions;

-- Private schema for internal helpers. It is NOT exposed through the Supabase API
-- (only schemas listed in API settings are; default: public, graphql_public).
create schema if not exists wawa_private;
revoke all on schema wawa_private from public;
grant usage on schema wawa_private to authenticated;

-- -------------------------------------------------------------------------------------
-- 1. Members
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_members (
  user_id      uuid primary key references auth.users(id) on delete cascade, -- membership ends if the login is removed; holds no transaction data
  display_name text,
  created_at   timestamptz not null default now()
);

create or replace function public.wawa_is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wawa_members m where m.user_id = (select auth.uid()));
$$;

create or replace function public.wawa_norm(t text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select lower(regexp_replace(coalesce(t, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- Returns the id only if that login exists in this project (used when restoring backups).
create or replace function wawa_private.known_user(p uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u where u.id = p;
$$;

-- -------------------------------------------------------------------------------------
-- 2. The 16 approved categories (read-only for the app)
--    Not included, never selectable: 9010/0002 EPF, 9010/0003 SOCSO, 9010/0006 OWNER SALARY,
--    9030/0002 DEPRECIATION OF FIXED ASSETS.
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_categories (
  id         bigint generated always as identity primary key,
  code       text not null unique,
  name       text not null unique,
  sort       int  not null default 0,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.wawa_categories (code, name, sort) values
  ('6010/0000', 'PURCHASE OF MATERIALS, TOOLS & HARDWARE', 1),
  ('9010/0001', 'SALARIES & WAGES', 2),
  ('9020/0001', 'WATER & ELECTRICITY', 3),
  ('9020/0002', 'TEL, FAX, H/P AND INTERNET', 4),
  ('9020/0005', 'TOLL & PARKING', 5),
  ('9020/0006', 'PETROL', 6),
  ('9020/0007', 'UPKEEP OF MOTOR VEHICLE', 7),
  ('9020/0008', 'OFFICE EXPENSES', 8),
  ('9020/0011', 'STAFF MEAL', 9),
  ('9020/0012', 'ROAD TAX & INSURANCE', 10),
  ('9020/0013', 'CRANE/SKYLIFT RENTAL', 11),
  ('9020/0015', 'ACCOUNTING & TAX FEE', 12),
  ('9020/0018', 'SUMMON & COMPOUND', 13),
  ('9040/0001', 'ADVERTISEMENT', 14),
  ('9040/0002', 'TRAVELLING & ACCOMODATION', 15),
  ('9040/0003', 'TRANSPORTATION', 16)
on conflict (code) do nothing;

-- -------------------------------------------------------------------------------------
-- 3. Transactions (all v1.2.0 columns kept + v2 audit, soft delete, sync columns)
-- -------------------------------------------------------------------------------------
create sequence if not exists public.wawa_receipt_seq;

create table if not exists public.wawa_receipts (
  id                  uuid primary key default gen_random_uuid(),   -- internal record ID (display "No" is separate)
  receipt_no          text not null unique,                         -- WR-00001; assigned by trigger for app inserts
  folder              text not null check (folder in ('ANIS','FIRDAUS')),
  status              text not null default 'confirmed'
                        check (status in ('confirmed','uploaded','processing','review','completed','verified','failed','duplicate')),
  review_reason       text,
  -- Master Register fields
  receipt_date        date,                                -- Date
  invoice_no          text check (char_length(invoice_no) <= 100),   -- No Invoice/Resit
  category            text,                                -- Categori: name exactly as saved (legacy names kept)
  category_code       text,                                -- Categori: account code (set by trigger)
  merchant            text check (char_length(merchant) <= 300),     -- Nama Penerima/ Nama Kedai/ Supplier
  description         text check (char_length(description) <= 2000), -- Penerangan
  notes               text check (char_length(notes) <= 2000),       -- Remark
  total               numeric(12,2),                       -- Amount (final total)
  payment_method      text check (char_length(payment_method) <= 50),-- Kaedah Bayaran
  -- Other v1.2 transaction details
  subtotal            numeric(12,2),
  tax                 numeric(12,2),
  discount            numeric(12,2),
  currency            text not null default 'MYR',
  project             text,
  confidence          text,
  category_confidence text,
  category_reason     text,
  items               jsonb not null default '[]'::jsonb,
  amount_candidates   jsonb not null default '[]'::jsonb,
  field_sources       jsonb not null default '{}'::jsonb,
  original_values     jsonb not null default '{}'::jsonb,   -- first reading; cannot be edited later
  printed_values      jsonb,
  handwritten_values  jsonb,
  conflicts           jsonb not null default '[]'::jsonb,
  has_handwriting     boolean not null default false,
  extraction          jsonb check (octet_length(coalesce(extraction::text, '')) <= 200000), -- engine/AI info; no OCR text in v2
  -- Source reference (text only; files are never stored)
  source_name         text,
  source_hash         text,
  source_pages        text,
  source_segment      int not null default 1,
  file_mime           text,
  file_size           bigint,
  -- Legacy v1.0/v1.1 file columns: never written by v2; kept so old backups restore without loss
  file_path           text,
  ai_file_path        text,
  file_name           text,
  file_hash           text,
  -- Links and audit
  duplicate_of        uuid references public.wawa_receipts(id) on delete set null,
  error_message       text,
  created_by          uuid references auth.users(id) on delete set null default auth.uid(),
  confirmed_at        timestamptz,
  confirmed_by        uuid references auth.users(id) on delete set null,
  deleted_at          timestamptz,                         -- soft delete (only via wawa_soft_delete)
  deleted_by          uuid references auth.users(id) on delete set null,
  delete_reason       text check (char_length(delete_reason) <= 500),
  uploaded_at         timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),  -- business "last edited" (kept from backups)
  server_updated_at   timestamptz not null default now(),  -- always set by the server; used for change-only sync
  is_counted          boolean generated always as
                        (deleted_at is null and status in ('confirmed','verified','completed')) stored
);

grant usage on sequence public.wawa_receipt_seq to authenticated;

create unique index if not exists wawa_receipts_source_key
  on public.wawa_receipts (source_hash, source_pages, source_segment) where source_hash is not null;
create index if not exists wawa_receipts_counted_date_idx
  on public.wawa_receipts (receipt_date desc, receipt_no desc) where is_counted;
create index if not exists wawa_receipts_active_date_idx
  on public.wawa_receipts (receipt_date desc, receipt_no desc) where deleted_at is null;
create index if not exists wawa_receipts_deleted_idx
  on public.wawa_receipts (deleted_at desc) where deleted_at is not null;
create index if not exists wawa_receipts_sync_idx       on public.wawa_receipts (server_updated_at);
create index if not exists wawa_receipts_dup_amount_idx on public.wawa_receipts (receipt_date, total);
create index if not exists wawa_receipts_dup_invoice_idx
  on public.wawa_receipts (public.wawa_norm(invoice_no)) where invoice_no is not null;
create index if not exists wawa_receipts_category_idx   on public.wawa_receipts (category);
create index if not exists wawa_receipts_payment_idx    on public.wawa_receipts (payment_method);
create index if not exists wawa_receipts_merchant_idx   on public.wawa_receipts (lower(merchant));

-- -------------------------------------------------------------------------------------
-- 4. OCR text, separate from register queries; fetched only on request for one record
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_receipt_text (
  receipt_id uuid primary key references public.wawa_receipts(id) on delete restrict, -- removed only by wawa_purge_receipt (after snapshot)
  ocr_text   text not null check (char_length(ocr_text) <= 100000),
  text_hash  text not null,
  created_at timestamptz not null default now(),
  constraint wawa_receipt_text_hash_ok
    check (text_hash = encode(sha256(convert_to(ocr_text, 'UTF8')), 'hex'))   -- hash must really match the text
);
create index if not exists wawa_receipt_text_hash_idx on public.wawa_receipt_text (text_hash);

-- -------------------------------------------------------------------------------------
-- 5. Line items (v1.2 backup compatibility only; written only by backup restore)
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_line_items (
  id          bigint generated always as identity primary key,
  receipt_id  uuid not null references public.wawa_receipts(id) on delete restrict,   -- removed only by wawa_purge_receipt
  description text,
  quantity    numeric,
  unit_price  numeric(12,2),
  line_total  numeric(12,2),
  position    int not null default 0
);
create index if not exists wawa_line_items_receipt_idx on public.wawa_line_items (receipt_id);

-- -------------------------------------------------------------------------------------
-- 6. Activity history (audit). Written only by triggers and wawa_* functions.
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_activity (
  id         bigint generated always as identity primary key,
  receipt_id uuid references public.wawa_receipts(id) on delete set null,  -- history outlives the record; receipt_no kept
  receipt_no text,
  action     text not null,
  detail     text,
  snapshot   jsonb,
  origin     text not null default 'system' check (origin in ('system','backup')),  -- 'backup' = imported history
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists wawa_activity_receipt_idx on public.wawa_activity (receipt_id);
create index if not exists wawa_activity_action_idx  on public.wawa_activity (action, id);
create index if not exists wawa_activity_dedupe_idx  on public.wawa_activity (receipt_no, action, created_at);

-- -------------------------------------------------------------------------------------
-- 7. Mireld AI usage (no receipt text). Written only by wawa_ai_begin()/wawa_ai_finish().
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_ai_usage (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id) on delete set null,
  receipt_id        uuid references public.wawa_receipts(id) on delete set null,
  provider          text not null default 'mireld',
  model             text,
  text_hash         text,
  input_tokens      int,
  output_tokens     int,
  total_tokens      int,
  credits_reported  numeric,     -- only if Mireld returns it
  credits_estimated numeric,     -- calculated from tokens x model rate; labelled as an estimate
  outcome           text not null check (outcome in ('reserved','ok','duplicate','disabled','limit','invalid','error','timeout')),
  finished_at       timestamptz,
  http_status       int,
  error_code        text,
  duration_ms       int
);
create index if not exists wawa_ai_usage_day_idx  on public.wawa_ai_usage (created_at);
create index if not exists wawa_ai_usage_hash_idx on public.wawa_ai_usage (text_hash, created_at);

-- -------------------------------------------------------------------------------------
-- 8. Settings (changed only through wawa_set_setting) and per-device usage summaries
-- -------------------------------------------------------------------------------------
create table if not exists public.wawa_settings (
  key        text primary key,
  value      jsonb,
  updated_at timestamptz not null default now()
);
insert into public.wawa_settings (key, value) values
  ('ai_enabled', 'false'::jsonb),
  ('ai_model',   '"mercury-3"'::jsonb)
on conflict (key) do nothing;
-- ai_daily_limit is deliberately not set. AI cannot be switched on until a limit is set.

create table if not exists public.wawa_client_usage (
  day        date not null,
  device_id  text not null check (char_length(device_id) <= 64),
  user_id    uuid references auth.users(id) on delete set null default auth.uid(),
  bytes      jsonb not null default '{}'::jsonb check (octet_length(bytes::text) <= 4000),
  requests   jsonb not null default '{}'::jsonb check (octet_length(requests::text) <= 4000),
  updated_at timestamptz not null default now(),
  primary key (day, device_id)
);

-- -------------------------------------------------------------------------------------
-- 9. Internal trigger functions (schema wawa_private, not callable through the API)
-- -------------------------------------------------------------------------------------

-- Audit writer used by the receipt triggers. Refuses direct calls.
create or replace function wawa_private.audit_write(
  p_receipt_id uuid, p_receipt_no text, p_action text, p_detail text, p_snapshot jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() < 1 then
    raise exception 'WAWA_AUDIT_DIRECT_CALL_NOT_ALLOWED';
  end if;
  insert into public.wawa_activity (receipt_id, receipt_no, action, detail, snapshot, created_by)
  values (p_receipt_id, p_receipt_no, p_action, left(p_detail, 500), p_snapshot, auth.uid());
end $$;

-- Business rules for changes made by app users (role "authenticated").
-- wawa_* functions run as the table owner and apply their own rules.
create or replace function wawa_private.receipts_guard() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if not public.wawa_is_member() then
    raise exception 'WAWA_NOT_ALLOWED';
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'confirmed' then
      raise exception 'WAWA_STATUS_MUST_BE_CONFIRMED';
    end if;
    if new.receipt_date is null or coalesce(btrim(new.merchant), '') = '' or new.total is null then
      raise exception 'WAWA_REQUIRED_FIELDS_MISSING';
    end if;
    if new.total < 0 then raise exception 'WAWA_AMOUNT_NEGATIVE'; end if;
    if not exists (select 1 from public.wawa_categories c where c.name = new.category and c.active) then
      raise exception 'WAWA_CATEGORY_NOT_APPROVED';
    end if;
    new.receipt_no    := 'WR-' || lpad(nextval('public.wawa_receipt_seq')::text, 5, '0');
    new.created_by    := auth.uid();
    new.confirmed_by  := auth.uid();
    new.confirmed_at  := now();
    new.deleted_at    := null;  new.deleted_by := null;  new.delete_reason := null;
    new.file_path     := null;  new.ai_file_path := null; new.file_name := null; new.file_hash := null;
    new.uploaded_at   := now(); new.created_at := now(); new.updated_at := now();
    return new;
  end if;

  -- UPDATE by an app user
  if old.deleted_at is not null then
    raise exception 'WAWA_RECORD_IS_DELETED';   -- restore it first
  end if;
  if new.id <> old.id or new.receipt_no <> old.receipt_no
     or new.created_by   is distinct from old.created_by   or new.created_at  <> old.created_at
     or new.uploaded_at  <> old.uploaded_at
     or new.confirmed_at is distinct from old.confirmed_at or new.confirmed_by is distinct from old.confirmed_by
     or new.deleted_at   is distinct from old.deleted_at   or new.deleted_by   is distinct from old.deleted_by
     or new.delete_reason is distinct from old.delete_reason
     or new.original_values is distinct from old.original_values
     or new.source_name  is distinct from old.source_name  or new.source_hash  is distinct from old.source_hash
     or new.source_pages is distinct from old.source_pages or new.source_segment <> old.source_segment
     or new.file_path    is distinct from old.file_path    or new.ai_file_path is distinct from old.ai_file_path
     or new.file_name    is distinct from old.file_name    or new.file_hash    is distinct from old.file_hash then
    raise exception 'WAWA_PROTECTED_FIELD';
  end if;
  if new.status is distinct from old.status then
    if new.status <> 'confirmed' or old.status in ('confirmed','verified','completed') then
      raise exception 'WAWA_STATUS_CHANGE_NOT_ALLOWED';
    end if;
    if not exists (select 1 from public.wawa_categories c where c.name = new.category and c.active) then
      raise exception 'WAWA_CATEGORY_NOT_APPROVED';
    end if;
    new.confirmed_at := now();
    new.confirmed_by := auth.uid();
  end if;
  if new.category is distinct from old.category
     and not exists (select 1 from public.wawa_categories c where c.name = new.category and c.active) then
    raise exception 'WAWA_CATEGORY_NOT_APPROVED';   -- legacy values stay as they are, but cannot be newly chosen
  end if;
  if new.status in ('confirmed','verified','completed')
     and (new.receipt_date is null or coalesce(btrim(new.merchant), '') = '' or new.total is null) then
    raise exception 'WAWA_REQUIRED_FIELDS_MISSING';
  end if;
  if new.total is distinct from old.total and new.total < 0 then
    raise exception 'WAWA_AMOUNT_NEGATIVE';
  end if;
  return new;
end $$;

create or replace function wawa_private.set_category_code() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.category_code := (select c.code from public.wawa_categories c where c.name = new.category);
  return new;   -- legacy or empty category => NULL code => shown as "Perlu Semakan"
end $$;

create or replace function wawa_private.touch() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.server_updated_at := now();
  if tg_op = 'UPDATE' and coalesce(current_setting('wawa.fn', true), '') <> 'restore_add_missing' then
    new.updated_at := now();
  end if;
  return new;
end $$;

-- Audit of every change. App users are always audited; changes made from the dashboard
-- (outside wawa_* functions) are audited as admin_*; wawa_* functions write their own entries.
create or replace function wawa_private.receipts_audit() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_fn      text := coalesce(current_setting('wawa.fn', true), '');
  v_old     jsonb;
  v_new     jsonb;
  v_changed text[];
begin
  if current_user <> 'authenticated' and v_fn <> '' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform wawa_private.audit_write(new.id, new.receipt_no,
      case when current_user = 'authenticated' then 'confirmed' else 'admin_insert' end,
      coalesce(new.merchant, ''), null);
  elsif tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    select array_agg(n.key order by n.key) into v_changed
      from jsonb_each(v_new) n
     where n.key not in ('updated_at', 'server_updated_at', 'category_code', 'is_counted')
       and n.value is distinct from v_old -> n.key;
    if v_changed is null then return null; end if;
    perform wawa_private.audit_write(new.id, new.receipt_no,
      case when current_user <> 'authenticated' then 'admin_update'
           when new.status is distinct from old.status and new.status = 'confirmed' then 'confirmed'
           else 'corrected' end,
      array_to_string(v_changed, ', '),
      jsonb_build_object('before', (select jsonb_object_agg(c, v_old -> c) from unnest(v_changed) c),
                         'after',  (select jsonb_object_agg(c, v_new -> c) from unnest(v_changed) c)));
  else
    perform wawa_private.audit_write(null, old.receipt_no, 'admin_delete', coalesce(old.merchant, ''),
      jsonb_build_object('record', to_jsonb(old)));
  end if;
  return null;
end $$;

create or replace trigger wawa_receipts_10_guard
  before insert or update on public.wawa_receipts
  for each row execute function wawa_private.receipts_guard();
create or replace trigger wawa_receipts_20_category_code
  before insert or update of category on public.wawa_receipts
  for each row execute function wawa_private.set_category_code();
create or replace trigger wawa_receipts_30_touch
  before insert or update on public.wawa_receipts
  for each row execute function wawa_private.touch();
create or replace trigger wawa_receipts_90_audit
  after insert or update or delete on public.wawa_receipts
  for each row execute function wawa_private.receipts_audit();

-- -------------------------------------------------------------------------------------
-- 10. Read functions (caller's rights; RLS applies)
-- -------------------------------------------------------------------------------------
create or replace function public.wawa_sync_state() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'counted',     (select count(*) from public.wawa_receipts where is_counted),
    'active',      (select count(*) from public.wawa_receipts where deleted_at is null),
    'deleted',     (select count(*) from public.wawa_receipts where deleted_at is not null),
    'max_server_updated', (select max(server_updated_at) from public.wawa_receipts),
    'last_purge',  (select max(id) from public.wawa_activity where action = 'purged'));
$$;

create or replace function public.wawa_dashboard(p_from date default null, p_to date default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with r as (
    select id, receipt_no, receipt_date, category, category_code, merchant, payment_method, total, created_at
    from public.wawa_receipts
    where is_counted
      and (p_from is null or receipt_date >= p_from)
      and (p_to   is null or receipt_date <= p_to)
  ), m as (
    select date_trunc('month', (now() at time zone 'Asia/Kuala_Lumpur'))::date as m0
  )
  select jsonb_build_object(
    'total', (select coalesce(sum(total), 0) from r),
    'count', (select count(*) from r),
    'current_month_total', (select coalesce(sum(x.total), 0) from public.wawa_receipts x, m
                            where x.is_counted and x.receipt_date >= m.m0
                              and x.receipt_date < (m.m0 + interval '1 month')::date),
    'by_category', coalesce((select jsonb_agg(x order by (x->>'total')::numeric desc) from (
        select jsonb_build_object('code', category_code, 'category', category,
                                  'total', coalesce(sum(total), 0), 'count', count(*)) x
        from r group by category_code, category) s), '[]'::jsonb),
    'by_payment', coalesce((select jsonb_agg(x order by (x->>'total')::numeric desc) from (
        select jsonb_build_object('method', payment_method, 'total', coalesce(sum(total), 0), 'count', count(*)) x
        from r group by payment_method) s), '[]'::jsonb),
    'by_month', coalesce((select jsonb_agg(x order by x->>'month') from (
        select jsonb_build_object('month', to_char(receipt_date, 'YYYY-MM'),
                                  'total', coalesce(sum(total), 0), 'count', count(*)) x
        from r where receipt_date is not null group by to_char(receipt_date, 'YYYY-MM')) s), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('id', id, 'receipt_no', receipt_no, 'date', receipt_date, 'merchant', merchant,
                                  'total', total, 'category', category, 'code', category_code) x
        from r order by receipt_date desc nulls last, created_at desc limit 5) s), '[]'::jsonb));
$$;

create or replace function public.wawa_find_duplicate(
  p_invoice text, p_merchant text, p_date date, p_total numeric, p_exclude uuid default null)
returns table (id uuid, receipt_no text, merchant text, receipt_date date, total numeric,
               invoice_no text, status text, deleted_at timestamptz, match text)
language sql stable security invoker set search_path = '' as $$
  with inv as (
    select r.id, r.receipt_no, r.merchant, r.receipt_date, r.total, r.invoice_no, r.status, r.deleted_at,
           'invoice'::text as match
    from public.wawa_receipts r
    where nullif(public.wawa_norm(p_invoice), '') is not null
      and r.invoice_no is not null
      and public.wawa_norm(r.invoice_no) = public.wawa_norm(p_invoice)
      and (p_exclude is null or r.id <> p_exclude)
      and (public.wawa_norm(p_merchant) = '' or public.wawa_norm(r.merchant) = ''
           or position(public.wawa_norm(r.merchant) in public.wawa_norm(p_merchant)) > 0
           or position(public.wawa_norm(p_merchant) in public.wawa_norm(r.merchant)) > 0)
  ),
  txn as (
    select r.id, r.receipt_no, r.merchant, r.receipt_date, r.total, r.invoice_no, r.status, r.deleted_at,
           'supplier_date_amount'::text as match
    from public.wawa_receipts r
    where p_date is not null and p_total is not null
      and r.receipt_date = p_date and r.total = p_total
      and (p_exclude is null or r.id <> p_exclude)
      and public.wawa_norm(p_merchant) <> '' and public.wawa_norm(r.merchant) <> ''
      and (position(public.wawa_norm(r.merchant) in public.wawa_norm(p_merchant)) > 0
           or position(public.wawa_norm(p_merchant) in public.wawa_norm(r.merchant)) > 0)
      and not (nullif(public.wawa_norm(p_invoice), '') is not null and r.invoice_no is not null
               and public.wawa_norm(r.invoice_no) <> public.wawa_norm(p_invoice))
  )
  select * from (select * from inv union select * from txn) d
  order by (d.deleted_at is not null), d.receipt_date desc nulls last
  limit 3;
$$;

create or replace function public.wawa_usage_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  return jsonb_build_object(
    'database_bytes', pg_database_size(current_database()),
    'tables', (select jsonb_object_agg(c.relname, pg_total_relation_size(c.oid))
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'wawa\_%'),
    'rows', jsonb_build_object(
      'receipts_counted', (select count(*) from public.wawa_receipts where is_counted),
      'receipts_deleted', (select count(*) from public.wawa_receipts where deleted_at is not null),
      'receipt_text',     (select count(*) from public.wawa_receipt_text),
      'activity',         (select count(*) from public.wawa_activity),
      'ai_usage',         (select count(*) from public.wawa_ai_usage)),
    'ai_today', jsonb_build_object(
      'requests_counted', (select count(*) from public.wawa_ai_usage
                            where outcome in ('reserved','ok','invalid','error','timeout')
                              and created_at >= (date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur')),
      'tokens', (select coalesce(sum(total_tokens), 0) from public.wawa_ai_usage
                  where created_at >= (date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur'))),
    'ai_month', jsonb_build_object(
      'requests_counted', (select count(*) from public.wawa_ai_usage
                            where outcome in ('reserved','ok','invalid','error','timeout')
                              and created_at >= (date_trunc('month', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur')),
      'tokens', (select coalesce(sum(total_tokens), 0) from public.wawa_ai_usage
                  where created_at >= (date_trunc('month', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur')),
      'credits_estimated', (select coalesce(sum(credits_estimated), 0) from public.wawa_ai_usage
                  where created_at >= (date_trunc('month', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur'))));
end $$;

create or replace function public.wawa_sync_receipt_seq() returns void
language plpgsql security definer set search_path = '' as $$
declare m bigint;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  select coalesce(max(nullif(regexp_replace(receipt_no, '\D', '', 'g'), '')::bigint), 0) into m
    from public.wawa_receipts;
  perform setval('public.wawa_receipt_seq', greatest(m, 1), m > 0);
end $$;

-- -------------------------------------------------------------------------------------
-- 11. Soft delete, restore, permanent delete (the only ways to change deletion state)
-- -------------------------------------------------------------------------------------
create or replace function public.wawa_soft_delete(p_ids uuid[], p_reason text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then raise exception 'WAWA_BAD_SELECTION'; end if;
  perform set_config('wawa.fn', 'soft_delete', true);
  with d as (
    update public.wawa_receipts
       set deleted_at = now(), deleted_by = auth.uid(), delete_reason = nullif(btrim(left(p_reason, 500)), '')
     where id = any(p_ids) and deleted_at is null
    returning id, receipt_no)
  insert into public.wawa_activity (receipt_id, receipt_no, action, detail)
  select d.id, d.receipt_no, 'deleted', coalesce(nullif(btrim(left(p_reason, 500)), ''), '(no reason given)') from d;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.wawa_restore_deleted(p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then raise exception 'WAWA_BAD_SELECTION'; end if;
  perform set_config('wawa.fn', 'restore_deleted', true);
  with d as (
    select r.id, r.receipt_no, r.deleted_at, r.deleted_by, r.delete_reason
      from public.wawa_receipts r where r.id = any(p_ids) and r.deleted_at is not null for update),
  u as (
    update public.wawa_receipts r set deleted_at = null, deleted_by = null, delete_reason = null
      from d where r.id = d.id
    returning d.id, d.receipt_no, d.deleted_at, d.deleted_by, d.delete_reason)
  insert into public.wawa_activity (receipt_id, receipt_no, action, detail, snapshot)
  select u.id, u.receipt_no, 'restored', 'Restored from Recently Deleted',
         jsonb_build_object('deleted_at', u.deleted_at, 'deleted_by', u.deleted_by, 'delete_reason', u.delete_reason)
    from u;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.wawa_purge_receipt(p_id uuid, p_confirm text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.wawa_receipts%rowtype; t text; li jsonb;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  select * into r from public.wawa_receipts where id = p_id for update;
  if not found then raise exception 'WAWA_NOT_FOUND'; end if;
  if r.deleted_at is null then raise exception 'WAWA_NOT_SOFT_DELETED'; end if;
  if coalesce(btrim(p_confirm), '') <> r.receipt_no then raise exception 'WAWA_CONFIRMATION_MISMATCH'; end if;
  perform set_config('wawa.fn', 'purge', true);
  select ocr_text into t from public.wawa_receipt_text where receipt_id = p_id;
  select coalesce(jsonb_agg(to_jsonb(l) order by l.position), '[]'::jsonb) into li
    from public.wawa_line_items l where l.receipt_id = p_id;
  insert into public.wawa_activity (receipt_id, receipt_no, action, detail, snapshot)
  values (null, r.receipt_no, 'purged', coalesce(r.merchant, r.source_name, ''),
          jsonb_build_object('record', to_jsonb(r), 'ocr_text', t, 'line_items', li));
  delete from public.wawa_receipt_text where receipt_id = p_id;
  delete from public.wawa_line_items   where receipt_id = p_id;
  delete from public.wawa_receipts     where id = p_id;
end $$;

-- -------------------------------------------------------------------------------------
-- 12. Settings (validated + audited)
-- -------------------------------------------------------------------------------------
create or replace function public.wawa_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_before jsonb; v_limit jsonb;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  if p_key = 'ai_enabled' then
    if jsonb_typeof(p_value) is distinct from 'boolean' then raise exception 'WAWA_BAD_VALUE'; end if;
    if p_value = 'true'::jsonb then
      select value into v_limit from public.wawa_settings where key = 'ai_daily_limit';
      if v_limit is null or jsonb_typeof(v_limit) <> 'number' or (v_limit #>> '{}')::numeric < 1 then
        raise exception 'WAWA_SET_DAILY_LIMIT_FIRST';
      end if;
    end if;
  elsif p_key = 'ai_daily_limit' then
    if not (jsonb_typeof(p_value) = 'null'
            or (jsonb_typeof(p_value) = 'number' and (p_value #>> '{}') ~ '^[0-9]+$'
                and (p_value #>> '{}')::int between 1 and 100000)) then
      raise exception 'WAWA_BAD_VALUE';
    end if;
  elsif p_key = 'ai_model' then
    if jsonb_typeof(p_value) is distinct from 'string' or (p_value #>> '{}') !~ '^[a-z0-9][a-z0-9.\-]{0,63}$' then
      raise exception 'WAWA_BAD_VALUE';
    end if;
  elsif p_key in ('usage_warn_db_pct', 'usage_warn_egress_pct') then
    if not (jsonb_typeof(p_value) = 'number' and (p_value #>> '{}') ~ '^[0-9]+$'
            and (p_value #>> '{}')::int between 1 and 100) then
      raise exception 'WAWA_BAD_VALUE';
    end if;
  else
    raise exception 'WAWA_UNKNOWN_SETTING';
  end if;

  select value into v_before from public.wawa_settings where key = p_key;
  insert into public.wawa_settings (key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  insert into public.wawa_activity (action, detail, snapshot)
    values ('setting_changed', p_key, jsonb_build_object('key', p_key, 'before', v_before, 'after', p_value));

  -- Removing the limit always switches AI off.
  if p_key = 'ai_daily_limit' and jsonb_typeof(p_value) = 'null' then
    update public.wawa_settings set value = 'false'::jsonb, updated_at = now()
     where key = 'ai_enabled' and value is distinct from 'false'::jsonb;
    if found then
      insert into public.wawa_activity (action, detail, snapshot)
        values ('setting_changed', 'ai_enabled', jsonb_build_object('key', 'ai_enabled', 'after', false,
                'reason', 'daily limit removed'));
    end if;
  end if;
end $$;

-- -------------------------------------------------------------------------------------
-- 13. Backup restore: preview, add missing only (default), overwrite one record (explicit)
-- -------------------------------------------------------------------------------------
create or replace function public.wawa_restore_preview(p_receipts jsonb) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  e jsonb; r public.wawa_receipts%rowtype; x public.wawa_receipts%rowtype;
  v_new int := 0; v_same int := 0; v_diff jsonb := '[]'; v_conf jsonb := '[]'; v_bad jsonb := '[]'; f text[];
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  if jsonb_typeof(p_receipts) is distinct from 'array' then raise exception 'WAWA_BAD_BACKUP'; end if;
  for e in select value from jsonb_array_elements(p_receipts) loop
    begin
      r := jsonb_populate_record(null::public.wawa_receipts, e);
    exception when others then
      v_bad := v_bad || jsonb_build_object('receipt_no', e->>'receipt_no', 'reason', 'unreadable'); continue;
    end;
    if r.id is null or r.receipt_no is null then
      v_bad := v_bad || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'missing id or receipt_no'); continue;
    end if;
    select * into x from public.wawa_receipts where id = r.id;
    if found then
      f := array_remove(array[
        case when r.receipt_date   is distinct from x.receipt_date   then 'receipt_date' end,
        case when r.invoice_no     is distinct from x.invoice_no     then 'invoice_no' end,
        case when r.category       is distinct from x.category       then 'category' end,
        case when r.merchant       is distinct from x.merchant       then 'merchant' end,
        case when r.description    is distinct from x.description    then 'description' end,
        case when r.notes          is distinct from x.notes          then 'notes' end,
        case when r.total          is distinct from x.total          then 'total' end,
        case when r.payment_method is distinct from x.payment_method then 'payment_method' end,
        case when r.folder         is distinct from x.folder         then 'folder' end,
        case when r.status         is distinct from x.status         then 'status' end,
        case when r.deleted_at     is distinct from x.deleted_at     then 'deleted_at' end], null);
      if cardinality(f) = 0 then v_same := v_same + 1;
      else v_diff := v_diff || jsonb_build_object('id', r.id, 'receipt_no', r.receipt_no, 'fields', to_jsonb(f));
      end if;
    elsif exists (select 1 from public.wawa_receipts y where y.receipt_no = r.receipt_no) then
      v_conf := v_conf || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'WR number used by another record');
    elsif r.source_hash is not null and exists (select 1 from public.wawa_receipts y
            where y.source_hash = r.source_hash and y.source_pages is not distinct from r.source_pages
              and y.source_segment = coalesce(r.source_segment, 1)) then
      v_conf := v_conf || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'same source page already saved');
    else
      v_new := v_new + 1;
    end if;
  end loop;
  return jsonb_build_object('new', v_new, 'identical', v_same, 'different', v_diff,
                            'conflicts', v_conf, 'invalid', v_bad);
end $$;

create or replace function public.wawa_restore_add_missing(
  p_receipts jsonb, p_texts jsonb default '[]'::jsonb, p_line_items jsonb default '[]'::jsonb,
  p_activity jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e jsonb; r public.wawa_receipts%rowtype; v_id uuid; v_dup uuid; v_ts timestamptz; v_rid uuid;
  v_added uuid[] := '{}'; v_existing int := 0; v_conf jsonb := '[]'; v_bad jsonb := '[]';
  v_texts int := 0; v_items int := 0; v_acts int := 0; v_dups int := 0;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  if jsonb_typeof(p_receipts) is distinct from 'array' then raise exception 'WAWA_BAD_BACKUP'; end if;
  if jsonb_array_length(p_receipts) > 500 or jsonb_array_length(coalesce(p_texts, '[]')) > 500
     or jsonb_array_length(coalesce(p_line_items, '[]')) > 5000 or jsonb_array_length(coalesce(p_activity, '[]')) > 5000 then
    raise exception 'WAWA_BATCH_TOO_LARGE';
  end if;
  perform set_config('wawa.fn', 'restore_add_missing', true);

  for e in select value from jsonb_array_elements(p_receipts) loop
    begin
      r := jsonb_populate_record(null::public.wawa_receipts, e);
    exception when others then
      v_bad := v_bad || jsonb_build_object('receipt_no', e->>'receipt_no', 'reason', 'unreadable'); continue;
    end;
    if r.id is null or r.receipt_no is null then
      v_bad := v_bad || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'missing id or receipt_no'); continue;
    end if;
    if exists (select 1 from public.wawa_receipts x where x.id = r.id) then
      v_existing := v_existing + 1; continue;                        -- existing records are never touched
    end if;
    if exists (select 1 from public.wawa_receipts x where x.receipt_no = r.receipt_no) then
      v_conf := v_conf || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'WR number used by another record'); continue;
    end if;
    if r.source_hash is not null and exists (select 1 from public.wawa_receipts x
         where x.source_hash = r.source_hash and x.source_pages is not distinct from r.source_pages
           and x.source_segment = coalesce(r.source_segment, 1)) then
      v_conf := v_conf || jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'same source page already saved'); continue;
    end if;
    begin
      insert into public.wawa_receipts (
        id, receipt_no, folder, status, review_reason, receipt_date, invoice_no, category, merchant,
        description, notes, total, payment_method, subtotal, tax, discount, currency, project, confidence,
        category_confidence, category_reason, items, amount_candidates, field_sources, original_values,
        printed_values, handwritten_values, conflicts, has_handwriting, extraction, source_name, source_hash,
        source_pages, source_segment, file_mime, file_size, file_path, ai_file_path, file_name, file_hash,
        duplicate_of, error_message, created_by, confirmed_at, confirmed_by, deleted_at, deleted_by,
        delete_reason, uploaded_at, created_at, updated_at)
      values (
        r.id, r.receipt_no, r.folder, coalesce(r.status, 'review'), r.review_reason, r.receipt_date, r.invoice_no,
        r.category, r.merchant, r.description, r.notes, r.total, r.payment_method, r.subtotal, r.tax, r.discount,
        coalesce(r.currency, 'MYR'), r.project, r.confidence, r.category_confidence, r.category_reason,
        coalesce(r.items, '[]'), coalesce(r.amount_candidates, '[]'), coalesce(r.field_sources, '{}'),
        coalesce(r.original_values, '{}'), r.printed_values, r.handwritten_values, coalesce(r.conflicts, '[]'),
        coalesce(r.has_handwriting, false), r.extraction, r.source_name, r.source_hash, r.source_pages,
        coalesce(r.source_segment, 1), r.file_mime, r.file_size, r.file_path, r.ai_file_path, r.file_name, r.file_hash,
        case when r.duplicate_of is not null and exists (select 1 from public.wawa_receipts t where t.id = r.duplicate_of)
             then r.duplicate_of end,
        r.error_message, wawa_private.known_user(r.created_by), r.confirmed_at, wawa_private.known_user(r.confirmed_by),
        r.deleted_at, wawa_private.known_user(r.deleted_by), r.delete_reason,
        coalesce(r.uploaded_at, now()), coalesce(r.created_at, now()), coalesce(r.updated_at, r.created_at, now()));
      v_added := v_added || r.id;
      insert into public.wawa_activity (receipt_id, receipt_no, action, detail)
        values (r.id, r.receipt_no, 'restore_added', 'Added from backup');
    exception when others then
      v_bad := v_bad || jsonb_build_object('receipt_no', r.receipt_no, 'reason', sqlerrm);
    end;
  end loop;

  -- Second pass: duplicate_of links that point to a record added later in this batch.
  foreach v_id in array v_added loop
    begin
      select (value->>'duplicate_of')::uuid into v_dup
        from jsonb_array_elements(p_receipts) where value->>'id' = v_id::text limit 1;
      if v_dup is not null and exists (select 1 from public.wawa_receipts t where t.id = v_dup) then
        update public.wawa_receipts set duplicate_of = v_dup where id = v_id and duplicate_of is null;
        if found then v_dups := v_dups + 1; end if;
      end if;
    exception when others then null;   -- an unreadable link is skipped; the record itself is kept
    end;
  end loop;

  -- OCR text for records added in this batch only.
  for e in select value from jsonb_array_elements(coalesce(p_texts, '[]')) loop
    begin
      v_id := (e->>'receipt_id')::uuid;
      if v_id = any(v_added) and e->>'ocr_text' is not null
         and not exists (select 1 from public.wawa_receipt_text x where x.receipt_id = v_id) then
        insert into public.wawa_receipt_text (receipt_id, ocr_text, text_hash, created_at)
        values (v_id, e->>'ocr_text', encode(sha256(convert_to(e->>'ocr_text', 'UTF8')), 'hex'),
                coalesce((e->>'created_at')::timestamptz, now()));
        v_texts := v_texts + 1;
      end if;
    exception when others then
      v_bad := v_bad || jsonb_build_object('receipt_id', e->>'receipt_id', 'reason', 'ocr text: ' || sqlerrm);
    end;
  end loop;

  -- v1.2 line items for records added in this batch only.
  for e in select value from jsonb_array_elements(coalesce(p_line_items, '[]')) loop
    begin
      v_id := (e->>'receipt_id')::uuid;
      if v_id = any(v_added) then
        insert into public.wawa_line_items (receipt_id, description, quantity, unit_price, line_total, position)
        values (v_id, e->>'description', (e->>'quantity')::numeric, (e->>'unit_price')::numeric,
                (e->>'line_total')::numeric, coalesce((e->>'position')::int, 0));
        v_items := v_items + 1;
      end if;
    exception when others then
      v_bad := v_bad || jsonb_build_object('receipt_id', e->>'receipt_id', 'reason', 'line item: ' || sqlerrm);
    end;
  end loop;

  -- Activity history: add only entries that are not already present; never delete any.
  for e in select value from jsonb_array_elements(coalesce(p_activity, '[]')) loop
    begin
      v_ts := (e->>'created_at')::timestamptz;
      if e->>'action' is null or v_ts is null then
        v_bad := v_bad || jsonb_build_object('activity', e->>'id', 'reason', 'missing action or time'); continue;
      end if;
      if exists (select 1 from public.wawa_activity a
                  where a.receipt_no is not distinct from e->>'receipt_no'
                    and a.action = e->>'action' and a.created_at = v_ts) then
        continue;
      end if;
      v_rid := null;
      if e->>'receipt_id' is not null and exists (select 1 from public.wawa_receipts x where x.id = (e->>'receipt_id')::uuid) then
        v_rid := (e->>'receipt_id')::uuid;
      end if;
      insert into public.wawa_activity (receipt_id, receipt_no, action, detail, snapshot, origin, created_by, created_at)
      values (v_rid, e->>'receipt_no', left(e->>'action', 100), left(e->>'detail', 500), e->'snapshot', 'backup',
              wawa_private.known_user((e->>'created_by')::uuid), v_ts);
      v_acts := v_acts + 1;
    exception when others then
      v_bad := v_bad || jsonb_build_object('activity', e->>'id', 'reason', sqlerrm);
    end;
  end loop;

  perform public.wawa_sync_receipt_seq();
  insert into public.wawa_activity (action, detail, snapshot)
  values ('restore_batch', 'Backup restore: add missing only',
          jsonb_build_object('added', cardinality(v_added), 'existing_untouched', v_existing,
                             'conflicts', jsonb_array_length(v_conf), 'invalid', jsonb_array_length(v_bad),
                             'ocr_texts', v_texts, 'line_items', v_items, 'activity_imported', v_acts));
  return jsonb_build_object('added', cardinality(v_added), 'existing_untouched', v_existing, 'conflicts', v_conf,
                            'invalid', v_bad, 'ocr_texts', v_texts, 'line_items', v_items,
                            'activity_imported', v_acts, 'duplicate_links', v_dups);
end $$;

-- Explicit, per-record replacement with the backup version. Requires the WR number.
-- The current version is saved in the activity history first, so nothing is lost.
create or replace function public.wawa_restore_overwrite(p_id uuid, p_record jsonb, p_confirm text) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.wawa_receipts%rowtype; r public.wawa_receipts%rowtype;
begin
  if not public.wawa_is_member() then raise exception 'WAWA_NOT_ALLOWED'; end if;
  select * into x from public.wawa_receipts where id = p_id for update;
  if not found then raise exception 'WAWA_NOT_FOUND'; end if;
  if coalesce(btrim(p_confirm), '') <> x.receipt_no then raise exception 'WAWA_CONFIRMATION_MISMATCH'; end if;
  if p_record ? 'id' and p_record->>'id' is distinct from p_id::text then raise exception 'WAWA_ID_MISMATCH'; end if;
  -- Keys missing from the backup record keep their current value (nothing is blanked by omission).
  r := jsonb_populate_record(x, p_record);
  perform set_config('wawa.fn', 'restore_overwrite', true);
  insert into public.wawa_activity (receipt_id, receipt_no, action, detail, snapshot)
  values (x.id, x.receipt_no, 'restore_overwrite', 'Replaced with backup version',
          jsonb_build_object('before', to_jsonb(x), 'backup', p_record));
  update public.wawa_receipts set
    folder = coalesce(r.folder, x.folder), status = coalesce(r.status, x.status), review_reason = r.review_reason,
    receipt_date = r.receipt_date, invoice_no = r.invoice_no, category = r.category, merchant = r.merchant,
    description = r.description, notes = r.notes, total = r.total, payment_method = r.payment_method,
    subtotal = r.subtotal, tax = r.tax, discount = r.discount, currency = coalesce(r.currency, x.currency),
    project = r.project, confidence = r.confidence, category_confidence = r.category_confidence,
    category_reason = r.category_reason, items = coalesce(r.items, x.items),
    amount_candidates = coalesce(r.amount_candidates, x.amount_candidates),
    field_sources = coalesce(r.field_sources, x.field_sources), printed_values = r.printed_values,
    handwritten_values = r.handwritten_values, conflicts = coalesce(r.conflicts, x.conflicts),
    has_handwriting = coalesce(r.has_handwriting, x.has_handwriting), extraction = r.extraction,
    error_message = r.error_message
  where id = p_id;
end $$;

-- -------------------------------------------------------------------------------------
-- 13b. Mireld AI daily limit — ATOMIC. Called only by the Edge Function (service_role).
--      wawa_ai_begin() takes a transaction-level lock, counts today's requests (Malaysia time)
--      and reserves one slot in the same transaction, so parallel requests can never exceed
--      the limit. Every reserved request counts, even if the Edge Function later crashes.
-- -------------------------------------------------------------------------------------
create or replace function public.wawa_ai_begin(
  p_user uuid, p_text_hash text, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_enabled jsonb; v_limit jsonb; v_model text; v_lim int; v_used int; v_id bigint;
  v_day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur';
begin
  if p_user is null or not exists (select 1 from public.wawa_members m where m.user_id = p_user) then
    raise exception 'WAWA_NOT_ALLOWED';
  end if;
  if p_text_hash is null or p_text_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'WAWA_BAD_TEXT_HASH';
  end if;

  perform pg_advisory_xact_lock(hashtext('wawa_ai_daily_limit'));   -- serialises all concurrent callers

  select value into v_enabled from public.wawa_settings where key = 'ai_enabled';
  select value into v_limit   from public.wawa_settings where key = 'ai_daily_limit';
  select value #>> '{}' into v_model from public.wawa_settings where key = 'ai_model';

  if v_enabled is distinct from 'true'::jsonb or v_limit is null or jsonb_typeof(v_limit) <> 'number' then
    insert into public.wawa_ai_usage (created_by, model, text_hash, outcome, finished_at)
      values (p_user, v_model, p_text_hash, 'disabled', now());
    return jsonb_build_object('allowed', false, 'reason', 'disabled');
  end if;
  v_lim := (v_limit #>> '{}')::int;

  -- Same OCR text already being processed or processed today: do not pay twice.
  if not p_force and exists (select 1 from public.wawa_ai_usage u
                              where u.text_hash = p_text_hash and u.created_at >= v_day_start
                                and (u.outcome = 'ok' or (u.outcome = 'reserved' and u.created_at > now() - interval '2 minutes'))) then
    insert into public.wawa_ai_usage (created_by, model, text_hash, outcome, finished_at)
      values (p_user, v_model, p_text_hash, 'duplicate', now());
    return jsonb_build_object('allowed', false, 'reason', 'duplicate');
  end if;

  select count(*) into v_used from public.wawa_ai_usage u
   where u.created_at >= v_day_start and u.outcome in ('reserved','ok','invalid','error','timeout');
  if v_used >= v_lim then
    insert into public.wawa_ai_usage (created_by, model, text_hash, outcome, finished_at)
      values (p_user, v_model, p_text_hash, 'limit', now());
    return jsonb_build_object('allowed', false, 'reason', 'limit', 'used', v_used, 'limit', v_lim);
  end if;

  insert into public.wawa_ai_usage (created_by, model, text_hash, outcome)
    values (p_user, v_model, p_text_hash, 'reserved') returning id into v_id;
  return jsonb_build_object('allowed', true, 'usage_id', v_id, 'model', v_model,
                            'used', v_used + 1, 'limit', v_lim, 'remaining', v_lim - v_used - 1);
end $$;

create or replace function public.wawa_ai_finish(
  p_usage_id bigint, p_outcome text, p_http_status int default null,
  p_input_tokens int default null, p_output_tokens int default null, p_total_tokens int default null,
  p_credits_reported numeric default null, p_credits_estimated numeric default null,
  p_error_code text default null, p_duration_ms int default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome not in ('ok','invalid','error','timeout') then raise exception 'WAWA_BAD_OUTCOME'; end if;
  update public.wawa_ai_usage
     set outcome = p_outcome, http_status = p_http_status, input_tokens = p_input_tokens,
         output_tokens = p_output_tokens, total_tokens = p_total_tokens,
         credits_reported = p_credits_reported, credits_estimated = p_credits_estimated,
         error_code = left(p_error_code, 100), duration_ms = p_duration_ms, finished_at = now()
   where id = p_usage_id and outcome = 'reserved';
  if not found then raise exception 'WAWA_USAGE_NOT_RESERVED'; end if;
end $$;

-- -------------------------------------------------------------------------------------
-- 14. Row Level Security
-- -------------------------------------------------------------------------------------
alter table public.wawa_members      enable row level security;
alter table public.wawa_categories   enable row level security;
alter table public.wawa_receipts     enable row level security;
alter table public.wawa_receipt_text enable row level security;
alter table public.wawa_line_items   enable row level security;
alter table public.wawa_activity     enable row level security;
alter table public.wawa_ai_usage     enable row level security;
alter table public.wawa_settings     enable row level security;
alter table public.wawa_client_usage enable row level security;

do $$
declare p record;
begin
  for p in select * from (values
    ('wawa_members',      'wawa2_members_select',      'select', '(user_id = (select auth.uid())) or (select public.wawa_is_member())', null),
    ('wawa_categories',   'wawa2_categories_select',   'select', '(select public.wawa_is_member())', null),
    ('wawa_receipts',     'wawa2_receipts_select',     'select', '(select public.wawa_is_member())', null),
    ('wawa_receipts',     'wawa2_receipts_insert',     'insert', null, '(select public.wawa_is_member())'),
    ('wawa_receipts',     'wawa2_receipts_update',     'update', '(select public.wawa_is_member()) and deleted_at is null',
                                                                 '(select public.wawa_is_member()) and deleted_at is null'),
    ('wawa_receipt_text', 'wawa2_receipt_text_select', 'select', '(select public.wawa_is_member())', null),
    ('wawa_receipt_text', 'wawa2_receipt_text_insert', 'insert', null,
       '(select public.wawa_is_member()) and exists (select 1 from public.wawa_receipts r where r.id = receipt_id and r.created_by = (select auth.uid()) and r.deleted_at is null)'),
    ('wawa_line_items',   'wawa2_line_items_select',   'select', '(select public.wawa_is_member())', null),
    ('wawa_activity',     'wawa2_activity_select',     'select', '(select public.wawa_is_member())', null),
    ('wawa_ai_usage',     'wawa2_ai_usage_select',     'select', '(select public.wawa_is_member())', null),
    ('wawa_settings',     'wawa2_settings_select',     'select', '(select public.wawa_is_member())', null),
    ('wawa_client_usage', 'wawa2_client_usage_select', 'select', '(select public.wawa_is_member())', null),
    ('wawa_client_usage', 'wawa2_client_usage_insert', 'insert', null, '(select public.wawa_is_member()) and user_id = (select auth.uid())'),
    ('wawa_client_usage', 'wawa2_client_usage_update', 'update', '(select public.wawa_is_member()) and user_id = (select auth.uid())',
                                                                 '(select public.wawa_is_member()) and user_id = (select auth.uid())')
  ) as v(tbl, name, cmd, using_expr, check_expr)
  loop
    if not exists (select 1 from pg_policies
                   where schemaname = 'public' and tablename = p.tbl and policyname = p.name) then
      if p.cmd = 'select' then
        execute format('create policy %I on public.%I for select to authenticated using (%s)', p.name, p.tbl, p.using_expr);
      elsif p.cmd = 'insert' then
        execute format('create policy %I on public.%I for insert to authenticated with check (%s)', p.name, p.tbl, p.check_expr);
      else
        execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                       p.name, p.tbl, p.using_expr, p.check_expr);
      end if;
    end if;
  end loop;
end $$;
-- No DELETE policy on any table.

-- -------------------------------------------------------------------------------------
-- 15. Explicit table privileges (do not rely on Supabase default grants)
-- -------------------------------------------------------------------------------------
revoke all on table public.wawa_members, public.wawa_categories, public.wawa_receipts,
  public.wawa_receipt_text, public.wawa_line_items, public.wawa_activity, public.wawa_ai_usage,
  public.wawa_settings, public.wawa_client_usage
  from public, anon, authenticated, service_role;

grant select on table public.wawa_members, public.wawa_categories, public.wawa_receipts,
  public.wawa_receipt_text, public.wawa_line_items, public.wawa_activity, public.wawa_ai_usage,
  public.wawa_settings, public.wawa_client_usage
  to authenticated;   -- RLS limits every row to members

grant insert (id, folder, status, receipt_date, invoice_no, category, merchant, description, notes, total,
              payment_method, subtotal, tax, discount, currency, project, confidence, category_confidence,
              category_reason, items, amount_candidates, field_sources, original_values, printed_values,
              handwritten_values, conflicts, has_handwriting, extraction, source_name, source_hash, source_pages,
              source_segment, file_mime, file_size, duplicate_of, review_reason, error_message)
  on public.wawa_receipts to authenticated;

grant update (folder, status, receipt_date, invoice_no, category, merchant, description, notes, total,
              payment_method, subtotal, tax, discount, currency, project, confidence, category_confidence,
              category_reason, items, amount_candidates, field_sources, printed_values, handwritten_values,
              conflicts, has_handwriting, extraction, duplicate_of, review_reason, error_message)
  on public.wawa_receipts to authenticated;     -- deleted_*, confirmed_*, created_*, receipt_no, source_*, original_values: not updatable

grant insert (receipt_id, ocr_text, text_hash) on public.wawa_receipt_text to authenticated;
grant insert (day, device_id, bytes, requests) on public.wawa_client_usage to authenticated;
grant update (bytes, requests, updated_at)     on public.wawa_client_usage to authenticated;

-- service_role (Edge Function): no table privileges at all. It reads the user's data with the
-- user's own token, and records AI usage only through wawa_ai_begin()/wawa_ai_finish().

revoke all on sequence public.wawa_receipt_seq from public, anon, service_role;

-- -------------------------------------------------------------------------------------
-- 16. Explicit function privileges
-- -------------------------------------------------------------------------------------
revoke all on function
  public.wawa_is_member(), public.wawa_norm(text), public.wawa_sync_state(),
  public.wawa_dashboard(date, date), public.wawa_find_duplicate(text, text, date, numeric, uuid),
  public.wawa_usage_stats(), public.wawa_sync_receipt_seq(), public.wawa_soft_delete(uuid[], text),
  public.wawa_restore_deleted(uuid[]), public.wawa_purge_receipt(uuid, text), public.wawa_set_setting(text, jsonb),
  public.wawa_restore_preview(jsonb), public.wawa_restore_add_missing(jsonb, jsonb, jsonb, jsonb),
  public.wawa_restore_overwrite(uuid, jsonb, text),
  public.wawa_ai_begin(uuid, text, boolean),
  public.wawa_ai_finish(bigint, text, int, int, int, int, numeric, numeric, text, int),
  wawa_private.known_user(uuid), wawa_private.audit_write(uuid, text, text, text, jsonb),
  wawa_private.receipts_guard(), wawa_private.set_category_code(), wawa_private.touch(),
  wawa_private.receipts_audit()
  from public, anon, authenticated, service_role;

grant execute on function
  public.wawa_is_member(), public.wawa_norm(text), public.wawa_sync_state(),
  public.wawa_dashboard(date, date), public.wawa_find_duplicate(text, text, date, numeric, uuid),
  public.wawa_usage_stats(), public.wawa_soft_delete(uuid[], text),
  public.wawa_restore_deleted(uuid[]), public.wawa_purge_receipt(uuid, text), public.wawa_set_setting(text, jsonb),
  public.wawa_restore_preview(jsonb), public.wawa_restore_add_missing(jsonb, jsonb, jsonb, jsonb),
  public.wawa_restore_overwrite(uuid, jsonb, text)
  to authenticated;
-- wawa_sync_receipt_seq() is used internally by the restore function only (no direct grant).
-- Called from invoker triggers, so app users need EXECUTE; it refuses any non-trigger call
-- and lives in a schema the API does not expose.
grant execute on function wawa_private.audit_write(uuid, text, text, text, jsonb) to authenticated;
grant execute on function public.wawa_ai_begin(uuid, text, boolean),
  public.wawa_ai_finish(bigint, text, int, int, int, int, numeric, numeric, text, int) to service_role;

commit;

-- AFTER this migration (separate manual steps, not part of this file):
--   1. Authentication > Users > Add user (Anis / Firdaus), tick "Auto confirm".
--   2. In SQL Editor:  insert into public.wawa_members (user_id, display_name)
--        select id, 'Anis' from auth.users where email = '<email>' on conflict do nothing;
--   3. Authentication > Sign In / Providers > Email: turn OFF "Allow new users to sign up".
--   4. Project Settings > API > Exposed schemas: confirm only "public" and "graphql_public"
--      (wawa_private must NOT be exposed).
