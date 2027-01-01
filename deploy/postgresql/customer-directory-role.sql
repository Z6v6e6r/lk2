-- LK2 customer directory, PostgreSQL 16. Run in one explicit transaction after 0152.
-- The full ledger must include both 0146_game_sales and 0146_profile_player_counters.
-- No activation, credentials, inherited rights, access to event history or source identifiers.
-- A pre-existing role is a conflict. Never replace or normalize it on retry.
do $directory$
begin
  if current_setting('server_version_num')::integer / 10000 <> 16 or pg_is_in_recovery()
     or (select encode(sha256(convert_to(string_agg(filename||':'||checksum, E'\n'
       order by filename collate "C"),'UTF8')),'hex') from public.schema_migrations)
       is distinct from '8a2a1f09ef8a6d7e7a706d41206f943dc65923a1e907a68324511025003a7b75'
     or (select count(*) from pg_class where relnamespace='integration'::regnamespace
       and left(relname,9)='customer_' and relkind='r' and relrowsecurity and relforcerowsecurity) <> 29
     or exists (select from pg_roles r where r.rolname='phub_runtime' and (
       r.rolsuper or r.rolbypassrls or r.rolcreaterole or exists (select from pg_auth_members where member=r.oid)
       or pg_has_role(r.oid,(select relowner from pg_class where oid='public.schema_migrations'::regclass),'MEMBER')
       or has_any_column_privilege(r.oid,'public.schema_migrations','INSERT,UPDATE,REFERENCES')
       or has_table_privilege(r.oid,'public.schema_migrations','DELETE,TRUNCATE,TRIGGER')))
     or exists (select from pg_class c join pg_roles r on r.rolname='phub_runtime'
       where c.relnamespace='integration'::regnamespace and left(c.relname,9)='customer_'
       and c.relkind in ('r','v') and (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
       or has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))) then
    raise exception 'CUSTOMER_DIRECTORY_BASELINE';
  end if;

  create role phub_customer_directory nologin noinherit nosuperuser nocreatedb nocreaterole
    noreplication nobypassrls connection limit 4;
  grant usage on schema identity,profile,integration,audit to phub_customer_directory;
  grant select(tenant_id,id,status) on identity.users to phub_customer_directory;
  grant select(tenant_id,user_id,normalized_value) on profile.contacts to phub_customer_directory;
  grant select(tenant_id,user_id,display_name,phone_e164,email) on profile.user_summaries to phub_customer_directory;
  grant select(tenant_id,id,provider) on integration.customer_sources to phub_customer_directory;
  grant select(tenant_id,source_id,station_id,user_id,state,version,changed_at)
    on integration.customer_links to phub_customer_directory;
  grant insert(tenant_id,action,resource_type,resource_id,result,reason,correlation_id,new_value)
    on audit.audit_log to phub_customer_directory;
  grant insert(consumer_name,event_id,tenant_id,processed_at) on audit.inbox_events to phub_customer_directory;
end
$directory$;
