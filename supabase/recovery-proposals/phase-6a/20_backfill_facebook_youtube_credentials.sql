-- Phase 6A Stages B-C: in-database, idempotent backfill and completeness checks.
-- Target: Supabase project ewzslshgbjhecfruvsna. REVIEW ONLY.
begin;

-- Existing rows win. A concurrent OAuth callback using the new application code
-- cannot be overwritten by an older legacy value from this backfill.
insert into public.platform_account_credentials (
  connected_account_id, user_id, platform, access_token, account_access_token,
  refresh_token, token_type, expires_at, provider_metadata
)
select a.id, a.user_id, 'facebook', coalesce(a.facebook_page_access_token, a.access_token),
  a.access_token, a.refresh_token, 'PAGE',
  case when a.expires_at is null then null
       when a.expires_at > 100000000000 then to_timestamp(a.expires_at / 1000.0)
       else to_timestamp(a.expires_at) end,
  jsonb_build_object('facebook_page_id', a.facebook_page_id)
from public.connected_accounts a
where a.platform = 'facebook'
  and a.facebook_page_id is not null
  and coalesce(a.facebook_page_access_token, a.access_token) is not null
on conflict (connected_account_id) do nothing;

insert into public.platform_account_credentials (
  platform_account_id, user_id, platform, access_token, refresh_token,
  token_type, expires_at, provider_metadata
)
select a.id, a.user_id, 'youtube', coalesce(a.access_token, ''), a.refresh_token,
  'Bearer', a.token_expires_at,
  jsonb_build_object('youtube_channel_id', a.platform_account_id)
from public.platform_accounts a
where a.platform = 'youtube'
  and (a.access_token is not null or a.refresh_token is not null)
on conflict (platform_account_id) do nothing;

do $$
declare missing_facebook bigint;
declare missing_youtube bigint;
begin
  select count(*) into missing_facebook
  from public.connected_accounts a
  where a.platform = 'facebook' and a.facebook_page_id is not null
    and coalesce(a.facebook_page_access_token, a.access_token) is not null
    and not exists (
      select 1 from public.platform_account_credentials c
      where c.connected_account_id = a.id and c.user_id = a.user_id and c.platform = 'facebook'
        and c.access_token is not null
    );
  select count(*) into missing_youtube
  from public.platform_accounts a
  where a.platform = 'youtube' and (a.access_token is not null or a.refresh_token is not null)
    and not exists (
      select 1 from public.platform_account_credentials c
      where c.platform_account_id = a.id and c.user_id = a.user_id and c.platform = 'youtube'
        and c.refresh_token is not null
    );
  if missing_facebook <> 0 or missing_youtube <> 0 then
    raise exception 'credential backfill incomplete: facebook %, youtube %', missing_facebook, missing_youtube;
  end if;
end
$$;

commit;
