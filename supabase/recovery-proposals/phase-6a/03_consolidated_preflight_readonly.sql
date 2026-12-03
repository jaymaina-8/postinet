-- Phase 6A.2 preflight for project ewzslshgbjhecfruvsna.
-- One SELECT, one JSON object. No account IDs, credential values or routine bodies.
-- Routine candidates use object dependencies and source references. Inspect
-- indirect calls or dynamic SQL privately when reviewing a flagged routine.
with recursive
roles(role_name) as (values ('public'::name), ('anon'), ('authenticated'), ('service_role')),
relations as (
  select c.oid, c.relname, c.relowner, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and c.relname in ('user_profile', 'connected_accounts', 'platform_accounts',
      'platform_account_credentials', 'posts', 'scheduled_posts', 'templates', 'feature_requests')
),
columns as (
  select r.oid as relation_oid, r.relname, a.attnum, a.attname,
    format_type(a.atttypid, a.atttypmod) as data_type, not a.attnotnull as nullable,
    a.attidentity as identity_kind, a.attgenerated as generated_kind,
    d.oid is not null as has_default, pg_get_expr(d.adbin, d.adrelid) as default_expression
  from relations r
  join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
),
admin_column as (
  select data_type, nullable, has_default,
    case when default_expression in ('false', 'true', 'false::boolean', 'true::boolean') then default_expression
         when has_default then '<nonliteral default>' end as column_default
  from columns where relname = 'user_profile' and attname = 'is_admin'
),
table_grants as (
  select t.relname as table_name, r.role_name,
    has_table_privilege(r.role_name, t.oid, 'SELECT') as can_select,
    has_table_privilege(r.role_name, t.oid, 'INSERT') as can_insert,
    has_table_privilege(r.role_name, t.oid, 'UPDATE') as can_update,
    has_table_privilege(r.role_name, t.oid, 'DELETE') as can_delete,
    has_table_privilege(r.role_name, t.oid, 'TRUNCATE') as can_truncate,
    has_table_privilege(r.role_name, t.oid, 'REFERENCES') as can_reference,
    has_table_privilege(r.role_name, t.oid, 'TRIGGER') as can_trigger
  from relations t cross join roles r
),
column_grants as (
  select c.relname as table_name, c.attname as column_name, r.role_name,
    has_column_privilege(r.role_name, c.relation_oid, c.attnum, 'SELECT') as can_select,
    has_column_privilege(r.role_name, c.relation_oid, c.attnum, 'INSERT') as can_insert,
    has_column_privilege(r.role_name, c.relation_oid, c.attnum, 'UPDATE') as can_update,
    has_column_privilege(r.role_name, c.relation_oid, c.attnum, 'REFERENCES') as can_reference
  from columns c cross join roles r
  where (c.relname = 'user_profile' and c.attname = 'is_admin')
    or (c.relname = 'templates' and c.attname = 'is_predefined')
    or c.relname = 'platform_account_credentials'
    or (c.relname in ('connected_accounts', 'platform_accounts')
      and c.attname in ('access_token', 'refresh_token', 'facebook_page_access_token', 'account_access_token'))
),
profile_triggers as (
  select t.tgfoid, t.tgrelid::regclass::text as attached_to, t.tgname, t.tgenabled,
    t.tgfoid::regprocedure::text as trigger_function,
    -- Omit trigger arguments, which may include headers or other secret literals.
    regexp_replace(pg_get_triggerdef(t.oid), '(EXECUTE (FUNCTION|PROCEDURE) [^(]+)[(].*$',
      '\1(<arguments omitted>)', 'i') as definition
  from pg_trigger t
  where t.tgrelid in ('auth.users'::regclass, 'public.user_profile'::regclass)
    and not t.tgisinternal
),
related_views(oid) as (
  select oid from relations
  where relname in ('connected_accounts', 'platform_accounts', 'platform_account_credentials')
  union
  select rw.ev_class
  from related_views v
  join pg_depend dep on dep.refclassid = 'pg_class'::regclass and dep.refobjid = v.oid
    and dep.classid = 'pg_rewrite'::regclass
  join pg_rewrite rw on rw.oid = dep.objid
  join pg_class target on target.oid = rw.ev_class and target.relkind in ('v', 'm')
),
view_metadata as (
  select n.nspname as schema_name, v.relname as view_name, v.relkind, v.relowner::regrole::text as owner,
    coalesce('security_invoker=true' = any(v.reloptions), false) as security_invoker,
    pg_get_viewdef(v.oid) ~* '(access_token|refresh_token|facebook_page_access_token|account_access_token)' as mentions_token_column,
    (select jsonb_object_agg(r.role_name, has_any_column_privilege(r.role_name, v.oid, 'SELECT'))
      from roles r) as effective_select
  from related_views rv join pg_class v on v.oid = rv.oid and v.relkind in ('v', 'm')
  join pg_namespace n on n.oid = v.relnamespace
),
routine_candidates as (
  select p.oid, n.nspname as schema_name, p.proowner::regrole::text as owner,
    p.prosecdef as security_definer, p.prorettype = 'trigger'::regtype as trigger_only,
    exists (select 1 from profile_triggers t where t.tgfoid = p.oid) as profile_trigger,
    p.prosrc ~* '(user_profile|is_admin)' as mentions_profile,
    p.prosrc ~* '(raw_user_meta_data|user_metadata)' as mentions_user_metadata,
    p.prosrc ~* '(access_token|refresh_token|facebook_page_access_token|account_access_token|platform_account_credentials|connected_accounts|platform_accounts)'
      or exists (
        select 1 from pg_depend d join related_views v on v.oid = d.refobjid
        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.refclassid = 'pg_class'::regclass
      ) as references_credentials_or_accounts,
    (select substring(setting from length('search_path=') + 1)
     from unnest(p.proconfig) as settings(setting) where setting like 'search_path=%' limit 1) as search_path
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind in ('f', 'p')
),
routine_metadata as (
  select p.schema_name, p.oid::regprocedure::text as signature, p.owner, p.security_definer, p.search_path,
    p.trigger_only, p.profile_trigger, p.mentions_profile, p.mentions_user_metadata, p.references_credentials_or_accounts,
    (select jsonb_object_agg(r.role_name, has_function_privilege(r.role_name, p.oid, 'EXECUTE'))
      from roles r) as effective_execute,
    (select jsonb_object_agg(r.role_name, has_schema_privilege(r.role_name, p.schema_name::text, 'USAGE'))
      from roles r) as effective_schema_usage
  from routine_candidates p
  where p.profile_trigger or (p.security_definer and p.mentions_profile) or p.references_credentials_or_accounts
),
credential_constraints as (
  select c.conrelid::regclass::text as relation, c.conname, c.contype, c.convalidated,
    pg_get_constraintdef(c.oid) as definition
  from pg_constraint c
  where c.conrelid = 'public.platform_account_credentials'::regclass
),
inbound_foreign_keys as (
  select c.conrelid::regclass::text as referencing_relation, c.conname, c.convalidated,
    pg_get_constraintdef(c.oid) as definition
  from pg_constraint c
  where c.contype = 'f' and c.confrelid = 'public.platform_account_credentials'::regclass
),
relevant_indexes as (
  select r.relname as table_name, c.relname as index_name, i.indisunique, i.indisvalid, i.indisready,
    pg_get_indexdef(i.indexrelid) as definition
  from pg_index i join relations r on r.oid = i.indrelid join pg_class c on c.oid = i.indexrelid
  where r.relname = 'platform_account_credentials'
    or (r.relname in ('connected_accounts', 'platform_accounts') and i.indisunique)
),
baseline as (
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
  (select count(*) from public.scheduled_posts s join public.posts p on p.id=s.post_id where p.user_id is distinct from s.user_id) as scheduled_parent_owner_mismatches
),
extra_counts as (
  select
    (select count(*) from public.connected_accounts where platform = 'facebook' and user_id is null) as facebook_without_owner,
    (select count(*) from public.platform_accounts where platform = 'youtube' and user_id is null) as youtube_without_owner,
    (select count(*) from (
      select 1 from public.connected_accounts
      where platform = 'facebook' and facebook_page_id is not null
      group by user_id, facebook_page_id having count(*) > 1
    ) d) as duplicate_facebook_destinations,
    (select count(*) from public.scheduled_posts where post_id is null) as schedules_without_post,
    (select count(*) from public.scheduled_posts s where s.post_id is not null
      and not exists (select 1 from public.posts p where p.id = s.post_id)) as schedules_missing_parent
)
select jsonb_build_object(
  'database', current_database(), 'checked_at', now(), 'executing_role', current_user,
  'administrator_count', (select count(*) from public.user_profile where is_admin is true),
  'is_admin_column', (select to_jsonb(a) from admin_column a),
  'administrator_flag_privileges', (select coalesce(jsonb_agg(g order by g.role_name), '[]'::jsonb)
    from column_grants g where g.table_name = 'user_profile' and g.column_name = 'is_admin'),
  'effective_table_privileges', (select coalesce(jsonb_agg(g order by g.table_name, g.role_name), '[]'::jsonb) from table_grants g),
  'service_role', (select to_jsonb(s) from (
    select rolbypassrls as bypasses_rls, rolsuper as superuser from pg_roles where rolname = 'service_role'
  ) s),
  'profile_rls', (select jsonb_build_object('enabled', r.relrowsecurity, 'forced', r.relforcerowsecurity)
    from relations r where r.relname = 'user_profile'),
  'profile_policies', (select coalesce(jsonb_agg(p order by p.policyname), '[]'::jsonb)
    from pg_policies p where p.schemaname = 'public' and p.tablename = 'user_profile'),
  'signup_and_profile_triggers', (select coalesce(jsonb_agg(to_jsonb(t) - 'tgfoid' order by t.attached_to, t.tgname), '[]'::jsonb)
    from profile_triggers t),
  'credential_columns', (select coalesce(jsonb_agg(
      jsonb_build_object('name', c.attname, 'type', c.data_type, 'nullable', c.nullable,
        'has_default', c.has_default, 'identity', c.identity_kind, 'generated', c.generated_kind)
      order by c.attnum), '[]'::jsonb)
    from columns c where c.relname = 'platform_account_credentials'),
  'credential_constraints', (select coalesce(jsonb_agg(c order by c.conname), '[]'::jsonb) from credential_constraints c),
  'credential_inbound_foreign_keys', (select coalesce(jsonb_agg(f order by f.referencing_relation, f.conname), '[]'::jsonb) from inbound_foreign_keys f),
  'credential_and_account_indexes', (select coalesce(jsonb_agg(i order by i.table_name, i.index_name), '[]'::jsonb) from relevant_indexes i),
  'sensitive_column_privileges', (select coalesce(jsonb_agg(g order by g.table_name, g.column_name, g.role_name), '[]'::jsonb)
    from column_grants g),
  'account_dependent_views', (select coalesce(jsonb_agg(v order by v.schema_name, v.view_name), '[]'::jsonb) from view_metadata v),
  'relevant_routines', (select coalesce(jsonb_agg(p order by p.schema_name, p.signature), '[]'::jsonb) from routine_metadata p),
  'data_consistency', (select to_jsonb(b) || to_jsonb(e) from baseline b cross join extra_counts e)
) as phase_6a_preflight;
