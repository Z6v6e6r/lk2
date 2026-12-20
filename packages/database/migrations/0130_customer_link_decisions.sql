-- CL-01. Only the trusted evidence verifier may insert attestations.
-- Never grant the command receiver INSERT or UPDATE on customer_link_proofs.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_link_proofs (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  station_id uuid not null,
  source_id uuid not null,
  action text not null check (action in ('confirm','revoke')),
  version integer not null check (version > 0),
  candidate_id uuid not null,
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > verified_at and expires_at <= verified_at + interval '1 day'),
  primary key (tenant_id, id),
  foreign key (tenant_id, station_id, source_id)
    references integration.customer_links (tenant_id, station_id, source_id),
  foreign key (tenant_id, candidate_id) references identity.users (tenant_id, id)
);

-- A receipt contains no profile or command body. Its fingerprint includes the operator.
create table integration.customer_link_receipts (
  tenant_id uuid not null,
  command_key uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  proof_id uuid not null,
  result_version integer not null check (result_version > 0),
  created_at timestamptz not null default now(),
  primary key (tenant_id, command_key),
  unique (tenant_id, proof_id),
  foreign key (tenant_id, proof_id) references integration.customer_link_proofs (tenant_id, id)
);

alter table integration.customer_link_proofs enable row level security;
alter table integration.customer_link_proofs force row level security;
create policy customer_proofs_tenant on integration.customer_link_proofs
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_link_receipts enable row level security;
alter table integration.customer_link_receipts force row level security;
create policy customer_receipts_tenant on integration.customer_link_receipts
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
