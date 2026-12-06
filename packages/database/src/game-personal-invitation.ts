import type { PoolClient } from 'pg';

import { queryOne } from './connection.js';

export interface LegacyGameInvitationSource {
  (input: {
    readonly externalGameId: string;
    readonly organizerClientId: string;
    readonly recipientPhoneE164: string;
  }): Promise<string | null>;
}

export class LegacyGameInvitationSourceUnavailableError extends Error {
  constructor() {
    super('LEGACY_INVITATION_SOURCE_UNAVAILABLE');
  }
}

export async function recheckLegacyGamePersonalInvitation(
  client: PoolClient,
  input: { tenantId: string; gameId: string; playerId: string; invitationId: string },
  source?: LegacyGameInvitationSource,
): Promise<boolean> {
  const { rows } = await client.query<{
    legacy_game_id: string;
    organizer_client_id: string | null;
    recipient_phone_e164: string | null;
  }>(
    `select origin.legacy_game_id, organizer.external_id as organizer_client_id,
            contact.phone_e164 as recipient_phone_e164
       from games.legacy_personal_grant_origins origin
       left join integration.external_entity_map organizer on organizer.tenant_id = origin.tenant_id
        and organizer.internal_id = origin.organizer_user_id and organizer.external_system = 'VIVA'
        and organizer.entity_type = 'viva_profile' and organizer.sync_status = 'synced'
        and organizer.sync_error_code is null and organizer.last_synced_at is not null
       left join profile.user_summaries contact on contact.tenant_id = origin.tenant_id
        and contact.user_id = origin.recipient_user_id
      where origin.tenant_id = $1 and origin.game_id = $2 and origin.recipient_user_id = $3
        and origin.invitation_id = $4
      limit 2`,
    [input.tenantId, input.gameId, input.playerId, input.invitationId],
  );
  if (rows.length === 0) return true;
  const [authority] = rows;
  if (rows.length !== 1 || !authority?.organizer_client_id || !authority.recipient_phone_e164)
    return false;
  if (!source) throw new LegacyGameInvitationSourceUnavailableError();
  try {
    return Boolean(
      await source({
        externalGameId: authority.legacy_game_id,
        organizerClientId: authority.organizer_client_id,
        recipientPhoneE164: authority.recipient_phone_e164,
      }),
    );
  } catch {
    throw new LegacyGameInvitationSourceUnavailableError();
  }
}

export async function readActiveGamePersonalInvitation(
  client: PoolClient,
  input: { tenantId: string; gameId: string; playerId: string; invitationId?: string },
  lock: boolean,
  legacyOnly = false,
): Promise<string | undefined> {
  if (!input.invitationId) return undefined;
  const grant = await queryOne<{ id: string }>(
    client,
    `select invitation.id
       from eligibility.personal_invitations invitation
       join identity.users issuer
         on issuer.tenant_id = invitation.tenant_id and issuer.id = invitation.created_by
        and issuer.status = 'ACTIVE'
       left join games.legacy_personal_grant_origins origin
         on origin.tenant_id = invitation.tenant_id and origin.invitation_id = invitation.id
      where invitation.tenant_id = $1 and invitation.activity_id = $2
        and invitation.recipient_player_id = $3 and invitation.id = $4
        and invitation.activity_type = 'GAME' and invitation.invitation_type = 'PERSONAL'
        and invitation.status = 'ACTIVE' and invitation.revoked_at is null
        and invitation.expires_at > now() and invitation.use_count < invitation.max_uses
        and (not $5::boolean or origin.invitation_id is not null)
        and (origin.invitation_id is null or (
          origin.game_id = invitation.activity_id and origin.recipient_user_id = invitation.recipient_player_id
          and origin.organizer_user_id = invitation.created_by and exists (
          select 1 from games.games game
           where game.tenant_id = invitation.tenant_id and game.id = invitation.activity_id
             and game.organizer_user_id = invitation.created_by and game.lifecycle_state = 'SCHEDULED'
             and game.visibility = 'PRIVATE' and coalesce(game.join_cutoff_at, game.starts_at) > now()
             and not exists (
               select 1 from messaging.user_blocks block where block.tenant_id = invitation.tenant_id
                and ((block.blocker_user_id = invitation.created_by
                      and block.blocked_user_id = invitation.recipient_player_id)
                  or (block.blocker_user_id = invitation.recipient_player_id
                      and block.blocked_user_id = invitation.created_by))
             )
        )))
      ${lock ? 'for update of invitation' : ''}`,
    [input.tenantId, input.gameId, input.playerId, input.invitationId, legacyOnly],
  );
  return grant?.id;
}
