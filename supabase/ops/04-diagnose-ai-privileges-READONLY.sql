-- READ-ONLY DIAGNOSTIC. Changes nothing. Run in Supabase Dashboard > SQL Editor on wawaresit.
-- Shows exactly who holds EXECUTE on the two AI functions, and WHO granted it.
-- Send me the full output of all result sets.

-- A. Owner and raw ACL of the two AI functions
select p.oid::regprocedure as function_signature,
       pg_get_userbyid(p.proowner) as owner,
       p.proacl::text as raw_acl
from pg_proc p
where p.oid in ('public.wawa_ai_begin(uuid,text,boolean)'::regprocedure,
                'public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)'::regprocedure);

-- B. Every EXECUTE entry, with grantee (PUBLIC = blank/PUBLIC) and grantor
select p.oid::regprocedure as function_signature,
       coalesce(g.rolname, 'PUBLIC') as grantee,
       gr.rolname as grantor,
       a.privilege_type
from pg_proc p
cross join lateral aclexplode(p.proacl) a
left join pg_roles g  on g.oid  = a.grantee
join      pg_roles gr on gr.oid = a.grantor
where p.oid in ('public.wawa_ai_begin(uuid,text,boolean)'::regprocedure,
                'public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)'::regprocedure)
order by 1, 2, 3;

-- C. Who is running this query
select current_user as current_role, session_user as login_role;

-- D. Default privileges that apply to new functions in schema public (explains where entries come from)
select pg_get_userbyid(d.defaclrole) as default_for_role, d.defaclobjtype, d.defaclacl::text
from pg_default_acl d
join pg_namespace n on n.oid = d.defaclnamespace
where n.nspname = 'public';

-- E. OBSERVATION ONLY: other wawa functions. Not changed by any fix in this pack.
select p.oid::regprocedure as function_signature, coalesce(g.rolname,'PUBLIC') as grantee, gr.rolname as grantor, a.privilege_type
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
cross join lateral aclexplode(p.proacl) a
left join pg_roles g  on g.oid  = a.grantee
join      pg_roles gr on gr.oid = a.grantor
where p.proname like 'wawa%'
order by 1, 2, 3;
