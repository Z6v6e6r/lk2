import type { Pool, PoolClient } from 'pg';

// The complete 0129–0141 inventory. An absent relation must not shrink the check.
const tables = [
  'identity.users',
  'profile.contacts',
  'profile.user_summaries',
  'audit.audit_log',
  'audit.inbox_events',
  'audit.outbox_events',
  'integration.customer_card_facts',
  'integration.customer_cohorts',
  'integration.customer_coverage',
  'integration.customer_diagnostic_gaps',
  'integration.customer_display_grants',
  'integration.customer_displays',
  'integration.customer_event_subjects',
  'integration.customer_events',
  'integration.customer_facts',
  'integration.customer_imports',
  'integration.customer_incident_links',
  'integration.customer_journey',
  'integration.customer_link_proofs',
  'integration.customer_link_receipts',
  'integration.customer_links',
  'integration.customer_lunda_cursors',
  'integration.customer_lunda_orders',
  'integration.customer_lunda_pages',
  'integration.customer_membership',
  'integration.customer_owner_actions',
  'integration.customer_owner_receipts',
  'integration.customer_owner_requests',
  'integration.customer_rule_commands',
  'integration.customer_rule_steps',
  'integration.customer_rules',
  'integration.customer_segments',
  'integration.customer_sources',
  'integration.customer_team_history',
  'integration.customer_team_members',
];

// PostgreSQL 16 pg_get_expr output. Rehearse a database upgrade before changing this contract.
const tenantPredicate =
  "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)";

