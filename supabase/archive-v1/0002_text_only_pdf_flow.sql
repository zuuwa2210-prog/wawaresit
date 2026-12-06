-- Wawa Receipt Vault — migration 0002: text-only records (no receipt file archive), multi-receipt PDFs,
-- BM categories. Run once in Supabase → SQL Editor AFTER 0001. Safe to re-run. Does not delete any record.

-- 1. Files are no longer stored. File columns become optional (old records keep their values).
alter table public.wawa_receipts alter column file_path drop not null;
alter table public.wawa_receipts alter column file_name drop not null;
alter table public.wawa_receipts alter column file_hash drop not null;
drop index if exists public.wawa_receipts_file_hash_key;

-- 2. Where each record came from inside the uploaded PDF/photo (text reference only, no file).
alter table public.wawa_receipts add column if not exists source_name text;          -- original file name
alter table public.wawa_receipts add column if not exists source_hash text;          -- SHA-256 of the file (to spot re-uploads)
alter table public.wawa_receipts add column if not exists source_pages text;         -- e.g. "2" or "3-4"
alter table public.wawa_receipts add column if not exists source_segment int not null default 1; -- receipt no. within that page range
alter table public.wawa_receipts add column if not exists items jsonb not null default '[]'::jsonb; -- [{description, amount}]
alter table public.wawa_receipts add column if not exists amount_candidates jsonb not null default '[]'::jsonb; -- [{amount, label}]
alter table public.wawa_receipts add column if not exists category_confidence text;  -- high | medium | low
alter table public.wawa_receipts add column if not exists category_reason text;

-- Same file + same page range + same position = same receipt. Stops a re-upload from creating copies.
create unique index if not exists wawa_receipts_source_key
  on public.wawa_receipts(source_hash, source_pages, source_segment) where source_hash is not null;
create index if not exists wawa_receipts_invoice_idx on public.wawa_receipts(lower(invoice_no));

-- 3. Categories (BM). Old English names are mapped onto the new list; nothing is deleted while in use.
insert into public.wawa_categories (name, sort) values
 ('Petrol / Diesel / Bahan Api',1),('Makanan dan Minuman',2),('Bahan Binaan / Hardware',3),
 ('Waterproofing / Bahan Kalis Air',4),('Alatan dan Peralatan Kerja',5),('Penyelenggaraan Kenderaan',6),
 ('Tol dan Parkir',7),('Utiliti',8),('Alat Tulis dan Keperluan Pejabat',9),('Penghantaran / Pengangkutan',10),
 ('Telefon dan Internet',11),('Sewa',12),('Perkhidmatan Profesional',13),('Perbelanjaan Bank',14),('Lain-lain',15)
on conflict (name) do nothing;

with m(old, new) as (values
 ('Petrol and Diesel','Petrol / Diesel / Bahan Api'),('Meals and Refreshments','Makanan dan Minuman'),
 ('Construction Materials','Bahan Binaan / Hardware'),('Hardware and Supplies','Bahan Binaan / Hardware'),
 ('Waterproofing Materials','Waterproofing / Bahan Kalis Air'),('Tools and Equipment','Alatan dan Peralatan Kerja'),
 ('Vehicle Maintenance','Penyelenggaraan Kenderaan'),('Tolls and Parking','Tol dan Parkir'),('Utilities','Utiliti'),
 ('Office Supplies','Alat Tulis dan Keperluan Pejabat'),('Printing and Stationery','Alat Tulis dan Keperluan Pejabat'),
 ('Transport and Delivery','Penghantaran / Pengangkutan'),('Telephone and Internet','Telefon dan Internet'),('Rent','Sewa'),
 ('Professional Fees','Perkhidmatan Profesional'),('Bank Charges','Perbelanjaan Bank'),
 ('Other Business Expenses','Lain-lain'),('Uncategorized','Lain-lain'))
update public.wawa_receipts r set category = m.new from m where r.category = m.old;

delete from public.wawa_categories c
 where c.name in ('Petrol and Diesel','Meals and Refreshments','Construction Materials','Hardware and Supplies',
  'Waterproofing Materials','Tools and Equipment','Vehicle Maintenance','Tolls and Parking','Utilities','Office Supplies',
  'Printing and Stationery','Transport and Delivery','Telephone and Internet','Rent','Professional Fees','Bank Charges',
  'Other Business Expenses','Uncategorized')
   and not exists (select 1 from public.wawa_receipts r where r.category = c.name);
-- Categories you added yourself (e.g. 'Wages and Labour') are kept.

-- 4. Storage: the app no longer uploads receipt files. Old files already in bucket 'wawa-receipts' are NOT
-- deleted by this migration. Old records still open their file. To remove the archive yourself later:
--   Supabase → Storage → wawa-receipts → select folders → Delete.
