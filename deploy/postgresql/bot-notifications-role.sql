-- LK2 production after 0145. Execute separately in one explicit transaction after owner approval.
-- The API and worker share phub_runtime. Do not normalize pre-existing grants.
set local lock_timeout='2s';
set local statement_timeout='30s';
set local search_path=pg_catalog;

do $bot_acl$
declare
  target regclass;
  permitted text[];
  actual text[];
  runtime oid := 'phub_runtime'::regrole;
  tenant_check constant text := $policy$(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)$policy$;
begin
  if current_database() <> 'phub_beta'
     or (select system_identifier from pg_control_system()) <> 7714601851655409703
     or current_setting('server_version_num')::integer / 10000 <> 16 or pg_is_in_recovery()
     or current_user <> 'phub_admin'
     or (select encode(sha256(convert_to(string_agg(filename||':'||checksum, E'\n'
       order by filename collate "C"),'UTF8')),'hex') from public.schema_migrations)
       is distinct from 'b05331d7cdd27053c71364fce5dff4b2240e778c86afe7f2d06889072b81684e'
     or exists (select from pg_roles where oid=runtime and
       (rolsuper or rolbypassrls or rolcreaterole or exists (select from pg_auth_members where member=runtime)))
  then raise exception 'BOT_ACL_BASELINE'; end if;

  lock table notifications.bot_senders, notifications.bot_subscriptions,
    notifications.bot_commands, notifications.bot_dispatches in share row exclusive mode;
  if (select encode(sha256(convert_to(string_agg(entry,E'\n' order by entry collate "C"),'UTF8')),'hex')
from (
  select c.relname||':column:'||a.attnum||':'||a.attname||':'||a.atttypid::regtype||
    ':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),'') as entry
  from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attnum>0
  left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
  where c.relnamespace='notifications'::regnamespace and c.relname in
    ('bot_senders','bot_subscriptions','bot_commands','bot_dispatches')
  union all
  select c.relname||':constraint:'||k.conname||':'||k.convalidated||':'||pg_get_constraintdef(k.oid)
  from pg_class c join pg_constraint k on k.conrelid=c.oid
  where c.relnamespace='notifications'::regnamespace and c.relname in
    ('bot_senders','bot_subscriptions','bot_commands','bot_dispatches')
) as catalog) is distinct from '7882c58a65bd5a5d04391b07359b6eb6c9a5aaf359482c3ea2c0e05ebb366328'
  then raise exception 'BOT_ACL_CATALOG'; end if;

  foreach target in array array['notifications.bot_senders'::regclass,
      'notifications.bot_subscriptions'::regclass, 'notifications.bot_commands'::regclass,
      'notifications.bot_dispatches'::regclass]
  loop
    if not exists (select from pg_class where oid=target and relkind='r' and relrowsecurity
          and relforcerowsecurity and relowner=current_user::regrole)
       or (select count(*) from pg_policy where polrelid=target) <> 1
       or not exists (select from pg_policy where polrelid=target and polname='bot_tenant'
         and polcmd='*' and polpermissive and polroles='{0}'::oid[]
         and pg_get_expr(polqual,polrelid)=tenant_check
         and pg_get_expr(polwithcheck,polrelid)=tenant_check)
       or exists (select from pg_attribute where attrelid=target and attacl is not null)
       or exists (select from pg_class c cross join lateral aclexplode(c.relacl) a
           where c.oid=target and a.grantee<>c.relowner and
           (a.grantee<>runtime or a.is_grantable or a.grantor<>c.relowner))
    then raise exception 'BOT_ACL_UNEXPECTED'; end if;

    permitted := array['INSERT','SELECT'];
    if target <> 'notifications.bot_commands'::regclass then
      permitted := array_append(permitted,'UPDATE');
    end if;
    execute format('grant %s on table %s to phub_runtime',array_to_string(permitted,','),target);
    select array_agg(a.privilege_type order by a.privilege_type collate "C") into actual
      from pg_class c cross join lateral aclexplode(c.relacl) a
      where c.oid=target and a.grantee=runtime;
    if actual is distinct from permitted then raise exception 'BOT_ACL_MISMATCH'; end if;
  end loop;
end
$bot_acl$;
