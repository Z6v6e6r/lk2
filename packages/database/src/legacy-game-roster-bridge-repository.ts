import { createHash } from 'node:crypto';

import type { Pool, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import {
  readActiveGamePersonalInvitation,
  recheckLegacyGamePersonalInvitation,
  type LegacyGameInvitationSource,
} from './game-personal-invitation.js';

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

interface SplitWaitlistPaymentRecoveryRow {
  readonly reservationId: string;
  readonly waitlistEntryId: string;
  readonly eligibilityDecisionId: string;
  readonly state: 'ACTIVE' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
}

export interface LegacyGameRosterBridgeRepository {
  resolve(input: {
    readonly tenantId: string;
    readonly providerTenantKey: string;
    readonly issuer: string;
    readonly subject: string;
    readonly externalGameId: string;
  }): Promise<ResolveLegacyGameRosterBridgeResult>;
  confirmLegacyPersonalInvitation?(input: {
    readonly tenantKey: string;
    readonly context: LegacyGameRosterBridgeContext;
    readonly externalGameId: string;
    readonly organizerClientId: string;
    readonly recipientClientId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
  }): Promise<string | null>;
  readSplitWaitlistPayment?(
    context: LegacyGameRosterBridgeContext,
    ownerOperationId: string,
  ): Promise<SplitWaitlistPaymentRecoveryRow | null>;
  readOwnPromotion?(input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly userId: string;
  }): Promise<{
    readonly id: string;
    readonly revision: number;
    readonly waitlistEntryId: string;
  } | null>;
  readOwnGameAdmission?(
    input: LegacyGameRosterBridgeContext,
    invitationId?: string,
    reservationId?: string,
    ownerOperationId?: string,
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
  invitationSource?: {
    readonly issuerPool?: Pool;
    readonly enabledFor: (tenantKey: string, tenantId: string) => boolean;
    readonly read: LegacyGameInvitationSource;
  },
): LegacyGameRosterBridgeRepository {
  return {
    ...(invitationSource?.issuerPool && {
      async confirmLegacyPersonalInvitation(input) {
        const { tenantId, gameId, userId } = input.context;
        const { issuerPool } = invitationSource;
        if (!issuerPool || !invitationSource.enabledFor(input.tenantKey, tenantId)) return null;
        const requestHash = createHash('sha256')
          .update(
            JSON.stringify([
              gameId,
              input.externalGameId,
              input.organizerClientId,
              input.recipientClientId,
            ]),
          )
          .digest('hex');
        const prior = await withTenantTransaction(pool, tenantId, (client) =>
          queryOne<{ invitation_id: string | null }>(
            client,
            `select case when prior.command_type = 'game.legacy-invitation.confirm.v1'
                         and prior.state = 'COMPLETED' and prior.request_hash = $4
                   then origin.invitation_id::text else 'conflict' end as invitation_id
               from games.command_idempotency prior
               left join games.legacy_personal_grant_origins origin
                 on origin.tenant_id = prior.tenant_id and origin.game_id = prior.aggregate_id
                and origin.organizer_user_id = prior.actor_user_id
                and origin.invitation_id::text = prior.result_payload->>'invitationId'
              where prior.tenant_id = $1 and prior.principal_key = 'user:' || $2::text
                and prior.idempotency_key = $3`,
            [tenantId, userId, input.idempotencyKey, requestHash],
          ),
        );
        if (prior) return prior.invitation_id;
        const contact = await withTenantTransaction(pool, tenantId, (client) =>
          queryOne<{ phone_e164: string }>(
            client,
            `select summary.phone_e164
               from games.games game
               join integration.external_entity_map mapping on mapping.tenant_id = game.tenant_id
                and mapping.external_system = 'VIVA' and mapping.entity_type = 'viva_profile'
                and mapping.external_id = $4 and mapping.sync_status = 'synced'
                and mapping.sync_error_code is null and mapping.last_synced_at is not null
               join identity.users player on player.tenant_id = mapping.tenant_id
                and player.id = mapping.internal_id and player.status = 'ACTIVE'
               join profile.user_summaries summary on summary.tenant_id = player.tenant_id
                and summary.user_id = player.id and summary.phone_e164 is not null
              where game.tenant_id = $1 and game.id = $2 and game.organizer_user_id = $3
                and game.visibility = 'PRIVATE' and game.lifecycle_state = 'SCHEDULED'
                and player.id <> $3 and coalesce(game.join_cutoff_at, game.starts_at) > now()`,
            [tenantId, gameId, userId, input.recipientClientId],
          ),
        );
        if (!contact) return null;
        const sourceVersion = await invitationSource.read({
          externalGameId: input.externalGameId,
          organizerClientId: input.organizerClientId,
          recipientPhoneE164: contact.phone_e164,
        });
        if (!sourceVersion) return null;
        return withTenantTransaction(issuerPool, tenantId, async (client) => {
          const result = await queryOne<{ id: string | null }>(
            client,
            'select games.confirm_legacy_personal_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as id',
            [
              tenantId,
              gameId,
              userId,
              input.externalGameId,
              sourceVersion,
              input.organizerClientId,
              input.recipientClientId,
              contact.phone_e164,
              input.idempotencyKey,
              requestHash,
              input.correlationId,
            ],
          );
          return result?.id ?? null;
        });
      },
    }),
    readSplitWaitlistPayment(input, ownerOperationId) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const match = await queryOne<SplitWaitlistPaymentRecoveryRow>(
          client,
          `select seat.id as "reservationId", entry.id as "waitlistEntryId",
                  entry.eligibility_decision_id as "eligibilityDecisionId", seat.state
             from eligibility.payment_snapshots snapshot
             join games.seat_reservations seat on seat.tenant_id=snapshot.tenant_id
              and seat.id::text=snapshot.snapshot->>'reservationId'
              and seat.game_id=snapshot.activity_id and seat.user_id=snapshot.player_id
              and seat.eligibility_decision_id=snapshot.decision_id
             join games.waitlist_entries entry on entry.tenant_id=seat.tenant_id
              and entry.id::text=snapshot.snapshot->>'waitlistEntryId'
              and entry.game_id=seat.game_id and entry.user_id=seat.user_id
              and entry.eligibility_decision_id=seat.eligibility_decision_id
            where snapshot.tenant_id=$1 and snapshot.activity_type='GAME'
              and snapshot.activity_id=$2 and snapshot.player_id=$3
              and snapshot.snapshot->>'paymentMode'='SPLIT'
              and snapshot.snapshot->>'legacyOwnerOperationId'=$4`,
          [input.tenantId, input.gameId, input.userId, ownerOperationId],
        );
        return match ?? null;
      });
    },
    readOwnGameAdmission(input, invitationId, reservationId, ownerOperationId) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        if (reservationId) {
          const reservation = await queryOne<{ id: string }>(
            client,
            `select seat.id
               from games.seat_reservations seat
               join eligibility.decisions decision
                 on decision.tenant_id = seat.tenant_id and decision.id = seat.eligibility_decision_id
                and decision.activity_type = 'GAME' and decision.activity_id = seat.game_id
                and decision.player_id = seat.user_id
                and decision.status in ('ALLOWED','WARNING') and decision.outcome <> 'FAIL'
              where seat.tenant_id = $1 and seat.game_id = $2 and seat.user_id = $3
                and seat.id = $4 and seat.state = 'ACTIVE' and seat.expires_at > now()
                and (
                  (decision.action = 'JOIN' and $5::text is null) or
                  (decision.action = 'JOIN_WAITLIST' and $5::text is not null and exists (
                    select 1 from eligibility.payment_snapshots snapshot
                    join games.waitlist_entries entry on entry.tenant_id = snapshot.tenant_id
                     and entry.id::text = snapshot.snapshot->>'waitlistEntryId'
                     and entry.eligibility_decision_id = decision.id and entry.state = 'ACTIVE'
                     and entry.user_id = seat.user_id and entry.game_id = seat.game_id
                    where snapshot.tenant_id=seat.tenant_id and snapshot.decision_id=decision.id
                      and snapshot.activity_type='GAME' and snapshot.activity_id=seat.game_id
                      and snapshot.player_id=seat.user_id
                      and snapshot.snapshot->>'legacyOwnerOperationId'=$5
                      and snapshot.snapshot->>'reservationId'=seat.id::text
                      and snapshot.snapshot->>'paymentMode'='SPLIT'
                  ))
                )`,
            [input.tenantId, input.gameId, input.userId, reservationId, ownerOperationId ?? null],
          );
          return Boolean(reservation);
        }
        if (!invitationId) return false;
        const grantInput = {
          tenantId: input.tenantId,
          gameId: input.gameId,
          playerId: input.userId,
          invitationId,
        };
        return (
          Boolean(await readActiveGamePersonalInvitation(client, grantInput, false)) &&
          (await recheckLegacyGamePersonalInvitation(client, grantInput, invitationSource?.read))
        );
      });
    },
    readOwnPromotion(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const event = await queryOne<{ id: string; revision: string; waitlist_entry_id: string }>(
          client,
          `select promotion.id, promotion.payload->>'aggregateRevision' as revision,
                  entry.id as waitlist_entry_id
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
        return event
          ? {
              id: event.id,
              revision: safeRevision(event.revision),
              waitlistEntryId: event.waitlist_entry_id,
            }
          : null;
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
