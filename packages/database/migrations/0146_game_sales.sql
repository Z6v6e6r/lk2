-- Pilot V1 expand only. Keep the existing game, audit inbox/outbox and legacy payments intact.
-- Roll back by disabling new admissions, then drain in-flight orders under their original owner.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Required for exact, concurrent UUID equality + half-open interval exclusion.
-- Confirm availability and installation rights in the separate environment rehearsal.
create extension if not exists btree_gist;

create table games.sale_resources (
  tenant_id uuid not null references identity.tenants(id),
  court_id uuid not null,
  station_id uuid not null,
  time_zone text not null check (length(time_zone) between 1 and 64),
  mapping_version integer not null check (mapping_version > 0),
  enabled boolean not null default false,
  primary key (tenant_id, court_id),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  unique (tenant_id, station_id, court_id)
);

-- Store the immutable published references, never bank credentials or receipt contacts.
create table games.sale_profiles (
  tenant_id uuid not null references identity.tenants(id),
  profile_id uuid not null,
  profile_version integer not null check (profile_version > 0),
  station_id uuid not null,
  seller_id uuid not null,
  seller_kind text not null check (seller_kind in ('legal_entity','individual_entrepreneur')),
  service_id uuid not null,
  service_version integer not null check (service_version > 0),
  environment text not null check (environment in ('test','production')),
  channel text not null check (channel = 'lk2_web'),
  valid_from timestamptz not null,
  valid_until timestamptz not null check (valid_until > valid_from),
  acquiring_route_id uuid not null,
  fiscal_route_id uuid not null,
  fiscal_issuer text not null check (fiscal_issuer in ('bank','direct')),
  fiscal_policy_version integer not null check (fiscal_policy_version > 0),
  revoked_at timestamptz,
  primary key (tenant_id, profile_id, profile_version),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  unique (tenant_id, station_id, service_id, service_version, profile_id, profile_version),
  exclude using gist (tenant_id with =, station_id with =, service_id with =,
    service_version with =, environment with =, tstzrange(valid_from,valid_until,'[)') with &&)
    where (revoked_at is null)
);

create table games.sale_intervals (
  tenant_id uuid not null,
  id uuid not null,
  station_id uuid not null,
  court_id uuid not null,
  service_id uuid not null,
  service_version integer not null check (service_version > 0),
  category_id uuid not null,
  direction_id uuid not null,
  pool_version integer not null check (pool_version > 0),
  mapping_version integer not null check (mapping_version > 0),
  price_version integer not null check (price_version > 0),
  amount_minor integer not null check (amount_minor between 1 and 10000000),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  archived_at timestamptz,
  primary key (tenant_id,id),
  unique (tenant_id, id, court_id, starts_at, ends_at),
  unique (tenant_id, id, station_id, service_id, service_version, amount_minor),
  unique (tenant_id, court_id, service_id, pool_version, starts_at, ends_at),
  foreign key (tenant_id,station_id,court_id) references games.sale_resources(tenant_id,station_id,court_id)
);

create table games.sale_protection (
  tenant_id uuid not null,
  interval_id uuid not null,
  revision integer not null check (revision > 0),
  evidence_id uuid not null,
  mode text not null check (mode = 'PREBLOCKED'),
  state text not null check (state in ('PENDING','VERIFIED','UNKNOWN','CONFLICT','LOST')),
  verified_at timestamptz not null,
  valid_until timestamptz not null check (valid_until > verified_at),
  primary key (tenant_id,interval_id,revision),
  foreign key (tenant_id,interval_id) references games.sale_intervals(tenant_id,id)
);

