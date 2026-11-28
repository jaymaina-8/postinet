-- REVIEW ONLY. Requires complete effective ACLs and review of existing admin
-- and predefined rows before promotion. Never infer trust from legacy flags.
begin;

revoke insert, update on public.user_profile from public, anon, authenticated;
revoke insert (is_admin), update (is_admin) on public.user_profile from public, anon, authenticated;
grant insert (id, niche, content_goals, tone, frequency, audience, competitors,
  onboarded, onboarding_complete, onboarding_platforms, onboarding_frequency,
  onboarding_goal, onboarding_creation_style, onboarding_testing, onboarding_completed_at, updated_at),
  update (id, niche, content_goals, tone, frequency, audience, competitors,
  onboarded, onboarding_complete, onboarding_platforms, onboarding_frequency,
  onboarding_goal, onboarding_creation_style, onboarding_testing, onboarding_completed_at, updated_at)
on public.user_profile to authenticated;

-- A self-delete plus insert must not erase a reviewed administrator role.
revoke delete on public.user_profile from public, anon, authenticated;

revoke insert, update on public.templates from public, anon, authenticated;
revoke insert (is_predefined), update (id, user_id, is_custom, is_predefined)
  on public.templates from public, anon, authenticated;
grant select, delete on public.templates to authenticated;
grant insert (title, prompt, user_id, is_custom), update (title, prompt)
  on public.templates to authenticated;
grant usage on sequence public.templates_id_seq to authenticated;

-- Restrictive policies compose with the observed permissive owner policies.
create policy phase3b_template_read on public.templates as restrictive
  for select to public using (
    (is_predefined is true and user_id is null) or
    (user_id = (select auth.uid()) and is_custom is true and is_predefined is false));
create policy phase3b_template_create on public.templates as restrictive
  for insert to public with check (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false);
create policy phase3b_template_edit on public.templates as restrictive
  for update to public using (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false)
  with check (user_id = (select auth.uid()) and is_custom is true and is_predefined is false);
create policy phase3b_template_delete on public.templates as restrictive
  for delete to public using (
    user_id = (select auth.uid()) and is_custom is true and is_predefined is false);

revoke truncate, trigger, references on public.user_profile,
  public.connected_accounts, public.platform_accounts, public.posts,
  public.scheduled_posts, public.templates, public.feature_requests
from public, anon, authenticated;

do $$
begin
  if has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'INSERT')
     or has_column_privilege('authenticated', 'public.user_profile', 'is_admin', 'UPDATE')
     or has_column_privilege('anon', 'public.user_profile', 'is_admin', 'INSERT')
     or has_column_privilege('anon', 'public.user_profile', 'is_admin', 'UPDATE')
     or has_column_privilege('authenticated', 'public.templates', 'is_predefined', 'INSERT')
     or has_column_privilege('authenticated', 'public.templates', 'is_predefined', 'UPDATE')
     or has_column_privilege('anon', 'public.templates', 'is_predefined', 'INSERT')
     or has_column_privilege('anon', 'public.templates', 'is_predefined', 'UPDATE')
  then
    raise exception 'Effective client grants still allow protected writes';
  end if;
end
$$;
commit;
