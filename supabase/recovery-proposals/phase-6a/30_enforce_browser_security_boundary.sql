-- Phase 6A Stage F: browser permission boundary and database authorization.
-- Run only after Stage A-D deployment and Stage E functional verification.
-- Target: Supabase project ewzslshgbjhecfruvsna. REVIEW ONLY.
begin;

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

grant select (id, user_id, platform, platform_user_id, platform_username, expires_at,
  facebook_page_id, facebook_page_name, created_at, updated_at)
on public.connected_accounts to authenticated;
grant select (id, user_id, platform, platform_account_id, display_name, username,
  profile_picture_url, connection_status, token_type, token_expires_at, connected_at,
  disconnected_at, last_validated_at, granted_scopes, publishing_capabilities,
  provider_metadata, created_at, updated_at)
on public.platform_accounts to authenticated;
revoke all on public.platform_account_credentials from public, anon, authenticated;

-- An owner may edit profile data, but never the administrator flag or identity.
revoke insert, update, delete on public.user_profile from public, anon, authenticated;
grant select on public.user_profile to authenticated;
grant insert (id, niche, content_goals, tone, frequency, audience, competitors,
  onboarded, onboarding_complete, onboarding_platforms, onboarding_frequency,
  onboarding_goal, onboarding_creation_style, onboarding_testing,
  onboarding_completed_at, updated_at),
  update (niche, content_goals, tone, frequency, audience, competitors, onboarded,
  onboarding_complete, onboarding_platforms, onboarding_frequency, onboarding_goal,
  onboarding_creation_style, onboarding_testing, onboarding_completed_at, updated_at)
on public.user_profile to authenticated;

-- Templates retain public/shared predefined reads and owner-only custom writes.
revoke insert, update, delete on public.templates from public, anon, authenticated;
grant select on public.templates to authenticated;
grant insert (title, prompt, user_id, is_custom), update (title, prompt), delete
on public.templates to authenticated;
grant usage on sequence public.templates_id_seq to authenticated;

-- Feature requests are submitted and administered only through server routes.
revoke all on public.feature_requests from public, anon, authenticated;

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
  for select to authenticated using (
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
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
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
revoke all on function public.enforce_post_destination_owner() from public, anon, authenticated;
drop trigger if exists enforce_post_destination_owner on public.posts;
create trigger enforce_post_destination_owner before insert or update of user_id, platform, platform_account_id
on public.posts for each row execute function public.enforce_post_destination_owner();

create or replace function public.enforce_scheduled_post_owner()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.post_id is not null and not exists (select 1 from public.posts p where p.id = new.post_id and p.user_id = new.user_id) then
    raise exception 'scheduled post owner does not own parent post';
  end if;
  return new;
end
$$;
revoke all on function public.enforce_scheduled_post_owner() from public, anon, authenticated;
drop trigger if exists enforce_scheduled_post_owner on public.scheduled_posts;
create trigger enforce_scheduled_post_owner before insert or update of user_id, post_id
on public.scheduled_posts for each row execute function public.enforce_scheduled_post_owner();

revoke truncate, trigger, references on public.user_profile, public.connected_accounts,
  public.platform_accounts, public.platform_account_credentials, public.posts,
  public.scheduled_posts, public.templates, public.feature_requests
from public, anon, authenticated;

do $$
begin
  if has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'INSERT')
     or has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'UPDATE')
     or has_table_privilege('authenticated', 'public.platform_account_credentials', 'SELECT')
     or has_column_privilege('authenticated', 'public.connected_accounts', 'facebook_page_access_token', 'SELECT')
     or has_column_privilege('authenticated', 'public.platform_accounts', 'refresh_token', 'SELECT') then
    raise exception 'Phase 6A browser security boundary is incomplete';
  end if;
end
$$;

commit;
