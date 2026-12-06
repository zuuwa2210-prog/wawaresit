-- CORRECTION for the two AI functions ONLY. Do NOT run until you approve it.
-- Effect: EXECUTE removed from PUBLIC, anon and authenticated; EXECUTE kept for service_role.
-- No other function, table, setting or policy is changed.
-- SAFETY: if any PUBLIC/anon/authenticated EXECUTE grant remains after the revokes (for example a grant
-- made by another role, which the owner cannot remove), the transaction ABORTS and nothing is changed.
begin;

revoke execute on function public.wawa_ai_begin(uuid, text, boolean)
  from public, anon, authenticated;
revoke execute on function public.wawa_ai_finish(bigint, text, int, int, int, int, numeric, numeric, text, int)
  from public, anon, authenticated;

do $$
declare n int;
begin
  select count(*) into n
  from pg_proc p
  cross join lateral aclexplode(p.proacl) a
  where p.oid in ('public.wawa_ai_begin(uuid,text,boolean)'::regprocedure,
                  'public.wawa_ai_finish(bigint,text,int,int,int,int,numeric,numeric,text,int)'::regprocedure)
    and a.privilege_type = 'EXECUTE'
    and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon','authenticated')));
  if n > 0 then
    raise exception 'FIX ABORTED: % EXECUTE grant(s) to PUBLIC/anon/authenticated remain. Nothing was changed. Run 04-diagnose and send me the output.', n;
  end if;
end $$;

grant execute on function public.wawa_ai_begin(uuid, text, boolean)
  to service_role;
grant execute on function public.wawa_ai_finish(bigint, text, int, int, int, int, numeric, numeric, text, int)
  to service_role;

commit;
