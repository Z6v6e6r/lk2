-- CL-08. All writes are append-only under a per-team transaction lock.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table integration.customer_rules (
 tenant_id uuid not null references identity.tenants(id), station_id uuid not null, team_id uuid not null,
 rule_id uuid not null, version int not null check(version>0), generation int not null check(generation between 1 and version),
 state text not null check(state in ('DRAFT','LIVE','PAUSED','ARCHIVED')),
 spec jsonb not null check(jsonb_typeof(spec)='object' and octet_length(spec::text)<=2048),
 actor text not null, created_at timestamptz not null default clock_timestamp(), activated_at timestamptz,
 primary key(tenant_id,station_id,team_id,rule_id,version),
 foreign key(tenant_id,station_id,actor) references integration.customer_team_members(tenant_id,station_id,staff),
 check(state<>'LIVE' or activated_at is not null)
);

create table integration.customer_rule_commands (
 tenant_id uuid not null references identity.tenants(id), station_id uuid not null, team_id uuid not null,
 command_key uuid not null, actor text not null, digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 receipt jsonb not null check(jsonb_typeof(receipt)='object' and octet_length(receipt::text)<2048),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,command_key),
 foreign key(tenant_id,station_id,actor) references integration.customer_team_members(tenant_id,station_id,staff)
);

create table integration.customer_rule_steps (
 tenant_id uuid not null, station_id uuid not null, team_id uuid not null, rule_id uuid not null,
 version int not null, job_id uuid not null, step int not null check(step>0),
 subject_id uuid not null, source_id uuid not null, link_version int not null, object_id uuid not null,
 kind text not null check(kind in ('FAILURE','UNFULFILLED','EXPIRY')),
 status text not null check(status in ('PENDING','TASK','MEMBER','SKIPPED','CLOSED','LEFT','REVIEW')),
 reason text not null, due_at timestamptz not null, item_id uuid, recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,station_id,team_id,job_id,step),
 foreign key(tenant_id,station_id,team_id,rule_id,version) references integration.customer_rules(tenant_id,station_id,team_id,rule_id,version),
 foreign key(tenant_id,station_id,source_id) references integration.customer_links(tenant_id,station_id,source_id),
 foreign key(tenant_id,subject_id) references identity.users(tenant_id,id)
);
-- phub:reviewed-new-table-index -- unique effect across revisions of the same rule.
create unique index customer_rule_once on integration.customer_rule_steps
 (tenant_id,station_id,team_id,rule_id,kind,object_id) where step=1;
create index customer_rule_runs on integration.customer_rule_steps
 (tenant_id,station_id,team_id,rule_id,recorded_at desc);

alter table integration.customer_rules enable row level security;
alter table integration.customer_rules force row level security;
create policy customer_rules_scope on integration.customer_rules
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_rule_steps enable row level security;
alter table integration.customer_rule_steps force row level security;
create policy customer_rule_steps_scope on integration.customer_rule_steps
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
alter table integration.customer_rule_commands enable row level security;
alter table integration.customer_rule_commands force row level security;
create policy customer_rule_commands_scope on integration.customer_rule_commands
 using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
