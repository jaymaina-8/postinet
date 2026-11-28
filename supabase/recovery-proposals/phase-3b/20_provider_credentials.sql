-- REVIEW DRAFT. Apply only after live ACL audit, client compatibility testing and approval.
begin;
revoke select, insert, update on public.connected_accounts, public.platform_accounts
from public, anon, authenticated;

revoke select (access_token, refresh_token, facebook_page_access_token),
       insert (access_token, refresh_token, facebook_page_access_token),
       update (access_token, refresh_token, facebook_page_access_token)
on public.connected_accounts from public, anon, authenticated;

revoke select (access_token, refresh_token),
       insert (access_token, refresh_token),
       update (access_token, refresh_token)
on public.platform_accounts from public, anon, authenticated;

grant select (id, user_id, platform, expires_at, created_at, facebook_page_id,
  facebook_page_name, platform_username, updated_at)
on public.connected_accounts to authenticated;

grant select (id, user_id, platform, platform_account_id, display_name,
  token_expires_at, created_at, updated_at)
on public.platform_accounts to authenticated;

do $$
begin
  if exists (
    select 1
    from (values
      ('public.connected_accounts', 'access_token'),
      ('public.connected_accounts', 'refresh_token'),
      ('public.connected_accounts', 'facebook_page_access_token'),
      ('public.platform_accounts', 'access_token'),
      ('public.platform_accounts', 'refresh_token')
    ) as sensitive(relation_name, column_name)
    cross join (values ('anon'), ('authenticated')) as clients(role_name)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE')) as privileges(operation)
    where has_column_privilege(role_name, relation_name, column_name, operation)
  ) then
    raise exception 'Effective client privileges still permit credential access';
  end if;
end
$$;
commit;
