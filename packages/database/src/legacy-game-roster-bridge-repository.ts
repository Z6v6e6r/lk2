import type { Pool, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import { readActiveGamePersonalInvitation } from './game-personal-invitation.js';

export interface LegacyGameRosterBridgeContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly gameId: string;
  readonly gameRevision: number;
  readonly player: {
    readonly userId: string;
    readonly displayName: string;
    readonly phoneE164: string | null;
    readonly levelLabel: string | null;
    readonly levelValue: number | null;
  };
}

export type ResolveLegacyGameRosterBridgeResult =
  | { readonly outcome: 'resolved'; readonly context: LegacyGameRosterBridgeContext }
  | { readonly outcome: 'provider_tenant_mismatch' }
  | { readonly outcome: 'actor_not_linked' }
  | { readonly outcome: 'game_not_mapped' };

export interface LegacyGameRosterBridgeRepository {
  resolve(input: {
    readonly tenantId: string;
    readonly providerTenantKey: string;
    readonly issuer: string;
    readonly subject: string;
    readonly externalGameId: string;
  }): Promise<ResolveLegacyGameRosterBridgeResult>;
  readOwnPromotion?(input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly userId: string;
  }): Promise<{ readonly id: string; readonly revision: number } | null>;
  readOwnGameAdmission?(
    input: LegacyGameRosterBridgeContext,
    invitationId?: string,
    reservationId?: string,
  ): Promise<boolean>;
}

interface BridgeRow extends QueryResultRow {
  readonly user_id: string | null;
  readonly display_name: string | null;
  readonly phone_e164: string | null;
  readonly level_label: string | null;
  readonly level_value: number | string | null;
  readonly game_id: string | null;
  readonly game_revision: number | string | null;
}

function safeRevision(value: number | string | null): number {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('LEGACY_GAME_BRIDGE_REVISION_INVALID');
  }
  return revision;
}

function safeLevelValue(value: number | string | null): number | null {
  if (value === null) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 10) {
    throw new Error('LEGACY_GAME_BRIDGE_LEVEL_VALUE_INVALID');
  }
  return numeric;
}

export function createLegacyGameRosterBridgeRepository(
  pool: Pool,
): LegacyGameRosterBridgeRepository {
  return {
    readOwnGameAdmission(input, invitationId, reservationId) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        if (reservationId) {
          const reservation = await queryOne<{ id: string }>(
            client,
            `select seat.id
               from games.seat_reservations seat
               join eligibility.decisions decision
                 on decision.tenant_id = seat.tenant_id and decision.id = seat.eligibility_decision_id
                and decision.activity_type = 'GAME' and decision.activity_id = seat.game_id
                and decision.player_id = seat.user_id and decision.action = 'JOIN'
                and decision.status in ('ALLOWED','WARNING') and decision.outcome <> 'FAIL'
              where seat.tenant_id = $1 and seat.game_id = $2 and seat.user_id = $3
                and seat.id = $4 and seat.state = 'ACTIVE' and seat.expires_at > now()`,
            [input.tenantId, input.gameId, input.userId, reservationId],
          );
          return Boolean(reservation);
        }
        if (!invitationId) return false;
        return Boolean(
          await readActiveGamePersonalInvitation(
            client,
            {
              tenantId: input.tenantId,
              gameId: input.gameId,
              playerId: input.userId,
              invitationId,
            },
            false,
          ),
        );
      });
    },
    readOwnPromotion(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const event = await queryOne<{ id: string; revision: string }>(
          client,
          `select promotion.id, promotion.payload->>'aggregateRevision' as revision
             from games.participations participant
             join games.games game on game.tenant_id = participant.tenant_id
              and game.id = participant.game_id and game.lifecycle_state <> 'CANCELLED'
             join audit.outbox_events promotion on promotion.tenant_id = participant.tenant_id
              and promotion.aggregate_id = participant.game_id
              and promotion.event_type = 'game.waitlist.promoted.v1'
              and promotion.payload->>'userId' = participant.user_id::text
              and promotion.payload->>'targetId' = participant.id::text
              and promotion.payload->>'targetRelation' = 'PARTICIPANT'
             join games.waitlist_entries entry on entry.tenant_id = participant.tenant_id
              and entry.game_id = participant.game_id and entry.user_id = participant.user_id
              and entry.id::text = promotion.payload->>'waitlistEntryId' and entry.state = 'PROMOTED'
            where participant.tenant_id = $1 and participant.game_id = $2
              and participant.user_id = $3 and participant.role = 'PLAYER'
              and participant.state = 'ACTIVE'
            order by promotion.occurred_at desc, promotion.id desc
            limit 1`,
          [input.tenantId, input.gameId, input.userId],
        );
        return event ? { id: event.id, revision: safeRevision(event.revision) } : null;
      });
    },
    resolve(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const provider = await queryOne<{ tenant_id: string }>(
          client,
          `select tenant_id from integration.identity_provider_bindings
            where tenant_id=$1 and provider='VIVA' and provider_tenant_key=$2`,
          [input.tenantId, input.providerTenantKey],
        );
        if (!provider) return { outcome: 'provider_tenant_mismatch' };
        const row = await queryOne<BridgeRow>(
          client,
          `select identity_map.user_id,
                  profile.display_name,
                  profile.phone_e164,
                  case when cup.player_id is not null then profile.level_label end as level_label,
                  case when cup.player_id is not null then profile.level_value end as level_value,
                  game.id as game_id,
                  game.revision as game_revision
             from integration.external_identity_map identity_map
             join identity.users actor
               on actor.tenant_id = identity_map.tenant_id
              and actor.id = identity_map.user_id
              and actor.status = 'ACTIVE'
             join profile.user_summaries profile
               on profile.tenant_id = identity_map.tenant_id
              and profile.user_id = identity_map.user_id
             left join eligibility.cup_player_level_projections cup
               on cup.tenant_id = profile.tenant_id and cup.player_id = profile.user_id
              and cup.sport_code = 'PADEL'
             left join integration.external_entity_map mapping
               on mapping.tenant_id = identity_map.tenant_id
              and mapping.external_system = 'LK_LEGACY_SNAPSHOT'
              and mapping.entity_type = 'game'
              and mapping.external_id = $4
             left join integration.legacy_game_merge_redirects redirect
               on redirect.tenant_id = mapping.tenant_id
              and redirect.source_game_id = mapping.internal_id
             left join games.games game
               on game.tenant_id = identity_map.tenant_id
              and game.id = coalesce(redirect.target_game_id, mapping.internal_id)
            where identity_map.tenant_id = $1
              and identity_map.issuer = $2
              and identity_map.subject = $3
            limit 1`,
          [input.tenantId, input.issuer, input.subject, input.externalGameId],
        );
        if (!row?.user_id || !row.display_name) return { outcome: 'actor_not_linked' };
        if (!row.game_id || row.game_revision === null) return { outcome: 'game_not_mapped' };
        return {
          outcome: 'resolved',
          context: {
            tenantId: input.tenantId,
            userId: row.user_id,
            gameId: row.game_id,
            gameRevision: safeRevision(row.game_revision),
            player: {
              userId: row.user_id,
              displayName: row.display_name,
              phoneE164: row.phone_e164,
              levelLabel: row.level_label,
              levelValue: safeLevelValue(row.level_value),
            },
          },
        };
      });
    },
  };
}
