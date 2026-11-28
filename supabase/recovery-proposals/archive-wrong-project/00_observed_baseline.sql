-- HISTORICAL WRONG-PROJECT EVIDENCE. INVALID FOR POSTINET. DO NOT RUN.
-- PROPOSAL ONLY. Observed snapshot for an empty isolated Supabase project.
-- Requires auth.users and Storage. Provision exported extensions through Supabase.
-- Observed extensions: pg_cron 1.6.4, pg_graphql 1.5.11, pg_stat_statements 1.11, pgcrypto 1.3, plpgsql 1.0, supabase_vault 0.3.1, uuid-ossp 1.1, wrappers 0.5.6
-- Pending: complete ACLs, handle_new_user() body/owner/search_path, cron purpose, and project identity.
-- Observed auth trigger: AFTER INSERT ON auth.users EXECUTE FUNCTION public.handle_new_user().
-- Signup trigger intentionally omitted until its function definition is verified.
begin;

create table public.profiles (
  id uuid not null,
  email text,
  name text,
  avatar_url text,
  created_at timestamp with time zone default now(),
  constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint profiles_pkey PRIMARY KEY (id)
);
alter table public.profiles enable row level security;

create table public.media_assets (
  id uuid default gen_random_uuid() not null,
  user_id uuid,
  file_url text,
  file_type text,
  created_at timestamp with time zone default now(),
  constraint media_assets_pkey PRIMARY KEY (id),
  constraint media_assets_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
alter table public.media_assets enable row level security;

create table public.posts (
  id uuid default gen_random_uuid() not null,
  user_id uuid,
  content_url text,
  content_type text,
  platforms jsonb,
  ai_title text,
  ai_description text,
  ai_hashtags text,
  status text,
  scheduled_at timestamp with time zone,
  created_at timestamp with time zone default now(),
  constraint posts_pkey PRIMARY KEY (id),
  constraint posts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'publishing'::text, 'published'::text, 'cancelled'::text, 'failed'::text]))),
  constraint posts_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
alter table public.posts enable row level security;

create table public.scheduled_posts (
  id uuid default gen_random_uuid() not null,
  user_id uuid,
  post_id uuid,
  status text default 'scheduled'::text,
  scheduled_at timestamp with time zone,
  published_once boolean default false,
  published_at timestamp with time zone,
  platform text,
  platform_account_id text,
  error_message text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now(),
  constraint scheduled_posts_pkey PRIMARY KEY (id),
  constraint scheduled_posts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'publishing'::text, 'published'::text, 'cancelled'::text, 'failed'::text])))
);
alter table public.scheduled_posts disable row level security;

create table public.social_accounts (
  id uuid default gen_random_uuid() not null,
  user_id uuid,
  provider text not null,
  access_token text,
  refresh_token text,
  expires_at timestamp with time zone,
  scope text,
  account_handle text,
  created_at timestamp with time zone default now(),
  constraint social_accounts_pkey PRIMARY KEY (id),
  constraint social_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
alter table public.social_accounts enable row level security;

-- Primary-key constraints above create all five exported indexes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('postinet-media', 'postinet-media', false, null, null);

create policy "media_owner_select" on public.media_assets as permissive for select to public using ((auth.uid() = user_id));
create policy "media_owner_write" on public.media_assets as permissive for insert to public with check ((auth.uid() = user_id));
create policy "posts_owner_select" on public.posts as permissive for select to public using ((auth.uid() = user_id));
create policy "posts_owner_update" on public.posts as permissive for update to public using ((auth.uid() = user_id));
create policy "posts_owner_write" on public.posts as permissive for insert to public with check ((auth.uid() = user_id));
create policy "profiles_self_select" on public.profiles as permissive for select to public using ((auth.uid() = id));
create policy "profiles_self_update" on public.profiles as permissive for update to public using ((auth.uid() = id));
create policy "profiles_self_upsert" on public.profiles as permissive for insert to public with check ((auth.uid() = id));
create policy "sa_owner_insert" on public.social_accounts as permissive for insert to public with check ((( SELECT auth.uid() AS uid) = user_id));
create policy "sa_owner_select" on public.social_accounts as permissive for select to public using ((( SELECT auth.uid() AS uid) = user_id));
create policy "sa_owner_update" on public.social_accounts as permissive for update to public using ((( SELECT auth.uid() AS uid) = user_id));
create policy "sql o4evbf_0" on storage.objects as permissive for select to public using ((bucket_id = 'postinet-media'::text));
create policy "sql o4evbf_1" on storage.objects as permissive for update to public using ((bucket_id = 'postinet-media'::text));
create policy "sql o4evbf_2" on storage.objects as permissive for insert to public with check ((bucket_id = 'postinet-media'::text));
create policy "sql o4evbf_3" on storage.objects as permissive for delete to public using ((bucket_id = 'postinet-media'::text));
create policy "storage_read_own" on storage.objects as permissive for select to public using (((bucket_id = 'postinet-media'::text) AND (auth.role() = 'authenticated'::text)));
create policy "storage_write" on storage.objects as permissive for insert to public with check (((bucket_id = 'postinet-media'::text) AND (auth.role() = 'authenticated'::text)));

-- Known client grants. Remaining grants require a complete catalog export.
grant select, insert, update, delete, truncate, references, trigger
on public.profiles, public.posts, public.media_assets, public.scheduled_posts
to anon, authenticated;
commit;
