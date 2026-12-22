-- Additive. Immutable rule revisions and membership decisions. No automatic actions.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
create table integration.customer_segments (
 tenant_id uuid not null references identity.tenants(id), station_id uuid not null,
 segment_id uuid not null, version int not null check (version>0),
 name text not null check(length(name) between 1 and 48),
 rule jsonb not null check(jsonb_typeof(rule)='object' and octet_length(rule::text)<=2048),
 archived boolean not null, staff text not null check(staff ~ '^[0-9a-f]{64}$'),
 command_key uuid not null, digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 primary key (tenant_id,station_id,segment_id,version), unique(tenant_id,command_key)
);
create table integration.customer_membership (
 tenant_id uuid not null, station_id uuid not null, segment_id uuid not null, version int not null,
 user_id uuid not null, decision text not null check(decision in ('IN','OUT','UNKNOWN')),
 cause text not null check(cause in ('TIME','FACT','RULE','ARCHIVE','CORRECTION')),
 counts jsonb not null check(jsonb_typeof(counts)='array'),
 as_of date not null, recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,station_id,segment_id,user_id,recorded_at),
 foreign key(tenant_id,station_id,segment_id,version) references integration.customer_segments(tenant_id,station_id,segment_id,version),
 foreign key(tenant_id,user_id) references identity.users(tenant_id,id)
);
-- Independent verification of uninterrupted source coverage. Absence means unknown.
create table integration.customer_coverage (
 tenant_id uuid not null references identity.tenants(id), station_id uuid not null,
 kind text not null check(kind in ('VISIT','BOOKING','PAYMENT','REFUND')),
 since date not null, until_date date not null check(until_date>since),
 primary key(tenant_id,station_id,kind)
);
create table integration.customer_owner_receipts (
 tenant_id uuid not null, request_id uuid not null, step int not null check(step in (1,2)),
 state text not null check((step=1 and state='CLAIMED') or (step=2 and state in ('APPLIED','REJECTED'))),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,request_id,step),
 foreign key(tenant_id,request_id) references integration.customer_owner_requests(tenant_id,request_id)
);
alter table integration.customer_segments enable row level security;
alter table integration.customer_segments force row level security;
create policy customer_segments_scope on integration.customer_segments
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_membership enable row level security;
alter table integration.customer_membership force row level security;
create policy customer_membership_scope on integration.customer_membership
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_coverage enable row level security;
alter table integration.customer_coverage force row level security;
create policy customer_coverage_scope on integration.customer_coverage
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_owner_receipts enable row level security;
alter table integration.customer_owner_receipts force row level security;
create policy customer_owner_receipts_scope on integration.customer_owner_receipts
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
