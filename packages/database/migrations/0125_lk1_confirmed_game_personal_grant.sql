set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table games.legacy_personal_grant_origins (
  tenant_id uuid not null,
  game_id uuid not null,
  recipient_user_id uuid not null,
  organizer_user_id uuid not null,
  invitation_id uuid not null,
  legacy_game_id text not null,
  source_version text not null check (source_version ~ '^[0-9a-f]{64}$'),
  primary key (tenant_id, game_id, recipient_user_id),
  unique (tenant_id, invitation_id),
  foreign key (tenant_id, game_id) references games.games (tenant_id, id),
  foreign key (tenant_id, recipient_user_id) references identity.users (tenant_id, id),
  foreign key (tenant_id, organizer_user_id) references identity.users (tenant_id, id),
  foreign key (tenant_id, invitation_id) references eligibility.personal_invitations (tenant_id, id)
);

alter table games.legacy_personal_grant_origins enable row level security;
alter table games.legacy_personal_grant_origins force row level security;
create policy legacy_personal_grant_origin_tenant on games.legacy_personal_grant_origins
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

revoke all on games.legacy_personal_grant_origins from public;

-- The caller verifies the LK1 bearer and checks the exact private Mongo source
-- against the recipient's verified Viva profile before calling this function.
create function games.confirm_legacy_personal_grant(
  p_tenant uuid, p_game uuid, p_issuer uuid, p_legacy_game text,
  p_source_version text, p_issuer_client text, p_recipient_client text,
  p_recipient_phone text, p_key text, p_request_hash text, p_correlation text
) returns text
  language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  recipient uuid;
  cutoff timestamptz;
  grant_id uuid;
  receipt games.command_idempotency%rowtype;
  principal text := 'user:' || p_issuer::text;
  command constant text := 'game.legacy-invitation.confirm.v1';
