-- REVIEW REQUIRED: Postinet Instagram Unified Login MVP
-- This migration is additive and idempotent. Do not run without approval.
begin;

alter table if exists public.platform_accounts
  add column if not exists username text,
  add column if not exists profile_picture_url text,
  add column if not exists connection_status text not null default 'connected',
  add column if not exists token_type text,
  add column if not exists connected_at timestamptz,
  add column if not exists disconnected_at timestamptz,
  add column if not exists last_validated_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'platform_accounts_connection_status_check'
  ) then
    alter table public.platform_accounts
      add constraint platform_accounts_connection_status_check
      check (connection_status in ('connected', 'reconnect_required', 'disconnected'));
  end if;
end
$$;

-- Tokens for new Instagram connections live only here. No anon/authenticated policy exists.
create table if not exists public.platform_account_credentials (
  platform_account_id uuid primary key references public.platform_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null,
  access_token text not null,
  refresh_token text,
  token_type text,
  scopes text[],
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint platform_account_credentials_platform_check check (platform in ('instagram'))
);

alter table public.platform_account_credentials enable row level security;
revoke all on public.platform_account_credentials from public, anon, authenticated;

create index if not exists platform_account_credentials_user_platform_idx
  on public.platform_account_credentials(user_id, platform);

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'set_updated_at_platform_account_credentials') then
    create trigger set_updated_at_platform_account_credentials
      before update on public.platform_account_credentials
      for each row execute function public.set_updated_at();
  end if;
end
$$;

alter table if exists public.posts
  add column if not exists media_items jsonb,
  add column if not exists provider_container_id text,
  add column if not exists provider_status text,
  add column if not exists provider_receipt jsonb;

-- Authenticated clients may read only non-secret Instagram account metadata.
-- Existing RLS still limits rows to their owner.
grant select (id, user_id, platform, platform_account_id, display_name, username,
  profile_picture_url, connection_status, token_type, token_expires_at,
  connected_at, disconnected_at, last_validated_at, created_at, updated_at)
on public.platform_accounts to authenticated;

-- Verification: fail the transaction if browser roles can touch Instagram credentials.
do $$
begin
  if has_table_privilege('anon', 'public.platform_account_credentials', 'SELECT')
     or has_table_privilege('authenticated', 'public.platform_account_credentials', 'SELECT')
     or has_table_privilege('anon', 'public.platform_account_credentials', 'INSERT')
     or has_table_privilege('authenticated', 'public.platform_account_credentials', 'INSERT')
     or has_table_privilege('anon', 'public.platform_account_credentials', 'UPDATE')
     or has_table_privilege('authenticated', 'public.platform_account_credentials', 'UPDATE') then
    raise exception 'Browser roles still have access to platform_account_credentials';
  end if;
end
$$;

commit;
