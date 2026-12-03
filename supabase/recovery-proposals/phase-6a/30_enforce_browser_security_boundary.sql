-- Phase 6A Stage F: browser permission boundary and database authorization.
-- Run only after Stage A-D deployment and Stage E functional verification.
-- Target: Supabase project ewzslshgbjhecfruvsna. REVIEW ONLY.
begin;
set local lock_timeout = '5s';

-- Table-level grants override column revokes, so remove table DML first.
revoke select, insert, update, delete on public.connected_accounts, public.platform_accounts
from public, anon, authenticated;
revoke select (access_token, refresh_token, facebook_page_access_token),
       insert (access_token, refresh_token, facebook_page_access_token),
       update (access_token, refresh_token, facebook_page_access_token)
on public.connected_accounts from public, anon, authenticated;
revoke select (access_token, refresh_token), insert (access_token, refresh_token),
       update (access_token, refresh_token)
on public.platform_accounts from public, anon, authenticated;

grant select (id, user_id, platform, platform_username, expires_at,
  facebook_page_id, facebook_page_name, created_at, updated_at)
on public.connected_accounts to authenticated;
grant select (id, user_id, platform, platform_account_id, display_name, username,
  profile_picture_url, connection_status, token_type, token_expires_at, connected_at,
  disconnected_at, last_validated_at, granted_scopes, publishing_capabilities,
  provider_metadata, created_at, updated_at)
on public.platform_accounts to authenticated;
revoke all on public.platform_account_credentials from public, anon, authenticated;

-- The independently reviewed 05_protect_admin_flag.sql must already be in effect.

-- Templates retain public/shared predefined reads and owner-only custom writes.
revoke insert, update, delete on public.templates from public, anon, authenticated;
revoke insert (is_predefined), update (id, user_id, is_custom, is_predefined)
on public.templates from public, anon, authenticated;
grant select on public.templates to authenticated;
grant insert (title, prompt, user_id, is_custom), update (title, prompt), delete
on public.templates to authenticated;
grant usage on sequence public.templates_id_seq to authenticated;

-- Feature requests are submitted and administered only through server routes.
revoke all on public.feature_requests from public, anon, authenticated;

-- Composer, Generate, scheduling and publication now write through authenticated routes.
revoke insert, update, delete on public.posts, public.scheduled_posts
from public, anon, authenticated;

-- Table-level revocation does not clear historical column ACLs.
do $$
declare target record;
begin
  for target in
    select table_name, string_agg(format('%I', column_name), ', ' order by ordinal_position) as columns
    from information_schema.columns
    where table_schema = 'public' and table_name in (
      'user_profile', 'connected_accounts', 'platform_accounts', 'platform_account_credentials',
      'posts', 'scheduled_posts', 'templates', 'feature_requests'
    )
    group by table_name
  loop
    execute format('revoke references (%s) on public.%I from public, anon, authenticated',
      target.columns, target.table_name);
    -- Preserve the application write grants for profiles and custom templates.
    if target.table_name not in ('user_profile', 'templates') then
      execute format('revoke insert (%s), update (%s) on public.%I from public, anon, authenticated',
        target.columns, target.columns, target.table_name);
    end if;
    if target.table_name in ('platform_account_credentials', 'feature_requests') then
      execute format('revoke select (%s) on public.%I from public, anon, authenticated',
        target.columns, target.table_name);
    end if;
  end loop;
end;
$$;

alter table public.user_profile enable row level security;
alter table public.connected_accounts enable row level security;
alter table public.platform_accounts enable row level security;
alter table public.posts enable row level security;
alter table public.scheduled_posts enable row level security;
alter table public.templates enable row level security;
alter table public.feature_requests enable row level security;

drop policy if exists phase6a_profile_owner on public.user_profile;
create policy phase6a_profile_owner on public.user_profile as restrictive
  for all to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
drop policy if exists phase6a_connected_account_owner on public.connected_accounts;
create policy phase6a_connected_account_owner on public.connected_accounts as restrictive
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists phase6a_platform_account_owner on public.platform_accounts;
create policy phase6a_platform_account_owner on public.platform_accounts as restrictive
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists phase6a_post_owner on public.posts;
create policy phase6a_post_owner on public.posts as restrictive
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists phase6a_scheduled_post_owner on public.scheduled_posts;
create policy phase6a_scheduled_post_owner on public.scheduled_posts as restrictive
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists phase6a_template_read on public.templates;
create policy phase6a_template_read on public.templates as restrictive
  for select to public using (
    (is_predefined is true and user_id is null) or
    (user_id = (select auth.uid()) and is_custom is true and is_predefined is false));
drop policy if exists phase6a_template_create on public.templates;
create policy phase6a_template_create on public.templates as restrictive
  for insert to authenticated with check (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false);
drop policy if exists phase6a_template_edit on public.templates;
create policy phase6a_template_edit on public.templates as restrictive
  for update to authenticated using (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false)
  with check (user_id = (select auth.uid()) and is_custom is true and is_predefined is false);
drop policy if exists phase6a_template_delete on public.templates;
create policy phase6a_template_delete on public.templates as restrictive
  for delete to authenticated using (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false);

