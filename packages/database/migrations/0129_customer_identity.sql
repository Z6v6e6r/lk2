-- CL-01. Evidence only. Never used to authenticate a user or grant access to another player.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_sources (
  tenant_id uuid not null references identity.tenants(id),
  id uuid not null default gen_random_uuid(),
  provider text not null check (provider in ('VIVA','LUNDA')),
  account text not null check (account ~ '^[A-Za-z0-9_.:-]{1,96}$'),
  kind text not null check (kind in ('PROFILE','GUEST')),
  external_id text not null check (external_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  primary key (tenant_id, id),
  unique (tenant_id, provider, account, kind, external_id)
);

-- A station can resolve its own facts only. A guest has a stable source UUID and no login.
create table integration.customer_links (
  tenant_id uuid not null,
  source_id uuid not null,
  station_id uuid not null,
  state text not null default 'GUEST' check (state in ('GUEST','REVIEW','LINKED','REVOKED')),
  user_id uuid,
  version integer not null default 1 check (version > 0),
  proof_id uuid,
  changed_at timestamptz not null default now(),
  primary key (tenant_id, station_id, source_id),
  foreign key (tenant_id, source_id) references integration.customer_sources(tenant_id, id),
  foreign key (tenant_id, user_id) references identity.users(tenant_id, id),
  check ((state = 'LINKED') = (user_id is not null)),
  check ((state in ('LINKED','REVOKED')) = (proof_id is not null))
);

-- phub:reviewed-new-table-index -- new empty table, scoped history and queue reads.
create index customer_links_by_card on integration.customer_links
  (tenant_id, station_id, state, user_id, source_id);

create table integration.customer_facts (
  tenant_id uuid not null,
  station_id uuid not null,
  source_id uuid not null,
  object_id uuid not null,
  participant text not null check (participant in ('LOGIN_ACTOR','PLAYER','PAYER','BENEFICIARY')),
  candidate_id uuid,
  unique nulls not distinct (tenant_id, station_id, source_id, object_id, participant, candidate_id),
  foreign key (tenant_id, station_id, source_id)
    references integration.customer_links(tenant_id, station_id, source_id),
  foreign key (tenant_id, candidate_id) references identity.users(tenant_id, id)
);

create table integration.customer_imports (
  tenant_id uuid not null references identity.tenants(id),
  batch_id uuid not null,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  next_row integer not null default 0 check (next_row >= 0),
  primary key (tenant_id, batch_id)
);

alter table integration.customer_sources enable row level security;
alter table integration.customer_sources force row level security;
create policy customer_sources_tenant on integration.customer_sources
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_links enable row level security;
alter table integration.customer_links force row level security;
create policy customer_links_tenant on integration.customer_links
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_facts enable row level security;
alter table integration.customer_facts force row level security;
create policy customer_facts_tenant on integration.customer_facts
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_imports enable row level security;
alter table integration.customer_imports force row level security;
create policy customer_imports_tenant on integration.customer_imports
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
