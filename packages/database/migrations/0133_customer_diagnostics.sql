-- CL-03. Expand only. A server decision is not evidence that the user saw it.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- One opaque receipt per decision. Never persist an authentication token or the raw session id.
-- Keep grants out of the staff reader's privileges.
create table integration.customer_display_grants (
  tenant_id uuid not null,
  station_id uuid not null,
  decision_id uuid not null,
  object_id uuid not null,
  receipt_id uuid not null default gen_random_uuid(),
  session_digest text not null check (session_digest ~ '^[0-9a-f]{64}$'),
  locale text not null check (locale in ('ru-RU','en-US')),
  issued_at timestamptz(3) not null,
  expires_at timestamptz(3) not null,
  primary key (tenant_id, station_id, decision_id, object_id, locale),
  unique (tenant_id, decision_id),
  unique (tenant_id, receipt_id),
  check (isfinite(issued_at) and expires_at = issued_at + interval '15 minutes'),
  foreign key (tenant_id, station_id, decision_id, object_id)
    references integration.customer_events (tenant_id, station_id, id, object_id)
);

-- Append-only acknowledgements. Staff can read this table without access to receipt secrets.
create table integration.customer_displays (
  tenant_id uuid not null,
  station_id uuid not null,
  decision_id uuid not null,
  object_id uuid not null,
  id uuid not null default gen_random_uuid(),
  ordinal bigint not null check (ordinal > 0),
  locale text not null,
  shown_at timestamptz(3) not null check (isfinite(shown_at)),
  primary key (tenant_id, id),
  unique (tenant_id, decision_id),
  unique (tenant_id, station_id, ordinal),
  foreign key (tenant_id, station_id, decision_id, object_id, locale)
    references integration.customer_display_grants (tenant_id, station_id, decision_id, object_id, locale)
);

-- No support text, attachments, contact details or staff credentials.
create table integration.customer_incident_links (
  tenant_id uuid not null,
  station_id uuid not null,
  event_id uuid not null,
  object_id uuid not null,
  ticket_id uuid not null,
  primary key (tenant_id, event_id),
  foreign key (tenant_id, station_id, event_id, object_id)
    references integration.customer_events (tenant_id, station_id, id, object_id),
  foreign key (tenant_id, ticket_id) references support.tickets (tenant_id, id)
);

-- No client linkage. These counts belong to operational diagnostics, never to a customer card.
create table integration.customer_diagnostic_gaps (
  tenant_id uuid not null references identity.tenants(id),
  station_id uuid not null,
  source text not null check (source in ('NODE_RED','LK2_API','CUP','WORKER')),
  source_event_id uuid not null,
  channel text not null check (channel in ('LK1','WIDGET','LK2_WEB','IOS','ANDROID','CUP','WORKER')),
  app_version text not null check (app_version ~ '^(UNKNOWN|[0-9]{1,4}([.][0-9]{1,4}){2})$'),
  reason text not null check (reason in ('UNBOUND','DROPPED','TECHNICAL','OUTCOME_UNKNOWN')),
  observed_at timestamptz(3) not null default clock_timestamp(),
  primary key (tenant_id, source, source_event_id)
);

-- phub:reviewed-new-table-index -- new table, station-scoped loss reporting only.
create index customer_gaps_observed on integration.customer_diagnostic_gaps (tenant_id, station_id, observed_at);

alter table integration.customer_display_grants enable row level security;
alter table integration.customer_display_grants force row level security;
create policy display_grants_tenant on integration.customer_display_grants
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_displays enable row level security;
alter table integration.customer_displays force row level security;
create policy displays_tenant on integration.customer_displays
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_incident_links enable row level security;
alter table integration.customer_incident_links force row level security;
create policy incident_links_tenant on integration.customer_incident_links
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table integration.customer_diagnostic_gaps enable row level security;
alter table integration.customer_diagnostic_gaps force row level security;
create policy diagnostic_gaps_tenant on integration.customer_diagnostic_gaps
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
