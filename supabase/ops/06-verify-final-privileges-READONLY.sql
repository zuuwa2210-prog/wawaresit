-- READ-ONLY. Run AFTER 05. Changes nothing.
-- PASS = service_role true; anon, authenticated false; and no PUBLIC or anon/authenticated ACL entry.
select 'begin: service_role' as check_name, has_function_privilege('service_role','public.wawa_ai_begin(uuid,text,boolean)','EXECUTE') as value, true as expected
union all select 'begin: authenticated', has_function_privilege('authenticated','public.wawa_ai_begin(uuid,text,boolean)','EXECUTE'), false
union all select 'begin: anon', has_function_privilege('anon','public.wawa_ai_begin(uuid,text,boolean)','EXECUTE'), false
union all select 'finish: service_role', has_function_privilege('service_role','public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)','EXECUTE'), true
union all select 'finish: authenticated', has_function_privilege('authenticated','public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)','EXECUTE'), false
union all select 'finish: anon', has_function_privilege('anon','public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)','EXECUTE'), false;

-- Residual entries that must be empty (PUBLIC, anon, authenticated):
select p.oid::regprocedure as function_signature, coalesce(g.rolname,'PUBLIC') as grantee, gr.rolname as grantor, a.privilege_type
from pg_proc p
cross join lateral aclexplode(p.proacl) a
left join pg_roles g  on g.oid  = a.grantee
join      pg_roles gr on gr.oid = a.grantor
where p.oid in ('public.wawa_ai_begin(uuid,text,boolean)'::regprocedure,
                'public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)'::regprocedure)
  and a.privilege_type = 'EXECUTE'
  and (a.grantee = 0 or g.rolname in ('anon','authenticated'));
