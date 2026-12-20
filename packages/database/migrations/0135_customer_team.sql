-- CL-05. Private staff directory and local work history. No grants, no contact or message copies.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_team_members (
  tenant_id uuid not null references identity.tenants(id),
  station_id uuid not null,
  staff text not null check (staff ~ '^[0-9a-f]{64}$'),
  team_id uuid not null,
  alias text not null check (alias ~ '^[A-Z][A-Z0-9_-]{1,23}$'),
  active boolean not null default false,
  primary key (tenant_id,station_id,staff),
  unique (tenant_id,station_id,alias)
);

create table integration.customer_team_history (
  tenant_id uuid not null,
  station_id uuid not null,
  user_id uuid not null,
  item_id uuid not null,
  version integer not null check (version>0),
  kind text not null check (kind in ('NOTE','TASK','PREFERENCE')),
  team_id uuid not null,
  visibility text not null check (visibility in ('TEAM','STATION')),
  author text not null,
  actor text not null,
  command_key uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  changed_at timestamptz not null default clock_timestamp(),
  reason text not null,
  category text,
  reference text,
  body text check (length(body) between 1 and 280),
  pin_until timestamptz,
  assignee text,
  due_at timestamptz,
  priority integer check (priority between 1 and 3),
  state text check (state in ('NEW','WORKING','WAITING','DONE','CANCELLED')),
  language text check (language in ('RU','EN')),
  address text check (address in ('FORMAL','INFORMAL')),
  primary key (tenant_id,station_id,item_id,version),
  unique (tenant_id,actor,command_key),
  foreign key (tenant_id,user_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id,actor) references integration.customer_team_members(tenant_id,station_id,staff),
  check (kind='NOTE' or (body is null and pin_until is null)),
  check ((kind='TASK')=(state is not null)),
  check (kind<>'TASK' or (visibility='TEAM' and assignee is not null and due_at is not null and priority is not null)),
  check (kind<>'PREFERENCE' or (visibility='STATION' and language is not null and address is not null and item_id=user_id))
);
-- phub:reviewed-new-table-index -- new empty table only.
create index customer_team_by_client on integration.customer_team_history
 (tenant_id,station_id,user_id,kind,item_id,version desc);
alter table integration.customer_team_members enable row level security;
alter table integration.customer_team_members force row level security;
create policy customer_team_members_scope on integration.customer_team_members
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_team_history enable row level security;
alter table integration.customer_team_history force row level security;
create policy customer_team_history_scope on integration.customer_team_history
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