export async function customerReceiverRoleSafe(
  db: Pool | PoolClient,
  segmentTimer: boolean,
  directoryOnly = false,
) {
  if (directoryOnly && segmentTimer) return false;
  const role = await db.query<{ safe: boolean }>(
    `with inventory as (
       select name, name::regclass as id from unnest($1::text[]) t(name)
     )
     select not rolsuper and not rolbypassrls and not rolcreaterole
       and not exists (
         select 1 from inventory i join pg_class c on c.oid=i.id
         where c.relkind<>'r' or not c.relrowsecurity or not c.relforcerowsecurity
           or not row_security_active(c.oid)
           or (select count(*) from pg_policy where polrelid=i.id and polpermissive)<>1
           or not exists (select 1 from pg_policy where polrelid=i.id and polpermissive
             and polroles='{0}'::oid[] and polcmd='*'
             and pg_get_expr(polqual,polrelid)=$2 and pg_get_expr(polwithcheck,polrelid)=$2)
           or has_table_privilege(i.id,'DELETE,TRUNCATE,TRIGGER')
           or (has_any_column_privilege(i.id,'UPDATE') and name not in
             ('integration.customer_links','integration.customer_team_history'))
           or (has_any_column_privilege(i.id,'INSERT') and name not in (
             'audit.audit_log','audit.inbox_events','audit.outbox_events',
             'integration.customer_link_receipts','integration.customer_team_history',
             'integration.customer_owner_requests','integration.customer_segments',
             'integration.customer_membership','integration.customer_cohorts',
             'integration.customer_rules','integration.customer_rule_steps','integration.customer_rule_commands'))
       )
       and (select count(*)=2 from pg_class where oid in ('integration.customer_card_current'::regclass,
         'integration.customer_journey_visible'::regclass) and relkind='v'
         and reloptions @> array['security_invoker=true','security_barrier=true'])
       and exists(select 1 from pg_policy where polrelid='integration.customer_team_history'::regclass
         and polname='customer_team_erase_only' and polcmd='w' and not polpermissive and polroles='{0}'::oid[]
         and pg_get_expr(polqual,polrelid)=$4 and pg_get_expr(polwithcheck,polrelid)=$5)
       and not has_column_privilege('integration.customer_owner_actions','proof_id','SELECT')
       and not has_any_column_privilege('integration.customer_display_grants','SELECT')
       and not has_table_privilege('integration.customer_team_history','UPDATE')
       and not exists(select 1 from pg_attribute where attrelid='integration.customer_team_history'::regclass
         and attnum>0 and not attisdropped and attname<>'body' and has_column_privilege(attrelid,attnum,'UPDATE'))
       and case when $3::boolean then
         has_table_privilege('integration.customer_cohorts','INSERT') and has_table_privilege('integration.customer_membership','INSERT')
         else not has_any_column_privilege('integration.customer_cohorts','INSERT') end
       and not exists (select 1 from unnest(array['integration','identity','profile','audit']) t(name)
         where not has_schema_privilege(name,'USAGE') or has_schema_privilege(name,'CREATE'))
       and case when $6::boolean then (
         current_user=session_user and current_setting('role')='none'
         and rolcanlogin and rolconnlimit between 1 and 4 and not rolinherit and not rolreplication and not rolcreatedb
         and not exists(select from pg_auth_members where member=pg_roles.oid or roleid=pg_roles.oid)
         and not exists(select from pg_database where datname=current_database() and datdba=pg_roles.oid)
         and not has_database_privilege(current_database(),'CREATE')
         and not exists(select from pg_namespace where nspname !~ '^pg_' and has_schema_privilege(oid,'CREATE'))
         and not exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and p.prosecdef
             and has_schema_privilege(n.oid,'USAGE') and has_function_privilege(p.oid,'EXECUTE'))
         and not exists(
           select from pg_class c join pg_namespace n on n.oid=c.relnamespace
           where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and c.relkind in ('r','p','v','m','f','S')
             and (c.relowner=pg_roles.oid or has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
               or has_any_column_privilege(c.oid,'UPDATE,REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION')
               or (c.relkind='S' and has_sequence_privilege(c.oid,'USAGE'))))
         and not exists (
           with expected(name, op, cols) as (values
             ('identity.users','SELECT',array['tenant_id','id','status']),
             ('profile.contacts','SELECT',array['tenant_id','user_id','normalized_value']),
             ('profile.user_summaries','SELECT',array['tenant_id','user_id','display_name','phone_e164','email']),
             ('integration.customer_sources','SELECT',array['tenant_id','id','provider']),
             ('integration.customer_links','SELECT',array['tenant_id','source_id','station_id','user_id','state','version','changed_at']),
             ('audit.audit_log','INSERT',array['tenant_id','action','resource_type','resource_id','result','reason','correlation_id','new_value']),
             ('audit.inbox_events','INSERT',array['consumer_name','event_id','tenant_id','processed_at'])
           ), wanted as (select name::regclass as id,op,unnest(cols) as col from expected),
           actual as (
             select c.oid as id,op,a.attname::text as col
             from pg_class c join pg_namespace n on n.oid=c.relnamespace
             join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
             cross join (values ('SELECT'),('INSERT')) actions(op)
             where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and c.relkind in ('r','p','v','m','f')
               and has_column_privilege(c.oid,a.attnum,op)
           )
           select from wanted full join actual using(id,op,col) where wanted.id is null or actual.id is null
         )
       ) else (
         true
       and has_table_privilege('audit.audit_log','INSERT') and has_table_privilege('audit.inbox_events','INSERT')
       and not exists (select 1 from (values
         ('identity.users',array['tenant_id','id','status']),
         ('profile.contacts',array['tenant_id','user_id','normalized_value']),
         ('profile.user_summaries',array['tenant_id','user_id','display_name','phone_e164','email']),
         ('integration.customer_sources',array['tenant_id','id','provider']),
         ('integration.customer_links',array['tenant_id','source_id','station_id','user_id','state','version','changed_at']),
         ('integration.customer_events',array['tenant_id','id','requester_id','operation_id']),
         ('integration.customer_event_subjects',array['tenant_id','station_id','event_id','source_id','object_id','participant','user_id'])
       ) t(name,cols) cross join lateral unnest(cols) a(col)
         where not has_column_privilege(name,col,'SELECT'))
       and not exists (select 1 from unnest(array['integration.customer_facts',
         'integration.customer_card_current','integration.customer_card_facts','integration.customer_link_proofs']) t(name)
         where not has_table_privilege(name,'SELECT'))
       ) end
       as safe from pg_roles where rolname=current_user`,
    [
      tables,
      tenantPredicate,
      segmentTimer,
      "((kind = 'NOTE'::text) AND (body IS NOT NULL))",
      "((kind = 'NOTE'::text) AND (body IS NULL))",
      directoryOnly,
    ],
  );
  return role.rows[0]?.safe === true;
}
