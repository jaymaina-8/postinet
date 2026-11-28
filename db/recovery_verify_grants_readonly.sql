-- Run only after approved changes, on verified project ewzslshgbjhecfruvsna.
-- Every row must report false. These checks complement two-user integration tests.
begin read only;
select role_name, relation_name, column_name, operation,
       has_column_privilege(role_name, relation_name, column_name, operation) as unexpected_access
from (values ('anon'), ('authenticated')) as roles(role_name)
cross join (values
  ('public.user_profile', 'is_admin', 'INSERT'),
  ('public.user_profile', 'is_admin', 'UPDATE'),
  ('public.templates', 'is_predefined', 'INSERT'),
  ('public.templates', 'is_predefined', 'UPDATE'),
  ('public.templates', 'user_id', 'UPDATE')
) as flags(relation_name, column_name, operation)
union all
select role_name, relation_name, column_name, operation,
       has_column_privilege(role_name, relation_name, column_name, operation)
from (values ('anon'), ('authenticated')) as roles(role_name)
cross join (values
  ('public.connected_accounts', 'access_token'),
  ('public.connected_accounts', 'refresh_token'),
  ('public.connected_accounts', 'facebook_page_access_token'),
  ('public.platform_accounts', 'access_token'),
  ('public.platform_accounts', 'refresh_token')
) as credentials(relation_name, column_name)
cross join (values ('SELECT'), ('INSERT'), ('UPDATE')) as operations(operation);
rollback;
