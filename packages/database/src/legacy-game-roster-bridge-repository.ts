import { assignedGame, inspectGameAccess, type LegacyGameScope } from './legacy-game-admission.js';
import { createHash } from 'node:crypto';
import {
  reserveLegacySplit,
  type GameRosterCommandResult,
  type GameRosterUserCommandInput,
} from './game-roster-repository.js';
import type { Pool, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export interface LegacyGameRosterBridgeContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly gameId: string;
  readonly gameRevision: number;
  readonly split?: boolean;
  readonly clientId?: string;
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
  | { readonly outcome: 'actor_not_linked' }
  | { readonly outcome: 'game_not_mapped' };

export interface LegacyCheckout {
  readonly tenantId: string;
  readonly gameId: string;
  readonly actorUserId: string;
  readonly clientId: string;
  readonly exerciseId: string;
  readonly paymentRef: string;
  readonly visit?: { readonly clientSubscriptionId: string; readonly count: number };
  readonly reservationId: string;
  readonly result?: {
    readonly bookingId: string;
    readonly operationType: 'TRANSACTION' | 'SUBSCRIPTION_BOOKING';
    readonly operationId: string;
    readonly amountMinor: number;
    readonly hub?: { readonly count: number; readonly tenantKey: string };
  };
}

export interface LegacySeatStatus {
  readonly offer?: boolean;
  readonly review?: boolean;
  readonly requiresVisit?: boolean;
  readonly hubTenant?: string;
  readonly reservationId: string;
  readonly expiresAt: string;
  readonly checkout?: Pick<
    NonNullable<LegacyCheckout['result']>,
    'bookingId' | 'operationId' | 'operationType'
  >;
}

export interface LegacyGameRosterBridgeRepository {
  assignment?: (tenantId: string, gameId: string) => ReturnType<typeof assignedGame>;
  readOwnAdmission?(
    input: LegacyGameRosterBridgeContext,
    invitationId?: string,
    reservationId?: string,
  ): Promise<{ clientId: string; revision: number; phone: string | null } | null>;
  readOwnPromotion?(
    input: LegacyGameRosterBridgeContext,
  ): Promise<{ id: string; revision: string; waitlist_entry_id: string } | null>;

  viewerStatus?(
    input: Pick<LegacyCheckout, 'tenantId' | 'gameId' | 'actorUserId' | 'clientId'>,
  ): Promise<{ waiting: boolean; full: boolean; dispatched?: LegacySeatStatus }>;
  dispatchedSeat?(
    input: Pick<LegacyCheckout, 'tenantId' | 'gameId' | 'actorUserId' | 'clientId'> & {
      proofReservationId?: string;
    },
  ): Promise<LegacySeatStatus | null>;
  reserveSplit?(
    input: GameRosterUserCommandInput & { clientId: string },
  ): Promise<GameRosterCommandResult>;
  checkout?(input: LegacyCheckout): Promise<string | null>;
  resolve(input: {
    readonly tenantId: string;
    readonly issuer: string;
    readonly subject: string;
    readonly externalGameId: string;
  }): Promise<ResolveLegacyGameRosterBridgeResult>;
}

interface BridgeRow extends QueryResultRow {
  readonly user_id: string | null;
  readonly display_name: string | null;
  readonly phone_e164: string | null;
  readonly level_label: string | null;
  readonly level_value: number | string | null;
  readonly game_id: string | null;
  readonly game_revision: number | string | null;
  readonly payment_mode: string;
  readonly client_id: string | null;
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
  scope?: LegacyGameScope,
): LegacyGameRosterBridgeRepository {
  async function viewerStatus(
    input: Pick<LegacyCheckout, 'tenantId' | 'gameId' | 'actorUserId' | 'clientId'> & {
      proofReservationId?: string;
    },
  ): Promise<{ waiting: boolean; full: boolean; dispatched?: LegacySeatStatus }> {
    return withTenantTransaction(pool, input.tenantId, async (client) => {
      // Read-only recovery after a lost redirect or a device change. Never
      // return provider URLs, payment credentials, or another player's data.
      const row = await queryOne<{
        id: string;
        expires_at: Date;
        offer: boolean;
        waiting: boolean;
        full: boolean;
        review: boolean;
        requires_visit: boolean;
        hub_tenant: string | null;
        booking_id: string | null;
        operation_id: string | null;
        operation_type: string | null;
      }>(
        client,
        `
          select current_seat.*,
            exists(select 1 from games.waitlist_entries where tenant_id=$1 and game_id=$2 and user_id=$3 and state='ACTIVE') waiting,
            (select count(*) from games.participations where tenant_id=$1 and game_id=$2 and state='ACTIVE')+
            (select count(*) from games.seat_reservations where tenant_id=$1 and game_id=$2 and state='ACTIVE' and expires_at>statement_timestamp() and user_id<>$3)
            >=g.capacity as "full"
          from games.games g left join lateral (
          select r.id,r.expires_at,(binding.value->>'offer'='true' and not(binding.value ? 'dispatch')) as offer,
            (r.expires_at<=clock_timestamp() or r.state<>'ACTIVE' or binding.value ? 'reconciliation') as review,
            binding.value->'dispatch' ? 'visit' and coalesce(binding.value#>>'{checkout,hub,count}','1')<>'0' as requires_visit,
            binding.value#>>'{checkout,hub,tenantKey}' as hub_tenant,binding.value->'checkout'->>'bookingId' as booking_id,
            binding.value->'checkout'->>'operationId' as operation_id,binding.value->'checkout'->>'operationType' as operation_type
          from games.seat_reservations r join eligibility.payment_snapshots s on s.tenant_id=r.tenant_id
            and s.activity_type='GAME' and s.activity_id=r.game_id and s.player_id=r.user_id and s.decision_id=r.eligibility_decision_id
          cross join lateral (select s.snapshot || r.lk1_checkout as value) binding
          where r.tenant_id=$1 and r.game_id=$2 and r.user_id=$3
            and (($5::uuid is not null and r.id=$5 and binding.value ? 'checkout') or ($5 is null and ((r.state='ACTIVE' and r.expires_at>clock_timestamp() and r.payment_state='REQUIRES_ACTION'
              and (binding.value ? 'dispatch' or binding.value->>'offer'='true'))
             or (r.state in ('ACTIVE','EXPIRED','CANCELLED') and binding.value ? 'dispatch'
              and coalesce(binding.value->>'reconciliation','REQUIRED') in ('REQUIRED','REVIEW_RETURN')))))
            and binding.value->>'owner'='LK1_SPLIT' and binding.value->>'reservationId'=r.id::text
            and binding.value->>'clientId'=$4 order by r.created_at desc limit 1) current_seat on true where g.tenant_id=$1 and g.id=$2`,
        [
          input.tenantId,
          input.gameId,
          input.actorUserId,
          input.clientId,
          input.proofReservationId ?? null,
        ],
      );
      if (!row) throw Error('GAME_NOT_FOUND');
      const status = { waiting: row.waiting, full: row.full };
      if (!row.id) return status;
      const seat = {
        reservationId: row.id,
        expiresAt: new Date(row.expires_at).toISOString(),
        ...(row.offer ? { offer: true } : {}),
        ...(row.review ? { review: true } : {}),
        ...(row.requires_visit ? { requiresVisit: true } : {}),
        ...(input.proofReservationId && row.hub_tenant ? { hubTenant: row.hub_tenant } : {}),
      };
      if (
        !row.booking_id ||
        !row.operation_id ||
        (row.operation_type !== 'TRANSACTION' && row.operation_type !== 'SUBSCRIPTION_BOOKING')
      )
        return { ...status, dispatched: seat };
      return {
        ...status,
        dispatched: {
          ...seat,
          checkout: {
            bookingId: row.booking_id,
            operationId: row.operation_id,
            operationType: row.operation_type,
          },
        },
      };
    });
  }
  return {
    assignment: (tenantId, gameId) => assignedGame(scope, tenantId, gameId),
    readOwnAdmission(input, invitationId, reservationId) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const owner = assignedGame(scope, input.tenantId, input.gameId);
        if (!owner) return null;
        await client.query('select id from games.games where tenant_id=$1 and id=$2 for share', [
          input.tenantId,
          input.gameId,
        ]);
        const access = await inspectGameAccess(
          client,
          owner,
          { ...input, actorUserId: input.userId },
          invitationId,
        );
        if (!access || access.revision !== input.gameRevision || access.clientId !== input.clientId)
          return null;
        if (reservationId) {
          const hold = await client.query(
            `select r.id from games.seat_reservations r
        join eligibility.payment_snapshots s on s.tenant_id=r.tenant_id and s.activity_type='GAME'
          and s.activity_id=r.game_id and s.player_id=r.user_id and s.decision_id=r.eligibility_decision_id
        join eligibility.decisions d on d.tenant_id=r.tenant_id and d.id=r.eligibility_decision_id
         and d.activity_type='GAME' and d.activity_id=r.game_id and d.player_id=r.user_id
         and d.status='ALLOWED' and d.constraint_source='CUP_D04' and d.details->>'handoffId'=$6
        where r.tenant_id=$1 and r.game_id=$2 and r.user_id=$3 and r.id=$4 and r.state='ACTIVE'
        and r.payment_state='REQUIRES_ACTION' and r.expires_at>clock_timestamp()
        and s.snapshot->>'owner'='LK1_SPLIT' and s.snapshot->>'clientId'=$5
        and s.snapshot->>'reservationId'=r.id::text`,
            [
              input.tenantId,
              input.gameId,
              input.userId,
              reservationId,
              input.clientId,
              owner.handoffId,
            ],
          );
          if (hold.rowCount !== 1) return null;
        }
        return access;
      });
    },
    readOwnPromotion(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const owner = assignedGame(scope, input.tenantId, input.gameId);
        if (!owner) return null;
        const event = await queryOne<{ id: string; revision: string; waitlist_entry_id: string }>(
          client,
          `select o.id,o.payload->>'aggregateRevision' revision,e.id waitlist_entry_id
       from games.participations p join games.waitlist_entries e on e.tenant_id=p.tenant_id and e.user_id=p.user_id
         and e.game_id=p.game_id and e.state='PROMOTED' and e.eligibility_decision_id=p.eligibility_decision_id
       join eligibility.decisions d on d.tenant_id=p.tenant_id and d.id=p.eligibility_decision_id
        and d.activity_id=p.game_id and d.player_id=p.user_id and d.action='JOIN_WAITLIST' and d.constraint_source='CUP_D04'
        and d.details->>'handoffId'=$4
       join audit.outbox_events o on o.tenant_id=p.tenant_id and o.aggregate_id=p.game_id
        and o.event_type='game.waitlist.promoted.v1' and o.payload->>'targetId'=p.id::text
        and o.payload->>'targetRelation'='PARTICIPANT' and o.payload->>'waitlistEntryId'=e.id::text
       where p.tenant_id=$1 and p.game_id=$2 and p.user_id=$3 and p.state='ACTIVE'`,
          [input.tenantId, input.gameId, input.userId, owner.handoffId],
        );
        return event ?? null;
      });
    },
    viewerStatus,
    async dispatchedSeat(input) {
      const result = await viewerStatus(input);
      return result.dispatched ?? null;
    },
    reserveSplit(input) {
      return reserveLegacySplit(pool, input, scope);
    },
    checkout(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const exerciseHash = createHash('sha256')
          .update('phub-local-public-clone-v1:viva-exercise:' + input.exerciseId.toLowerCase())
          .digest('hex');
        // One dispatch per seat. A lost HTTP response must not start a second payment.
        const row = await queryOne<{ operation_id: string; expires_at: Date }>(
          client,
          `
          select s.operation_id,r.expires_at from games.seat_reservations r
          join games.games g on g.tenant_id=r.tenant_id and g.id=r.game_id
          join eligibility.payment_snapshots s on s.tenant_id=r.tenant_id and s.activity_id=r.game_id
            and s.activity_type='GAME' and s.player_id=r.user_id and s.decision_id=r.eligibility_decision_id
          join integration.external_entity_map e on e.tenant_id=g.tenant_id and e.internal_id=g.id
            and e.external_system='VIVA' and e.entity_type='exercise' and e.sync_status='synced'
            and e.last_synced_at is not null and e.sync_error_code is null and e.external_id in ($5,$6)
          where r.tenant_id=$1 and r.game_id=$2 and r.id=$3 and r.user_id=$4
            and g.lifecycle_state='SCHEDULED' and g.payment_mode='SPLIT'
            and ((r.state='ACTIVE' and r.payment_state='REQUIRES_ACTION' and r.expires_at>clock_timestamp()) or ($8::boolean and r.state in ('ACTIVE','EXPIRED') and (s.snapshot || r.lk1_checkout) ? 'dispatch'))
            and s.snapshot->>'owner'='LK1_SPLIT' and s.snapshot->>'reservationId'=r.id::text
            and s.snapshot->>'clientId'=$7 for update of g,r`,
          [
            input.tenantId,
            input.gameId,
            input.reservationId,
            input.actorUserId,
            input.exerciseId,
            exerciseHash,
            input.clientId,
            !!input.result,
          ],
        );
        if (!row) return null;
        const owner = assignedGame(scope, input.tenantId, input.gameId);
        if (owner && !input.result) {
          const check = await inspectGameAccess(client, owner, input);
          if (!check || check.clientId !== input.clientId) return null;
          const original = await client.query(
            `select d.id from games.seat_reservations r
          join eligibility.decisions d on d.tenant_id=r.tenant_id and d.id=r.eligibility_decision_id
          and d.activity_type='GAME' and d.activity_id=r.game_id and d.player_id=r.user_id
          where r.tenant_id=$1 and r.id=$2 and d.status='ALLOWED' and d.constraint_source='CUP_D04'
          and d.details->>'handoffId'=$3 and d.details->>'clientId'=$4`,
            [input.tenantId, input.reservationId, owner.handoffId, input.clientId],
          );
          if (original.rowCount !== 1) return null;
        }
        const result = input.result;
        const payload = result
          ? { ...result, exerciseId: input.exerciseId }
          : {
              paymentRef: input.paymentRef,
              exerciseId: input.exerciseId,
              ...(input.visit ? { visit: input.visit } : {}),
            };
        const updated = await client.query(
          `update games.seat_reservations r
           set lk1_checkout=r.lk1_checkout || $3::jsonb
           from eligibility.payment_snapshots s
           where s.tenant_id=$1 and s.operation_id=$2 and r.id=$9 and r.tenant_id=s.tenant_id
           and r.game_id=$8 and r.user_id=$7 and r.eligibility_decision_id=s.decision_id
           and s.snapshot->>'reservationId'=r.id::text
           and ($4::boolean or ((s.snapshot || r.lk1_checkout)->>'expiresAt')::timestamptz>clock_timestamp())
           and coalesce((s.snapshot || r.lk1_checkout)->>'reconciliation','REQUIRED')='REQUIRED'
           and (not ((s.snapshot || r.lk1_checkout) ? 'checkout') or ($4::boolean and (s.snapshot || r.lk1_checkout)->'checkout' = $3::jsonb->'checkout'))
           and not exists (
             select 1 from eligibility.payment_snapshots previous
             where previous.tenant_id=$1 and previous.player_id=$7 and previous.activity_id=$8
               and previous.activity_type='GAME' and previous.operation_id<>$2
               and previous.snapshot->>'owner'='LK1_SPLIT'
               and exists (
                 select 1 from games.seat_reservations prior
                 where prior.tenant_id=previous.tenant_id and prior.game_id=$8 and prior.user_id=$7
                   and prior.id::text=previous.snapshot->>'reservationId'
                   and prior.state in ('ACTIVE','EXPIRED','CANCELLED')
                   and (previous.snapshot || prior.lk1_checkout) ? 'dispatch'
                     and coalesce((previous.snapshot || prior.lk1_checkout)->>'reconciliation','REQUIRED') in ('REQUIRED','REVIEW_RETURN'))
           )
           and case when $4::boolean then (s.snapshot || r.lk1_checkout)->'dispatch'->>'paymentRef'=$5
             and ( $3::jsonb->'checkout'->>'operationType'<>'SUBSCRIPTION_BOOKING' or (s.snapshot || r.lk1_checkout)->'dispatch' ? 'visit')
             and (not ((s.snapshot || r.lk1_checkout)->'dispatch' ? 'visit') or $3::jsonb->'checkout'->>'operationType'='SUBSCRIPTION_BOOKING'
                 or $3::jsonb->'checkout' ? 'hub')
             and (s.snapshot || r.lk1_checkout)->'dispatch'->>'exerciseId'=$6 else not ((s.snapshot || r.lk1_checkout) ? 'dispatch') end`,
          [
            input.tenantId,
            row.operation_id,
            JSON.stringify(result ? { checkout: payload } : { dispatch: payload }),
            !!result,
            input.paymentRef,
            input.exerciseId,
            input.actorUserId,
            input.gameId,
            input.reservationId,
          ],
        );
        return updated.rowCount === 1 ? new Date(row.expires_at).toISOString() : null;
      });
    },
    resolve(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<BridgeRow>(
          client,
          `select identity_map.user_id,
                  profile.display_name,
                  profile.phone_e164,
                  case when cup.player_id is not null then profile.level_label end as level_label,
                  case when cup.player_id is not null then profile.level_value end as level_value,
                  game.id as game_id,
                  game.revision as game_revision,game.payment_mode,
                  (select v.external_id from integration.external_entity_map v
                     where v.tenant_id=actor.tenant_id and v.internal_id=actor.id and v.external_system='VIVA'
                       and v.entity_type='viva_profile' and v.sync_status='synced' and v.last_synced_at is not null
                       and v.sync_error_code is null) as client_id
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
            ...(row.payment_mode === 'SPLIT' ? { split: true } : {}),
            ...(row.client_id ? { clientId: row.client_id } : {}),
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