begin
  if p_tenant is distinct from nullif(current_setting('app.tenant_id', true), '')::uuid
     or p_issuer_client = p_recipient_client then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'game-command:' || p_tenant::text || ':' || principal || ':' || p_key, 0
  ));
  select prior.* into receipt
    from games.command_idempotency prior
   where prior.tenant_id = p_tenant and prior.principal_key = principal
     and prior.idempotency_key = p_key;
  if found then
    if receipt.command_type <> command or receipt.state <> 'COMPLETED'
       or receipt.request_hash <> p_request_hash then
      return 'conflict';
    end if;
    return receipt.result_payload->>'invitationId';
  end if;

  select coalesce(game.join_cutoff_at, game.starts_at) into cutoff
    from games.games game
    join identity.users organizer
      on organizer.tenant_id = game.tenant_id and organizer.id = game.organizer_user_id
     and organizer.status = 'ACTIVE'
   where game.tenant_id = p_tenant and game.id = p_game and game.organizer_user_id = p_issuer
     and game.visibility = 'PRIVATE' and game.lifecycle_state = 'SCHEDULED'
     and game.payment_mode in ('ORGANIZER_PAYS', 'SPLIT')
   for update of game;
  if cutoff is null or cutoff <= now() then
    return null;
  end if;

  perform 1 from integration.external_entity_map mapping
   where mapping.tenant_id = p_tenant and mapping.external_system = 'LK_LEGACY_SNAPSHOT'
     and mapping.entity_type = 'game' and mapping.external_id = p_legacy_game
     and mapping.internal_id = p_game and mapping.external_version = p_source_version
     and mapping.sync_status = 'synced' and mapping.sync_error_code is null
     and not exists (
       select 1 from integration.legacy_game_merge_redirects redirect
        where redirect.tenant_id = p_tenant and redirect.source_game_id = mapping.internal_id
     );
  if not found then
    return null;
  end if;

  perform 1 from integration.external_entity_map mapping
   where mapping.tenant_id = p_tenant and mapping.internal_id = p_issuer
     and mapping.external_system = 'VIVA' and mapping.entity_type = 'viva_profile'
     and mapping.external_id = p_issuer_client
     and mapping.sync_status = 'synced' and mapping.sync_error_code is null
     and mapping.last_synced_at is not null
   for share;
  if not found then
    return null;
  end if;

  select player.id into recipient
    from integration.external_entity_map mapping
    join identity.users player on player.tenant_id = mapping.tenant_id
     and player.id = mapping.internal_id and player.status = 'ACTIVE'
    join profile.user_summaries summary on summary.tenant_id = player.tenant_id
     and summary.user_id = player.id and summary.phone_e164 = p_recipient_phone
   where mapping.tenant_id = p_tenant and mapping.external_system = 'VIVA'
     and mapping.entity_type = 'viva_profile' and mapping.external_id = p_recipient_client
     and mapping.sync_status = 'synced' and mapping.sync_error_code is null
     and mapping.last_synced_at is not null and player.id <> p_issuer
   for share of mapping, player, summary;
  if recipient is null then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_tenant::text || ':' || least(p_issuer, recipient)::text || ':' ||
    greatest(p_issuer, recipient)::text, 0
  ));

  if exists (
    select 1 from messaging.user_blocks block where block.tenant_id = p_tenant
     and ((block.blocker_user_id = p_issuer and block.blocked_user_id = recipient)
       or (block.blocker_user_id = recipient and block.blocked_user_id = p_issuer))
  ) then
    return null;
  end if;

  select origin.invitation_id into grant_id
    from games.legacy_personal_grant_origins origin
   where origin.tenant_id = p_tenant and origin.game_id = p_game
     and origin.recipient_user_id = recipient;
  if grant_id is not null then
    -- A new attempt cannot rearm a consumed grant or reuse a previous organizer's grant.
    if not exists (
      select 1 from games.legacy_personal_grant_origins origin
       where origin.tenant_id = p_tenant and origin.invitation_id = grant_id
         and origin.organizer_user_id = p_issuer
    ) then
      return null;
    end if;
  else
    insert into eligibility.personal_invitations (
      tenant_id, activity_type, activity_id, invitation_type, recipient_player_id,
      expires_at, created_by
    ) values (p_tenant, 'GAME', p_game, 'PERSONAL', recipient, cutoff, p_issuer)
    returning id into grant_id;

    insert into games.legacy_personal_grant_origins (
      tenant_id, game_id, recipient_user_id, organizer_user_id, invitation_id, legacy_game_id, source_version
    ) values (p_tenant, p_game, recipient, p_issuer, grant_id, p_legacy_game, p_source_version);

    insert into audit.audit_log (
      tenant_id, actor_id, action, resource_type, resource_id, result, correlation_id, new_value
    ) values (
      p_tenant, p_issuer, 'LK1_GAME_PERSONAL_GRANT_CONFIRMED', 'GAME', p_game, 'SUCCESS',
      p_correlation, jsonb_build_object('invitationId', grant_id)
    );
  end if;

  insert into games.command_idempotency (
    tenant_id, actor_user_id, principal_key, idempotency_key, command_type, request_hash,
    aggregate_id, state, result_payload, completed_at
  ) values (p_tenant, p_issuer, principal, p_key, command, p_request_hash, p_game,
    'COMPLETED', jsonb_build_object('invitationId', grant_id), now());
  return grant_id::text;
end
$$;

revoke all on function games.confirm_legacy_personal_grant(
  uuid, uuid, uuid, text, text, text, text, text, text, text, text
) from public;

do $$
begin
  if pg_catalog.to_regrole('phub_runtime') is not null then
    revoke all on games.legacy_personal_grant_origins from phub_runtime;
    grant select on games.legacy_personal_grant_origins to phub_runtime;
    revoke all on function games.confirm_legacy_personal_grant(
      uuid, uuid, uuid, text, text, text, text, text, text, text, text
    ) from phub_runtime;
  end if;
  if pg_catalog.to_regrole('phub_legacy_game_invitation_issuer') is not null then
    grant usage on schema games to phub_legacy_game_invitation_issuer;
    grant execute on function games.confirm_legacy_personal_grant(
      uuid, uuid, uuid, text, text, text, text, text, text, text, text
    ) to phub_legacy_game_invitation_issuer;
  end if;
end
$$;
