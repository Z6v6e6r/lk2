-- D07. Only test composition can start a split payment. No provider payloads or credentials.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.open_attempts (
  tenant_id uuid not null,
  order_id uuid not null,
  payer_id uuid not null,
  attempt_id uuid not null,
  bank_id uuid,
  payment_revision integer not null default 0 check (payment_revision>=0),
  detached text check (detached in ('leave','late','cancel')),
  snapshot jsonb not null check (jsonb_typeof(snapshot)='object'),
  primary key (tenant_id,order_id),
  unique (tenant_id,attempt_id),
  unique (tenant_id,bank_id),
  foreign key (tenant_id,order_id,payer_id) references games.open_share_orders(tenant_id,id,payer_id)
);

-- Store the reply separately from audit/outbox. Only the original actor can read a replay.
create table games.open_command_results (
  tenant_id uuid not null,
  command_id uuid not null,
  actor_id uuid not null,
  station_id uuid not null,
  game_id uuid not null,
  response jsonb not null check (jsonb_typeof(response)='object'),
  invitation jsonb check (jsonb_typeof(invitation)='object'),
  primary key (tenant_id,command_id),
  foreign key (tenant_id,command_id) references games.sale_commands(tenant_id,id),
  foreign key (tenant_id,game_id) references games.open_rosters(tenant_id,game_id)
);

alter table games.open_attempts enable row level security;
alter table games.open_attempts force row level security;
create policy open_attempt_tenant on games.open_attempts
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table games.open_command_results enable row level security;
alter table games.open_command_results force row level security;
create policy open_result_actor on games.open_command_results
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid)
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid);

-- Serialize both insertion orders on the same physical capacity. The check is a separate
-- statement after the lock so it sees a committed competing writer at READ COMMITTED.
create function games.guard_split_booking() returns trigger language plpgsql as $$
begin
  perform 1 from games.sale_bookings where tenant_id=new.tenant_id and id=new.booking_id for update;
  if not found then raise exception 'OPEN_BOOKING_MISSING' using errcode='23514'; end if;
  if tg_table_name='sale_orders' then
    if exists (select from games.open_rosters r where r.tenant_id=new.tenant_id
        and (r.booking_id=new.booking_id or r.game_id=new.game_id))
      then raise exception 'OPEN_GAME_ORIGIN_CONFLICT' using errcode='23514'; end if;
  else
    if exists (select from games.sale_orders o where o.tenant_id=new.tenant_id
        and (o.booking_id=new.booking_id or o.game_id=new.game_id))
      then raise exception 'OPEN_GAME_ORIGIN_CONFLICT' using errcode='23514'; end if;
  end if;
  return new;
end $$;
create trigger guard_split_before_whole before insert or update of tenant_id,booking_id,game_id
  on games.sale_orders for each row execute function games.guard_split_booking();
create trigger guard_whole_before_split before insert or update of tenant_id,booking_id,game_id
  on games.open_rosters for each row execute function games.guard_split_booking();
