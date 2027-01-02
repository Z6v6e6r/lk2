-- LOCAL_ONLY. No reference from roster, capacity, pricing or invitation ACLs.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table profile.game_messages (
  tenant_id uuid not null,
  game_id uuid not null,
  sender_id uuid not null,
  recipient_id uuid not null,
  sent_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (tenant_id, game_id, recipient_id),
  foreign key (tenant_id, game_id) references games.games(tenant_id,id),
  foreign key (tenant_id, sender_id) references identity.users(tenant_id,id),
  foreign key (tenant_id, recipient_id) references identity.users(tenant_id,id),
  check (sender_id <> recipient_id)
);
create table profile.friend_actions (
  tenant_id uuid not null,
  actor_id uuid not null,
  command_key text not null check (length(command_key) between 16 and 128),
  action text not null check (action in ('SEND','REVOKE','WITHDRAW')),
  resource_id uuid not null,
  recipient_id uuid not null,
  completed_at timestamptz not null default now(),
  primary key (tenant_id, actor_id, command_key),
  foreign key (tenant_id, actor_id) references identity.users(tenant_id,id),
  foreign key (tenant_id, recipient_id) references identity.users(tenant_id,id)
);
alter table profile.game_messages enable row level security;
alter table profile.game_messages force row level security;
alter table profile.friend_actions enable row level security;
alter table profile.friend_actions force row level security;
create policy game_messages_tenant on profile.game_messages
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
create policy friend_actions_tenant on profile.friend_actions
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
revoke all on profile.game_messages, profile.friend_actions from public;
do $$
begin
  if pg_catalog.to_regrole('phub_runtime') is not null then
    grant select, insert on profile.game_messages, profile.friend_actions to phub_runtime;
    grant update (revoked_at) on profile.game_messages to phub_runtime;
  end if;
end
$$;
