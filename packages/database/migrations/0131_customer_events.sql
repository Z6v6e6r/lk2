-- CL-03. Derived timeline only. No raw diagnostics, free text, payment details or session credentials.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_events (
  tenant_id uuid not null references identity.tenants(id),
  station_id uuid not null,
  id uuid not null,
  ordinal bigint not null check (ordinal > 0),
  schema_version integer not null check (schema_version = 1),
  source text not null check (source in ('NODE_RED','LK2_API','CUP','WORKER')),
  source_event_id uuid not null,
  operation_id uuid not null,
  request_id uuid not null,
  actor_id uuid not null,
  requester_id uuid not null,
  object_type text not null check (object_type in ('QUOTE','BOOKING','PAYMENT')),
  object_id uuid not null,
  object_version integer not null check (object_version > 0),
  channel text not null check (channel in ('LK1','WIDGET','LK2_WEB','IOS','ANDROID','CUP','WORKER')),
  app_version text not null check (app_version ~ '^(UNKNOWN|[0-9]{1,4}([.][0-9]{1,4}){2})$'),
  event_type text not null,
  code text not null,
  occurred_at timestamptz(3) not null,
  received_at timestamptz(3) not null,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  operation_digest text not null check (operation_digest ~ '^[a-f0-9]{64}$'),
  primary key (tenant_id, id),
  unique (tenant_id, source, source_event_id),
  unique (tenant_id, station_id, ordinal),
  unique (tenant_id, station_id, id, object_id),
  foreign key (tenant_id, actor_id) references identity.users(tenant_id, id),
  foreign key (tenant_id, requester_id) references identity.users(tenant_id, id),
  check (isfinite(occurred_at) and isfinite(received_at) and occurred_at <= received_at),
  check (
    (event_type = 'ATTEMPT' and code = 'STARTED') or
    (event_type = 'FAILURE' and code in ('TECHNICAL','OUTCOME_UNKNOWN')) or
    (event_type = 'DECISION' and (
      (object_type = 'QUOTE' and code in ('ACTIVE_SERVICES_LIMIT_REACHED','DISCOUNT_APPLIED')) or
      (object_type = 'BOOKING' and code in ('BOOKED','CANCELLED','SLOT_TAKEN','INVALID_INPUT')) or
      (object_type = 'PAYMENT' and code in ('PAID','BANK_DECLINED'))
    ))
  )
);

-- phub:reviewed-new-table-index -- all indexes are on new, empty tables.
create index customer_event_operation on integration.customer_events (tenant_id, operation_id);
create unique index customer_event_attempt on integration.customer_events (tenant_id, operation_id, request_id)
  where event_type = 'ATTEMPT';
create unique index customer_event_decision on integration.customer_events (tenant_id, operation_id, object_version)
  where event_type = 'DECISION';
create index customer_event_timeline on integration.customer_events
  (tenant_id, station_id, occurred_at desc, id desc);

-- Bind each participant to a specific CL-01 fact. Reads must also check its current station link.
create table integration.customer_event_subjects (
  tenant_id uuid not null,
  station_id uuid not null,
  event_id uuid not null,
  object_id uuid not null,
  source_id uuid not null,
  participant text not null check (participant in ('LOGIN_ACTOR','PLAYER','PAYER')),
  user_id uuid not null,
  primary key (tenant_id, station_id, event_id, user_id, participant),
  foreign key (tenant_id, station_id, event_id, object_id)
    references integration.customer_events(tenant_id, station_id, id, object_id),
  foreign key (tenant_id, station_id, source_id, object_id, participant, user_id)
    references integration.customer_facts(tenant_id, station_id, source_id, object_id, participant, candidate_id)
);

create index customer_event_card on integration.customer_event_subjects
  (tenant_id, station_id, user_id, event_id);

alter table integration.customer_events enable row level security;
alter table integration.customer_events force row level security;
create policy customer_events_tenant on integration.customer_events
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_event_subjects enable row level security;
alter table integration.customer_event_subjects force row level security;
create policy customer_event_subjects_tenant on integration.customer_event_subjects
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
