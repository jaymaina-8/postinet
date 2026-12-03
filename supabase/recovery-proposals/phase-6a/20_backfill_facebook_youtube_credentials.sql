-- Phase 6A.1 Stages B-C: atomic legacy-to-isolated synchronization.
-- Target: Supabase project ewzslshgbjhecfruvsna. REVIEW ONLY.
-- Apply after Stage A. Legacy parent rows remain authoritative during rollout.
begin;
set local lock_timeout = '5s';

-- Block concurrent parent writes through trigger installation and the initial copy.
lock table public.connected_accounts, public.platform_accounts in share row exclusive mode;

create or replace function public.phase6a_mirror_legacy_credentials()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.user_id is null then
    return new;
  end if;
  if tg_relid = 'public.connected_accounts'::regclass and new.platform = 'facebook' then
    insert into public.platform_account_credentials (connected_account_id, user_id, platform, access_token, account_access_token, refresh_token, token_type, expires_at)
    values ( new.id, new.user_id, 'facebook', coalesce(new.facebook_page_access_token, ''), new.access_token, new.refresh_token, 'PAGE',
        case when new.expires_at is null then null
             when new.expires_at > 100000000000 then to_timestamp(new.expires_at / 1000.0)
             else to_timestamp(new.expires_at) end)
    on conflict (connected_account_id) do update set
      access_token = excluded.access_token,
      account_access_token = excluded.account_access_token,
      refresh_token = excluded.refresh_token,
      token_type = excluded.token_type,
      expires_at = excluded.expires_at
    where (platform_account_credentials.access_token, platform_account_credentials.account_access_token, platform_account_credentials.refresh_token, platform_account_credentials.token_type, platform_account_credentials.expires_at)
      is distinct from (excluded.access_token, excluded.account_access_token, excluded.refresh_token, excluded.token_type, excluded.expires_at);
  elsif tg_relid = 'public.platform_accounts'::regclass and new.platform = 'youtube' then
    insert into public.platform_account_credentials (platform_account_id, user_id, platform, access_token, refresh_token, token_type, expires_at)
    values ( new.id, new.user_id, 'youtube', case when new.connection_status = 'disconnected' then '' else coalesce(new.access_token, '') end,
        case when new.connection_status = 'disconnected' then null else new.refresh_token end,
        coalesce(new.token_type, 'Bearer'), new.token_expires_at)
    on conflict (platform_account_id) do update set
      access_token = excluded.access_token,
      refresh_token = excluded.refresh_token,
      token_type = excluded.token_type,
      expires_at = excluded.expires_at
    where (platform_account_credentials.access_token, platform_account_credentials.refresh_token, platform_account_credentials.token_type, platform_account_credentials.expires_at)
      is distinct from (excluded.access_token, excluded.refresh_token, excluded.token_type, excluded.expires_at);
  end if;
  return new;
end;
$$;
alter function public.phase6a_mirror_legacy_credentials() owner to postgres;
revoke all on function public.phase6a_mirror_legacy_credentials() from public, anon, authenticated, service_role;

drop trigger if exists phase6a_mirror_legacy_credentials on public.connected_accounts;
create trigger phase6a_mirror_legacy_credentials
after insert or update of facebook_page_access_token, access_token, refresh_token, expires_at on public.connected_accounts
for each row execute function public.phase6a_mirror_legacy_credentials();

drop trigger if exists phase6a_mirror_legacy_credentials on public.platform_accounts;
create trigger phase6a_mirror_legacy_credentials
after insert or update of access_token, refresh_token, token_type, token_expires_at, connection_status on public.platform_accounts
for each row execute function public.phase6a_mirror_legacy_credentials();

-- No writes to the parent rows. Repeat execution repairs drift from legacy truth.
insert into public.platform_account_credentials (connected_account_id, user_id, platform, access_token, account_access_token, refresh_token, token_type, expires_at)
select a.id, a.user_id, 'facebook', coalesce(a.facebook_page_access_token, ''), a.access_token, a.refresh_token, 'PAGE',
    case when a.expires_at is null then null
         when a.expires_at > 100000000000 then to_timestamp(a.expires_at / 1000.0)
         else to_timestamp(a.expires_at) end
from public.connected_accounts a
where a.platform = 'facebook' and a.user_id is not null
on conflict (connected_account_id) do update set
  access_token = excluded.access_token,
  account_access_token = excluded.account_access_token,
  refresh_token = excluded.refresh_token,
  token_type = excluded.token_type,
  expires_at = excluded.expires_at
where (platform_account_credentials.access_token, platform_account_credentials.account_access_token, platform_account_credentials.refresh_token, platform_account_credentials.token_type, platform_account_credentials.expires_at)
  is distinct from (excluded.access_token, excluded.account_access_token, excluded.refresh_token, excluded.token_type, excluded.expires_at);

insert into public.platform_account_credentials (platform_account_id, user_id, platform, access_token, refresh_token, token_type, expires_at)
select a.id, a.user_id, 'youtube', case when a.connection_status = 'disconnected' then '' else coalesce(a.access_token, '') end,
    case when a.connection_status = 'disconnected' then null else a.refresh_token end,
    coalesce(a.token_type, 'Bearer'), a.token_expires_at
from public.platform_accounts a
where a.platform = 'youtube' and a.user_id is not null
on conflict (platform_account_id) do update set
  access_token = excluded.access_token,
  refresh_token = excluded.refresh_token,
  token_type = excluded.token_type,
  expires_at = excluded.expires_at
where (platform_account_credentials.access_token, platform_account_credentials.refresh_token, platform_account_credentials.token_type, platform_account_credentials.expires_at)
  is distinct from (excluded.access_token, excluded.refresh_token, excluded.token_type, excluded.expires_at);

do $$
begin
  if exists (
    select 1 from (values ('public.phase6a_mirror_legacy_credentials()'::regprocedure)) as f(function_oid)
    cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) as r(role_name)
    where has_function_privilege(r.role_name::name, f.function_oid::oid, 'EXECUTE')
  ) then
    raise exception 'Unexpected effective EXECUTE grant on migration trigger function';
  end if;
end;
$$;

commit;
