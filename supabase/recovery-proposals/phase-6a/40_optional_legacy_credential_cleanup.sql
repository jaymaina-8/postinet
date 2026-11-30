-- Phase 6A Stage G. DESTRUCTIVE AND NOT APPROVED.
-- Run only after an additional approval, a verified backup, completeness checks,
-- deployed server-only reads and successful live publish/refresh verification.
begin;

-- Deliberately guarded. A reviewer must remove this guard in a separately
-- approved change; this proposal cannot clear credentials accidentally.
do $$ begin
  raise exception 'Stage G requires separate explicit approval';
end $$;

alter table public.connected_accounts alter column access_token drop not null;
update public.connected_accounts
set access_token = null, refresh_token = null, facebook_page_access_token = null
where platform = 'facebook';

update public.platform_accounts
set access_token = null, refresh_token = null
where platform = 'youtube';

commit;
