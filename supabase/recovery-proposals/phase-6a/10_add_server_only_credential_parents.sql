-- Phase 6A Stage A: compatible server-only storage.
-- Target: Supabase project ewzslshgbjhecfruvsna.
-- REVIEW ONLY. Do not execute without a verified target, backup and approval.
begin;

lock table public.platform_account_credentials in access exclusive mode;

alter table public.platform_account_credentials
  add column if not exists credential_id uuid default gen_random_uuid(),
  add column if not exists connected_account_id uuid,
  add column if not exists account_access_token text,
  add column if not exists refresh_expires_at timestamptz,
  add column if not exists provider_metadata jsonb not null default '{}'::jsonb,
  add column if not exists credential_version bigint not null default 1;

update public.platform_account_credentials
set credential_id = gen_random_uuid()
where credential_id is null;

alter table public.platform_account_credentials
  alter column credential_id set not null;

do $$
declare primary_key_name name;
begin
  select c.conname into primary_key_name
  from pg_constraint c
  where c.conrelid = 'public.platform_account_credentials'::regclass
    and c.contype = 'p';
  if primary_key_name is not null and primary_key_name <> 'platform_account_credentials_pkey_v2' then
    execute format('alter table public.platform_account_credentials drop constraint %I', primary_key_name);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'platform_account_credentials_pkey_v2') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_pkey_v2 primary key (credential_id);
  end if;
end
$$;

alter table public.platform_account_credentials
  alter column platform_account_id drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'platform_account_credentials_platform_account_key') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_platform_account_key unique (platform_account_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'platform_account_credentials_connected_account_key') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_connected_account_key unique (connected_account_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'platform_account_credentials_connected_account_fkey') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_connected_account_fkey
      foreign key (connected_account_id) references public.connected_accounts(id) on delete cascade not valid;
  end if;
end
$$;

alter table public.platform_account_credentials
  drop constraint if exists platform_account_credentials_platform_check,
  drop constraint if exists platform_account_credentials_one_parent_check;
alter table public.platform_account_credentials
  add constraint platform_account_credentials_platform_check
    check (platform in ('facebook', 'instagram', 'youtube', 'tiktok')) not valid,
  add constraint platform_account_credentials_one_parent_check
    check ((platform_account_id is not null)::integer + (connected_account_id is not null)::integer = 1) not valid;

create or replace function public.enforce_provider_credential_parent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.platform = 'facebook' then
    if new.connected_account_id is null or new.platform_account_id is not null or not exists (
      select 1 from public.connected_accounts a
      where a.id = new.connected_account_id and a.user_id = new.user_id and a.platform = 'facebook'
    ) then
      raise exception 'invalid Facebook credential parent';
    end if;
  elsif new.platform_account_id is null or new.connected_account_id is not null or not exists (
    select 1 from public.platform_accounts a
    where a.id = new.platform_account_id and a.user_id = new.user_id and a.platform = new.platform
  ) then
    raise exception 'invalid provider credential parent';
  end if;
  new.credential_version := case when tg_op = 'UPDATE' then old.credential_version + 1 else coalesce(new.credential_version, 1) end;
  new.updated_at := now();
  return new;
end
$$;

revoke all on function public.enforce_provider_credential_parent() from public, anon, authenticated;
drop trigger if exists enforce_provider_credential_parent on public.platform_account_credentials;
create trigger enforce_provider_credential_parent
before insert or update on public.platform_account_credentials
for each row execute function public.enforce_provider_credential_parent();

alter table public.platform_account_credentials
  validate constraint platform_account_credentials_connected_account_fkey;
alter table public.platform_account_credentials
  validate constraint platform_account_credentials_platform_check;
alter table public.platform_account_credentials
  validate constraint platform_account_credentials_one_parent_check;

alter table public.platform_account_credentials enable row level security;
revoke all on public.platform_account_credentials from public, anon, authenticated;

commit;
