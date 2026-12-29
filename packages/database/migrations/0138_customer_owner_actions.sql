-- CL-05. Owner-prepared one-use offers and private handoff queue. No credentials or contact values.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
create table integration.customer_owner_actions (
  tenant_id uuid not null,
  station_id uuid not null,
  source_id uuid not null,
  user_id uuid not null,
  staff text not null,
  team_id uuid not null,
  plan_id uuid not null,
  kind text not null check (kind in ('CONTACT','CANCEL','MOVE','RESTORE','LEVEL')),
  target_id uuid not null,
  revision integer not null check (revision>0),
  proof_id uuid,
  effects jsonb not null check (jsonb_typeof(effects)='object' and octet_length(effects::text)<=1024),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  primary key (tenant_id,plan_id),
  unique (tenant_id,proof_id),
  foreign key (tenant_id,user_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id,source_id) references integration.customer_links(tenant_id,station_id,source_id),
  foreign key (tenant_id,station_id,staff) references integration.customer_team_members(tenant_id,station_id,staff),
  check ((kind='CONTACT')=(proof_id is not null))
);
create table integration.customer_owner_requests (
  tenant_id uuid not null,
  plan_id uuid not null,
  command_key uuid not null,
  request_id uuid not null default gen_random_uuid(),
  reason text not null check (reason in ('CUSTOMER_REQUEST','CORRECTION')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,plan_id),
  unique (tenant_id,command_key),
  unique (tenant_id,request_id),
  foreign key (tenant_id,plan_id) references integration.customer_owner_actions(tenant_id,plan_id)
);
alter table integration.customer_owner_actions enable row level security;
alter table integration.customer_owner_actions force row level security;
create policy customer_owner_actions_scope on integration.customer_owner_actions
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_owner_requests enable row level security;
alter table integration.customer_owner_requests force row level security;
create policy customer_owner_requests_scope on integration.customer_owner_requests
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
