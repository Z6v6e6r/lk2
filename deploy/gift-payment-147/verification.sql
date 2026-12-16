-- Additive, isolated gift106 only. Provision the peer login separately.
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
create schema cup_verification;
revoke all on schema cup_verification from public;
create function cup_verification.lookup(t uuid, actor text, kind text, digest text)
returns table (certificate uuid, amount integer, issued timestamptz, paid boolean, refunded integer, held boolean)
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  if current_setting('transaction_read_only') <> 'on' or session_user <> 'giftcheck106'
     or current_database() <> 'gift106' or current_setting('cluster_name') <> 'gift106'
     or inet_server_addr() is not null or kind not in ('code','phone')
     or actor !~ '^[0-9a-f]{64}$' or digest !~ '^[0-9a-f]{64}$'
     or not exists (select from pilot.installation where version=1 and tenant_id=t
                    and instance_id='8960ac17-f4ae-453f-8d66-11becfd661f1')
  then raise exception 'Verification unavailable'; end if;
  return query
    select c.certificate_id,o.amount_minor,c.issued_at,
           a.confirmed_at is not null and a.state in ('WAITING_FOR_RECEIPT','REFUND_OBSERVED')
             and s.verified_at is not null and s.receipt_id is not null and s.fd is not null and s.fp is not null,
           a.refunded_minor, h.request_id is not null
    from pilot.certificate c
    join pilot.orders o using(tenant_id,order_id)
    join pilot.attempt a using(tenant_id,order_id,attempt_id)
    join pilot.income i using(tenant_id,order_id,attempt_id,request_id)
    join pilot.cloud_send s on s.request_id=c.request_id
    left join pilot.refund_hold h on h.request_id=c.request_id
    where c.tenant_id=t and c.actor_ref=actor and o.currency='RUB'
      and o.merchant='ffc' and o.provider='ALFA' and o.issuer='CLOUDKASSIR_DIRECT'
      and ((kind='code' and c.code_sha=digest) or (kind='phone' and c.phone_hmac=digest))
    order by c.issued_at desc limit 11;
end $$;
revoke all on function cup_verification.lookup(uuid,text,text,text) from public;
grant usage on schema cup_verification to giftcheck106;
grant execute on function cup_verification.lookup(uuid,text,text,text) to giftcheck106;
commit;
