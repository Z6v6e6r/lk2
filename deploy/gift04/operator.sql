-- Apply once after the GIFT-04 schema. No pilot tables or grants.
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
create table gift04.operator_actions (
 tenant_id uuid not null,
 order_id uuid not null,
 certificate_id uuid not null,
 event_id uuid not null default gen_random_uuid(),
 occurred_at timestamptz not null default clock_timestamp(),
 actor_ref text not null check(actor_ref ~ '^[0-9a-f]{64}$'),
 client_ref text not null check(client_ref ~ '^[0-9a-f]{64}$'),
 amount_minor bigint not null check(amount_minor>1000),
 kind text not null check(kind in ('BIND_PHONE','RESERVE','ACTIVATE')),
 result text not null check(result in ('SUCCESS','REJECTED')),
 reason text not null check(reason ~ '^[A-Z_]{2,48}$'),
 command_hash text not null check(command_hash ~ '^[0-9a-f]{64}$'),
 request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 viva_reference text,
 primary key(tenant_id,event_id),
 unique(tenant_id,actor_ref,command_hash),
 foreign key(tenant_id,order_id,certificate_id) references gift04.certificates(tenant_id,order_id,certificate_id),
 check ((kind='ACTIVATE' and result='SUCCESS')=(viva_reference is not null)),
 check (viva_reference ~ '^[A-Z0-9][A-Z0-9._/-]{2,95}$')
);
create unique index operator_once on gift04.operator_actions(tenant_id,certificate_id,kind)
 where result='SUCCESS';
create unique index operator_viva_once on gift04.operator_actions(tenant_id,viva_reference)
 where viva_reference is not null;
create index operator_timeline on gift04.operator_actions(tenant_id,order_id,occurred_at,event_id);
create index operator_pages on gift04.operator_actions(tenant_id,occurred_at,event_id);
alter table gift04.operator_actions enable row level security;
alter table gift04.operator_actions force row level security;
create policy operator_scope on gift04.operator_actions
 using(tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid)
 with check(tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid);
-- A pending manual credit cannot safely expire or be released on a timeout.
create function gift04.keep_operator_reservation() returns trigger language plpgsql
 set search_path=pg_catalog as $$
begin
 if old.redemption_reserved and not new.redemption_reserved and exists(
   select from gift04.operator_actions where tenant_id=old.tenant_id and order_id=old.order_id
     and kind in ('RESERVE','ACTIVATE') and result='SUCCESS'
 ) then raise exception 'OPERATOR_RECONCILIATION_REQUIRED'; end if;
 return new;
end $$;
revoke all on function gift04.keep_operator_reservation() from public;
create trigger keep_operator_reservation before update of redemption_reserved on gift04.orders
 for each row execute function gift04.keep_operator_reservation();

-- The immutable action is the registry event. No separate post-commit write.
create view gift04.operator_history with (security_barrier=true) as
 select tenant_id,order_id,certificate_id,event_id,occurred_at,
 jsonb_build_object('eventId',event_id,'orderId',order_id,'certificateId',certificate_id,
 'kind',kind,'result',result,'reason',reason,'occurredAt',occurred_at,
 'amountMinor',amount_minor,'currency','RUB','actorRef',actor_ref,'clientRef',client_ref) payload
 from gift04.operator_actions where tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid;
create view gift04.operator_status with (security_barrier=true) as
 select c.tenant_id,c.order_id,
 case when a.event_id is null then 'NOT_ACTIVATED' else 'ACTIVATED' end activation_status,
 case when b.event_id is null then 'UNBOUND' else 'BOUND' end binding_status,
 b.client_ref phone_hmac
 from gift04.certificates c
 left join gift04.operator_actions a on a.tenant_id=c.tenant_id and a.order_id=c.order_id
   and a.certificate_id=c.certificate_id and a.kind='ACTIVATE' and a.result='SUCCESS'
 left join gift04.operator_actions b on b.tenant_id=c.tenant_id and b.order_id=c.order_id
   and b.certificate_id=c.certificate_id and b.kind='BIND_PHONE' and b.result='SUCCESS'
 where c.tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid;
-- GIFT-01 consumes each sale separately from the closed pilot.
-- An activation is a confirmed, successful credit only. Denials stay in the timeline.
create view gift04.operator_registry with (security_barrier=true) as
 select c.tenant_id,c.order_id,c.certificate_id,
 coalesce(jsonb_agg(a.occurred_at order by a.occurred_at,a.event_id)
   filter(where a.kind='ACTIVATE' and a.result='SUCCESS'),'[]'::jsonb) activations,
 coalesce(jsonb_agg(jsonb_build_object('eventId',a.event_id,'at',a.occurred_at,
   'kind',a.kind,'result',a.result,'reason',a.reason,'amountMinor',a.amount_minor,
   'actor',left(a.actor_ref,10),'client',left(a.client_ref,10))
   order by a.occurred_at,a.event_id) filter(where a.event_id is not null),'[]'::jsonb) events
 from gift04.certificates c left join gift04.operator_actions a using(tenant_id,order_id,certificate_id)
 where c.tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid
 group by c.tenant_id,c.order_id,c.certificate_id;
revoke all on gift04.operator_actions,gift04.operator_history,gift04.operator_status,gift04.operator_registry from public;
-- Extend the GIFT-01 sales read model without rewriting payment events or changing their versions.
create or replace view gift04.registry with (security_invoker=true,security_barrier=true) as
 select e.tenant_id,e.order_id,e.version,e.event_id,e.occurred_at,e.payload,
        r.activations,r.events as operator_events
 from gift04.events e
 left join gift04.operator_registry r on r.tenant_id=e.tenant_id and r.order_id=e.order_id
   and r.certificate_id::text=e.payload->>'certificateId'
 where not exists(
   select 1 from gift04.events later
   where later.tenant_id=e.tenant_id and later.order_id=e.order_id and later.version>e.version
 );
commit;
