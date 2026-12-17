-- After approved-prices, operator and checkout. Preserve previously sold terms.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$ begin
 if current_database()='gift106' or to_regnamespace('pilot') is not null then
   raise exception 'PILOT_FORBIDDEN';
 end if;
end $$;
alter table gift06.checkout
 add column if not exists six_months boolean not null default false,
 add column if not exists buyer_accepted boolean,
 add column if not exists recipient_accepted boolean;
grant insert(six_months),update(buyer_accepted,recipient_accepted) on gift06.checkout to gift06;
alter table gift04.operator_actions add column if not exists sealed_activation bytea;
alter table gift04.operator_actions drop constraint if exists operator_actions_check,
 drop constraint if exists activation_evidence,
 add constraint activation_evidence check(
  num_nonnulls(viva_reference,sealed_activation)=
    case when kind='ACTIVATE' and result='SUCCESS' then 1 else 0 end
  and (sealed_activation is null or octet_length(sealed_activation) between 32 and 1024));
create or replace view gift04.certificate_terms with (security_barrier=true) as
 select c.tenant_id,c.order_id,c.certificate_id,
 ((c.issued_at at time zone 'Europe/Moscow') +
   case when x.six_months then interval '6 months' else interval '365 days' end)
   at time zone 'Europe/Moscow' as valid_until,
 (x.id is null or x.delivery in ('SENT','UNKNOWN') or
  (x.delivery='CLAIMED' and x.claimed_at<clock_timestamp()-interval '2 minutes')) as delivery_ready
 from gift04.certificates c left join gift06.checkout x using(tenant_id,order_id)
 where c.tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid;
grant select on gift04.certificate_terms to giftoperator,gift06;
create or replace view gift04.service_facts with (security_barrier=true) as
 select o.tenant_id,o.order_id,o.created_at,c.issued_at,t.valid_until,
 (select min(e.occurred_at) from gift04.events e where e.tenant_id=o.tenant_id
  and e.order_id=o.order_id and e.payload->>'paymentStatus'='PAID') paid_at,
 a.occurred_at activated_at, a.sealed_activation
 from gift04.orders o left join gift04.certificates c using(tenant_id,order_id,certificate_id)
 left join gift04.certificate_terms t on t.tenant_id=o.tenant_id and t.certificate_id=c.certificate_id
 left join gift04.operator_actions a on a.tenant_id=o.tenant_id and a.certificate_id=c.certificate_id
 and a.kind='ACTIVATE' and a.result='SUCCESS'
 where o.tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid;
grant select on gift04.service_facts to gift06;
commit;
