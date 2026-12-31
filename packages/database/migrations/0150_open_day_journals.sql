-- D10 test composition only. Append-only intent references, separate from D07 receipts.
-- Disable the dispatch bindings to roll back. Never drop unresolved intent records.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.open_creation_intents (
  tenant_id uuid not null,
  actor_id uuid not null,
  station_id uuid not null,
  game_day date not null,
  operation_key uuid not null,
  draft_id uuid not null,
  hold_id uuid not null,
  quote_id uuid not null,
  receipt_contact_id uuid not null,
  terms_version integer not null check (terms_version>0),
  accepted_amount_minor integer not null check (accepted_amount_minor between 1 and 10000000),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,operation_key),
  unique (tenant_id,draft_id),
  unique (tenant_id,hold_id),
  foreign key (tenant_id,actor_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  foreign key (tenant_id,hold_id) references games.sale_bookings(tenant_id,hold_id),
  foreign key (tenant_id,quote_id) references games.sale_quotes(tenant_id,id),
  foreign key (tenant_id,receipt_contact_id) references profile.contacts(tenant_id,id)
);
-- phub:reviewed-new-table-index
create index open_creation_intents_by_day on games.open_creation_intents
  (tenant_id,actor_id,station_id,game_day,draft_id);

create table games.open_invite_intents (
  tenant_id uuid not null,
  actor_id uuid not null,
  station_id uuid not null,
  game_day date not null,
  operation_key uuid not null,
  game_id uuid not null,
  roster_version integer not null check (roster_version>0),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  primary key (tenant_id,operation_key),
  unique (tenant_id,game_id,roster_version),
  foreign key (tenant_id,actor_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  foreign key (tenant_id,game_id) references games.open_rosters(tenant_id,game_id),
  check (expires_at>issued_at and expires_at<=issued_at+interval '5 minutes')
);

-- No policy permits an update or deletion, even for the original staff member.
-- The session grant is checked on every read. No session or grant token is stored.
alter table games.open_creation_intents enable row level security;
alter table games.open_creation_intents force row level security;
create policy open_creation_intent_read on games.open_creation_intents for select
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date);
create policy open_creation_intent_append on games.open_creation_intents for insert
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date);

alter table games.open_invite_intents enable row level security;
alter table games.open_invite_intents force row level security;
create policy open_invite_intent_read on games.open_invite_intents for select
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date);
create policy open_invite_intent_append on games.open_invite_intents for insert
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date);
