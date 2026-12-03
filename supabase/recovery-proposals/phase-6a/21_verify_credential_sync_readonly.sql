-- Run after Stage B on the verified project. One JSON result with aggregate counts only.
with mismatch_counts as (
  select
    (select count(*) from public.connected_accounts a
     left join public.platform_account_credentials c on c.connected_account_id = a.id
     where a.platform = 'facebook' and a.user_id is not null
       and (c.credential_id is null or
         (c.user_id, c.platform, c.access_token, c.account_access_token, c.refresh_token, c.token_type, c.expires_at)
         is distinct from
         (a.user_id, a.platform, coalesce(a.facebook_page_access_token, ''), a.access_token, a.refresh_token, 'PAGE',
          case when a.expires_at > 100000000000 then to_timestamp(a.expires_at / 1000.0)
               else to_timestamp(a.expires_at) end))) as facebook_mirror_mismatches,
    (select count(*) from public.platform_accounts a
     left join public.platform_account_credentials c on c.platform_account_id = a.id
     where a.platform = 'youtube' and a.user_id is not null
       and (c.credential_id is null or
         (c.user_id, c.platform, c.access_token, c.refresh_token, c.token_type, c.expires_at)
         is distinct from
         (a.user_id, a.platform,
          case when a.connection_status = 'disconnected' then '' else coalesce(a.access_token, '') end,
          case when a.connection_status = 'disconnected' then null else a.refresh_token end,
          coalesce(a.token_type, 'Bearer'), a.token_expires_at))) as youtube_mirror_mismatches
),
expected(parent_oid, event_columns) as (values
  ('public.connected_accounts'::regclass,
    array['access_token', 'expires_at', 'facebook_page_access_token', 'refresh_token']),
  ('public.platform_accounts'::regclass,
    array['access_token', 'connection_status', 'refresh_token', 'token_expires_at', 'token_type'])
),
trigger_checks as (
  select e.parent_oid::text as parent_table, t.tgname, t.tgenabled,
    p.oid::regprocedure::text as function_name,
    p.proowner::regrole::text as function_owner,
    p.prosecdef as security_definer,
    (select substring(setting from length('search_path=') + 1)
     from unnest(p.proconfig) as settings(setting)
     where setting like 'search_path=%' limit 1) as function_search_path,
    coalesce(t.tgenabled in ('O', 'A'), false) as enabled,
    -- pg_trigger bits: ROW (1) + INSERT (4) + UPDATE (16). AFTER has no separate bit.
    coalesce(t.tgtype = 21 and t.tgnargs = 0 and t.tgqual is null, false) as after_row_insert_and_update,
    coalesce(event_columns.names = e.event_columns, false) as update_columns_match,
    coalesce(p.oid = to_regprocedure('public.phase6a_mirror_legacy_credentials()'), false) as function_matches,
    coalesce(p.proowner = 'postgres'::regrole and p.prosecdef
      and 'search_path=pg_catalog, pg_temp' = any(p.proconfig), false) as definer_settings_match,
    coalesce(not exists (
      select 1 from (values ('public'), ('anon'), ('authenticated'), ('service_role')) r(role_name)
      where has_function_privilege(r.role_name::name, p.oid, 'EXECUTE')
    ) and p.oid is not null, false) as execute_restricted
  from expected e
  left join pg_trigger t on t.tgrelid = e.parent_oid and not t.tgisinternal
    and t.tgname = 'phase6a_mirror_legacy_credentials'
  left join pg_proc p on p.oid = t.tgfoid
  left join lateral (
    select array_agg(a.attname::text order by a.attname::text) as names
    from pg_attribute a
    where a.attrelid = e.parent_oid and a.attnum = any(t.tgattr::smallint[])
  ) event_columns on true
)
select to_jsonb(m) || jsonb_build_object(
  'triggers', (select jsonb_agg(t order by t.parent_table) from trigger_checks t),
  'triggers_ok', (select bool_and(t.enabled and t.after_row_insert_and_update and t.update_columns_match
    and t.function_matches and t.definer_settings_match and t.execute_restricted) from trigger_checks t)
) as phase_6a_credential_sync
from mismatch_counts m;
