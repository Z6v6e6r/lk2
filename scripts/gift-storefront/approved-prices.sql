-- Optional upgrade for the isolated gift04 database after control-100 and operator.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$
begin
  if current_database() <> 'gift04' or to_regnamespace('pilot') is not null then
    raise exception 'SALES_DATABASE_REQUIRED';
  end if;
end $$;
lock table gift04.orders, gift06.checkout, gift04.operator_actions in access exclusive mode;
do $$
begin
  if (select count(*) from pg_constraint where contype='c' and convalidated
      and (conrelid,conname) in (('gift04.orders'::regclass,'orders_amount_minor_check'),
                               ('gift06.checkout'::regclass,'checkout_amount_minor_check'))
      and pg_get_constraintdef(oid)='CHECK (((amount_minor = 10000) OR ((amount_minor >= 500000) AND (amount_minor <= 100000000))))') <> 2
    or not exists(select from pg_constraint where contype='c' and convalidated
      and conrelid='gift04.operator_actions'::regclass and conname='operator_actions_amount_minor_check'
      and pg_get_constraintdef(oid)='CHECK ((amount_minor > 1000))') then
    raise exception 'UNEXPECTED_AMOUNT_CONSTRAINT';
  end if;
end $$;
alter table gift04.orders drop constraint orders_amount_minor_check,
  add constraint orders_amount_minor_check check(amount_minor between 1000 and 100000000);
alter table gift06.checkout drop constraint checkout_amount_minor_check,
  add constraint checkout_amount_minor_check check(amount_minor between 1000 and 100000000);
alter table gift04.operator_actions drop constraint operator_actions_amount_minor_check,
  add constraint operator_actions_amount_minor_check check(amount_minor between 1000 and 100000000);
commit;
