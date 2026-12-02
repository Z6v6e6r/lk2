set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Older writers can keep using games.games. Only the D04 CREATE transaction inserts a snapshot.
create table integration.game_level_d04_anchors (
  tenant_id uuid not null,
  game_id uuid not null,
  organizer_client_id text not null check (char_length(organizer_client_id) between 1 and 200),
  rating_numeric numeric(6,5) not null check (rating_numeric between 1 and 7),
  captured_at timestamptz not null,
  primary key (tenant_id, game_id),
  foreign key (tenant_id, game_id) references games.games (tenant_id, id)
);

alter table integration.game_level_d04_anchors enable row level security;
alter table integration.game_level_d04_anchors force row level security;

create policy game_level_d04_anchors_tenant on integration.game_level_d04_anchors
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Runtime role grants may be reapplied by bootstrap. Keep the snapshot immutable at the table.
create function integration.reject_game_level_d04_anchor_change() returns trigger
  language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'GAME_LEVEL_D04_ANCHOR_IMMUTABLE' using errcode = '23514';
end
$$;

create trigger game_level_d04_anchor_immutable
  before update or delete on integration.game_level_d04_anchors
  for each row execute function integration.reject_game_level_d04_anchor_change();

revoke all on integration.game_level_d04_anchors from public;
do $$
begin
  if pg_catalog.to_regrole('phub_runtime') is not null then
    revoke all on integration.game_level_d04_anchors from phub_runtime;
    grant select, insert on integration.game_level_d04_anchors to phub_runtime;
  end if;
end
$$;
