-- Isolated CUP catalog. Keep the legacy sandbox checkout and payment tables unchanged.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$
begin
  if current_database() is distinct from current_setting('gift_catalog.target',true)
     or current_database() in ('postgres','template0','template1','gift04') then
    raise exception 'ISOLATED_CATALOG_REQUIRED';
  end if;
end $$;
lock table gift_certificates.denominations in access exclusive mode;
do $$
begin
  if to_regnamespace('gift04') is not null or to_regnamespace('pilot') is not null or
     not exists(select from pg_constraint where contype='c' and convalidated
       and conrelid='gift_certificates.denominations'::regclass
       and conname='denominations_amount_minor_check'
       and pg_get_constraintdef(oid)='CHECK (((amount_minor >= 10000) AND (amount_minor <= 100000000)))') then
    raise exception 'UNEXPECTED_CATALOG_CONSTRAINT';
  end if;
end $$;
alter table gift_certificates.denominations drop constraint denominations_amount_minor_check,
  add constraint denominations_amount_minor_check check(amount_minor between 1000 and 100000000);
commit;
