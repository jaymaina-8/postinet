-- Phase 6A consolidated read-only verification.
-- This returns metadata and counts only; it never selects credential values.

select current_database() as database_name, current_user as executing_role,
  now() as checked_at;

with targets(table_name) as (values
  ('user_profile'), ('connected_accounts'), ('platform_accounts'),
  ('platform_account_credentials'), ('posts'), ('scheduled_posts'),
  ('templates'), ('feature_requests')
), roles(role_name) as (values ('public'), ('anon'), ('authenticated'), ('service_role'))
select t.table_name, r.role_name,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'SELECT') as can_select,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'INSERT') as can_insert,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'UPDATE') as can_update,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'DELETE') as can_delete,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'TRUNCATE') as can_truncate,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'REFERENCES') as can_reference,
  has_table_privilege(r.role_name, format('public.%I', t.table_name), 'TRIGGER') as can_trigger
from targets t cross join roles r
where to_regclass(format('public.%I', t.table_name)) is not null
order by t.table_name, r.role_name;

with sensitive(table_name, column_name) as (values
  ('user_profile','is_admin'), ('templates','is_predefined'),
  ('connected_accounts','access_token'), ('connected_accounts','refresh_token'),
  ('connected_accounts','facebook_page_access_token'),
  ('platform_accounts','access_token'), ('platform_accounts','refresh_token'),
  ('platform_account_credentials','access_token'),
  ('platform_account_credentials','refresh_token'),
  ('platform_account_credentials','account_access_token')
), roles(role_name) as (values ('public'), ('anon'), ('authenticated'), ('service_role')),
operations(operation) as (values ('SELECT'), ('INSERT'), ('UPDATE'))
select s.table_name, s.column_name, r.role_name, o.operation,
  has_column_privilege(r.role_name::name, c.oid, a.attnum, o.operation) as allowed
from sensitive s
join pg_class c on c.oid = to_regclass(format('public.%I', s.table_name))
join pg_attribute a on a.attrelid = c.oid and a.attname = s.column_name
  and a.attnum > 0 and not a.attisdropped
cross join roles r
cross join operations o
order by s.table_name, s.column_name, r.role_name, o.operation;

select n.nspname as schema_name, c.relname as relation_name, c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in (
  'user_profile','connected_accounts','platform_accounts','platform_account_credentials',
  'posts','scheduled_posts','templates','feature_requests')
order by c.relname;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname='public' and tablename in (
  'user_profile','connected_accounts','platform_accounts','platform_account_credentials',
  'posts','scheduled_posts','templates','feature_requests')
order by tablename, policyname;

select n.nspname as schema_name, p.proname, p.prosecdef as security_definer,
  pg_get_function_identity_arguments(p.oid) as arguments,
  has_function_privilege('public', p.oid, 'EXECUTE') as public_execute,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  p.proconfig
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
order by p.proname;

select schemaname, viewname
from pg_views
where schemaname not in ('pg_catalog','information_schema')
  and definition ~* '(access_token|refresh_token|facebook_page_access_token|account_access_token|is_admin)'
order by schemaname, viewname;

select
  (select count(*) from public.connected_accounts a where a.platform='facebook' and a.facebook_page_id is not null
    and nullif(a.facebook_page_access_token, '') is not null
    and not exists (select 1 from public.platform_account_credentials c where nullif(to_jsonb(c)->>'connected_account_id','')::uuid=a.id and c.user_id=a.user_id and c.platform='facebook' and nullif(c.access_token, '') is not null)) as facebook_credentials_missing,
  (select count(*) from public.platform_accounts a where a.platform='youtube'
    and a.connection_status is distinct from 'disconnected' and nullif(a.refresh_token, '') is not null
    and not exists (select 1 from public.platform_account_credentials c where c.platform_account_id=a.id and c.user_id=a.user_id and c.platform='youtube' and nullif(c.refresh_token, '') is not null)) as youtube_credentials_missing,
  (select count(*) from public.platform_account_credentials c left join public.connected_accounts a on a.id=nullif(to_jsonb(c)->>'connected_account_id','')::uuid
    left join public.platform_accounts p on p.id=c.platform_account_id
    where (c.platform='facebook' and (a.id is null or a.user_id is distinct from c.user_id or a.platform is distinct from c.platform))
       or (c.platform<>'facebook' and (p.id is null or p.user_id is distinct from c.user_id or p.platform is distinct from c.platform))) as credential_parent_mismatches,
  (select count(*) from public.posts p where p.platform_account_id is not null and (
    (p.platform='facebook' and not exists (select 1 from public.connected_accounts a where a.user_id=p.user_id and a.platform='facebook' and a.facebook_page_id=p.platform_account_id))
    or (p.platform in ('instagram','youtube','tiktok') and not exists (select 1 from public.platform_accounts a where a.user_id=p.user_id and a.platform=p.platform and a.platform_account_id=p.platform_account_id)))) as post_destination_mismatches,
  (select count(*) from public.scheduled_posts s join public.posts p on p.id=s.post_id where p.user_id is distinct from s.user_id) as scheduled_parent_owner_mismatches;
