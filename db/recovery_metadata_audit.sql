-- Run in the SQL Editor of the verified project. Export metadata only.
begin read only;
set local statement_timeout = '10s';

-- Capture raw ACLs, including grant options, for narrowly scoped inverse SQL.
select n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) as owner,
       c.relacl,
       (select jsonb_object_agg(a.attname, to_jsonb(a.attacl))
        from pg_attribute a where a.attrelid = c.oid and a.attnum > 0
          and not a.attisdropped and a.attacl is not null) as explicit_column_acls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where (n.nspname = 'public' and c.relkind in ('r', 'p', 'S'))
   or (n.nspname = 'storage' and c.relname in ('objects', 'buckets'))
order by n.nspname, c.relname;
with targets as (
  select c.oid, n.nspname as schema_name, c.relname as table_name
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p','v','m','f')
    and (n.nspname = 'public' or (n.nspname = 'storage' and c.relname in ('objects','buckets')))
), roles(role_name) as (values ('anon'::name),('authenticated'::name),('service_role'::name))
select t.schema_name, t.table_name, r.role_name,
       has_schema_privilege(r.role_name, t.schema_name, 'USAGE') as schema_usage,
       array(select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p
             where has_table_privilege(r.role_name, t.oid, p)) as table_grants,
       (select jsonb_object_agg(a.attname, array(
          select p from unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) p
          where has_column_privilege(r.role_name, t.oid, a.attnum, p)))
        from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) as column_grants
from targets t cross join roles r
order by t.schema_name, t.table_name, r.role_name;

select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_userbyid(p.proowner) as owner, p.prosecdef,
       array(select v from unnest(p.proconfig) v where v like 'search_path=%') as search_path,
       has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute
from pg_proc p join pg_namespace n on p.pronamespace = n.oid
where n.nspname = 'public'
order by 1,2,3;

select t.tgname, t.tgenabled, pg_get_triggerdef(t.oid, true) as definition
from pg_trigger t
where t.tgrelid in (to_regclass('auth.users'), to_regclass('public.user_profile'))
  and not t.tgisinternal;

select to_regclass('cron.job') as cron_job_table;

select s.schemaname, s.sequencename, s.data_type, s.start_value, s.min_value,
       s.max_value, s.increment_by, s.cycle, s.cache_size
from pg_sequences s where s.schemaname = 'public';

select pg_get_serial_sequence('public.templates', 'id') as templates_owned_sequence;

select n.nspname, c.relname, r.role_name,
       has_sequence_privilege(r.role_name, c.oid, 'USAGE') as can_use,
       has_sequence_privilege(r.role_name, c.oid, 'SELECT') as can_read,
       has_sequence_privilege(r.role_name, c.oid, 'UPDATE') as can_update
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
cross join (values ('anon'::name), ('authenticated'::name), ('service_role'::name)) r(role_name)
where n.nspname = 'public' and c.relkind = 'S'
order by n.nspname, c.relname, r.role_name;

-- Review the timestamp trigger definition privately before including it in a baseline.
select pg_get_functiondef(to_regprocedure('public.set_updated_at()'))
where to_regprocedure('public.set_updated_at()') is not null;

select to_regclass('supabase_migrations.schema_migrations') as migration_ledger;
-- If non-null, separately run:
-- select version from supabase_migrations.schema_migrations order by version;

select n.nspname as schema_name, c.relname as object_name, c.relkind
from pg_namespace n join pg_class c on n.oid = c.relnamespace
where n.nspname not in ('public','information_schema')
  and n.nspname !~ '^pg_'
  and c.relkind in ('r','p','v','m','f','S')
order by 1,2;
rollback;
