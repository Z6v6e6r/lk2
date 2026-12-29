-- Dedicated sales DB after service.sql. Existing orders have no reliable opening attribution.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
do $$ begin
  if current_database()='gift106' or to_regnamespace('pilot') is not null or
     to_regclass('gift04.service_facts') is null then raise exception 'SALES_DATABASE_REQUIRED'; end if;
end $$;
create table if not exists gift06.form_openings (
 tenant_id uuid not null,
 opening_hash text not null check(opening_hash ~ '^[0-9a-f]{64}$'),
 design_key text not null,
 design_title text not null,
 opened_at timestamptz not null default clock_timestamp(),
 primary key (tenant_id,opening_hash)
);
create index if not exists form_opened on gift06.form_openings(tenant_id,opened_at);
alter table gift06.form_openings enable row level security;
alter table gift06.form_openings force row level security;
drop policy if exists tenant on gift06.form_openings;
create policy tenant on gift06.form_openings using(tenant_id=nullif(current_setting('gift04.tenant',true),'')::uuid);
alter table gift06.checkout add column if not exists opening_hash text,
 add column if not exists design_key text, add column if not exists design_title text;
-- No FK to analytics. An offline browser or a delayed event must not block payment.
grant select,insert(tenant_id,opening_hash,design_key,design_title) on gift06.form_openings to gift06;
grant insert(opening_hash,design_key,design_title) on gift06.checkout to gift06;
commit;