create or replace function public.enforce_post_destination_owner()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.user_id, new.platform, new.platform_account_id)
         is not distinct from (old.user_id, old.platform, old.platform_account_id) then
      return new;
    end if;
  end if;
  if new.platform_account_id is null then return new; end if;
  if new.platform = 'facebook' then
    if not exists (select 1 from public.connected_accounts a where a.user_id = new.user_id and a.platform = 'facebook' and a.facebook_page_id = new.platform_account_id) then
      raise exception 'post destination is not owned by post owner';
    end if;
  elsif new.platform in ('instagram', 'youtube', 'tiktok') and not exists (
    select 1 from public.platform_accounts a where a.user_id = new.user_id and a.platform = new.platform and a.platform_account_id = new.platform_account_id
  ) then
    raise exception 'post destination is not owned by post owner';
  end if;
  return new;
end
$$;
alter function public.enforce_post_destination_owner() owner to postgres;
revoke all on function public.enforce_post_destination_owner() from public, anon, authenticated, service_role;
drop trigger if exists enforce_post_destination_owner on public.posts;
create trigger enforce_post_destination_owner before insert or update of user_id, platform, platform_account_id
on public.posts for each row execute function public.enforce_post_destination_owner();

create or replace function public.enforce_scheduled_post_owner()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.user_id, new.post_id) is not distinct from (old.user_id, old.post_id) then
      return new;
    end if;
  end if;
  if new.post_id is not null and not exists (select 1 from public.posts p where p.id = new.post_id and p.user_id = new.user_id) then
    raise exception 'scheduled post owner does not own parent post';
  end if;
  return new;
end
$$;
alter function public.enforce_scheduled_post_owner() owner to postgres;
revoke all on function public.enforce_scheduled_post_owner() from public, anon, authenticated, service_role;
drop trigger if exists enforce_scheduled_post_owner on public.scheduled_posts;
create trigger enforce_scheduled_post_owner before insert or update of user_id, post_id
on public.scheduled_posts for each row execute function public.enforce_scheduled_post_owner();

revoke truncate, trigger, references on public.user_profile, public.connected_accounts,
  public.platform_accounts, public.platform_account_credentials, public.posts,
  public.scheduled_posts, public.templates, public.feature_requests
from public, anon, authenticated;

do $$
begin
  if exists (
    select 1
    from (values ('public'::name), ('anon'), ('authenticated')) r(role_name)
    cross join (values ('public.user_profile'::regclass), ('public.connected_accounts'::regclass),
      ('public.platform_accounts'::regclass), ('public.platform_account_credentials'::regclass),
      ('public.posts'::regclass), ('public.scheduled_posts'::regclass),
      ('public.templates'::regclass), ('public.feature_requests'::regclass)) t(relation)
    where has_table_privilege(r.role_name, t.relation::oid, 'TRUNCATE')
       or has_table_privilege(r.role_name, t.relation::oid, 'TRIGGER')
       or has_table_privilege(r.role_name, t.relation::oid, 'REFERENCES')
       or has_any_column_privilege(r.role_name, t.relation::oid, 'REFERENCES')
  ) then
    raise exception 'Unexpected direct or inherited TRUNCATE, TRIGGER or REFERENCES grant remains';
  end if;

  if exists (
    select 1
    from information_schema.columns c
    cross join (values ('public'), ('anon'), ('authenticated')) r(role_name)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
    where c.table_schema = 'public'
      and (c.table_name in ('platform_account_credentials', 'feature_requests')
        or (c.table_name in ('connected_accounts', 'platform_accounts')
          and (p.privilege <> 'SELECT' or c.column_name in ('access_token', 'refresh_token', 'facebook_page_access_token')))
        or (c.table_name in ('posts', 'scheduled_posts') and p.privilege in ('INSERT', 'UPDATE')))
      and has_column_privilege(r.role_name, format('%I.%I', c.table_schema, c.table_name), c.column_name, p.privilege)
  ) then
    raise exception 'Unexpected direct or inherited column grant remains';
  end if;
  if exists (
    select 1
    from (values ('public'), ('anon'), ('authenticated')) r(role_name)
    cross join (values ('posts'), ('scheduled_posts'), ('connected_accounts'),
      ('platform_accounts'), ('platform_account_credentials'), ('feature_requests')) t(table_name)
    where has_table_privilege(r.role_name, format('public.%I', t.table_name), 'DELETE')
  ) then
    raise exception 'Unexpected direct or inherited delete grant remains';
  end if;
  if has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'INSERT')
     or has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'UPDATE')
     or has_table_privilege('authenticated', 'public.platform_account_credentials', 'SELECT')
     or has_column_privilege('authenticated', 'public.connected_accounts', 'facebook_page_access_token', 'SELECT')
     or has_column_privilege('authenticated', 'public.platform_accounts', 'refresh_token', 'SELECT') then
    raise exception 'Phase 6A browser security boundary is incomplete';
  end if;
end
$$;

do $$
begin
  if exists (
    select 1 from (values ('public.enforce_post_destination_owner()'::regprocedure), ('public.enforce_scheduled_post_owner()'::regprocedure)) as f(function_oid)
    cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) as r(role_name)
    where has_function_privilege(r.role_name::name, f.function_oid::oid, 'EXECUTE')
  ) then
    raise exception 'Unexpected effective EXECUTE grant on migration trigger function';
  end if;
end;
$$;

commit;
