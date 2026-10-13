-- Wawa Receipt Vault — Supabase schema (run once in SQL Editor, safe to re-run).
-- All objects are prefixed wawa_ so they never clash with other systems (e.g. ZUUWA).

create extension if not exists pgcrypto;

-- Members: only users listed here can read/write Wawa data.
create table if not exists public.wawa_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create or replace function public.wawa_is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.wawa_members where user_id = auth.uid());
$$;
grant execute on function public.wawa_is_member() to authenticated;

create table if not exists public.wawa_categories (
  id bigint generated always as identity primary key,
  name text not null unique,
  note text not null default '',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create sequence if not exists public.wawa_receipt_seq;
grant usage, select on sequence public.wawa_receipt_seq to authenticated;

create table if not exists public.wawa_receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_no text not null unique default ('WR-' || lpad(nextval('public.wawa_receipt_seq')::text, 5, '0')),
  folder text not null check (folder in ('ANIS','FIRDAUS')),
  status text not null default 'uploaded'
    check (status in ('uploaded','processing','review','completed','verified','failed','duplicate')),
  review_reason text,
  receipt_date date,
  merchant text,
  invoice_no text,
  category text,
  description text,
  subtotal numeric(12,2),
  tax numeric(12,2),
  discount numeric(12,2),
  total numeric(12,2),
  currency text not null default 'MYR',
  payment_method text,
  project text,
  notes text,
  confidence text,
  field_sources jsonb not null default '{}'::jsonb,   -- per field: printed | handwritten | inferred | corrected | missing
  original_values jsonb not null default '{}'::jsonb, -- Wawa's first reading, kept after corrections
  printed_values jsonb,                               -- what was read from the printed receipt
  handwritten_values jsonb,                           -- what was read from handwritten notes (if any)
  conflicts jsonb not null default '[]'::jsonb,       -- fields where printed and handwritten disagree
  has_handwriting boolean not null default false,
  extraction jsonb,                                   -- raw structured result, for troubleshooting
  file_path text not null,
  ai_file_path text,
  file_name text not null,
  file_hash text not null,
  file_mime text,
  file_size bigint,
  duplicate_of uuid references public.wawa_receipts(id) on delete set null,
  error_message text,
  created_by uuid references auth.users(id) default auth.uid(),
  uploaded_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Upgrades for databases created by an earlier version of this file
alter table public.wawa_receipts add column if not exists printed_values jsonb;
alter table public.wawa_receipts add column if not exists handwritten_values jsonb;
alter table public.wawa_receipts add column if not exists conflicts jsonb not null default '[]'::jsonb;
alter table public.wawa_receipts add column if not exists has_handwriting boolean not null default false;
alter table public.wawa_receipts add column if not exists ai_file_path text;

create unique index if not exists wawa_receipts_file_hash_key on public.wawa_receipts(file_hash);
create index if not exists wawa_receipts_date_idx on public.wawa_receipts(receipt_date);
create index if not exists wawa_receipts_folder_idx on public.wawa_receipts(folder);
create index if not exists wawa_receipts_status_idx on public.wawa_receipts(status);
create index if not exists wawa_receipts_merchant_idx on public.wawa_receipts(lower(merchant));

create table if not exists public.wawa_line_items (
  id bigint generated always as identity primary key,
  receipt_id uuid not null references public.wawa_receipts(id) on delete cascade,
  description text,
  quantity numeric,
  unit_price numeric(12,2),
  line_total numeric(12,2),
  position int not null default 0
);
create index if not exists wawa_line_items_receipt_idx on public.wawa_line_items(receipt_id);

create table if not exists public.wawa_activity (
  id bigint generated always as identity primary key,
  receipt_id uuid references public.wawa_receipts(id) on delete set null,
  receipt_no text,
  action text not null,
  detail text,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists wawa_activity_receipt_idx on public.wawa_activity(receipt_id);

create table if not exists public.wawa_settings (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.wawa_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists wawa_receipts_touch on public.wawa_receipts;
create trigger wawa_receipts_touch before update on public.wawa_receipts
  for each row execute function public.wawa_touch();

-- Keep WR-numbers ahead of restored records
create or replace function public.wawa_sync_receipt_seq() returns void
language plpgsql security definer set search_path = public as $$
declare m bigint;
begin
  if not public.wawa_is_member() then raise exception 'not allowed'; end if;
  select coalesce(max(nullif(regexp_replace(receipt_no, '\D', '', 'g'), '')::bigint), 0) into m from public.wawa_receipts;
  perform setval('public.wawa_receipt_seq', greatest(m, 1), m > 0);
end $$;
grant execute on function public.wawa_sync_receipt_seq() to authenticated;

-- Row Level Security
alter table public.wawa_members enable row level security;
alter table public.wawa_categories enable row level security;
alter table public.wawa_receipts enable row level security;
alter table public.wawa_line_items enable row level security;
alter table public.wawa_activity enable row level security;
alter table public.wawa_settings enable row level security;

drop policy if exists wawa_members_self on public.wawa_members;
create policy wawa_members_self on public.wawa_members for select to authenticated using (user_id = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['wawa_categories','wawa_receipts','wawa_line_items','wawa_activity','wawa_settings'] loop
    execute format('drop policy if exists %I on public.%I', t || '_members', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.wawa_is_member()) with check (public.wawa_is_member())', t || '_members', t);
  end loop;
end $$;

-- Private storage bucket. Top-level folders are restricted to ANIS and FIRDAUS.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wawa-receipts', 'wawa-receipts', false, 20971520, array['image/jpeg','image/png','application/pdf'])
on conflict (id) do nothing;

drop policy if exists wawa_storage_select on storage.objects;
drop policy if exists wawa_storage_insert on storage.objects;
drop policy if exists wawa_storage_update on storage.objects;
drop policy if exists wawa_storage_delete on storage.objects;
create policy wawa_storage_select on storage.objects for select to authenticated
  using (bucket_id = 'wawa-receipts' and public.wawa_is_member());
create policy wawa_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'wawa-receipts' and public.wawa_is_member() and (storage.foldername(name))[1] in ('ANIS','FIRDAUS'));
create policy wawa_storage_update on storage.objects for update to authenticated
  using (bucket_id = 'wawa-receipts' and public.wawa_is_member())
  with check (bucket_id = 'wawa-receipts' and (storage.foldername(name))[1] in ('ANIS','FIRDAUS'));
create policy wawa_storage_delete on storage.objects for delete to authenticated
  using (bucket_id = 'wawa-receipts' and public.wawa_is_member());

-- Live sync between laptop and iPhone
do $$ begin
  alter publication supabase_realtime add table public.wawa_receipts;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- Default categories
insert into public.wawa_categories (name, sort) values
 ('Waterproofing Materials',1),('Construction Materials',2),('Tools and Equipment',3),('Hardware and Supplies',4),
 ('Petrol and Diesel',5),('Vehicle Maintenance',6),('Tolls and Parking',7),('Transport and Delivery',8),
 ('Meals and Refreshments',9),('Office Supplies',10),('Printing and Stationery',11),('Telephone and Internet',12),
 ('Utilities',13),('Rent',14),('Wages and Labour',15),('Subcontractor Expenses',16),('Repairs and Maintenance',17),
 ('Professional Fees',18),('Bank Charges',19),('Travel and Accommodation',20),('Other Business Expenses',21),
 ('Personal / Non-business',22),('Uncategorized',99)
on conflict (name) do nothing;

-- AFTER creating your login user(s) in Authentication → Users, add them as members:
-- insert into public.wawa_members (user_id, display_name)
--   select id, 'Anis' from auth.users where email = 'anis@example.com'
-- on conflict do nothing;
