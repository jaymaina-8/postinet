-- Phase 6A.1 independent administrator protection. Review only.
-- Target: ewzslshgbjhecfruvsna. Preserves existing role flags and signup trigger.
begin;
set local lock_timeout = '5s';

-- Omitted flags during signup or a profile upsert must yield false.
-- SET DEFAULT changes future inserts only.
alter table public.user_profile alter column is_admin set default false;

revoke insert, update, delete, truncate, trigger on public.user_profile
  from public, anon, authenticated;
revoke insert (is_admin), update (is_admin) on public.user_profile
  from public, anon, authenticated;

-- PostgREST merge-upsert includes id in the update set.
grant insert (id, niche, content_goals, tone, frequency, audience, competitors,
  onboarded, onboarding_complete, onboarding_platforms, onboarding_frequency,
  onboarding_goal, onboarding_creation_style, onboarding_testing,
  onboarding_completed_at, updated_at),
  update (id, niche, content_goals, tone, frequency, audience, competitors,
  onboarded, onboarding_complete, onboarding_platforms, onboarding_frequency,
  onboarding_goal, onboarding_creation_style, onboarding_testing,
  onboarding_completed_at, updated_at)
on public.user_profile to authenticated;

alter table public.user_profile enable row level security;
drop policy if exists phase6a_profile_owner on public.user_profile;
create policy phase6a_profile_owner on public.user_profile as restrictive
  for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

do $$
begin
  if exists (
    select 1 from (values ('anon'), ('authenticated'), ('public')) as r(role_name)
    where has_column_privilege(r.role_name, 'public.user_profile', 'is_admin', 'INSERT')
       or has_column_privilege(r.role_name, 'public.user_profile', 'is_admin', 'UPDATE')
       or has_table_privilege(r.role_name, 'public.user_profile', 'DELETE')
       or has_table_privilege(r.role_name, 'public.user_profile', 'TRUNCATE')
       or has_table_privilege(r.role_name, 'public.user_profile', 'TRIGGER')
  ) then
    raise exception 'Effective profile privileges still allow protected changes';
  end if;
end;
$$;
commit;
