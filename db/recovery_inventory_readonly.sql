-- Verify the Dashboard project is ewzslshgbjhecfruvsna before running.
-- Counts only. Do not export identifiers, emails, tokens, URLs or cron commands.
begin read only;
set local statement_timeout = '10s';

select
  (select count(*) from auth.users) as auth_users,
  (select count(*) from public.user_profile where is_admin is true) as admin_profiles,
  (select count(*) from public.templates where is_predefined is true) as predefined_templates,
  (select count(*) from public.connected_accounts) as connected_accounts,
  (select count(*) from public.platform_accounts) as platform_accounts,
  (select count(*) from storage.objects where bucket_id = 'content') as content_objects,
  (select count(*) from public.posts
   where status in ('scheduled', 'publishing', 'uploading')) as active_post_rows,
  (select count(*) from public.scheduled_posts
   where status in ('scheduled', 'publishing', 'uploading')) as active_legacy_schedule_rows,
  (select count(*) from public.scheduled_posts s
   join public.posts p on p.id = s.post_id
   where s.user_id is distinct from p.user_id) as inconsistent_schedule_owners,
  to_regclass('cron.job') is not null as cron_table_exists,
  to_regclass('supabase_migrations.schema_migrations') is not null as migration_ledger_exists;

rollback;
