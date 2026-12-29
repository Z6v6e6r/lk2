-- Additive extension to the dedicated GIFT-04 sales database, never to the pilot.
begin;
set local lock_timeout='3s';
do $$ begin
  if current_database()='gift106' or to_regnamespace('pilot') is not null or to_regclass('gift04.orders') is null then
    raise exception 'SALES_DATABASE_REQUIRED';
  end if;
end $$;
create schema gift06;
revoke all on schema gift06 from public;
create table gift06.checkout (
  tenant_id uuid not null, id uuid not null, owner_hash text not null,
  operation uuid not null, order_id uuid not null unique,
  amount_minor integer not null check(amount_minor between 500000 and 100000000),
  sealed_input bytea not null, created_at timestamptz not null default clock_timestamp(),
  sealed_pdf bytea, certificate_id uuid, delivery text not null default 'PENDING'
    check(delivery in ('PENDING','CLAIMED','SENT','UNKNOWN')),
  attempts integer not null default 0, retry_at timestamptz not null default clock_timestamp(),
  dispatches integer not null default 1, dispatch_at timestamptz not null default clock_timestamp()+interval '30 seconds',
  claimed_at timestamptz, finished_at timestamptz,
  primary key (tenant_id,id), unique(tenant_id,operation),
  foreign key(tenant_id,order_id,certificate_id) references gift04.certificates(tenant_id,order_id,certificate_id),
  check((certificate_id is null)=(sealed_pdf is null)),
  check((sealed_pdf is null)=(delivery='PENDING')),
  check((claimed_at is null)=(delivery='PENDING')),
  check((finished_at is not null)=(delivery in ('SENT','UNKNOWN')))
);
create index pending on gift06.checkout(tenant_id,created_at) where delivery='PENDING';
alter table gift06.checkout enable row level security;
alter table gift06.checkout force row level security;
create policy tenant on gift06.checkout using(tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid);
commit;
