-- Phase 6A Stage A: compatible server-only storage.
-- Target: Supabase project ewzslshgbjhecfruvsna.
-- REVIEW ONLY. Do not execute without a verified target, backup and approval.
begin;
set local lock_timeout = '5s';

lock table public.connected_accounts, public.platform_accounts in share row exclusive mode;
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
    if not exists (
      select 1
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid
      where c.conrelid = 'public.platform_account_credentials'::regclass
        and c.contype = 'p' and a.attname = 'platform_account_id'
        and c.conkey = array[a.attnum]
    ) then
      raise exception 'Unexpected credential primary key requires review';
    end if;
    if exists (select 1 from pg_constraint
      where contype = 'f' and confrelid = 'public.platform_account_credentials'::regclass) then
      raise exception 'Inbound credential foreign keys require explicit migration review';
    end if;
    execute format('alter table public.platform_account_credentials drop constraint %I', primary_key_name);
  end if;
  if not exists (select 1 from pg_constraint
    where conrelid = 'public.platform_account_credentials'::regclass
      and conname = 'platform_account_credentials_pkey_v2') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_pkey_v2 primary key (credential_id);
  end if;
end
$$;

alter table public.platform_account_credentials
  alter column platform_account_id drop not null;

create unique index if not exists phase6a_connected_owner_key
  on public.connected_accounts (id, user_id, platform);
create unique index if not exists phase6a_platform_owner_key
  on public.platform_accounts (id, user_id, platform);

do $$
begin
  if not exists (select 1 from pg_constraint
    where conrelid = 'public.platform_account_credentials'::regclass
      and conname = 'platform_account_credentials_platform_account_key') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_platform_account_key unique (platform_account_id);
  end if;
  if not exists (select 1 from pg_constraint
    where conrelid = 'public.platform_account_credentials'::regclass
      and conname = 'platform_account_credentials_connected_account_key') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_connected_account_key unique (connected_account_id);
  end if;
  if not exists (select 1 from pg_constraint
    where conrelid = 'public.platform_account_credentials'::regclass
      and conname = 'platform_account_credentials_connected_account_fkey') then
    alter table public.platform_account_credentials
      add constraint platform_account_credentials_connected_account_fkey
      foreign key (connected_account_id) references public.connected_accounts(id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.platform_account_credentials'::regclass and conname = 'phase6a_connected_owner_fk') then
    alter table public.platform_account_credentials add constraint phase6a_connected_owner_fk
      foreign key (connected_account_id, user_id, platform)
      references public.connected_accounts (id, user_id, platform) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.platform_account_credentials'::regclass and conname = 'phase6a_platform_owner_fk') then
    alter table public.platform_account_credentials add constraint phase6a_platform_owner_fk
      foreign key (platform_account_id, user_id, platform)
      references public.platform_accounts (id, user_id, platform) on delete cascade;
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
    check (
      (platform = 'facebook' and connected_account_id is not null and platform_account_id is null)
      or (platform <> 'facebook' and platform_account_id is not null and connected_account_id is null)
    ) not valid;

create or replace function public.enforce_provider_credential_parent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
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

alter function public.enforce_provider_credential_parent() owner to postgres;
revoke all on function public.enforce_provider_credential_parent() from public, anon, authenticated, service_role;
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

do $$
declare columns text;
begin
  select string_agg(format('%I', column_name), ', ' order by ordinal_position)
  into columns from information_schema.columns
  where table_schema = 'public' and table_name = 'platform_account_credentials';
  execute format(
    'revoke select (%s), insert (%s), update (%s), references (%s) on public.platform_account_credentials from public, anon, authenticated',
    columns, columns, columns, columns);
  if exists (
    select 1 from (values ('public'), ('anon'), ('authenticated')) r(role_name)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
    where has_any_column_privilege(r.role_name, 'public.platform_account_credentials', p.privilege)
  ) or exists (
    select 1 from (values ('public'), ('anon'), ('authenticated')) r(role_name)
    cross join (values ('DELETE'), ('TRUNCATE'), ('TRIGGER')) p(privilege)
    where has_table_privilege(r.role_name, 'public.platform_account_credentials', p.privilege)
  ) then
    raise exception 'Inherited browser privileges still expose the credential table';
  end if;
end;
$$;

do $$
begin
  if exists (
    select 1 from (values ('public.enforce_provider_credential_parent()'::regprocedure)) as f(function_oid)
    cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) as r(role_name)
    where has_function_privilege(r.role_name::name, f.function_oid::oid, 'EXECUTE')
  ) then
    raise exception 'Unexpected effective EXECUTE grant on migration trigger function';
  end if;
end;
$$;

commit;
