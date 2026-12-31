-- D02. Additive only. Existing game-sale V1 tables, endpoints and grants do not change.
-- D07 must lock the roster and CAS its revision. In the SAME transaction write the
-- command receipt (games.sale_commands), audit and outbox. Expiry never frees a pending seat.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.open_rosters (
  tenant_id uuid not null,
  game_id uuid not null,
  booking_id uuid not null,
  organizer_id uuid not null,
  quote_id uuid not null,
  starts_at timestamptz not null,
  closes_at timestamptz not null check (closes_at=starts_at-interval '2 hours'),
  topup_until timestamptz not null check (topup_until=closes_at+interval '15 minutes'),
  revision integer not null check (revision>0),
  seat_versions integer[] not null default array[1,1,1,1] check (
    array_dims(seat_versions) is not distinct from '[1:4]' and
    array_position(seat_versions,null) is null and 0<all(seat_versions)),
  state text not null check (state in ('draft','recruiting','reconciling','topup','confirmed','converted','cancelled')),
  primary key (tenant_id,game_id),
  unique (tenant_id,booking_id),
  unique (tenant_id,game_id,organizer_id),
  unique (tenant_id,game_id,closes_at),
  foreign key (tenant_id,game_id) references games.games(tenant_id,id),
  foreign key (tenant_id,booking_id,quote_id,organizer_id)
    references games.sale_bookings(tenant_id,id,quote_id,payer_id)
);

-- A desk hold, an already sold whole court, or a game for another time is not a split sale.
create function games.check_open_roster_origin() returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from games.games g
      join games.sale_bookings b on b.tenant_id=g.tenant_id and b.id=g.booking_id
      join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id
    where g.tenant_id=new.tenant_id and g.id=new.game_id and g.booking_id=new.booking_id
      and g.payment_mode='SPLIT' and g.capacity=4 and g.organizer_user_id=new.organizer_id
      and g.station_id=q.station_id and g.court_id=b.court_id and g.starts_at=new.starts_at
      and g.starts_at=b.starts_at and g.ends_at=b.ends_at and b.source='customer'
      and b.state not in ('released','completed')
      and not exists (select 1 from games.sale_orders o where o.tenant_id=g.tenant_id
        and (o.booking_id=b.id or o.game_id=g.id))
  ) then raise exception 'OPEN_GAME_ORIGIN_CONFLICT' using errcode='23514'; end if;
  return new;
end $$;
create trigger open_roster_origin before insert or update of tenant_id,game_id,booking_id,organizer_id,quote_id,starts_at
  on games.open_rosters for each row execute function games.check_open_roster_origin();

-- A covered seat is a claim for capacity only. It has no player, attendance or rating.
create table games.open_applications (
  tenant_id uuid not null,
  game_id uuid not null,
  id uuid not null,
  player_id uuid,
  seat smallint check (seat between 1 and 4),
  revision integer not null check (revision>0),
  state text not null check (state in ('queued','invited','held','pending','paid','covered','left','expired')),
  queue_position integer check (queue_position>0),
  closes_at timestamptz not null,
  expires_at timestamptz check (expires_at<=closes_at),
  covered_by uuid,
  coverage_kind text generated always as (case when covered_by is not null then 'topup' end) stored,
  primary key (tenant_id,id),
  unique (tenant_id,game_id,id,player_id,seat),
  foreign key (tenant_id,game_id,closes_at) references games.open_rosters(tenant_id,game_id,closes_at),
  foreign key (tenant_id,player_id) references identity.users(tenant_id,id),
  check ((state='covered')=(player_id is null) and (state='covered')=(covered_by is not null)),
  check ((state='queued')=(queue_position is not null)),
  check ((state in ('invited','held'))=(expires_at is not null)),
  check (state in ('expired','left') or ((state='queued')=(seat is null)))
);
-- phub:reviewed-new-table-index
create unique index open_one_active_player on games.open_applications(tenant_id,game_id,player_id)
  where state not in ('left','expired','covered');
create unique index open_one_active_seat on games.open_applications(tenant_id,game_id,seat)
  where state in ('invited','held','pending','paid','covered');
create index open_coverage_claims on games.open_applications(tenant_id,covered_by) where covered_by is not null;
create unique index open_queue_position on games.open_applications(tenant_id,game_id,queue_position)
  where state='queued';

