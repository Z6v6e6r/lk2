-- Apply offline once after schema.sql, before starting the payment-first worker.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$ begin
  if current_database()='gift106' or to_regnamespace('pilot') is not null then
    raise exception 'PILOT_FORBIDDEN';
  end if;
end $$;
lock table gift04.orders in access exclusive mode;
do $$ begin
  if not exists(select from pg_constraint where conrelid='gift04.orders'::regclass
    and conname='orders_check7' and contype='c' and convalidated
    and pg_get_constraintdef(oid)='CHECK (((certificate_id IS NULL) OR (receipt_status = ''VERIFIED''::text)))') then
    raise exception 'UNEXPECTED_ISSUANCE_CONSTRAINT';
  end if;
end $$;
-- Preserve the identity of issued certificates across refunds. Redemption still needs the receipt.
alter table gift04.orders drop constraint orders_check7,
  add constraint certificate_payment check(certificate_id is null or
    (payment_status in ('PAID','REFUNDED') and issuance_status in ('ISSUED','HOLD'))),
  add constraint reservation_receipt check(not redemption_reserved or receipt_status='VERIFIED');
commit;
