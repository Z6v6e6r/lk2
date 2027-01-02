-- D10 test composition. Keep unresolved intents across re-authentication and rollback.
-- No session, grant, contact value or provider payload is persisted.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.open_seat_intents (
  tenant_id uuid not null,
  actor_id uuid not null,
  station_id uuid not null,
  game_day date not null,
  game_id uuid not null,
  operation_key uuid not null,
  intent text not null check (intent in ('apply','acceptInvite')),
  roster_version integer not null check (roster_version>0),
  seat smallint not null check (seat between 1 and 4),
  interval_id uuid not null,
  quote_id uuid not null,
  receipt_contact_id uuid not null,
  terms_version integer not null check (terms_version>0),
  price_version integer not null check (price_version>0),
  accepted_amount_minor integer not null check (accepted_amount_minor between 1 and 10000000),
  application_id uuid,
  application_version integer check (application_version>0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,operation_key),
  unique (tenant_id,actor_id,game_id),
  unique (tenant_id,quote_id),
  check ((intent='acceptInvite')=(application_id is not null)
    and (intent='acceptInvite')=(application_version is not null)),
  foreign key (tenant_id,actor_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  foreign key (tenant_id,game_id) references games.open_rosters(tenant_id,game_id),
  foreign key (tenant_id,quote_id,interval_id,actor_id) references games.sale_quotes(tenant_id,id,interval_id,payer_id),
  foreign key (tenant_id,receipt_contact_id) references profile.contacts(tenant_id,id),
  foreign key (tenant_id,game_id,application_id,actor_id,seat)
    references games.open_applications(tenant_id,game_id,id,player_id,seat)
);

alter table games.open_seat_intents enable row level security;
alter table games.open_seat_intents force row level security;
create policy open_seat_intent_read on games.open_seat_intents for select
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date);
create policy open_seat_intent_append on games.open_seat_intents for insert
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid
    and station_id=nullif(current_setting('app.open_station_id',true),'')::uuid
    and game_day=nullif(current_setting('app.open_day',true),'')::date
    and exists (
      select 1 from games.games g
      join games.sale_bookings b on b.tenant_id=g.tenant_id and b.id=g.booking_id
      where g.tenant_id=open_seat_intents.tenant_id and g.id=open_seat_intents.game_id
        and g.station_id=open_seat_intents.station_id and b.interval_id=open_seat_intents.interval_id
        and (g.starts_at at time zone 'Europe/Moscow')::date=open_seat_intents.game_day)
    and exists (
      select 1 from profile.contacts c where c.tenant_id=open_seat_intents.tenant_id
        and c.id=open_seat_intents.receipt_contact_id and c.user_id=open_seat_intents.actor_id));
