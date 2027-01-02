-- Additive read model. Old API and workers can run unchanged. No source-table rewrite or seed.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table profile.player_counters (
  tenant_id uuid not null,
  user_id uuid not null,
  completed_games integer check (completed_games >= 0),
  tournament_participations integer check (tournament_participations >= 0),
  history_complete boolean not null default false,
  friends integer check (friends >= 0),
  local_communities integer check (local_communities >= 0),
  calculated_at timestamptz,
  legacy_communities integer check (legacy_communities >= 0),
  legacy_observed_at timestamptz,
  primary key (tenant_id, user_id),
  foreign key (tenant_id, user_id) references identity.users(tenant_id, id) on delete cascade,
  check ((legacy_communities is null) = (legacy_observed_at is null)),
  check ((calculated_at is null) = (friends is null)),
  check (not history_complete or (completed_games is not null and tournament_participations is not null))
);

alter table profile.player_counters enable row level security;
alter table profile.player_counters force row level security;
create policy player_counters_tenant on profile.player_counters
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'phub_runtime') then
    grant select, insert, update on profile.player_counters to phub_runtime;
  end if;
end $$;
