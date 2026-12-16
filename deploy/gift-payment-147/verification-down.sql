begin;
set local lock_timeout='2s';
set local statement_timeout='5s';
do $$
begin
  if current_database() <> 'gift106' or current_setting('cluster_name') <> 'gift106'
     or inet_server_addr() is not null or current_user <> 'giftpg106'
     or not exists (select from pilot.installation where version=1 and tenant_id is not null
                     and instance_id='8960ac17-f4ae-453f-8d66-11becfd661f1')
  then raise exception 'Unexpected journal'; end if;
end $$;
drop function cup_verification.lookup(uuid,text,text,text);
drop schema cup_verification restrict;
commit;
