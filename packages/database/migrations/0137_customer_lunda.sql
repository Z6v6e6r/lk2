-- CL-06. Read models only. The scheduling owner is the only sender of block commands.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_lunda_pages (
  tenant_id uuid not null references identity.tenants(id),
  station_id uuid not null,
  account_id uuid not null,
  page_id uuid not null,
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,station_id,account_id,page_id)
);

create table integration.customer_lunda_cursors (
  tenant_id uuid not null references identity.tenants(id),
  station_id uuid not null,
  account_id uuid not null,
  position timestamptz not null,
  advanced_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,station_id,account_id)
);

create table integration.customer_lunda_orders (
  tenant_id uuid not null,
  station_id uuid not null,
  account_id uuid not null,
  booking_hash text not null check (booking_hash ~ '^[0-9a-f]{64}$'),
  object_id uuid not null,
  source_id uuid not null,
  temporary boolean not null,
  updated_at timestamptz not null,
  observed_at timestamptz not null default clock_timestamp(),
  payment_state text not null check (payment_state in ('CANCELLED','PAID','DEPOSIT','OVERPAYMENT','NOT_PAID')),
  slots jsonb not null check (jsonb_typeof(slots)='array' and jsonb_array_length(slots)<=24),
  paid_minor bigint check (paid_minor>=0),
  refunded_minor bigint check (refunded_minor>=0 and refunded_minor<=paid_minor),
  net_minor bigint check (net_minor>=0),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  primary key (tenant_id,station_id,account_id,booking_hash,updated_at),
  unique (tenant_id,object_id,updated_at),
  foreign key (tenant_id,station_id,source_id) references integration.customer_links(tenant_id,station_id,source_id),
  check (payment_state='CANCELLED' or jsonb_array_length(slots)>0),
  check ((paid_minor is null and refunded_minor is null) or (paid_minor is not null and refunded_minor is not null
    and net_minor is not null and net_minor=paid_minor-refunded_minor))
);

-- phub:reviewed-new-table-index -- scoped history on the empty table.
create index customer_lunda_by_source on integration.customer_lunda_orders
  (tenant_id,station_id,source_id,updated_at desc,object_id);
alter table integration.customer_lunda_orders enable row level security;
alter table integration.customer_lunda_orders force row level security;
create policy customer_lunda_orders_scope on integration.customer_lunda_orders
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_lunda_pages enable row level security;
alter table integration.customer_lunda_pages force row level security;
create policy customer_lunda_pages_scope on integration.customer_lunda_pages
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_lunda_cursors enable row level security;
alter table integration.customer_lunda_cursors force row level security;
create policy customer_lunda_cursors_scope on integration.customer_lunda_cursors
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
