-- Run the entire script in the verified Postinet project's SQL Editor.
-- The single SELECT returns one JSON report. It reads catalogs only and
-- never selects a credential row.

with expected(table_name, columns) as (
  values
    ('platform_accounts', 'id,user_id,platform,platform_account_id,display_name,username,profile_picture_url,connection_status,token_type,token_expires_at,connected_at,disconnected_at,last_validated_at,created_at,updated_at,access_token,refresh_token'),
    ('platform_account_credentials', 'platform_account_id,user_id,platform,access_token,refresh_token,token_type,scopes,expires_at,created_at,updated_at'),
    ('posts', 'id,user_id,platform,platform_account_id,status,scheduled_at,published_once,published_at,posted_at,media_url,media_type,content,title,description,visibility,updated_at,provider_post_id,platform_post_id,error_message,media_items,provider_container_id,provider_status,provider_receipt,yt_upload_type,youtube_video_id,yt_upload_status,yt_processing_status,yt_failure_reason,yt_last_checked_at'),
    ('connected_accounts', 'id,user_id,platform,facebook_page_id,facebook_page_name,platform_username,created_at,facebook_page_access_token,expires_at')
), relations as (
  select e.*, c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relowner
  from expected e
  left join pg_namespace n on n.nspname = 'public'
  left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
    and c.relkind in ('r', 'p')
), missing as (
  select r.table_name, wanted.column_name
  from relations r
  cross join lateral unnest(string_to_array(r.columns, ',')) wanted(column_name)
  left join pg_attribute a on a.attrelid = r.oid and a.attname = wanted.column_name
    and a.attnum > 0 and not a.attisdropped
  where a.attname is null
), effective as (
  select r.table_name, roles.rolname as role_name, roles.rolbypassrls,
    pg_has_role(roles.oid, r.relowner, 'USAGE') as has_owner_role,
    has_schema_privilege(roles.oid, 'public', 'USAGE') as schema_usage,
    has_table_privilege(roles.oid, r.oid, 'SELECT') as table_select,
    has_any_column_privilege(roles.oid, r.oid, 'SELECT') as any_select,
    has_any_column_privilege(roles.oid, r.oid, 'INSERT') as any_insert,
    has_any_column_privilege(roles.oid, r.oid, 'UPDATE') as any_update,
    has_table_privilege(roles.oid, r.oid, 'DELETE') as can_delete,
    has_table_privilege(roles.oid, r.oid, 'TRUNCATE') as can_truncate,
    has_table_privilege(roles.oid, r.oid, 'TRIGGER') as can_trigger,
    has_any_column_privilege(roles.oid, r.oid, 'REFERENCES') as any_references
  from relations r
  cross join pg_roles roles
  where roles.rolname in ('anon', 'authenticated', 'service_role')
)
select jsonb_build_object(
  'missing_columns', coalesce((select jsonb_agg(to_jsonb(m)) from missing m), '[]'::jsonb),
  'tables', (select jsonb_agg(jsonb_build_object(
    'name', table_name, 'exists', oid is not null, 'rls', relrowsecurity,
    'force_rls', relforcerowsecurity
  ) order by table_name) from relations),
  'effective_grants', (select jsonb_agg(to_jsonb(e) order by table_name, role_name) from effective e),
  'targeted_column_grants', (select jsonb_agg(jsonb_build_object(
    'table', r.table_name, 'column', a.attname, 'role', roles.rolname,
    'select', has_column_privilege(roles.oid, r.oid, a.attnum, 'SELECT'),
    'insert', has_column_privilege(roles.oid, r.oid, a.attnum, 'INSERT'),
    'update', has_column_privilege(roles.oid, r.oid, a.attnum, 'UPDATE')
  ) order by r.table_name, a.attname, roles.rolname)
    from relations r join pg_attribute a on a.attrelid = r.oid
    cross join pg_roles roles
    where a.attnum > 0 and not a.attisdropped
      and roles.rolname in ('anon', 'authenticated', 'service_role')
      and (r.table_name = 'platform_account_credentials'
        or (r.table_name = 'platform_accounts' and a.attname in ('id', 'display_name', 'token_expires_at', 'connection_status'))
        or (r.table_name = 'posts' and a.attname in ('media_items', 'status', 'published_once', 'provider_receipt')))),
  'policies', coalesce((select jsonb_agg(to_jsonb(p) order by tablename, policyname)
    from pg_policies p where p.schemaname = 'public'
      and p.tablename in (select table_name from relations)), '[]'::jsonb),
  'instagram_upsert_keys_and_checks', (select jsonb_agg(jsonb_build_object(
    'table', r.table_name, 'definition', pg_get_indexdef(i.indexrelid)
  )) from relations r join pg_index i on i.indrelid = r.oid
    where r.table_name in ('platform_accounts', 'platform_account_credentials')
      and i.indisunique and i.indisvalid and i.indisready and i.indpred is null),
  'instagram_relevant_constraints', (select jsonb_agg(jsonb_build_object(
    'table', r.table_name, 'name', c.conname, 'definition', pg_get_constraintdef(c.oid)
  )) from relations r join pg_constraint c on c.conrelid = r.oid
    where (r.table_name = 'platform_account_credentials')
       or (r.table_name in ('platform_accounts', 'posts') and c.contype = 'c')),
  'instagram_credential_triggers', (select jsonb_agg(pg_get_triggerdef(t.oid))
    from relations r join pg_trigger t on t.tgrelid = r.oid
    where r.table_name = 'platform_account_credentials' and not t.tgisinternal),
  'potential_credential_wrappers', coalesce((select jsonb_agg(jsonb_build_object(
    'name', n.nspname || '.' || p.proname, 'security_definer', p.prosecdef,
    'anon_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
    'authenticated_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE')
  )) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f', 'p')
      and p.prosrc ilike '%platform_account_credentials%'), '[]'::jsonb),
  'dependent_views', coalesce((select jsonb_agg(distinct jsonb_build_object(
    'name', n.nspname || '.' || v.relname,
    'anon_select', has_any_column_privilege('anon', v.oid, 'SELECT'),
    'authenticated_select', has_any_column_privilege('authenticated', v.oid, 'SELECT')
  )) from relations r join pg_depend d on d.refobjid = r.oid
    join pg_rewrite w on w.oid = d.objid and d.classid = 'pg_rewrite'::regclass
    join pg_class v on v.oid = w.ev_class and v.relkind in ('v', 'm')
    join pg_namespace n on n.oid = v.relnamespace
    where r.table_name = 'platform_account_credentials'
      and d.refclassid = 'pg_class'::regclass), '[]'::jsonb)
) as instagram_verification;
