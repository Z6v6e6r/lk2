import type { PoolClient } from 'pg';

import { queryOne } from './connection.js';

export async function readActiveGamePersonalInvitation(
  client: PoolClient,
  input: { tenantId: string; gameId: string; playerId: string; invitationId?: string },
  lock: boolean,
): Promise<string | undefined> {
  if (!input.invitationId) return undefined;
  const grant = await queryOne<{ id: string }>(
    client,
    `select invitation.id
       from eligibility.personal_invitations invitation
       join identity.users issuer
         on issuer.tenant_id = invitation.tenant_id and issuer.id = invitation.created_by
        and issuer.status = 'ACTIVE'
      where invitation.tenant_id = $1 and invitation.activity_id = $2
        and invitation.recipient_player_id = $3 and invitation.id = $4
        and invitation.activity_type = 'GAME' and invitation.invitation_type = 'PERSONAL'
        and invitation.status = 'ACTIVE' and invitation.revoked_at is null
        and invitation.expires_at > now() and invitation.use_count < invitation.max_uses
      ${lock ? 'for update of invitation' : ''}`,
    [input.tenantId, input.gameId, input.playerId, input.invitationId],
  );
  return grant?.id;
}
