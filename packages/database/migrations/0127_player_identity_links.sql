-- One existing PadlHub user UUID is the player. A link grants no access to the owner's session.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table identity.player_identity_links (
  tenant_id uuid not null,
  actor_id uuid not null,
  player_id uuid not null,
  actor_identity_id uuid not null,
  owner_identity_id uuid not null,
  projection_mapping_id uuid not null,
  proof_hash text not null check (proof_hash ~ '^[0-9a-f]{64}$'),
  challenge_id uuid not null,
  session_family_id uuid not null,
  command_key_hash text not null check (command_key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (actor_id <> player_id),
  foreign key (tenant_id, actor_id) references identity.users(tenant_id, id),
  foreign key (tenant_id, player_id) references identity.users(tenant_id, id),
  primary key (tenant_id, challenge_id),
  unique (tenant_id, command_key_hash)
);

-- phub:reviewed-new-table-index -- new empty relation, at most one live pair per participant.
create unique index player_identity_actor_active_idx
  on identity.player_identity_links(tenant_id, actor_id) where revoked_at is null;
-- phub:reviewed-new-table-index -- competing links fail closed.
create unique index player_identity_owner_active_idx
  on identity.player_identity_links(tenant_id, player_id) where revoked_at is null;

alter table identity.player_identity_links enable row level security;
alter table identity.player_identity_links force row level security;
create policy player_identity_links_tenant on identity.player_identity_links
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
