-- Station-scoped customer read model. No edits to bookings, entitlements or payment ledgers.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_card_facts (
  tenant_id uuid not null,
  station_id uuid not null,
  source_id uuid not null,
  user_id uuid not null,
  object_id uuid not null,
  participant text not null,
  kind text not null check (kind in ('BOOKING','VISIT','PAYMENT','REFUND','TICKET','LEVEL','SUBSCRIPTION','TOURNAMENT','LOGIN')),
  revision integer not null check (revision>0),
  channel text not null check (channel in ('LK1','WIDGET','LK2_WEB','IOS','ANDROID','CUP','WORKER')),
  origin text not null check (origin in ('CUP','LK2','VIVA','LUNDA')),
  ref text check (ref ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,63}$'),
  status text not null check (status ~ '^[A-Z_]{1,32}$'),
  amount_minor bigint check (amount_minor between 0 and 10000000000),
  seller text check (seller in ('PADLHUB','LUNDA')),
  level_label text check (level_label in ('D','D+','C','C+','B','B+','A')),
  entitlement text check (entitlement ~ '^[A-Z0-9_-]{1,32}$'),
  remaining integer check (remaining>=0),
  occurred_at timestamptz not null,
  checked_at timestamptz not null,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  primary key (tenant_id,station_id,user_id,kind,object_id,revision),
  foreign key (tenant_id,station_id,source_id,object_id,participant,user_id)
    references integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id),
  check (case when kind in ('PAYMENT','REFUND') then participant='PAYER' and seller is not null and amount_minor is not null
    else seller is null and amount_minor is null end),
  check (kind='SUBSCRIPTION' or (entitlement is null and remaining is null)),
  check (kind='LEVEL' or level_label is null)
);

-- phub:reviewed-new-table-index -- empty projection, tenant and station precede all lookups.
create index customer_card_reference on integration.customer_card_facts (tenant_id,station_id,lower(ref));
alter table integration.customer_card_facts enable row level security;
alter table integration.customer_card_facts force row level security;
create policy customer_card_facts_tenant on integration.customer_card_facts
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Pick the latest revision BEFORE checking the source, so a revocation never resurrects an old fact.
create view integration.customer_card_current with (security_invoker=true,security_barrier=true) as
select f.* from (
  select distinct on (tenant_id,station_id,user_id,kind,object_id) *
  from integration.customer_card_facts
  order by tenant_id,station_id,user_id,kind,object_id,revision desc
) f
join integration.customer_links l on (l.tenant_id,l.station_id,l.source_id,l.user_id) =
 (f.tenant_id,f.station_id,f.source_id,f.user_id) and l.state='LINKED'
join identity.users u on u.tenant_id=f.tenant_id and u.id=f.user_id and u.status='ACTIVE'
where not exists (select 1 from integration.customer_facts x
 where (x.tenant_id,x.station_id,x.source_id,x.object_id,x.participant)=
 (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant) and x.candidate_id<>f.user_id);
