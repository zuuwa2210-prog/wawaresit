-- Wawa Receipt Vault — migration 0003: approved account-code categories.
-- Run once in Supabase → SQL Editor AFTER 0001 and 0002. Safe to re-run.
-- Does NOT delete or change any receipt record. Old category text on saved receipts is kept as it is.

-- 1. Account code on categories and on receipts
alter table public.wawa_categories add column if not exists code text;
alter table public.wawa_receipts add column if not exists category_code text;

-- 2. The 16 approved categories (EPF, SOCSO, OWNER SALARY, DEPRECIATION OF FIXED ASSETS are not included)
insert into public.wawa_categories (name, code, sort) values
 ('PURCHASE OF MATERIALS, TOOLS & HARDWARE','6010/0000',1),
 ('SALARIES & WAGES','9010/0001',2),
 ('WATER & ELECTRICITY','9020/0001',3),
 ('TEL, FAX, H/P AND INTERNET','9020/0002',4),
 ('TOLL & PARKING','9020/0005',5),
 ('PETROL','9020/0006',6),
 ('UPKEEP OF MOTOR VEHICLE','9020/0007',7),
 ('OFFICE EXPENSES','9020/0008',8),
 ('STAFF MEAL','9020/0011',9),
 ('ROAD TAX & INSURANCE','9020/0012',10),
 ('CRANE/SKYLIFT RENTAL','9020/0013',11),
 ('ACCOUNTING & TAX FEE','9020/0015',12),
 ('SUMMON & COMPOUND','9020/0018',13),
 ('ADVERTISEMENT','9040/0001',14),
 ('TRAVELLING & ACCOMODATION','9040/0002',15),
 ('TRANSPORTATION','9040/0003',16)
on conflict (name) do update set code = excluded.code, sort = excluded.sort;

-- 3. Remove every other category from the selectable list. Receipts store the category as text,
--    so saved receipts keep their old value; the app flags them as "Kategori lama" for you to re-assign.
delete from public.wawa_categories where code is null
  or name not in ('PURCHASE OF MATERIALS, TOOLS & HARDWARE','SALARIES & WAGES','WATER & ELECTRICITY','TEL, FAX, H/P AND INTERNET',
  'TOLL & PARKING','PETROL','UPKEEP OF MOTOR VEHICLE','OFFICE EXPENSES','STAFF MEAL','ROAD TAX & INSURANCE','CRANE/SKYLIFT RENTAL',
  'ACCOUNTING & TAX FEE','SUMMON & COMPOUND','ADVERTISEMENT','TRAVELLING & ACCOMODATION','TRANSPORTATION');
create unique index if not exists wawa_categories_code_key on public.wawa_categories(code);

-- 4. Keep receipts.category_code in step with the category name (null for old / empty categories)
create or replace function public.wawa_set_category_code() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.category_code := (select c.code from public.wawa_categories c where c.name = new.category);
  return new;
end $$;
drop trigger if exists wawa_receipts_category_code on public.wawa_receipts;
create trigger wawa_receipts_category_code before insert or update of category on public.wawa_receipts
  for each row execute function public.wawa_set_category_code();
update public.wawa_receipts r set category_code = c.code from public.wawa_categories c where c.name = r.category and r.category_code is distinct from c.code;

-- 5. REPORT (read only): saved receipts that still use an old category and need a new one.
select receipt_no, status, receipt_date, merchant, total, category as kategori_lama
from public.wawa_receipts
where category is not null and category_code is null
order by receipt_date nulls last, receipt_no;
