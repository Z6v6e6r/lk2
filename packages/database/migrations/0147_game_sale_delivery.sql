-- Expand only. The existing L08/L15 receipt is the durable producer.
-- A stopped consumer can resume without republishing the business event.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.sale_delivery (
  tenant_id uuid not null,
  event_id uuid not null,
  kind text not null check (kind in ('payment','booking','refund')),
  order_id uuid not null,
  attempt_id uuid not null,
  refund_id uuid,
  order_revision integer not null check (order_revision > 0),
  lease_id uuid not null,
  grant_id uuid not null,
  actor_id uuid not null,
  delivery integer not null check (delivery > 0),
  available_at timestamptz not null,
  state text not null check (state in ('leased','deferred','review','observed','applied')),
  proof_id uuid,
  primary key (tenant_id,event_id),
  foreign key (tenant_id,event_id) references games.sale_commands(tenant_id,event_id),
  foreign key (tenant_id,attempt_id,order_id) references games.sale_attempts(tenant_id,id,order_id),
  foreign key (tenant_id,refund_id,order_id) references games.sale_refunds(tenant_id,id,order_id),
  check ((kind='refund')=(refund_id is not null)),
  check ((state='observed')=(proof_id is not null)),
  check (state<>'applied' or kind='booking'),
  check (state<>'observed' or kind<>'booking')
);

alter table games.sale_delivery enable row level security;
alter table games.sale_delivery force row level security;
create policy sale_delivery_tenant on games.sale_delivery
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
