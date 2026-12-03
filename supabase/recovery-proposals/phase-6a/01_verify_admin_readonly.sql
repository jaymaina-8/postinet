-- Review in the confirmed target. Counts and catalog metadata only.
select count(*) filter (where is_admin) as administrator_count
from public.user_profile;

select r.role_name,
  has_table_privilege(r.role_name, 'public.user_profile', 'INSERT') as table_insert,
  has_table_privilege(r.role_name, 'public.user_profile', 'UPDATE') as table_update,
  has_column_privilege(r.role_name, 'public.user_profile', 'is_admin', 'INSERT') as flag_insert,
  has_column_privilege(r.role_name, 'public.user_profile', 'is_admin', 'UPDATE') as flag_update,
  has_table_privilege(r.role_name, 'public.user_profile', 'DELETE') as profile_delete,
  has_table_privilege(r.role_name, 'public.user_profile', 'TRUNCATE') as profile_truncate
from (values ('public'), ('anon'), ('authenticated'), ('service_role')) as r(role_name);

select relrowsecurity, relforcerowsecurity
from pg_class where oid = 'public.user_profile'::regclass;

select policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname = 'public' and tablename = 'user_profile';

select tgname, tgrelid::regclass as attached_to, tgenabled,
  tgfoid::regprocedure as trigger_function
from pg_trigger
where tgrelid in ('auth.users'::regclass, 'public.user_profile'::regclass)
  and not tgisinternal;

select p.oid::regprocedure as function_name, p.proowner::regrole as owner,
  p.prosecdef, p.proconfig,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  p.prosrc ~* 'is_admin' as mentions_admin_flag,
  p.prosrc ~* 'user_metadata|raw_user_meta_data' as mentions_user_metadata
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema')
  and (p.prosecdef or p.oid in (
    select tgfoid from pg_trigger
    where tgrelid in ('auth.users'::regclass, 'public.user_profile'::regclass)
      and not tgisinternal
  ));
