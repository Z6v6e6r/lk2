-- Additive. Roll back by stopping the bot sender and reverting the API. Preserve all receipts.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table notifications.bot_senders (
  tenant_id uuid not null references identity.tenants(id),
  provider text not null check (provider in ('MAX','TELEGRAM')),
  ready_until timestamptz not null,
  primary key (tenant_id, provider)
);

create table notifications.bot_subscriptions (
  tenant_id uuid not null,
  user_id uuid not null,
  provider text not null check (provider in ('MAX','TELEGRAM')),
  binding_hash text check (binding_hash ~ '^[0-9a-f]{64}$'),
  changed_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,user_id,provider),
  foreign key (tenant_id,user_id) references identity.users(tenant_id,id)
);

create table notifications.bot_commands (
  tenant_id uuid not null,
  user_id uuid not null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  provider text not null check (provider in ('MAX','TELEGRAM')),
  enabled boolean not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id,user_id,key_hash),
  foreign key (tenant_id,user_id) references identity.users(tenant_id,id)
);

create table notifications.bot_dispatches (
  tenant_id uuid not null references identity.tenants(id),
  inbox_id uuid not null,
  provider text not null check (provider in ('MAX','TELEGRAM')),
  state text not null check (state in ('RESERVED','SENT','UNKNOWN','REJECTED','SUPPRESSED')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,inbox_id,provider)
);

-- phub:reviewed-new-table-index
create index bot_reserved_age on notifications.bot_dispatches(tenant_id,provider,created_at)
  where state='RESERVED';

do $$
declare
  relation text;
begin
  foreach relation in array array['bot_senders','bot_subscriptions','bot_commands','bot_dispatches']
  loop
    execute format('alter table notifications.%I enable row level security', relation);
    execute format('alter table notifications.%I force row level security', relation);
    execute format($policy$create policy bot_tenant on notifications.%I
        using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
        with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$,relation);
  end loop;
end $$;
