-- phub:reviewed-new-table-index
set local lock_timeout = '2s';

create table gift_certificates.checkout_openings (
  tenant_id uuid not null references identity.tenants(id),
  id uuid not null,
  design_id uuid not null,
  design_key text not null,
  design_title text not null,
  opened_at timestamptz not null default now(),
  primary key (tenant_id, id)
);

create index gift_certificate_checkout_openings_period_idx
  on gift_certificates.checkout_openings (tenant_id, opened_at);

alter table gift_certificates.checkout_openings enable row level security;
alter table gift_certificates.checkout_openings force row level security;

create policy gift_certificate_checkout_openings_tenant_isolation
  on gift_certificates.checkout_openings
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

alter table gift_certificates.orders add column analytics_opening_id uuid;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'phub_runtime') then
    grant select, insert on gift_certificates.checkout_openings to phub_runtime;
  end if;
end $$;
