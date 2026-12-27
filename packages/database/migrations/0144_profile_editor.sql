-- Expand only. Install before enabling the editor or starting the updated photo writers.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

alter table profile.user_summaries
  add column editor_version integer not null default 0,
  add column telegram_handle text,
  add column playing_hand text,
  add column playing_side text,
  add column playing_style text,
  add column profile_verified_email text,
  add constraint profile_editor_values check (
    editor_version >= 0 and (profile_verified_email is null or
      (char_length(profile_verified_email) between 3 and 254 and profile_verified_email like '%@%.%'))
    and telegram_handle ~ '^[A-Za-z][A-Za-z0-9_]{4,31}$'
    and playing_hand in ('RIGHT','LEFT') and playing_side in ('RIGHT','LEFT','BOTH')
    and playing_style in ('ATTACK','DEFENCE','BALANCED')
  ) not valid;

alter table integration.profile_photo_client_commands add column owner_upload boolean not null default false;

alter table integration.user_profile_photo_sync
  add column owner_selected boolean not null default false;

-- Only the newest request per user can have a pending address. The worker claims it once.
create table profile.editor_commands (
  tenant_id uuid not null,
  user_id uuid not null,
  command_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  outcome text not null check (outcome in ('saved','invalid_code')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '10 minutes'),
  destination_hash text check (destination_hash ~ '^[0-9a-f]{64}$'),
  pending_email text,
  claimed_at timestamptz,
  delivery text check (delivery in ('CLAIMED','ACCEPTED','FAILED','UNKNOWN')),
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),
  check (expires_at = created_at + interval '10 minutes'),
  check (pending_email is null or (destination_hash is not null and
         char_length(pending_email) between 3 and 254 and pending_email like '%@%.%' and pending_email !~ '[[:space:]]')),
  check ((claimed_at is null) = (delivery is null)),
  check (claimed_at is null or destination_hash is not null),
  check ((code_hash is not null) = (pending_email is not null and claimed_at is not null)),
  attempts integer not null default 0 check (attempts between 0 and 5),
  primary key (tenant_id, user_id, command_id),
  foreign key (tenant_id,user_id) references identity.users(tenant_id,id)
);
-- phub:reviewed-new-table-index
create index editor_commands_age on profile.editor_commands(tenant_id,created_at);
-- phub:reviewed-new-table-index
create index editor_commands_destination on profile.editor_commands(tenant_id,destination_hash,created_at)
  where destination_hash is not null;
-- phub:reviewed-new-table-index
create unique index editor_pending_owner on profile.editor_commands(tenant_id,user_id)
  where pending_email is not null;
alter table profile.editor_commands enable row level security;
create policy editor_commands_tenant on profile.editor_commands
  using (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid);
alter table profile.editor_commands force row level security;

create table profile.editor_mail_worker (
  tenant_id uuid primary key references identity.tenants(id),
  ready_at timestamptz not null
);
alter table profile.editor_mail_worker enable row level security;
create policy editor_worker_tenant on profile.editor_mail_worker
  using (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid);
alter table profile.editor_mail_worker force row level security;

do $$
begin
  if pg_catalog.to_regrole('phub_runtime') is not null then
    grant select,insert,update on profile.editor_mail_worker to phub_runtime;
    grant select,insert,update,delete on profile.editor_commands to phub_runtime;
    grant select (editor_version,telegram_handle,playing_hand,playing_side,playing_style,profile_verified_email),
      update (editor_version,telegram_handle,playing_hand,playing_side,playing_style,profile_verified_email)
      on profile.user_summaries to phub_runtime;
    grant select(owner_upload),insert(owner_upload) on integration.profile_photo_client_commands to phub_runtime;
    grant select(owner_selected), insert(owner_selected), update(owner_selected)
      on integration.user_profile_photo_sync to phub_runtime;
  end if;
end
$$;
