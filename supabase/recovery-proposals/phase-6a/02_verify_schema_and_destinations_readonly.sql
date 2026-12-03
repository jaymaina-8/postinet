-- Preflight before Stage A. Results contain catalog metadata and counts.
begin transaction read only;

select conrelid::regclass as relation, conname, contype, convalidated,
  pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in ('public.platform_account_credentials'::regclass,
  'public.connected_accounts'::regclass, 'public.platform_accounts'::regclass)
   or confrelid = 'public.platform_account_credentials'::regclass;

select tablename, indexname, indexdef from pg_indexes
where schemaname = 'public' and tablename in
  ('platform_account_credentials', 'connected_accounts', 'platform_accounts');

select platform, status, count(*) as posts,
  count(*) filter (where platform_account_id is null) as no_destination,
  count(*) filter (where platform_account_id is not null and not owned_destination) as unlinked,
  count(*) filter (where platform_account_id is not null and owned_destination and disconnected) as disconnected
from (
  select p.*,
    case when p.platform = 'facebook' then exists (
      select 1 from public.connected_accounts a where a.user_id = p.user_id
        and a.platform = p.platform and a.facebook_page_id = p.platform_account_id
    ) else exists (
      select 1 from public.platform_accounts a where a.user_id = p.user_id
        and a.platform = p.platform and a.platform_account_id = p.platform_account_id
    ) end as owned_destination,
    exists (select 1 from public.platform_accounts a where a.user_id = p.user_id
      and a.platform = p.platform and a.platform_account_id = p.platform_account_id
      and a.connection_status = 'disconnected') as disconnected
  from public.posts p
) classified group by platform, status order by platform, status;

select count(*) filter (where s.post_id is null) as schedules_without_post,
  count(*) filter (where s.post_id is not null and p.id is null) as missing_parent,
  count(*) filter (where p.id is not null and p.user_id is distinct from s.user_id) as wrong_parent_owner
from public.scheduled_posts s left join public.posts p on p.id = s.post_id;

select
  (select count(*) from public.connected_accounts where platform = 'facebook' and user_id is null)
    as facebook_without_owner,
  (select count(*) from public.platform_accounts where platform = 'youtube' and user_id is null)
    as youtube_without_owner,
  (select count(*) from (
    select 1 from public.connected_accounts where platform = 'facebook' and facebook_page_id is not null
    group by user_id, facebook_page_id having count(*) > 1
  ) duplicates) as duplicate_facebook_destinations;

commit;
