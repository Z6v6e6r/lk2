-- LK2 #798. Read metadata only. An exact ledger is necessary but does not permit a change.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;
set local lock_timeout = '2s';
set local statement_timeout = '6s';
with ledger as (
  select count(*) as files, encode(sha256(convert_to(string_agg(filename||':'||checksum, E'\n'
    order by filename collate "C"),'UTF8')),'hex') as digest from public.schema_migrations
), objects as (
  select c.* from pg_class c where relnamespace='integration'::regnamespace
    and left(relname,9)='customer_' and relkind in ('r','p','v','m','f')
), inventory as (
  select count(*) as relations,
    count(*) filter (where relkind='r' and relrowsecurity and relforcerowsecurity) as forced,
    count(*) filter (where relkind='v' and reloptions @> array['security_invoker=true','security_barrier=true']) as views,
    count(*) filter (where has_any_column_privilege('phub_runtime',oid,'SELECT,INSERT,UPDATE,REFERENCES')
      or has_table_privilege('phub_runtime',oid,'DELETE,TRUNCATE,TRIGGER')) as runtime_access
  from objects
), risks as (
  select has_any_column_privilege('phub_runtime','public.schema_migrations','INSERT,UPDATE,REFERENCES')
       or has_table_privilege('phub_runtime','public.schema_migrations','DELETE,TRUNCATE,TRIGGER')
       or exists (select from pg_roles where rolname='phub_runtime' and (rolsuper or rolbypassrls or rolcreaterole
         or exists (select from pg_auth_members where member=pg_roles.oid)
         or pg_has_role(oid,(select relowner from pg_class where oid='public.schema_migrations'::regclass),'MEMBER'))) as runtime_ledger_unsafe,
    (select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole=current_user::regrole and d.defaclobjtype='r'
      and d.defaclnamespace in (0,'integration'::regnamespace) and a.grantee<>d.defaclrole) as default_grants,
    (select count(*) from pg_roles where rolname='phub_customer_directory') as directory_roles,
    (select count(*) from pg_policy where polrelid in (select oid from objects)) as policies,
    (select count(*) from pg_locks where locktype='advisory' and objid=7140221 and granted) as migration_locks
)
select case
  when pg_is_in_recovery() or current_setting('server_version_num')::integer/10000 <> 16
    or runtime_ledger_unsafe or runtime_access<>0 or default_grants<>0 or migration_locks<>0 then 'STOP'
  when files=132 and digest='8038d783699356b56ddb9e7ae8919ec5daf572ca2889b3b4f2ea8176d86352fa'
    and relations=0 and directory_roles=0 then 'BASE_0128'
  when files=147 and digest='a85b1369210db65bdd11e8d6f2783136fa49602c69e042acd36d2e71fb3d561e'
    and relations=31 and forced=29 and views=2 and policies=30 then 'SCHEMA_0143'
  else 'STOP' end as state, ledger.*, inventory.*, risks.*
from ledger cross join inventory cross join risks;
rollback;
