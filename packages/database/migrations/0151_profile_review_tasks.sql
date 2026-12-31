-- SC-01, internal test composition. No changes to user, profile or order ownership.
-- Roll back by detaching intake and retaining the cases and command receipts.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table games.profile_review_tasks (
  tenant_id uuid not null,
  station_id uuid not null,
  id uuid not null,
  first_user_id uuid not null,
  second_user_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,station_id,id),
  unique (tenant_id,station_id,first_user_id,second_user_id),
  check (first_user_id<second_user_id),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  foreign key (tenant_id,first_user_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,second_user_id) references identity.users(tenant_id,id)
);

-- A null task records a completed check with one exact match. An ambiguous
-- pair has one task even when either contact is inspected with another key.
create table games.profile_review_commands (
  tenant_id uuid not null,
  station_id uuid not null,
  actor_id uuid not null,
  key_digest text not null check (key_digest ~ '^[0-9a-f]{64}$'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  task_id uuid,
  primary key (tenant_id,actor_id,key_digest),
  foreign key (tenant_id,station_id) references locations.profiles(tenant_id,id),
  foreign key (tenant_id,actor_id) references identity.users(tenant_id,id),
  foreign key (tenant_id,station_id,task_id) references games.profile_review_tasks(tenant_id,station_id,id)
);

alter table games.profile_review_tasks enable row level security;
alter table games.profile_review_tasks force row level security;
create policy profile_review_tasks_read on games.profile_review_tasks for select
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and station_id=nullif(current_setting('app.review_station_id',true),'')::uuid);
create policy profile_review_tasks_append on games.profile_review_tasks for insert
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and station_id=nullif(current_setting('app.review_station_id',true),'')::uuid);

alter table games.profile_review_commands enable row level security;
alter table games.profile_review_commands force row level security;
create policy profile_review_commands_read on games.profile_review_commands for select
  using (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and station_id=nullif(current_setting('app.review_station_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid);
create policy profile_review_commands_append on games.profile_review_commands for insert
  with check (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and station_id=nullif(current_setting('app.review_station_id',true),'')::uuid
    and actor_id=nullif(current_setting('app.open_actor_id',true),'')::uuid);