-- One personal order for the player's application, or a separate consent-bound organizer order.
-- The contact owner, current terms and the exact sum are verified by D06 before insertion.
create table games.open_share_orders (
  tenant_id uuid not null,
  game_id uuid not null,
  id uuid not null,
  kind text not null check (kind in ('seat','topup')),
  payer_id uuid not null,
  application_id uuid,
  seat smallint check (seat between 1 and 4),
  organizer_id uuid generated always as (case when kind='topup' then payer_id end) stored,
  offer_id uuid not null,
  receipt_contact_id uuid not null,
  topup_seats smallint[],
  roster_version integer not null check (roster_version>0),
  terms_version integer not null check (terms_version>0),
  price_version integer not null check (price_version>0),
  amount_minor integer not null check (amount_minor between 1 and 10000000),
  confirmed_conversion boolean not null default false,
  state text not null check (state in ('pending','unknown','declined','captured','partially_refunded','refunded')),
  revision integer not null check (revision>0),
  primary key (tenant_id,id),
  unique (tenant_id,offer_id),
  unique (tenant_id,game_id,id,kind),
  unique (tenant_id,id,payer_id),
  foreign key (tenant_id,receipt_contact_id) references profile.contacts(tenant_id,id),
  foreign key (tenant_id,game_id) references games.open_rosters(tenant_id,game_id),
  foreign key (tenant_id,game_id,organizer_id) references games.open_rosters(tenant_id,game_id,organizer_id),
  foreign key (tenant_id,game_id,application_id,payer_id,seat)
    references games.open_applications(tenant_id,game_id,id,player_id,seat),
  check ((kind='seat')=(application_id is not null) and (kind='seat')=(seat is not null)),
  check ((kind='topup')=(topup_seats is not null)),
  check (topup_seats is null or cardinality(topup_seats) between 1 and 3),
  check (confirmed_conversion=coalesce(cardinality(topup_seats)=3,false))
);
create unique index open_one_order_per_application on games.open_share_orders(tenant_id,application_id)
  where kind='seat' and state<>'declined';
create unique index open_one_topup on games.open_share_orders(tenant_id,game_id)
  where kind='topup' and state<>'declined';
alter table games.open_applications add constraint open_coverage_owner
  foreign key (tenant_id,game_id,covered_by,coverage_kind)
  references games.open_share_orders(tenant_id,game_id,id,kind);

-- Reserve exactly the accepted seats under the same uniqueness constraint as a player.
-- The writer may insert the order and claims in different statements of one transaction.
create function games.check_open_coverage() returns trigger language plpgsql as $coverage$
declare
  owner_id uuid;
  tenant uuid;
  expected smallint[];
  actual smallint[];
begin
  if tg_table_name='open_share_orders' then
    owner_id:=new.id;
    tenant:=new.tenant_id;
  else
    if tg_op='UPDATE' and old.covered_by is not null and
       (new.tenant_id,new.game_id,new.covered_by) is distinct from (old.tenant_id,old.game_id,old.covered_by)
       then raise exception 'OPEN_SEAT_TRANSFER' using errcode='23514'; end if;
    if tg_op='DELETE' then
      owner_id:=old.covered_by;
      tenant:=old.tenant_id;
    else
      owner_id:=new.covered_by;
      tenant:=new.tenant_id;
    end if;
  end if;
  if owner_id is null then return null; end if;
  select topup_seats into expected from games.open_share_orders
    where tenant_id=tenant and id=owner_id and kind='topup' and state<>'declined';
  select array_agg(seat order by seat) into actual from games.open_applications
    where tenant_id=tenant and covered_by=owner_id;
  if expected is distinct from actual then
    raise exception 'OPEN_SEAT_COVERAGE_CONFLICT' using errcode='23514';
  end if;
  return null;
end $coverage$;
create constraint trigger open_order_coverage after insert or update on games.open_share_orders
  deferrable initially deferred for each row when (new.kind='topup')
  execute function games.check_open_coverage();
create constraint trigger open_position_coverage after insert or update or delete on games.open_applications
  deferrable initially deferred for each row execute function games.check_open_coverage();

-- Disclosure is separate from the staff roster. Set app.open_payer_id transaction-locally
-- from the verified payer only. No raw contacts, fiscal payloads or provider URLs here.
create table games.open_share_documents (
  tenant_id uuid not null,
  id uuid not null,
  order_id uuid not null,
  payer_id uuid not null,
  kind text not null check (kind in ('prepayment','settlement','refund')),
  primary key (tenant_id,id),
  foreign key (tenant_id,order_id,payer_id) references games.open_share_orders(tenant_id,id,payer_id)
);
do $$
declare
  relation text;
begin
  foreach relation in array array['open_rosters','open_applications','open_share_orders','open_share_documents']
  loop
    execute format('alter table games.%I enable row level security', relation);
    execute format('alter table games.%I force row level security', relation);
    execute format($policy$create policy open_tenant on games.%I
        using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
        with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$,relation);
  end loop;
end $$;
create policy open_document_payer on games.open_share_documents as restrictive
  using (payer_id=nullif(current_setting('app.open_payer_id',true),'')::uuid)
  with check (payer_id=nullif(current_setting('app.open_payer_id',true),'')::uuid);