create table games.sale_quotes (
  tenant_id uuid not null,
  id uuid not null,
  payer_id uuid not null,
  interval_id uuid not null,
  protection_revision integer not null,
  station_id uuid not null,
  service_id uuid not null,
  service_version integer not null,
  profile_id uuid not null,
  profile_version integer not null,
  amount_minor integer not null,
  currency text not null check (currency='RUB'),
  terms_version integer not null check (terms_version>0),
  expires_at timestamptz not null,
  primary key (tenant_id,id),
  unique (tenant_id,id,interval_id,payer_id),
  unique (tenant_id,id,payer_id,amount_minor),
  foreign key (tenant_id,payer_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,interval_id,protection_revision) references games.sale_protection(tenant_id,interval_id,revision),
  foreign key (tenant_id,interval_id,station_id,service_id,service_version,amount_minor)
    references games.sale_intervals(tenant_id,id,station_id,service_id,service_version,amount_minor),
  foreign key (tenant_id,station_id,service_id,service_version,profile_id,profile_version)
    references games.sale_profiles(tenant_id,station_id,service_id,service_version,profile_id,profile_version)
);

-- Desk and user holds use the same physical capacity. Time alone never releases an unknown payment.
create table games.sale_bookings (
  tenant_id uuid not null,
  id uuid not null,
  hold_id uuid not null,
  interval_id uuid not null,
  court_id uuid not null,
  source text not null check (source in ('desk','customer')),
  quote_id uuid,
  payer_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  blocked_until timestamptz not null check (blocked_until >= ends_at),
  expires_at timestamptz not null,
  revision integer not null default 1 check (revision>0),
  state text not null check (state in ('held','payment_pending','unknown','confirmed','review','released','completed')),
  primary key (tenant_id,id),
  unique (tenant_id,hold_id),
  unique (tenant_id,quote_id),
  unique (tenant_id,id,quote_id,payer_id),
  check ((source='desk' and quote_id is null and payer_id is null) or
         (source='customer' and quote_id is not null and payer_id is not null)),
  foreign key (tenant_id,interval_id,court_id,starts_at,ends_at)
    references games.sale_intervals(tenant_id,id,court_id,starts_at,ends_at),
  foreign key (tenant_id,quote_id,interval_id,payer_id) references games.sale_quotes(tenant_id,id,interval_id,payer_id),
  exclude using gist (tenant_id with =, court_id with =, tstzrange(starts_at,blocked_until,'[)') with &&)
    where (state <> 'released')
);

create table games.sale_orders (
  tenant_id uuid not null,
  id uuid not null,
  game_id uuid not null,
  booking_id uuid not null,
  quote_id uuid not null,
  payer_id uuid not null,
  receipt_contact_id uuid not null,
  amount_minor integer not null,
  captured_minor integer not null default 0,
  refund_reserved_minor integer not null default 0,
  refunded_minor integer not null default 0,
  revision integer not null default 1 check (revision>0),
  primary key (tenant_id,id),
  unique (tenant_id,game_id),
  unique (tenant_id,booking_id),
  unique (tenant_id,id,amount_minor),
  check (captured_minor in (0,amount_minor) and refunded_minor>=0 and refund_reserved_minor>=0 and
    refunded_minor+refund_reserved_minor<=captured_minor),
  -- The admission transaction must bind the game time, organizer and court to this booking
  -- and verify the receipt contact is currently verified and owned by this payer.
  foreign key (tenant_id,game_id) references games.games(tenant_id,id),
  foreign key (tenant_id,receipt_contact_id) references profile.contacts(tenant_id,id),
  foreign key (tenant_id,booking_id,quote_id,payer_id) references games.sale_bookings(tenant_id,id,quote_id,payer_id),
  foreign key (tenant_id,quote_id,payer_id,amount_minor) references games.sale_quotes(tenant_id,id,payer_id,amount_minor)
);

create table games.sale_attempts (
  tenant_id uuid not null,
  id uuid not null,
  order_id uuid not null,
  amount_minor integer not null,
  merchant_reference uuid not null,
  state text not null check (state in ('registering','registered','registration_unknown','authorized','captured','unknown','declined')),
  primary key (tenant_id,id),
  unique (merchant_reference),
  unique (tenant_id,id,order_id),
  foreign key (tenant_id,order_id,amount_minor) references games.sale_orders(tenant_id,id,amount_minor)
);
-- phub:reviewed-new-table-index
create unique index sale_one_live_attempt on games.sale_attempts(tenant_id,order_id) where state <> 'declined';

