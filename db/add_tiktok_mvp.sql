-- REVIEW REQUIRED: Postinet TikTok integration. Additive and idempotent.
-- Do not execute without explicit approval and a verified backup/target.
begin;

alter table if exists public.platform_accounts
  add column if not exists granted_scopes text[] not null default '{}',
  add column if not exists publishing_capabilities jsonb not null default '{}'::jsonb,
  add column if not exists provider_metadata jsonb not null default '{}'::jsonb;

alter table if exists public.posts
  add column if not exists publishing_mode text,
  add column if not exists publishing_consent_at timestamptz,
  add column if not exists tiktok_settings jsonb,
  add column if not exists provider_last_checked_at timestamptz,
  add column if not exists provider_retry_count integer not null default 0;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'posts_publishing_mode_check') then
    alter table public.posts add constraint posts_publishing_mode_check
      check (publishing_mode is null or publishing_mode in ('direct', 'inbox'));
  end if;
end $$;

-- Extend the existing server-only credential table to TikTok.
alter table public.platform_account_credentials
  drop constraint if exists platform_account_credentials_platform_check;
alter table public.platform_account_credentials
  add constraint platform_account_credentials_platform_check check (platform in ('instagram', 'tiktok'));

create index if not exists posts_tiktok_reconciliation_idx
  on public.posts(platform, provider_status, provider_last_checked_at)
  where platform = 'tiktok' and provider_post_id is not null;

-- Browser roles must never read provider credentials.
revoke all on public.platform_account_credentials from public, anon, authenticated;
grant select (id, user_id, platform, platform_account_id, display_name, username,
  profile_picture_url, connection_status, token_type, token_expires_at, connected_at,
  disconnected_at, last_validated_at, granted_scopes, publishing_capabilities,
  provider_metadata, created_at, updated_at)
on public.platform_accounts to authenticated;

commit;

-- ROLLBACK (review data loss before use):
-- begin;
-- drop index if exists public.posts_tiktok_reconciliation_idx;
-- delete from public.platform_account_credentials where platform = 'tiktok';
-- delete from public.platform_accounts where platform = 'tiktok';
-- alter table public.platform_account_credentials drop constraint if exists platform_account_credentials_platform_check;
-- alter table public.platform_account_credentials add constraint platform_account_credentials_platform_check check (platform in ('instagram'));
-- alter table public.posts drop constraint if exists posts_publishing_mode_check;
-- alter table public.posts drop column if exists provider_retry_count, drop column if exists provider_last_checked_at,
--   drop column if exists tiktok_settings, drop column if exists publishing_consent_at, drop column if exists publishing_mode;
-- alter table public.platform_accounts drop column if exists provider_metadata, drop column if exists publishing_capabilities,
--   drop column if exists granted_scopes;
-- commit;
