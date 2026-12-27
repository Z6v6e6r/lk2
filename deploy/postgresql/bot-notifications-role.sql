-- LK2 production after 0145. Execute separately in one explicit transaction after owner approval.
-- The API and worker share phub_runtime. Do not normalize pre-existing grants.
do $bot_acl$
declare
  target regclass;
  permitted text[];
  actual text[];
  runtime oid := 'phub_runtime'::regrole;
begin
  if current_setting('server_version_num')::integer / 10000 <> 16 or pg_is_in_recovery()
     or current_user <> 'phub_admin'
     or (select encode(sha256(convert_to(string_agg(filename||':'||checksum, E'\n'
       order by filename collate "C"),'UTF8')),'hex') from public.schema_migrations)
       is distinct from 'b05331d7cdd27053c71364fce5dff4b2240e778c86afe7f2d06889072b81684e'
     or exists (select from pg_roles where oid=runtime and
       (rolsuper or rolbypassrls or rolcreaterole or exists (select from pg_auth_members where member=runtime)))
  then raise exception 'BOT_ACL_BASELINE'; end if;

  foreach target in array array['notifications.bot_senders'::regclass,
      'notifications.bot_subscriptions'::regclass, 'notifications.bot_commands'::regclass,
      'notifications.bot_dispatches'::regclass]
  loop
    execute format('lock table %s in share row exclusive mode', target);
    if not exists (select from pg_class where oid=target and relkind='r' and relrowsecurity
          and relforcerowsecurity and relowner=current_user::regrole)
       or (select count(*) from pg_policy where polrelid=target) <> 1
       or not exists (select from pg_policy where polrelid=target and polname='bot_tenant')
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
