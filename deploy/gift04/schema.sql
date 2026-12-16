-- Only in a dedicated sales database. No grants to the pilot or to the public API.
begin;
set local lock_timeout='3s';
do $$ begin
 if current_database()='gift106' or to_regnamespace('pilot') is not null then
   raise exception 'PILOT_FORBIDDEN';
 end if;
end $$;
create schema gift04;
revoke all on schema gift04 from public;
create table gift04.orders(
 tenant_id uuid not null, order_id uuid primary key, unique(tenant_id,order_id),
 amount_minor integer not null check(amount_minor between 500000 and 100000000),
 currency text not null default 'RUB' check(currency='RUB'),
 profile_sha text not null, sealed_email bytea not null, created_at timestamptz not null default clock_timestamp(),
 bank_id uuid unique, sealed_form bytea, checked_at timestamptz,
 payment_status text not null default 'PENDING' check(payment_status in ('PENDING','PAID','DECLINED','CANCELLED','REFUNDED')),
 refunded_minor integer not null default 0 check(refunded_minor between 0 and amount_minor),
 refund_hold boolean not null default false, redemption_reserved boolean not null default false,
 check(not (refund_hold and redemption_reserved)),
 request_id uuid not null unique default gen_random_uuid(), claimed_at timestamptz,
 basket_sha text, sends integer not null default 0 check(sends between 0 and 3),
 receipt_status text not null default 'PENDING' check(receipt_status in ('PENDING','UNKNOWN','QUEUED','VERIFIED')),
 receipt_id text unique check(receipt_id ~ '^[0-9a-f]{32}$'), fd text, fp text, unique(fd,fp),
 issuance_status text not null default 'PENDING' check(issuance_status in ('PENDING','ISSUED','HOLD')),
 certificate_id uuid unique, reason text not null default 'REGISTRATION_CLAIMED' check(reason ~ '^[A-Z_]{2,64}$'),
 version integer not null default 1, failures integer not null default 0,
 due_at timestamptz not null default clock_timestamp()+interval '30 seconds',
 check((payment_status='REFUNDED')=(refunded_minor>0)),
 check(payment_status='PENDING' or bank_id is not null),
 check((receipt_status='PENDING')=(claimed_at is null)),
 check((receipt_id is not null)=(receipt_status in ('QUEUED','VERIFIED'))),
 check((fd is not null)=(receipt_status='VERIFIED') and (fp is not null)=(receipt_status='VERIFIED')),
 check(certificate_id is null or receipt_status='VERIFIED'),
 check(issuance_status<>'ISSUED' or (certificate_id is not null and payment_status='PAID' and not refund_hold))
);
create index orders_due on gift04.orders(tenant_id,due_at,order_id);
create table gift04.certificates(
 tenant_id uuid not null, order_id uuid primary key, certificate_id uuid not null unique,
 issued_at timestamptz not null default clock_timestamp(),
 code_hmac text unique not null check(code_hmac ~ '^[0-9a-f]{64}$'), sealed_code bytea not null,
 foreign key(tenant_id,order_id) references gift04.orders(tenant_id,order_id),
 unique(tenant_id,order_id,certificate_id)
);
alter table gift04.orders add foreign key(tenant_id,order_id,certificate_id)
 references gift04.certificates(tenant_id,order_id,certificate_id);
create table gift04.events(
 tenant_id uuid not null, order_id uuid not null, version integer not null,
 event_id uuid primary key, occurred_at timestamptz not null, payload jsonb not null,
 unique(tenant_id,order_id,version),
 foreign key(tenant_id,order_id) references gift04.orders(tenant_id,order_id)
);
-- Consumer offsets belong to GIFT-01. Read by order and version, never by wall clock.
do $$ declare t text; begin
 foreach t in array array['orders','certificates','events'] loop
  execute format('alter table gift04.%I enable row level security',t);
  execute format('alter table gift04.%I force row level security',t);
  execute format('create policy scoped on gift04.%I using (tenant_id=nullif(current_setting(''gift04.tenant'',true),'''')::uuid)',t);
 end loop;
end $$;
create function gift04.guard() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if (old.tenant_id,old.order_id,old.amount_minor,old.currency,old.profile_sha,old.sealed_email,old.request_id)
   is distinct from (new.tenant_id,new.order_id,new.amount_minor,new.currency,new.profile_sha,new.sealed_email,new.request_id)
   or (old.bank_id is not null and old.bank_id is distinct from new.bank_id)
   or (old.claimed_at is not null and old.claimed_at is distinct from new.claimed_at)
   or (old.basket_sha is not null and old.basket_sha is distinct from new.basket_sha)
   or old.sends>new.sends or (old.refund_hold and not new.refund_hold)
   or (new.refund_hold and new.receipt_status<>'VERIFIED')
   or (old.receipt_id is not null and old.receipt_id is distinct from new.receipt_id)
   or (old.fd is not null and (old.fd,old.fp) is distinct from (new.fd,new.fp))
   or (old.certificate_id is not null and old.certificate_id is distinct from new.certificate_id)
   or new.refunded_minor<old.refunded_minor
   or (old.payment_status='PAID' and new.payment_status not in ('PAID','REFUNDED'))
   or (not old.redemption_reserved and new.redemption_reserved and
      (new.issuance_status<>'ISSUED' or new.checked_at is null or
      clock_timestamp() not between new.checked_at and new.checked_at+interval '60 seconds'))
 then raise exception 'UNSAFE_TRANSITION'; end if;
 if new.refund_hold then new.issuance_status:='HOLD'; end if;
 if ((new.reason='DEPOSIT_CONFIRMED' and old.certificate_id is not null) or new.checked_at is not distinct from old.checked_at)
    and (to_jsonb(new)-'checked_at'-'due_at')=(to_jsonb(old)-'checked_at'-'due_at') then
   return new;
 end if;
 new.version:=old.version+1;
 if old.redemption_reserved<>new.redemption_reserved then
  new.reason:=case when new.redemption_reserved then 'REDEMPTION_RESERVED' else 'RESERVATION_RELEASED' end;
 elsif new.refund_hold<>old.refund_hold then new.reason:='REFUND_HOLD_CHANGED'; end if;
 return new;
end $$;
create trigger guard before update on gift04.orders for each row execute function gift04.guard();
create function gift04.journal() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare eid uuid:=gen_random_uuid(); ts timestamptz:=clock_timestamp();
begin
 if tg_op='UPDATE' and new.version=old.version then return null; end if;
 insert into gift04.events values(new.tenant_id,new.order_id,new.version,eid,ts,
 jsonb_build_object('eventId',eid,'tenantId',new.tenant_id,'orderId',new.order_id,'version',new.version,
 'occurredAt',ts,'amountMinor',new.amount_minor,'currency',new.currency,'paymentStatus',new.payment_status,
 'receiptStatus',new.receipt_status,'issuanceStatus',new.issuance_status,'certificateId',new.certificate_id,
 'reason',new.reason,'refundedMinor',new.refunded_minor,'refundHold',new.refund_hold,
 'redemptionReserved',new.redemption_reserved));
 return null;
end $$;
revoke all on function gift04.journal(),gift04.guard() from public;
create trigger journal after insert or update on gift04.orders for each row execute function gift04.journal();
-- Read model for GIFT-01. No credentials, fiscal identifiers, redirect URLs or buyer data.
create view gift04.registry with (security_invoker=true,security_barrier=true) as
 select tenant_id,order_id,version,event_id,occurred_at,payload
 from gift04.events e where not exists(
   select 1 from gift04.events later
   where later.tenant_id=e.tenant_id and later.order_id=e.order_id and later.version>e.version
 );
commit;
