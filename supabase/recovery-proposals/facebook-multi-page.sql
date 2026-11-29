-- APPROVAL REQUIRED. Do not execute as part of the application deployment.
-- Impact: permits one connected_accounts row per Facebook Page while preserving
-- the existing one-row-per-platform rule for all non-Facebook platforms.
-- Preconditions: verify there are no duplicate non-Facebook (user_id, platform)
-- rows and no duplicate Facebook (user_id, platform, facebook_page_id) rows.

begin;

drop index if exists public.connected_accounts_user_platform_idx;

create unique index connected_accounts_user_facebook_page_idx
  on public.connected_accounts (user_id, platform, facebook_page_id)
  where platform = 'facebook' and facebook_page_id is not null;

create unique index connected_accounts_user_nonfacebook_platform_idx
  on public.connected_accounts (user_id, platform)
  where platform <> 'facebook';

commit;

-- Rollback (only safe after reducing every user to at most one Facebook row):
-- begin;
-- drop index if exists public.connected_accounts_user_facebook_page_idx;
-- drop index if exists public.connected_accounts_user_nonfacebook_platform_idx;
-- create unique index connected_accounts_user_platform_idx
--   on public.connected_accounts (user_id, platform);
-- commit;
