-- Aggregate-only snapshots. Never use an old rule decision after the link set changes.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
alter table integration.customer_membership add column link_set text;
create table integration.customer_cohorts (
 tenant_id uuid not null references identity.tenants(id), station_id uuid not null,
 snapshot uuid not null default gen_random_uuid(), as_of date not null, catalog int not null check(catalog>0),
 digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 cause text not null check(cause in ('TIME','FACT','CORRECTION')),
 months jsonb not null check(jsonb_typeof(months)='object'),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,station_id,snapshot)
);
alter table integration.customer_cohorts enable row level security;
alter table integration.customer_cohorts force row level security;
create policy customer_cohorts_scope on integration.customer_cohorts
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
