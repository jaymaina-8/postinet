-- HISTORICAL WRONG-PROJECT EVIDENCE. INVALID FOR POSTINET. DO NOT RUN.
-- Pending: verify direct/inherited ACLs and switch browser account reads to safe columns.
-- Keep existing credentials in place for migration; no plaintext copy is created.
begin;
revoke all privileges on public.social_accounts from public, anon, authenticated;
revoke select (access_token, refresh_token), insert (access_token, refresh_token),
  update (access_token, refresh_token)
  on public.social_accounts from public, anon, authenticated;
grant select (id, user_id, provider, expires_at, scope, account_handle, created_at)
  on public.social_accounts to authenticated;

create schema postinet_private;
revoke all on schema postinet_private from public, anon, authenticated;
grant usage on schema postinet_private to service_role;
create table postinet_private.provider_credentials (
  social_account_id uuid primary key references public.social_accounts(id) on delete cascade,
  encrypted_payload bytea not null,
  key_version text not null,
  updated_at timestamptz not null default now()
);
create table postinet_private.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table postinet_private.provider_credentials enable row level security;
alter table postinet_private.platform_admins enable row level security;
revoke all on all tables in schema postinet_private from public, anon, authenticated;
revoke all on postinet_private.platform_admins from service_role;
grant select, insert, update, delete on postinet_private.provider_credentials to service_role;
grant select on postinet_private.platform_admins to service_role;
commit;
