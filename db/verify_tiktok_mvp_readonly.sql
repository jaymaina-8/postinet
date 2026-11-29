-- Run in the SQL editor for project ewzslshgbjhecfruvsna.
-- Save the pre- and post-migration output for comparison. No tokens are selected.
begin read only;
with relations as (
  select c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname in ('posts', 'platform_accounts', 'platform_account_credentials', 'connected_accounts')
), browser_access as (
  select r.relname, roles.role_name, ops.operation,
         has_table_privilege(roles.role_name, r.oid, ops.operation) as allowed
  from relations r
  cross join (values ('anon'), ('authenticated'), ('service_role')) roles(role_name)
  cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) ops(operation)
), column_access as (
  select r.relname, a.attname, roles.role_name, ops.operation,
         has_column_privilege(roles.role_name, r.oid, a.attnum, ops.operation) as allowed
  from relations r join pg_attribute a on a.attrelid = r.oid
  cross join (values ('anon'), ('authenticated'), ('service_role')) roles(role_name)
  cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) ops(operation)
  where a.attnum > 0 and not a.attisdropped
), row_counts as (
  select 'posts' as relation, platform, count(*) from public.posts group by platform
  union all select 'platform_accounts', platform, count(*) from public.platform_accounts group by platform
  union all select 'platform_account_credentials', platform, count(*) from public.platform_account_credentials group by platform
  union all select 'connected_accounts', platform, count(*) from public.connected_accounts group by platform
)
select jsonb_build_object(
  'relations_rls', (select jsonb_agg(to_jsonb(r) - 'oid' order by r.relname) from relations r),
  'policies', (select jsonb_agg(to_jsonb(p) order by p.tablename, p.policyname)
    from pg_policies p where p.schemaname = 'public' and p.tablename in (select relname from relations)),
  'columns', (select jsonb_agg(to_jsonb(c) order by c.table_name, c.ordinal_position)
    from information_schema.columns c where c.table_schema = 'public' and c.table_name in (select relname from relations)),
  'constraints', (select jsonb_agg(jsonb_build_object('table', r.relname, 'name', c.conname,
    'validated', c.convalidated, 'definition', pg_get_constraintdef(c.oid)) order by r.relname, c.conname)
    from relations r join pg_constraint c on c.conrelid = r.oid),
  'indexes', (select jsonb_agg(jsonb_build_object('table', r.relname, 'valid', i.indisvalid,
    'ready', i.indisready, 'definition', pg_get_indexdef(i.indexrelid)) order by r.relname, i.indexrelid)
    from relations r join pg_index i on i.indrelid = r.oid),
  'effective_table_access', (select jsonb_agg(to_jsonb(b) order by b.relname, b.role_name, b.operation) from browser_access b),
  'effective_column_grants', (select jsonb_agg(to_jsonb(c) order by c.relname, c.attname, c.role_name, c.operation)
    from column_access c where c.allowed),
  'credential_browser_isolation', not exists (
    select 1 from browser_access where relname = 'platform_account_credentials' and role_name <> 'service_role' and allowed
  ) and not exists (
    select 1 from column_access where relname = 'platform_account_credentials' and role_name <> 'service_role' and allowed
  ),
  'counts_by_platform', (select jsonb_agg(to_jsonb(c) order by c.relation, c.platform) from row_counts c)
) as verification;
rollback;
