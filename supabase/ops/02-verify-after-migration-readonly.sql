-- READ-ONLY. Run AFTER applying 0001_wawa_v2_initial_rev3.sql. Changes nothing.
-- Expected: 16 categories; ai_enabled = false; no ai_daily_limit yet; both AI functions exist;
-- service_role can execute them; authenticated and anon cannot.
select 'categories' as check_name, count(*)::text as result from public.wawa_categories
union all select 'ai_enabled', coalesce((select value::text from public.wawa_settings where key = 'ai_enabled'), 'MISSING')
union all select 'ai_model', coalesce((select value::text from public.wawa_settings where key = 'ai_model'), 'MISSING')
union all select 'ai_daily_limit (expect none yet)', coalesce((select value::text from public.wawa_settings where key = 'ai_daily_limit'), 'not set')
union all select 'begin: service_role execute', has_function_privilege('service_role', 'public.wawa_ai_begin(uuid,text,boolean)', 'EXECUTE')::text
union all select 'finish: service_role execute', has_function_privilege('service_role', 'public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)', 'EXECUTE')::text
union all select 'begin: authenticated execute (expect false)', has_function_privilege('authenticated', 'public.wawa_ai_begin(uuid,text,boolean)', 'EXECUTE')::text
union all select 'begin: anon execute (expect false)', has_function_privilege('anon', 'public.wawa_ai_begin(uuid,text,boolean)', 'EXECUTE')::text;
