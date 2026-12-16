-- Apply once on the sales database before enabling the tagged storefront.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$ begin
  if current_database() <> 'gift04' or to_regnamespace('pilot') is not null then
    raise exception 'SALES_DATABASE_REQUIRED';
  end if;
end $$;
alter table gift06.checkout add column utm_campaign text
  check (utm_campaign ~ '^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$');
grant insert(utm_campaign) on gift06.checkout to gift06;
commit;
