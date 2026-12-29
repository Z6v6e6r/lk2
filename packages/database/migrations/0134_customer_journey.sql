-- CL-04. Append-only support projections. No change to source ledgers or runtime privileges.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_journey (
  tenant_id uuid not null,
  station_id uuid not null,
  user_id uuid not null,
  source_id uuid not null,
  object_id uuid not null,
  participant text not null,
  kind text not null check (kind in ('ACTIVITY','SPORT','RIGHT','ORDER','MONEY')),
  revision integer not null check (revision>0),
  entry_id uuid not null,
  origin text not null check (origin in ('CUP','LK2','LUNDA','VIVA')),
  channel text not null check (channel in ('LK1','WIDGET','LK2_WEB','IOS','ANDROID','CUP','WORKER')),
  reference text not null check (reference ~ '^[A-Z]{1,6}-[0-9]{1,9}$'),
  seller text check (seller in ('LUNDA','PADLHUB')),
  account_id uuid,
  operation_id uuid,
  occurred_at timestamptz(3) not null,
  checked_at timestamptz(3) not null,
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=16384),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  primary key (tenant_id,station_id,user_id,kind,object_id,entry_id,revision),
  foreign key (tenant_id,station_id,source_id,object_id,participant,user_id)
    references integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id),
  check (isfinite(occurred_at) and isfinite(checked_at) and occurred_at<=checked_at),
  check ((kind='MONEY' and revision=1 and operation_id is not null and entry_id=operation_id)
    or (kind<>'MONEY' and entry_id=object_id)),
  check (case when kind in ('ORDER','MONEY') then
    participant='PAYER' and seller is not null and account_id is not null and (seller='LUNDA')=(origin='LUNDA')
    else seller is null and account_id is null end)
);

-- phub:reviewed-new-table-index -- all indexes are on a new, empty relation.
create unique index customer_order_once on integration.customer_journey
  (tenant_id,object_id,revision) where kind='ORDER';
create unique index customer_money_once on integration.customer_journey
  (tenant_id,seller,account_id,operation_id) where kind='MONEY';
create unique index customer_quote_once on integration.customer_journey
  (tenant_id,operation_id) where kind='RIGHT' and operation_id is not null;
create index customer_journey_object on integration.customer_journey
  (tenant_id,station_id,user_id,object_id,kind,revision desc);
create index customer_journey_history on integration.customer_journey
  (tenant_id,station_id,user_id,kind,occurred_at desc,entry_id,revision desc);
alter table integration.customer_journey enable row level security;
alter table integration.customer_journey force row level security;
create policy customer_journey_tenant on integration.customer_journey
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

create view integration.customer_journey_visible with (security_invoker=true,security_barrier=true) as
select j.* from integration.customer_journey j
join integration.customer_links l on (j.tenant_id,j.station_id,j.source_id,j.user_id)=
 (l.tenant_id,l.station_id,l.source_id,l.user_id) and l.state='LINKED'
join identity.users u on u.tenant_id=j.tenant_id and u.id=j.user_id and u.status='ACTIVE'
where not exists (select 1 from integration.customer_facts x
 where (x.tenant_id,x.station_id,x.source_id,x.object_id,x.participant)=
 (j.tenant_id,j.station_id,j.source_id,j.object_id,j.participant) and x.candidate_id<>j.user_id);
