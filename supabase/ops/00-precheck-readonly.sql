-- READ-ONLY. Run in Supabase Dashboard > SQL Editor on project wawaresit BEFORE applying the migration.
-- Shows what already exists so the migration does not collide with anything. Changes nothing.
select table_name
from information_schema.tables
where table_schema = 'public'
order by table_name;

select 'wawa_receipts rows' as item, count(*) from public.wawa_receipts where to_regclass('public.wawa_receipts') is not null
union all select 'wawa_members rows', count(*) from public.wawa_members where to_regclass('public.wawa_members') is not null;

select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and proname like 'wawa%' order by proname;
