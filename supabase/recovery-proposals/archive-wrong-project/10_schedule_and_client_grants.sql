-- HISTORICAL WRONG-PROJECT EVIDENCE. INVALID FOR POSTINET. DO NOT RUN.
-- Review role inheritance and direct column grants before approval.
begin;
alter table public.scheduled_posts enable row level security;
revoke all privileges on public.scheduled_posts from public, anon, authenticated;
grant select on public.scheduled_posts to authenticated;
create policy scheduled_posts_owner_read on public.scheduled_posts
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p
                where p.id = post_id and p.user_id = (select auth.uid()))
  );
revoke truncate, references, trigger on
  public.profiles, public.posts, public.media_assets, public.social_accounts
  from public, anon, authenticated;
commit;