create table games.sale_refunds (
  tenant_id uuid not null,
  id uuid not null,
  order_id uuid not null,
  attempt_id uuid not null,
  amount_minor integer not null check (amount_minor between 1 and 10000000),
  revision integer not null default 1 check (revision>0),
  requested_by uuid not null,
  reason text not null check (reason in ('cancellation','overpayment','service_adjustment')),
  decided_by uuid,
  recorded_by uuid,
  verified_by uuid,
  recorded_evidence_id uuid,
  verified_evidence_id uuid,
  state text not null check (state in ('requested','approved','pending','unknown','confirmed','rejected')),
  primary key (tenant_id,id),
  unique (tenant_id,id,order_id),
  -- The command must lock the order and reserve against its captured balance before external work.
  check (decided_by is null or decided_by<>requested_by),
  check ((state='requested')=(decided_by is null)),
  check (state not in ('requested','rejected') or recorded_by is null),
  check ((recorded_evidence_id is null)=(recorded_by is null)),
  check ((verified_evidence_id is null)=(verified_by is null)),
  check (verified_by is null or (recorded_by is not null and verified_by<>recorded_by)),
  check (state<>'confirmed' or (recorded_evidence_id is not null and verified_evidence_id is not null and verified_by is not null)),
  foreign key (tenant_id,attempt_id,order_id) references games.sale_attempts(tenant_id,id,order_id)
);

create table games.sale_documents (
  tenant_id uuid not null,
  id uuid not null,
  order_id uuid not null,
  refund_id uuid,
  kind text not null check (kind in ('prepayment','settlement','refund')),
  state text not null check (state in ('pending','issued','failed','unknown')),
  primary key (tenant_id,id),
  unique nulls not distinct (tenant_id,order_id,kind,refund_id),
  check ((kind='refund')=(refund_id is not null)),
  foreign key (tenant_id,order_id) references games.sale_orders(tenant_id,id),
  foreign key (tenant_id,refund_id,order_id) references games.sale_refunds(tenant_id,id,order_id)
);

create table games.sale_attendance (
  tenant_id uuid not null,
  order_id uuid not null,
  revision integer not null check (revision>0),
  attendance_status text not null check (attendance_status in ('not_marked','present','absent')),
  service_status text not null check (service_status in ('not_provided','provided')),
  recorded_by uuid not null,
  correction_evidence_id uuid,
  check (revision = 1 or correction_evidence_id is not null),
  primary key (tenant_id,order_id,revision),
  foreign key (tenant_id,order_id) references games.sale_orders(tenant_id,id)
);

-- Durable command receipt. Reserve in the same transaction as the state change and audit.outbox_events.
create table games.sale_commands (
  tenant_id uuid not null references identity.tenants(id),
  id uuid not null,
  actor_id uuid not null,
  operation text not null check (length(operation) between 1 and 100),
  key_digest text not null check (key_digest ~ '^[0-9a-f]{64}$'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  aggregate_id uuid not null,
  aggregate_version integer not null check (aggregate_version>0),
  event_id uuid not null,
  primary key (tenant_id,id),
  unique (tenant_id,actor_id,operation,key_digest),
  unique (tenant_id,event_id)
);

do $$
declare
  relation text;
begin
  foreach relation in array array['sale_resources','sale_profiles','sale_intervals','sale_protection',
    'sale_quotes','sale_bookings','sale_orders','sale_attempts','sale_refunds','sale_documents',
    'sale_attendance','sale_commands']
  loop
    execute format('alter table games.%I enable row level security', relation);
    execute format('alter table games.%I force row level security', relation);
    execute format($policy$create policy sale_tenant on games.%I
        using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
        with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$,relation);
  end loop;
end $$;
