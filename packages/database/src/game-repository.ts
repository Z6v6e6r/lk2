import { randomUUID } from 'node:crypto';

import {
  gameLevelD04Unavailable,
  insertGameLevelD04Anchor,
  type GameLevelD04,
  type GameLevelD04Rejection,
} from './game-level-d04.js';
import {
  gameCardProjectionInputSchema,
  gameDomainEventSchema,
  type GameCardProjectionInput,
  type GameKind,
  type GameLifecycleState,
  type GamePlayerLevel,
  type GameResultSetInput,
  type GameVisibility,
} from '@phub/games';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export const GAME_TEST_COURTS_PERMISSION = 'games.test-courts';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Existing PadlHub identities verified by read-only beta mapping/projection reads on 2026-09-28.
// This temporary two-court pilot has no provider IDs and creates no alternative identity.
// Owner: Games/LK2. Review after the booking pilot; retain deny rules until its games are retired.
export const GAME_TEST_COURT_SCOPE = {
  tenantId: 'd0ba848e-d2a3-4c3d-b917-43227c780373',
  stationId: '43363625-864a-4248-bcde-539bfd623170',
  courts: [
    { id: '68ab0b98-1a66-486b-b6a6-18486407d6a4', title: 'Корт №1 тест панорамик' },
    { id: '7bd207e1-8d09-46bc-9be1-dc21b3063ca6', title: 'Корт №2 тест панорамик' },
  ],
} as const;

/** Classification only: never grants access, and remains active when the pilot is disabled. */
export function isRestrictedGameTestCourt(tenantId: string, courtId?: string | null): boolean {
  return (
    tenantId === GAME_TEST_COURT_SCOPE.tenantId &&
    GAME_TEST_COURT_SCOPE.courts.some((court) => court.id === courtId)
  );
}

export function isExactGameTestCourtPair(
  tenantId: string,
  stationId: string,
  courtId?: string | null,
): boolean {
  return (
    stationId === GAME_TEST_COURT_SCOPE.stationId && isRestrictedGameTestCourt(tenantId, courtId)
  );
}

// Trusted server constants only. Apply before LIMIT, including when the pilot is disabled.
// Pure initialization keeps unrelated migration bundles free of this unused pilot registry.
export const GAME_TEST_COURT_PUBLIC_FILTER = /* @__PURE__ */ (() =>
  `not (tenant_id = '${GAME_TEST_COURT_SCOPE.tenantId}'::uuid
  and coalesce(base_payload #>> '{court,id}', '') in (${GAME_TEST_COURT_SCOPE.courts.map((court) => `'${court.id}'`).join(', ')}))`)();

/**
 * Reads the stored grant. While `BETA_FULL_CLIENT_ACCESS_ENABLED=true` the beta client catalog
 * (which includes `games.test-courts`) is converged into `identity.user_access_profiles` on every
 * client token issuance, so any beta sign-in can test the two courts; admin roles and JWT claims
 * alone never grant it.
 */
export async function hasGameTestCourtAccess(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  if (tenantId !== GAME_TEST_COURT_SCOPE.tenantId) return false;
  const result = await client.query(
    `select 1 from identity.user_access_profiles access
       join identity.users usr on usr.tenant_id = access.tenant_id and usr.id = access.user_id
      where access.tenant_id = $1 and access.user_id = $2 and usr.status = 'ACTIVE'
        and $3 = any(access.permissions)`,
    [tenantId, userId, GAME_TEST_COURTS_PERMISSION],
  );
  return result.rows.length === 1;
}

export interface GameTestCourt {
  readonly id: string;
  readonly title: string;
  readonly stationId: string;
}

interface AdmissionAuditContext {
  readonly commandType: 'game.join.v1' | 'game.waitlist.join.v1';
  readonly correlationId: string;
}

/** Identifier-only rejection audit; does not create an idempotency or business-state record. */
export async function auditGameTestCourtDenial(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly commandType: string;
    readonly correlationId: string;
    readonly gameId?: string;
  },
): Promise<void> {
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id, result, reason, correlation_id
     ) values ($1, $2, $3, 'GAME', $4, 'REJECTED', 'GAME_TEST_COURT_ACCESS_DENIED', $5)`,
    [
      input.tenantId,
      input.actorUserId,
      input.commandType.toUpperCase().replaceAll('.', '_'),
      input.gameId ?? null,
      input.correlationId,
    ],
  );
}

export interface GameTestCourtRepository {
  list(tenantId: string, userId: string): Promise<readonly GameTestCourt[]>;
  hasAccess(tenantId: string, userId: string): Promise<boolean>;
  canJoin(
    tenantId: string,
    userId: string,
    gameId: string,
    audit: AdmissionAuditContext,
  ): Promise<boolean>;
}

export function createGameTestCourtRepository(
  pool: Pool,
  enabled = false,
): GameTestCourtRepository {
  return {
    async canJoin(tenantId, userId, gameId, audit) {
      if (tenantId !== GAME_TEST_COURT_SCOPE.tenantId) return true;
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<{
          station_id: string;
          court_id: string | null;
          payment_mode: string;
        }>(
          'select station_id, court_id, payment_mode from games.games where tenant_id = $1 and id = $2',
          [tenantId, gameId],
        );
        const game = result.rows[0];
        // Missing games follow the normal repository rejection/audit path.
        if (!game) return true;
        if (!isRestrictedGameTestCourt(tenantId, game.court_id)) return true;
        const allowed =
          enabled &&
          isExactGameTestCourtPair(tenantId, game.station_id, game.court_id) &&
          game.payment_mode === 'NO_PAYMENT' &&
          (await hasGameTestCourtAccess(client, tenantId, userId));
        if (!allowed)
          await auditGameTestCourtDenial(client, {
            tenantId,
            actorUserId: userId,
            gameId,
            ...audit,
          });
        return allowed;
      });
    },
    async hasAccess(tenantId, userId) {
      if (!enabled || tenantId !== GAME_TEST_COURT_SCOPE.tenantId) return false;
      return withTenantTransaction(pool, tenantId, (client) =>
        hasGameTestCourtAccess(client, tenantId, userId),
      );
    },
    async list(tenantId, userId) {
      if (!enabled || tenantId !== GAME_TEST_COURT_SCOPE.tenantId) return [];
      return withTenantTransaction(pool, tenantId, async (client) => {
        if (!(await hasGameTestCourtAccess(client, tenantId, userId))) return [];
        const result = await client.query<{ internal_id: string }>(
          `select distinct mapping.internal_id
             from integration.external_entity_map mapping
             join locations.profiles station on station.tenant_id = mapping.tenant_id
              and station.id = $2 and station.publication_status = 'PUBLISHED'
            where mapping.tenant_id = $1 and mapping.external_system = 'LK_LEGACY_SNAPSHOT'
              and mapping.sync_status = 'synced' and mapping.sync_error_code is null
              and mapping.entity_type = 'game_court' and mapping.internal_id = any($3::uuid[])`,
          [
            tenantId,
            GAME_TEST_COURT_SCOPE.stationId,
            GAME_TEST_COURT_SCOPE.courts.map((court) => court.id),
          ],
        );
        const ids = new Set(result.rows.map((row) => row.internal_id));
        if (!GAME_TEST_COURT_SCOPE.courts.every((court) => ids.has(court.id))) return [];
        return GAME_TEST_COURT_SCOPE.courts.map((court) => ({
          ...court,
          stationId: GAME_TEST_COURT_SCOPE.stationId,
        }));
      });
    },
  };
}

export type GamePaymentMode = 'ORGANIZER_PAYS' | 'SPLIT' | 'SUBSCRIPTION' | 'NO_PAYMENT';
export type GameCancellationReason =
  'ORGANIZER_REQUEST' | 'VENUE_UNAVAILABLE' | 'WEATHER' | 'SAFETY' | 'OTHER';

export interface StoredGame {
  readonly id: string;
  readonly tenantId: string;
  readonly revision: number;
  readonly organizerUserId: string;
  readonly title: string;
  readonly kind: GameKind;
  readonly visibility: GameVisibility;
  readonly lifecycleState: GameLifecycleState;
  readonly stationId: string;
  readonly courtId: string | null;
  readonly bookingId: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly timezone: string;
  readonly capacity: number;
  readonly waitlistEnabled: boolean;
  readonly joinCutoffAt: string | null;
  readonly paymentMode: GamePaymentMode;
  readonly levelFrom: GamePlayerLevel | null;
  readonly levelTo: GamePlayerLevel | null;
  readonly resultState:
    | 'NOT_AVAILABLE'
    | 'AWAITING_SUBMISSION'
    | 'PENDING_CONFIRMATION'
    | 'CONFIRMED'
    | 'DISPUTED'
    | 'VOID';
  readonly cardProjectionRevision: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredGameCardProjection {
  /** Private, same-statement/revision canonical evidence; never a public payment heuristic. */
  readonly localCancellationOrganizerUserId?: string | null;
  /** Private evidence from the current aggregate/source reconciliation, never card creation age. */
  readonly rosterVerifiedAt?: string | null;
  readonly gameId: string;
  readonly aggregateRevision: number;
  readonly projectionRevision: number;
  readonly lifecycleState: 'SCHEDULED' | 'IN_PROGRESS' | 'FINISHED' | 'CANCELLED';
  readonly visibility: GameVisibility;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly basePayload: GameCardProjectionInput;
  readonly projectedAt: string;
}

export interface StoredGameCardProjectionPage {
  readonly items: readonly StoredGameCardProjection[];
  readonly next?: { readonly startsAt: string; readonly gameId: string };
}

export interface GameRecommendationProjectionInputs {
  readonly candidates: readonly StoredGameCardProjection[];
  readonly history: readonly StoredGameCardProjection[];
}

export interface GameCardProjectionLag {
  readonly gameId: string;
  readonly aggregateRevision: number;
  readonly projectionRevision: number | null;
  readonly lifecycleState: Exclude<GameLifecycleState, 'DRAFT' | 'PROVISIONING'>;
}

export interface ClaimedGameScheduledCommand {
  readonly id: string;
  readonly gameId: string;
  readonly commandType:
    | 'game.provisioning.advance.v1'
    | 'game.reservation.expire.v1'
    | 'game.waitlist.promote.v1'
    | 'game.lifecycle.start.v1'
    | 'game.lifecycle.finish.v1'
    | 'game.integration.reconcile.v1';
  readonly expectedRevision: number | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attempts: number;
}

export type GameLifecycleCommandType = 'game.lifecycle.start.v1' | 'game.lifecycle.finish.v1';

export type GameLifecycleCommandExecutionResult =
  | {
      readonly outcome: 'applied';
      readonly gameId: string;
      readonly lifecycleState: 'IN_PROGRESS' | 'FINISHED';
      readonly revision: number;
      readonly eventId: string;
    }
  | {
      readonly outcome: 'already_applied';
      readonly gameId: string;
    }
  | {
      readonly outcome: 'rescheduled';
      readonly gameId: string;
      readonly dueAt: string;
      readonly expectedRevision: number;
    }
  | { readonly outcome: 'not_claimed' };

export interface CreateStoredGameInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
  readonly title: string;
  readonly kind: GameKind;
  readonly visibility: GameVisibility;
  readonly stationId: string;
  readonly courtId?: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly timezone: string;
  readonly capacity: number;
  readonly waitlistEnabled: boolean;
  readonly joinCutoffAt?: string;
  readonly paymentMode: GamePaymentMode;
  readonly levelFrom?: GamePlayerLevel;
  readonly levelTo?: GamePlayerLevel;
  /**
   * Managed commercial CREATE only: the server-derived draft aggregate id and operation id. A
   * retry with the same request key resumes exactly that draft; every other caller keeps the
   * database-generated defaults.
   */
  readonly gameId?: string;
  readonly operationId?: string;
  readonly wholeCourtCheckout?: WholeCourtCheckoutBinding;
  readonly inviteeUserIds?: readonly string[];
}

export interface WholeCourtCheckoutBinding {
  readonly providerClientId: string;
  readonly providerStationId: string;
  readonly providerRoomId: string;
  readonly amountMinor: number;
}

export interface WholeCourtCheckoutReceipt {
  readonly provider: 'VIVA';
  readonly transactionId: string;
  readonly bookingId: string;
  readonly exerciseId: string;
  readonly amountMinor: number;
  readonly currency: 'RUB';
  readonly confirmedAt: string;
}

function validWholeCourtBinding(
  binding: WholeCourtCheckoutBinding,
  validId: (value: unknown) => boolean,
): boolean {
  return (
    Object.keys(binding).sort().join() ===
      'amountMinor,providerClientId,providerRoomId,providerStationId' &&
    [binding.providerClientId, binding.providerStationId, binding.providerRoomId].every(validId) &&
    Number.isSafeInteger(binding.amountMinor) &&
    binding.amountMinor > 0 &&
    binding.amountMinor <= 10_000_000
  );
}

export type CreateStoredGameResult =
  | {
      readonly outcome: 'applied';
      readonly gameId: string;
      readonly operationId: string;
      readonly revision: number;
      readonly committedAt: string;
      readonly replayed: boolean;
    }
  | {
      readonly outcome: 'rejected';
      readonly code:
        | 'GAME_START_TIME_PASSED'
        | 'GAME_LOCATION_INVALID'
        | 'GAME_SLOT_UNAVAILABLE'
        | 'GAME_INVITEE_INELIGIBLE'
        | GameLevelD04Rejection
        | typeof gameLevelD04Unavailable;
    }
  | { readonly outcome: 'idempotency_conflict' };

export interface CancelStoredGameInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly gameId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
  readonly reasonCode: GameCancellationReason;
  readonly note?: string | null;
}

export type CancelStoredGameResult =
  | {
      readonly outcome: 'applied';
      readonly commandId: string;
      readonly gameId: string;
      readonly revision: number;
      readonly committedAt: string;
      readonly replayed: boolean;
    }
  | {
      readonly outcome: 'rejected';
      readonly code: 'GAME_NOT_FOUND' | 'GAME_NOT_CANCELLABLE' | 'GAME_PAYMENT_REQUIRED';
      readonly currentRevision?: number;
      readonly replayed: boolean;
    }
  | { readonly outcome: 'idempotency_conflict' };

export type GameManagementOperation =
  | {
      readonly commandType: 'game.create.v1';
      readonly result: Extract<CreateStoredGameResult, { readonly outcome: 'applied' }>;
    }
  | {
      /**
       * Managed commercial CREATE: the command is durably accepted but the game is still
       * `PROVISIONING` and the operation `PENDING`. Readback must report it as unresolved, never
       * as a completed create.
       */
      readonly commandType: 'game.create.v1';
      readonly state: 'PENDING';
      readonly pending: {
        readonly gameId: string;
        readonly operationId: string;
        readonly revision: number;
        readonly createdAt: string;
        readonly updatedAt: string;
      };
    }
  | {
      readonly commandType: 'game.cancel.v1';
      readonly result: Extract<CancelStoredGameResult, { readonly outcome: 'applied' }>;
    };

type StoredCreateAppliedResult = Omit<
  Extract<CreateStoredGameResult, { readonly outcome: 'applied' }>,
  'replayed'
>;

export interface GameRepository {
  get(tenantId: string, gameId: string): Promise<StoredGame | undefined>;
  create(input: CreateStoredGameInput): Promise<CreateStoredGameResult>;
  canViewFriendInvitation?(tenantId: string, gameId: string, viewerId: string): Promise<boolean>;
  cancel(input: CancelStoredGameInput): Promise<CancelStoredGameResult>;
  getManagementOperation(input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly operationId: string;
  }): Promise<GameManagementOperation | undefined>;
  upsertCardProjection(input: {
    readonly tenantId: string;
    readonly projectionRevision: number;
    readonly snapshot: GameCardProjectionInput;
  }): Promise<'applied' | 'stale' | 'game_not_found'>;
  listPublicCardProjections(input: {
    readonly tenantId: string;
    readonly limit: number;
    readonly after?: { readonly startsAt: string; readonly gameId: string };
  }): Promise<StoredGameCardProjectionPage>;
  getCardProjections?(
    tenantId: string,
    gameIds: readonly string[],
  ): Promise<ReadonlyMap<string, StoredGameCardProjection>>;
  getCardProjection(
    tenantId: string,
    gameId: string,
  ): Promise<StoredGameCardProjection | undefined>;
  listViewerCardProjections(input: {
    readonly tenantId: string;
    readonly viewerUserId: string;
    readonly scope: 'UPCOMING' | 'HISTORY';
    readonly retainedResultsOnly?: boolean;
    readonly limit: number;
    readonly after?: { readonly startsAt: string; readonly gameId: string };
  }): Promise<StoredGameCardProjectionPage>;
  listRecommendationCardProjections(input: {
    readonly tenantId: string;
    readonly viewerUserId: string;
    readonly candidateLimit: number;
    readonly historyLimit: number;
    readonly localDate?: string;
  }): Promise<GameRecommendationProjectionInputs>;
  listCardProjectionLag(input: {
    readonly tenantId: string;
    readonly limit: number;
  }): Promise<readonly GameCardProjectionLag[]>;
  projectCardEvent(input: {
    readonly tenantId: string;
    readonly eventId: string;
    readonly gameId: string;
  }): Promise<
    'applied' | 'duplicate' | 'stale' | 'game_not_found' | 'not_card_visible' | 'dependency_missing'
  >;
  claimScheduledCommands(input: {
    readonly tenantId: string;
    readonly workerId: string;
    readonly limit: number;
    readonly commandTypes?: readonly ClaimedGameScheduledCommand['commandType'][];
  }): Promise<readonly ClaimedGameScheduledCommand[]>;
  executeLifecycleCommand(input: {
    readonly tenantId: string;
    readonly workerId: string;
    readonly commandId: string;
    readonly correlationId: string;
    readonly occurredAt?: Date;
  }): Promise<GameLifecycleCommandExecutionResult>;
  completeScheduledCommand(input: {
    readonly tenantId: string;
    readonly workerId: string;
    readonly commandId: string;
  }): Promise<boolean>;
  retryScheduledCommand(input: {
    readonly tenantId: string;
    readonly workerId: string;
    readonly commandId: string;
    readonly errorCode: string;
    readonly availableAt: string;
  }): Promise<'retry_scheduled' | 'attempts_exhausted' | 'not_claimed'>;
}

interface GameRow extends QueryResultRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly revision: string | number;
  readonly organizer_user_id: string;
  readonly title: string;
  readonly kind: GameKind;
  readonly visibility: GameVisibility;
  readonly lifecycle_state: GameLifecycleState;
  readonly station_id: string;
  readonly court_id: string | null;
  readonly booking_id: string | null;
  readonly starts_at: Date | string;
  readonly ends_at: Date | string;
  readonly timezone: string;
  readonly capacity: number;
  readonly waitlist_enabled: boolean;
  readonly join_cutoff_at: Date | string | null;
  readonly payment_mode: GamePaymentMode;
  readonly level_from: GamePlayerLevel | null;
  readonly level_to: GamePlayerLevel | null;
  readonly result_state: StoredGame['resultState'];
  readonly card_projection_revision: string | number | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

interface IdempotencyRow extends QueryResultRow {
  readonly command_type: string;
  readonly request_hash: string;
  readonly state: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  readonly result_payload: unknown;
  readonly completed_at: Date | string | null;
}

interface CanonicalGameLevelRow extends QueryResultRow {
  readonly id: string;
  readonly code: GamePlayerLevel;
  readonly rank: number | string;
  readonly scale_version: number | string;
}

interface ProjectionRow extends QueryResultRow {
  readonly local_cancellation_organizer_user_id?: string | null;
  readonly roster_verified_at?: Date | string | null;
  readonly game_id: string;
  readonly aggregate_revision: string | number;
  readonly projection_revision: string | number;
  readonly lifecycle_state: StoredGameCardProjection['lifecycleState'];
  readonly visibility: GameVisibility;
  readonly starts_at: Date | string;
  readonly ends_at: Date | string;
  readonly base_payload: unknown;
  readonly projected_at: Date | string;
}

interface RecommendationProjectionRow extends ProjectionRow {
  readonly input_kind: 'candidate' | 'history';
}

interface ProjectionSourceGameRow extends GameRow {
  readonly station_name: string;
  readonly station_short_address: string | null;
  readonly court_name: string | null;
}

interface ProjectionParticipantRow extends QueryResultRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly photo_url: string | null;
  readonly level_label: GamePlayerLevel | null;
  readonly level_value: number | string | null;
  readonly role: 'ORGANIZER' | 'PLAYER';
  readonly payment_state: 'NOT_REQUIRED' | 'PAID' | 'REFUND_PENDING' | 'REFUNDED';
}

interface ProjectionReservationRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly expires_at: Date | string;
  readonly payment_state: 'REQUIRES_ACTION' | 'PROCESSING' | 'PAID' | 'FAILED' | 'EXPIRED';
  readonly owner_waitlist_entry_id: string | null;
}

interface ProjectionWaitlistRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly position: string | number;
}

interface ProjectionResultRow extends QueryResultRow {
  readonly id: string;
  readonly submitted_by_user_id: string;
  readonly submitted_at: Date | string;
  readonly confirmation_quorum: number;
  readonly score_payload: unknown;
  readonly roster_snapshot: unknown;
}

interface ProjectionReviewRow extends QueryResultRow {
  readonly reviewer_user_id: string;
  readonly decision: 'PENDING' | 'CONFIRMED' | 'DISPUTED';
}

interface ScheduledCommandRow extends QueryResultRow {
  readonly id: string;
  readonly game_id: string;
  readonly command_type: ClaimedGameScheduledCommand['commandType'];
  readonly expected_revision: string | number | null;
  readonly payload: unknown;
  readonly attempts: number;
}

interface ClaimedLifecycleCommandRow extends QueryResultRow {
  readonly id: string;
  readonly game_id: string;
  readonly command_type: GameLifecycleCommandType;
  readonly due_at: Date | string;
  readonly expected_revision: string | number | null;
}

interface LifecycleGameRow extends QueryResultRow {
  readonly id: string;
  readonly revision: string | number;
  readonly lifecycle_state: GameLifecycleState;
  readonly starts_at: Date | string;
  readonly ends_at: Date | string;
}

interface AttemptsRow extends QueryResultRow {
  readonly attempts: number;
}

const GAME_COLUMNS = `
  id, tenant_id, revision, organizer_user_id, title, kind, visibility,
  lifecycle_state, station_id, court_id, booking_id, starts_at, ends_at,
  timezone, capacity, waitlist_enabled, join_cutoff_at, payment_mode,
  level_from, level_to, result_state, card_projection_revision, created_at, updated_at
`;

function timestamp(value: Date | string): string {
  return new Date(value).toISOString();
}

function nullableTimestamp(value: Date | string | null): string | null {
  return value === null ? null : timestamp(value);
}

function positiveInteger(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error('GAME_REVISION_INVALID');
  return parsed;
}

function nullablePositiveInteger(value: string | number | null): number | null {
  return value === null ? null : positiveInteger(value);
}

function mapGame(row: GameRow): StoredGame {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    revision: positiveInteger(row.revision),
    organizerUserId: row.organizer_user_id,
    title: row.title,
    kind: row.kind,
    visibility: row.visibility,
    lifecycleState: row.lifecycle_state,
    stationId: row.station_id,
    courtId: row.court_id,
    bookingId: row.booking_id,
    startsAt: timestamp(row.starts_at),
    endsAt: timestamp(row.ends_at),
    timezone: row.timezone,
    capacity: row.capacity,
    waitlistEnabled: row.waitlist_enabled,
    joinCutoffAt: nullableTimestamp(row.join_cutoff_at),
    paymentMode: row.payment_mode,
    levelFrom: row.level_from,
    levelTo: row.level_to,
    resultState: row.result_state,
    cardProjectionRevision: nullablePositiveInteger(row.card_projection_revision),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

// Correlates only the canonical aggregate at the exact projection revision. Missing/stale
// projections cannot advertise a command that the local NO_PAYMENT writer cannot perform.
function localCancellationOrganizerSql(projection: 'games.card_projections' | 'p'): string {
  return `(select g.organizer_user_id from games.games g
    where g.tenant_id = ${projection}.tenant_id and g.id = ${projection}.game_id
      and g.revision = ${projection}.aggregate_revision
      and g.organizer_user_id::text = ${projection}.base_payload ->> 'organizerUserId'
      and g.lifecycle_state = 'SCHEDULED' and ${projection}.lifecycle_state = 'SCHEDULED'
      and g.starts_at = ${projection}.starts_at and g.starts_at > statement_timestamp()
      and g.payment_mode = 'NO_PAYMENT') as local_cancellation_organizer_user_id`;
}

function mapProjection(row: ProjectionRow): StoredGameCardProjection {
  return {
    localCancellationOrganizerUserId: row.local_cancellation_organizer_user_id ?? null,
    ...(row.roster_verified_at !== undefined
      ? {
          rosterVerifiedAt:
            row.roster_verified_at === null ? null : timestamp(row.roster_verified_at),
        }
      : {}),
    gameId: row.game_id,
    aggregateRevision: positiveInteger(row.aggregate_revision),
    projectionRevision: positiveInteger(row.projection_revision),
    lifecycleState: row.lifecycle_state,
    visibility: row.visibility,
    startsAt: timestamp(row.starts_at),
    endsAt: timestamp(row.ends_at),
    basePayload: gameCardProjectionInputSchema.parse(row.base_payload),
    projectedAt: timestamp(row.projected_at),
  };
}

function scoreSets(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>).sets;
}

function resultRoster(value: unknown): readonly string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  const participantUserIds = (value as Record<string, unknown>).participantUserIds;
  return Array.isArray(participantUserIds) &&
    participantUserIds.every((item) => typeof item === 'string')
    ? participantUserIds
    : [];
}

function storedCreateResult(
  value: unknown,
  fallbackCommittedAt?: string,
): StoredCreateAppliedResult | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.outcome !== 'applied' ||
    typeof candidate.gameId !== 'string' ||
    typeof candidate.operationId !== 'string' ||
    typeof candidate.revision !== 'number' ||
    !Number.isSafeInteger(candidate.revision) ||
    candidate.revision <= 0
  ) {
    return undefined;
  }
  const committedAt =
    typeof candidate.committedAt === 'string' && !Number.isNaN(Date.parse(candidate.committedAt))
      ? candidate.committedAt
      : fallbackCommittedAt;
  if (!committedAt || Number.isNaN(Date.parse(committedAt))) return undefined;
  return {
    outcome: 'applied',
    gameId: candidate.gameId,
    operationId: candidate.operationId,
    revision: candidate.revision,
    committedAt,
  };
}

async function existingCommand(
  client: PoolClient,
  input: Pick<CreateStoredGameInput, 'tenantId' | 'actorUserId' | 'idempotencyKey'>,
): Promise<IdempotencyRow | undefined> {
  return queryOne<IdempotencyRow>(
    client,
    `select command_type, request_hash, state, result_payload, completed_at
       from games.command_idempotency
      where tenant_id = $1 and principal_key = $2 and idempotency_key = $3
      for update`,
    [input.tenantId, `user:${input.actorUserId}`, input.idempotencyKey],
  );
}

function replayCreate(
  row: IdempotencyRow | undefined,
  requestHash: string,
): CreateStoredGameResult | undefined {
  if (!row) return undefined;
  if (
    row.command_type !== 'game.create.v1' ||
    row.request_hash !== requestHash ||
    row.state !== 'COMPLETED'
  ) {
    return { outcome: 'idempotency_conflict' };
  }
  const stored = storedCreateResult(
    row.result_payload,
    row.completed_at == null ? undefined : timestamp(row.completed_at),
  );
  if (!stored) throw new Error('GAME_IDEMPOTENCY_RESULT_INVALID');
  return { ...stored, replayed: true };
}

function storedCancelResult(
  value: unknown,
): Exclude<CancelStoredGameResult, { outcome: 'idempotency_conflict' }> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.outcome === 'rejected') {
    if (
      !['GAME_NOT_FOUND', 'GAME_NOT_CANCELLABLE', 'GAME_PAYMENT_REQUIRED'].includes(
        String(candidate.code),
      )
    ) {
      return undefined;
    }
    return {
      outcome: 'rejected',
      code: candidate.code as Extract<CancelStoredGameResult, { outcome: 'rejected' }>['code'],
      ...(typeof candidate.currentRevision === 'number'
        ? { currentRevision: candidate.currentRevision }
        : {}),
      replayed: true,
    };
  }
  if (
    candidate.outcome !== 'applied' ||
    typeof candidate.commandId !== 'string' ||
    typeof candidate.gameId !== 'string' ||
    typeof candidate.revision !== 'number' ||
    !Number.isSafeInteger(candidate.revision) ||
    candidate.revision <= 0 ||
    typeof candidate.committedAt !== 'string' ||
    Number.isNaN(Date.parse(candidate.committedAt))
  ) {
    return undefined;
  }
  return {
    outcome: 'applied',
    commandId: candidate.commandId,
    gameId: candidate.gameId,
    revision: candidate.revision,
    committedAt: candidate.committedAt,
    replayed: true,
  };
}

function replayCancel(
  row: IdempotencyRow | undefined,
  requestHash: string,
): CancelStoredGameResult | undefined {
  if (!row) return undefined;
  if (
    row.command_type !== 'game.cancel.v1' ||
    row.request_hash !== requestHash ||
    row.state !== 'COMPLETED'
  ) {
    return { outcome: 'idempotency_conflict' };
  }
  const stored = storedCancelResult(row.result_payload);
  if (!stored) throw new Error('GAME_IDEMPOTENCY_RESULT_INVALID');
  return stored;
}

async function insertOutboxEvent(client: PoolClient, rawEvent: unknown): Promise<void> {
  const event = gameDomainEventSchema.parse(rawEvent);
  await client.query(
    `insert into audit.outbox_events (
       id, tenant_id, event_type, aggregate_id, correlation_id, payload, occurred_at
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      event.id,
      event.tenantId,
      event.type,
      event.aggregateId,
      event.correlationId,
      JSON.stringify(event.payload),
      event.occurredAt,
    ],
  );
}

function mapScheduledCommand(row: ScheduledCommandRow): ClaimedGameScheduledCommand {
  if (typeof row.payload !== 'object' || row.payload === null || Array.isArray(row.payload)) {
    throw new Error('GAME_SCHEDULED_COMMAND_PAYLOAD_INVALID');
  }
  return {
    id: row.id,
    gameId: row.game_id,
    commandType: row.command_type,
    expectedRevision: nullablePositiveInteger(row.expected_revision),
    payload: row.payload as Readonly<Record<string, unknown>>,
    attempts: row.attempts,
  };
}

export async function lockGameFriendPair(
  client: PoolClient,
  tenantId: string,
  firstUserId: string,
  secondUserId: string,
): Promise<void> {
  const [left, right] = [firstUserId, secondUserId].sort();
  // Friendship changes and chat blocks serialize on this same canonical pair.
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `${tenantId}:${left}:${right}`,
  ]);
}

async function lockInviteableGameFriends(
  client: PoolClient,
  tenantId: string,
  organizerId: string,
  recipientIds: readonly string[],
): Promise<readonly string[]> {
  for (const recipientId of [...recipientIds].sort()) {
    await lockGameFriendPair(client, tenantId, organizerId, recipientId);
  }
  const result = await client.query<{ id: string }>(
    `select recipient.id
       from identity.users recipient
       join profile.friendships friendship
         on friendship.tenant_id = recipient.tenant_id
        and friendship.left_user_id = least($2::uuid, recipient.id)
        and friendship.right_user_id = greatest($2::uuid, recipient.id)
      where recipient.tenant_id = $1 and recipient.id = any($3::uuid[])
        and recipient.status = 'ACTIVE' and recipient.id <> $2
        and not exists (
          select 1 from messaging.user_blocks block
           where block.tenant_id = $1
             and ((block.blocker_user_id = $2 and block.blocked_user_id = recipient.id)
               or (block.blocked_user_id = $2 and block.blocker_user_id = recipient.id))
        )
      order by recipient.id
      for share of recipient`,
    [tenantId, organizerId, recipientIds],
  );
  return result.rows.map((row) => row.id);
}

export async function readGameFriendInvitation(
  client: PoolClient,
  tenantId: string,
  gameId: string,
  viewerId: string,
): Promise<{ readonly restricted: boolean; readonly invited: boolean }> {
  const row = await queryOne<{ restricted: boolean; invited: boolean }>(
    client,
    `select exists (
         select 1 from games.friend_invitations invite
          where invite.tenant_id = $1 and invite.game_id = $2
       ) as restricted,
       exists (
         select 1 from games.friend_invitations invite
         join games.games game on game.tenant_id = invite.tenant_id and game.id = invite.game_id
         join profile.friendships friendship
           on friendship.tenant_id = invite.tenant_id
          and friendship.left_user_id = least(game.organizer_user_id, invite.recipient_user_id)
          and friendship.right_user_id = greatest(game.organizer_user_id, invite.recipient_user_id)
          where invite.tenant_id = $1 and invite.game_id = $2 and invite.recipient_user_id = $3
            and invite.issued_at is not null and game.lifecycle_state = 'SCHEDULED'
            and coalesce(game.join_cutoff_at, game.starts_at) > now()
            and not exists (
              select 1 from messaging.user_blocks block where block.tenant_id = $1
                and ((block.blocker_user_id = game.organizer_user_id and block.blocked_user_id = $3)
                  or (block.blocked_user_id = game.organizer_user_id and block.blocker_user_id = $3))
            )
       ) as invited`,
    [tenantId, gameId, viewerId],
  );
  if (!row) throw new Error('GAME_FRIEND_INVITATION_READ_LOST');
  return row;
}

// The caller holds the game/create lock and is committing the scheduled state in this transaction.
async function issueGameFriendInvitations(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly organizerId: string;
    readonly correlationId: string;
  },
  recipientIds: readonly string[],
): Promise<void> {
  const { tenantId, gameId, organizerId, correlationId } = input;
  if (recipientIds.length === 0) return;
  const issued = await client.query<{
    recipient_user_id: string;
    personal_invitation_id: string | null;
  }>(
    `update games.friend_invitations invite set issued_at = now()
       from games.games game
      where invite.tenant_id = $1 and invite.game_id = $2
        and invite.recipient_user_id = any($3::uuid[]) and invite.issued_at is null
        and game.tenant_id = $1 and game.id = $2 and game.organizer_user_id = $4
        and game.lifecycle_state = 'SCHEDULED'
        and coalesce(game.join_cutoff_at, game.starts_at) > now()
      returning invite.recipient_user_id, invite.personal_invitation_id`,
    [tenantId, gameId, recipientIds, organizerId],
  );
  if (issued.rows.length === 0) return;
  await client.query(
    `insert into audit.audit_log
       (tenant_id, actor_id, action, resource_type, resource_id, result, correlation_id, new_value)
     values ($1, $2, 'GAME_FRIEND_INVITATIONS_ISSUED', 'GAME', $3, 'SUCCESS', $4, $5::jsonb)`,
    [tenantId, organizerId, gameId, correlationId, JSON.stringify({ count: issued.rows.length })],
  );
  const title = 'Приглашение в игру';
  const body = 'Друг приглашает вас сыграть. Откройте игру, чтобы посмотреть детали.';
  const link = `/games/${gameId}`;
  await client.query(
    `insert into notifications.templates
       (tenant_id, template_key, version, locale, category, channels, title_template,
        body_template, deep_link_template, active)
     values ($1, 'game.friend.invited', 1, 'ru-RU', 'GAME', array['IN_APP']::text[], $2, $3,
             '/games/{{gameId}}', false)
     on conflict (tenant_id, template_key, version, locale) do nothing`,
    [tenantId, title, body],
  );
  const sourceEventId = randomUUID();
  await client.query(
    `with intents as (
       insert into notifications.intents
         (tenant_id, recipient_user_id, source_event_id, template_id, dedupe_key, render_data,
          rendered_title, rendered_body, rendered_deep_link, state, completed_at)
       select $1, recipient.id, $2, template.id, concat('game-friend-invite:', $3::uuid, ':', recipient.id),
              '{}'::jsonb, $4, $5,
              case when recipient.grant_id is null then $6
                   else $6 || '?invitationId=' || recipient.grant_id::text end,
              'DELIVERED', now()
         from unnest($7::uuid[], $9::uuid[]) recipient(id, grant_id)
         join notifications.templates template on template.tenant_id = $1
           and template.template_key = 'game.friend.invited' and template.version = 1
           and template.locale = 'ru-RU'
         join notifications.tenant_runtime_settings runtime on runtime.tenant_id = $1
           and runtime.in_app_enabled
        where not exists (
           select 1 from notifications.user_preferences preference
            where preference.tenant_id = $1 and preference.user_id = recipient.id
              and preference.category = 'GAME' and preference.channel = 'IN_APP'
              and not preference.enabled
        )
       on conflict (tenant_id, dedupe_key) do nothing returning id, recipient_user_id, rendered_deep_link
     ), deliveries as (
       insert into notifications.deliveries (tenant_id, intent_id, channel, state, completed_at)
       select $1, id, 'IN_APP', 'DELIVERED', now() from intents returning id
     ), inbox as (
       insert into notifications.inbox_items (tenant_id, intent_id, user_id, category, title, body, deep_link)
       select $1, id, recipient_user_id, 'GAME', $4, $5, rendered_deep_link from intents returning id, user_id
     )
     insert into audit.outbox_events (tenant_id, event_type, aggregate_id, correlation_id, payload)
     select $1, 'notifications.inbox.created.v1', id, $8,
            jsonb_build_object('inboxItemId', id, 'recipientUserId', user_id) from inbox
     union all
     select $1, 'notifications.delivery.changed.v1', id, $8,
            jsonb_build_object('deliveryId', id, 'state', 'DELIVERED') from deliveries`,
    [
      tenantId,
      sourceEventId,
      gameId,
      title,
      body,
      link,
      issued.rows.map((row) => row.recipient_user_id),
      correlationId,
      issued.rows.map((row) => row.personal_invitation_id),
    ],
  );
}

export function createGameRepository(
  pool: Pool,
  options: { readonly testCourtsEnabled?: boolean; readonly levelD04?: GameLevelD04 } = {},
): GameRepository {
  return {
    get(tenantId, gameId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<GameRow>(
          client,
          `select ${GAME_COLUMNS}
             from games.games
            where tenant_id = $1
              and id = coalesce((
                select target_game_id
                  from integration.legacy_game_merge_redirects
                 where tenant_id = $1 and source_game_id = $2
              ), $2)`,
          [tenantId, gameId],
        );
        return row ? mapGame(row) : undefined;
      });
    },

    create(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        if (input.wholeCourtCheckout) {
          // The provider validators are only needed for this pilot path.
          const { qcId } = await import('@phub/domain/quarter-create');
          if (
            !validWholeCourtBinding(input.wholeCourtCheckout, qcId) ||
            input.paymentMode !== 'ORGANIZER_PAYS' ||
            !input.gameId ||
            !input.operationId ||
            !input.courtId ||
            input.visibility !== 'PRIVATE'
          )
            throw new Error('WHOLE_COURT_DRAFT_INVALID');
        }
        if (
          isRestrictedGameTestCourt(input.tenantId, input.courtId) &&
          (!options.testCourtsEnabled ||
            !isExactGameTestCourtPair(input.tenantId, input.stationId, input.courtId) ||
            input.visibility !== 'PRIVATE' ||
            input.paymentMode !== 'NO_PAYMENT' ||
            input.kind !== 'FRIENDLY' ||
            !(await hasGameTestCourtAccess(client, input.tenantId, input.actorUserId)))
        ) {
          await auditGameTestCourtDenial(client, { ...input, commandType: 'game.create.v1' });
          return { outcome: 'rejected', code: 'GAME_LOCATION_INVALID' };
        }
        const principalKey = `user:${input.actorUserId}`;
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `game-command:${input.tenantId}:${principalKey}:${input.idempotencyKey}`,
        ]);
        const replay = replayCreate(await existingCommand(client, input), input.requestHash);
        if (replay) return replay;
        const recipients = input.inviteeUserIds ?? [];
        if (recipients.length > 0) {
          if (input.paymentMode !== 'NO_PAYMENT' && !input.wholeCourtCheckout)
            return { outcome: 'rejected', code: 'GAME_INVITEE_INELIGIBLE' };
          const allowed = await lockInviteableGameFriends(
            client,
            input.tenantId,
            input.actorUserId,
            recipients,
          );
          if (allowed.length !== recipients.length)
            return { outcome: 'rejected', code: 'GAME_INVITEE_INELIGIBLE' };
        }

        if (input.wholeCourtCheckout) {
          await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
            `whole-court-create:${input.tenantId}:${input.courtId}`,
          ]);
          const occupied = await queryOne<{ id: string }>(
            client,
            `select id from games.games where tenant_id=$1 and court_id=$2
              and starts_at < $4 and ends_at > $3
              and lifecycle_state not in ('CANCELLED','FINISHED') limit 1`,
            [input.tenantId, input.courtId, input.startsAt, input.endsAt],
          );
          if (occupied) return { outcome: 'rejected', code: 'GAME_SLOT_UNAVAILABLE' };
        }

        const station = await queryOne<{ readonly id: string }>(
          client,
          `select id
             from locations.profiles
            where tenant_id = $1 and id = $2 and publication_status = 'PUBLISHED'
            for share`,
          [input.tenantId, input.stationId],
        );
        if (!station) return { outcome: 'rejected', code: 'GAME_LOCATION_INVALID' };

        if (input.courtId) {
          const court = await queryOne<{ readonly internal_id: string }>(
            client,
            `select internal_id
               from integration.external_entity_map
              where tenant_id = $1 and entity_type = 'game_court' and internal_id = $2
              limit 1
              for share`,
            [input.tenantId, input.courtId],
          );
          if (!court) return { outcome: 'rejected', code: 'GAME_LOCATION_INVALID' };
        }

        const admission = await queryOne<{ readonly admissible: boolean }>(
          client,
          'select $1::timestamptz > clock_timestamp() as admissible',
          [input.startsAt],
        );
        if (!admission) throw new Error('GAME_CREATE_ADMISSION_CHECK_LOST');
        if (!admission.admissible) {
          return { outcome: 'rejected', code: 'GAME_START_TIME_PASSED' };
        }

        // Managed commercial CREATE may prescribe the server-derived draft id and operation id so a
        // retry with the same request key resumes exactly that draft. Every other caller keeps the
        // generated defaults, so the ordinary create path is unchanged.
        const draftGameId = input.gameId ?? null;
        if (draftGameId !== null && !uuidPattern.test(draftGameId))
          throw new Error('GAME_CREATE_DRAFT_ID_INVALID');
        const prescribedOperationId = input.operationId ?? null;
        if (prescribedOperationId !== null && !uuidPattern.test(prescribedOperationId))
          throw new Error('GAME_CREATE_OPERATION_ID_INVALID');

        const operationId = prescribedOperationId ?? randomUUID();
        const commandId = operationId;
        const immediateSchedule = input.paymentMode === 'NO_PAYMENT';
        if (Boolean(input.levelFrom) !== Boolean(input.levelTo)) {
          throw new Error('GAME_CREATE_LEVEL_RANGE_INVALID');
        }
        let minimumLevelId: string | null = null;
        let maximumLevelId: string | null = null;
        if (input.levelFrom && input.levelTo) {
          const levels = await client.query<CanonicalGameLevelRow>(
            `select id, code, rank, scale_version
               from eligibility.canonical_levels
              where tenant_id = $1
                and sport_code = 'PADEL'
                and active
                and scale_version = (
                  select max(scale_version)
                    from eligibility.canonical_levels
                   where tenant_id = $1 and sport_code = 'PADEL' and active
                )
                and code = any($2::text[])
              order by rank, id`,
            [input.tenantId, [input.levelFrom, input.levelTo]],
          );
          const byCode = new Map(levels.rows.map((level) => [level.code, level]));
          const minimum = byCode.get(input.levelFrom);
          const maximum = byCode.get(input.levelTo);
          if (
            !minimum ||
            !maximum ||
            Number(minimum.scale_version) !== Number(maximum.scale_version) ||
            Number(minimum.rank) > Number(maximum.rank)
          ) {
            throw new Error('GAME_CREATE_LEVEL_RANGE_INVALID');
          }
          minimumLevelId = minimum.id;
          maximumLevelId = maximum.id;
        }
        const guarded = options.levelD04?.appliesTo(input.tenantId) ? options.levelD04 : undefined;
        const gameId = draftGameId ?? (guarded ? randomUUID() : null);
        const levelVerdict =
          guarded && gameId
            ? await guarded.evaluate(client, {
                tenantId: input.tenantId,
                playerId: input.actorUserId,
                gameId,
                revision: '1',
                action: 'CREATE_GAME',
                levelFrom: input.levelFrom ?? null,
                levelTo: input.levelTo ?? null,
                ...(input.wholeCourtCheckout
                  ? { expectedProviderClientId: input.wholeCourtCheckout.providerClientId }
                  : {}),
              })
            : undefined;
        if (levelVerdict === null) return { outcome: 'rejected', code: gameLevelD04Unavailable };
        if (levelVerdict?.deniedCode) return { outcome: 'rejected', code: levelVerdict.deniedCode };
        if (guarded && Date.parse(input.startsAt) <= Date.now()) {
          return { outcome: 'rejected', code: 'GAME_START_TIME_PASSED' };
        }
        const created = await queryOne<GameRow>(
          client,
          `insert into games.games (
             tenant_id, organizer_user_id, title, kind, visibility, lifecycle_state,
             station_id, court_id, starts_at, ends_at, timezone, capacity,
             waitlist_enabled, join_cutoff_at, payment_mode, level_from, level_to,
             sport_code, min_level_id, max_level_id, id
           ) values (
             $1, $2, $3, $4, $5, $19, $6, $7, $8, $9, $10, $11,
             $12, $13, $14, $15, $16, 'PADEL', $17, $18,
             coalesce($20::uuid, gen_random_uuid())
           ) returning ${GAME_COLUMNS}`,
          [
            input.tenantId,
            input.actorUserId,
            input.title,
            input.kind,
            input.visibility,
            input.stationId,
            input.courtId ?? null,
            input.startsAt,
            input.endsAt,
            input.timezone,
            input.capacity,
            input.waitlistEnabled,
            input.joinCutoffAt ?? null,
            input.paymentMode,
            input.levelFrom ?? null,
            input.levelTo ?? null,
            minimumLevelId,
            maximumLevelId,
            immediateSchedule ? 'SCHEDULED' : 'PROVISIONING',
            gameId,
          ],
        );
        if (!created) throw new Error('GAME_CREATE_WRITE_LOST');
        const game = mapGame(created);
        if (levelVerdict?.anchor) {
          await insertGameLevelD04Anchor(client, input.tenantId, game.id, levelVerdict.anchor);
        }

        await client.query(
          `insert into games.participations (
             tenant_id, game_id, user_id, role, state, payment_state
           ) values ($1, $2, $3, 'ORGANIZER', 'ACTIVE', $4)`,
          [input.tenantId, game.id, input.actorUserId, 'NOT_REQUIRED'],
        );
        await client.query(
          `insert into games.operations (
             tenant_id, id, game_id, kind, state, requested_by_user_id, completed_at
           ) values ($1, $2, $3, 'CREATE_GAME', $5, $4,
             case when $5 = 'SUCCEEDED' then now() else null end)`,
          [
            input.tenantId,
            operationId,
            game.id,
            input.actorUserId,
            immediateSchedule ? 'SUCCEEDED' : 'PENDING',
          ],
        );
        if (immediateSchedule) {
          await client.query(
            `insert into games.scheduled_commands (
               tenant_id, game_id, command_type, due_at, expected_revision, payload
             ) values
               ($1, $2, 'game.lifecycle.start.v1', $3, $5, $6::jsonb),
               ($1, $2, 'game.lifecycle.finish.v1', $4, $5, $6::jsonb)`,
            [
              input.tenantId,
              game.id,
              game.startsAt,
              game.endsAt,
              game.revision,
              JSON.stringify({ gameId: game.id, expectedRevision: String(game.revision) }),
            ],
          );
        } else if (!input.wholeCourtCheckout) {
          await client.query(
            `insert into games.scheduled_commands (
               tenant_id, game_id, command_type, due_at, expected_revision, payload
             ) values ($1, $2, 'game.provisioning.advance.v1', now(), $3, $4::jsonb)`,
            [input.tenantId, game.id, game.revision, JSON.stringify({ operationId })],
          );
        }

        const occurredAt = new Date().toISOString();
        const result = {
          outcome: 'applied' as const,
          gameId: game.id,
          operationId,
          revision: game.revision,
          committedAt: occurredAt,
        };
        await client.query(
          `insert into games.command_idempotency (
             tenant_id, id, actor_user_id, principal_key, idempotency_key,
             command_type, request_hash, aggregate_id, state, result_payload, completed_at
           ) values ($1, $2, $3, $4, $5, 'game.create.v1', $6, $7, 'COMPLETED', $8::jsonb, now())`,
          [
            input.tenantId,
            commandId,
            input.actorUserId,
            principalKey,
            input.idempotencyKey,
            input.requestHash,
            game.id,
            JSON.stringify({
              ...result,
              ...(input.wholeCourtCheckout
                ? {
                    wholeCourtCheckout: input.wholeCourtCheckout,
                  }
                : {}),
            }),
          ],
        );
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id,
             result, correlation_id, new_value
           ) values ($1, $2, 'GAME_CREATED', 'GAME', $3, 'SUCCESS', $4, $5::jsonb)`,
          [
            input.tenantId,
            input.actorUserId,
            game.id,
            input.correlationId,
            JSON.stringify({
              revision: game.revision,
              lifecycleState: game.lifecycleState,
              kind: game.kind,
              visibility: game.visibility,
              operationId,
              participationEligibility: {
                ruleCode: 'LEVEL_RANGE',
                outcome: 'BYPASS',
                reasonCode: 'ORGANIZER_CREATION_BYPASS',
              },
            }),
          ],
        );

        const eventBase = {
          aggregateId: game.id,
          tenantId: input.tenantId,
          occurredAt,
          correlationId: input.correlationId,
        };
        const payloadBase = {
          gameId: game.id,
          aggregateRevision: String(game.revision),
          causationId: commandId,
          actorUserId: input.actorUserId,
        };
        await insertOutboxEvent(client, {
          ...eventBase,
          id: randomUUID(),
          type: 'game.created.v1',
          payload: {
            ...payloadBase,
            organizerUserId: input.actorUserId,
            kind: input.kind,
            visibility: input.visibility,
          },
        });
        if (immediateSchedule) {
          await insertOutboxEvent(client, {
            ...eventBase,
            id: randomUUID(),
            type: 'game.scheduled.v1',
            payload: { ...payloadBase, organizerUserId: input.actorUserId },
          });
          if (input.visibility === 'PUBLIC') {
            await insertOutboxEvent(client, {
              ...eventBase,
              id: randomUUID(),
              type: 'game.published.v1',
              payload: { ...payloadBase, visibility: input.visibility },
            });
          }
        } else {
          await insertOutboxEvent(client, {
            ...eventBase,
            id: randomUUID(),
            type: 'game.provisioning.requested.v1',
            payload: { ...payloadBase, operationId },
          });
        }
        if (recipients.length > 0) {
          await client.query(
            `insert into games.friend_invitations (tenant_id, game_id, recipient_user_id)
             select $1, $2, unnest($3::uuid[])`,
            [input.tenantId, game.id, recipients],
          );
          if (immediateSchedule) {
            if (guarded && game.visibility === 'PRIVATE') {
              await client.query(
                "select set_config('app.game_friend_level_grant_enabled', 'on', true)",
              );
            }
            await issueGameFriendInvitations(
              client,
              {
                tenantId: input.tenantId,
                gameId: game.id,
                organizerId: input.actorUserId,
                correlationId: input.correlationId,
              },
              recipients,
            );
          }
        }
        return { ...result, replayed: false };
      });
    },

    canViewFriendInvitation(tenantId, gameId, viewerId) {
      return withTenantTransaction(
        pool,
        tenantId,
        async (client) =>
          (await readGameFriendInvitation(client, tenantId, gameId, viewerId)).invited,
      );
    },

    cancel(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const principalKey = `user:${input.actorUserId}`;
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `game-command:${input.tenantId}:${principalKey}:${input.idempotencyKey}`,
        ]);
        const replay = replayCancel(await existingCommand(client, input), input.requestHash);
        if (replay) return replay;

        const commandId = randomUUID();
        const gameRow = await queryOne<GameRow>(
          client,
          `select ${GAME_COLUMNS}
             from games.games
            where tenant_id = $1 and id = $2
            for update`,
          [input.tenantId, input.gameId],
        );
        const game = gameRow ? mapGame(gameRow) : undefined;
        const rejectionCode = !game
          ? ('GAME_NOT_FOUND' as const)
          : game.organizerUserId !== input.actorUserId ||
              !['PROVISIONING', 'SCHEDULED'].includes(game.lifecycleState)
            ? ('GAME_NOT_CANCELLABLE' as const)
            : game.paymentMode !== 'NO_PAYMENT'
              ? ('GAME_PAYMENT_REQUIRED' as const)
              : undefined;
        const reject = async (
          code: Extract<CancelStoredGameResult, { outcome: 'rejected' }>['code'],
        ): Promise<CancelStoredGameResult> => {
          const rejected = {
            outcome: 'rejected' as const,
            code,
            ...(game ? { currentRevision: game.revision } : {}),
          };
          await client.query(
            `insert into games.command_idempotency (
               tenant_id, id, actor_user_id, principal_key, idempotency_key,
               command_type, request_hash, aggregate_id, state, result_payload, completed_at
             ) values ($1, $2, $3, $4, $5, 'game.cancel.v1', $6, $7,
               'COMPLETED', $8::jsonb, now())`,
            [
              input.tenantId,
              commandId,
              input.actorUserId,
              principalKey,
              input.idempotencyKey,
              input.requestHash,
              game?.id ?? null,
              JSON.stringify(rejected),
            ],
          );
          await client.query(
            `insert into audit.audit_log (
               tenant_id, actor_id, action, resource_type, resource_id,
               result, reason, correlation_id, new_value
             ) values ($1, $2, 'GAME_CANCEL_REJECTED', 'GAME', $3,
               'REJECTED', $4, $5, $6::jsonb)`,
            [
              input.tenantId,
              input.actorUserId,
              game?.id ?? null,
              code,
              input.correlationId,
              JSON.stringify(game ? { currentRevision: game.revision } : {}),
            ],
          );
          return { ...rejected, replayed: false };
        };
        if (rejectionCode) return reject(rejectionCode);
        if (!game) throw new Error('GAME_CANCEL_STATE_INVALID');

        const updated = await queryOne<
          { revision: string | number; committed_at: Date | string } & QueryResultRow
        >(
          client,
          `with decision as materialized (
             select clock_timestamp() as committed_at
           )
           update games.games set
             revision = revision + 1,
             lifecycle_state = 'CANCELLED',
             cancellation_reason_code = $4,
             cancelled_by_user_id = $3,
             cancelled_at = decision.committed_at,
             updated_at = decision.committed_at
           from decision
           where tenant_id = $1 and id = $2
             and organizer_user_id = $3
             and lifecycle_state in ('PROVISIONING', 'SCHEDULED')
             and payment_mode = 'NO_PAYMENT'
             and starts_at > decision.committed_at
           returning revision, decision.committed_at`,
          [input.tenantId, game.id, input.actorUserId, input.reasonCode],
        );
        if (!updated) return reject('GAME_NOT_CANCELLABLE');
        const revision = positiveInteger(updated.revision);
        const committedAt = timestamp(updated.committed_at);
        const participants = await client.query<{ user_id: string } & QueryResultRow>(
          `select user_id from games.participations
            where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
            order by user_id`,
          [input.tenantId, game.id],
        );
        const result = {
          outcome: 'applied' as const,
          commandId,
          gameId: game.id,
          revision,
          committedAt,
        };
        await client.query(
          `insert into games.operations (
             tenant_id, id, game_id, kind, state, requested_by_user_id, completed_at
           ) values ($1, $2, $3, 'CANCEL_GAME', 'SUCCEEDED', $4, $5)`,
          [input.tenantId, commandId, game.id, input.actorUserId, committedAt],
        );
        await client.query(
          `insert into games.command_idempotency (
             tenant_id, id, actor_user_id, principal_key, idempotency_key,
             command_type, request_hash, aggregate_id, state, result_payload, completed_at
           ) values ($1, $2, $3, $4, $5, 'game.cancel.v1', $6, $7,
             'COMPLETED', $8::jsonb, $9)`,
          [
            input.tenantId,
            commandId,
            input.actorUserId,
            principalKey,
            input.idempotencyKey,
            input.requestHash,
            game.id,
            JSON.stringify(result),
            committedAt,
          ],
        );
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id,
             result, correlation_id, old_value, new_value
           ) values ($1, $2, 'GAME_CANCELLED', 'GAME', $3, 'SUCCESS', $4, $5::jsonb, $6::jsonb)`,
          [
            input.tenantId,
            input.actorUserId,
            game.id,
            input.correlationId,
            JSON.stringify({ revision: game.revision, lifecycleState: game.lifecycleState }),
            JSON.stringify({
              revision,
              lifecycleState: 'CANCELLED',
              reasonCode: input.reasonCode,
              noteProvided: Boolean(input.note),
            }),
          ],
        );
        await insertOutboxEvent(client, {
          id: randomUUID(),
          type: 'game.cancelled.v1',
          aggregateId: game.id,
          tenantId: input.tenantId,
          occurredAt: committedAt,
          correlationId: input.correlationId,
          payload: {
            gameId: game.id,
            aggregateRevision: String(revision),
            causationId: commandId,
            actorUserId: input.actorUserId,
            participantUserIds: participants.rows.map((row) => row.user_id),
            reasonCode: input.reasonCode,
          },
        });
        return { ...result, replayed: false };
      });
    },

    getManagementOperation(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<IdempotencyRow>(
          client,
          `select command_type, request_hash, state, result_payload, completed_at
             from games.command_idempotency
            where tenant_id = $1 and id = $2 and actor_user_id = $3
              and command_type in ('game.create.v1', 'game.cancel.v1')
              and state = 'COMPLETED'`,
          [input.tenantId, input.operationId, input.actorUserId],
        );
        if (!row) return undefined;
        if (row.command_type === 'game.create.v1') {
          const stored = storedCreateResult(
            row.result_payload,
            row.completed_at == null ? undefined : timestamp(row.completed_at),
          );
          if (!stored) throw new Error('GAME_OPERATION_RESULT_INVALID');
          // A managed commercial CREATE keeps a PENDING local operation while the game is
          // PROVISIONING. Readback reports that unresolved state instead of a completed create.
          const pending = await queryOne<{
            readonly id: string;
            readonly game_id: string;
            readonly kind: string;
            readonly state: string;
            readonly created_at: Date;
            readonly updated_at: Date;
          }>(
            client,
            `select id, game_id, kind, state, created_at, updated_at
               from games.operations
              where tenant_id = $1 and id = $2 and requested_by_user_id = $3
                and kind = 'CREATE_GAME'`,
            [input.tenantId, stored.operationId, input.actorUserId],
          );
          // PENDING and RUNNING are both unresolved: no trusted receipt has advanced the create.
          if (pending && (pending.state === 'PENDING' || pending.state === 'RUNNING')) {
            return {
              commandType: row.command_type,
              state: 'PENDING',
              pending: {
                gameId: pending.game_id,
                operationId: pending.id,
                revision: stored.revision,
                createdAt: timestamp(pending.created_at),
                updatedAt: timestamp(pending.updated_at),
              },
            };
          }
          return {
            commandType: row.command_type,
            result: { ...stored, replayed: true },
          };
        }
        if (row.command_type === 'game.cancel.v1') {
          const stored = storedCancelResult(row.result_payload);
          if (!stored || stored.outcome !== 'applied') {
            throw new Error('GAME_OPERATION_RESULT_INVALID');
          }
          return { commandType: row.command_type, result: stored };
        }
        return undefined;
      });
    },

    upsertCardProjection(input) {
      const snapshot = gameCardProjectionInputSchema.parse(input.snapshot);
      if (snapshot.tenantId !== input.tenantId) {
        throw new Error('GAME_PROJECTION_TENANT_MISMATCH');
      }
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const game = await queryOne<{ revision: string | number } & QueryResultRow>(
          client,
          `select revision
             from games.games
            where tenant_id = $1 and id = $2
              and not exists (
                select 1
                  from integration.legacy_game_merge_redirects redirect
                 where redirect.tenant_id = $1 and redirect.source_game_id = $2
              )
            for update`,
          [input.tenantId, snapshot.id],
        );
        if (!game) return 'game_not_found';
        if (positiveInteger(game.revision) !== snapshot.revision) return 'stale';
        const applied = await client.query(
          `insert into games.card_projections (
             tenant_id, game_id, aggregate_revision, projection_revision,
             lifecycle_state, visibility, starts_at, ends_at, base_payload
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
           on conflict (tenant_id, game_id) do update set
             aggregate_revision = excluded.aggregate_revision,
             projection_revision = excluded.projection_revision,
             lifecycle_state = excluded.lifecycle_state,
             visibility = excluded.visibility,
             starts_at = excluded.starts_at,
             ends_at = excluded.ends_at,
             base_payload = excluded.base_payload,
             projected_at = now()
           where games.card_projections.projection_revision < excluded.projection_revision`,
          [
            input.tenantId,
            snapshot.id,
            snapshot.revision,
            input.projectionRevision,
            snapshot.lifecycleState,
            snapshot.visibility,
            snapshot.startsAt,
            snapshot.endsAt,
            JSON.stringify(snapshot),
          ],
        );
        if (applied.rowCount === 0) return 'stale';
        await client.query(
          `update games.games
              set card_projection_revision = $3, updated_at = now()
            where tenant_id = $1 and id = $2`,
          [input.tenantId, snapshot.id, input.projectionRevision],
        );
        return 'applied';
      });
    },

    listPublicCardProjections(input) {
      const limit = Math.max(1, Math.min(input.limit, 100));
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const result = await client.query<ProjectionRow>(
          `select game_id, aggregate_revision, projection_revision, lifecycle_state,
                  visibility, starts_at, ends_at, base_payload, projected_at,
                  ${localCancellationOrganizerSql('games.card_projections')}
             from games.card_projections
            where tenant_id = $1
              and not exists (
                select 1
                 from integration.legacy_game_merge_redirects redirect
                 where redirect.tenant_id = $1
                   and redirect.source_game_id = games.card_projections.game_id
              )
              and lifecycle_state = 'SCHEDULED'
              and visibility = 'PUBLIC'
              and ${GAME_TEST_COURT_PUBLIC_FILTER}
              and starts_at > now()
              and (
                $2::timestamptz is null
                or (starts_at, game_id) > ($2::timestamptz, $3::uuid)
              )
            order by starts_at, game_id
            limit $4`,
          [input.tenantId, input.after?.startsAt ?? null, input.after?.gameId ?? null, limit + 1],
        );
        const visible = result.rows.slice(0, limit).map(mapProjection);
        const last = visible.at(-1);
        return {
          items: visible,
          ...(result.rows.length > limit && last
            ? { next: { startsAt: last.startsAt, gameId: last.gameId } }
            : {}),
        };
      });
    },

    getCardProjections(tenantId, gameIds) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<ProjectionRow & { requested_id: string }>(
          `select requested.id as requested_id, p.game_id, p.aggregate_revision, p.projection_revision, p.lifecycle_state,
                  p.visibility, p.starts_at, p.ends_at, p.base_payload, p.projected_at,
                  ${localCancellationOrganizerSql('p')},
                  (select case
                     when g.revision = p.aggregate_revision
                       and g.lifecycle_state = p.lifecycle_state and g.visibility = p.visibility
                     then case when exists (
                       select 1 from integration.external_entity_map origin
                        where origin.tenant_id = g.tenant_id and origin.internal_id = g.id
                          and origin.external_system = 'LK_LEGACY_SNAPSHOT' and origin.entity_type = 'game'
                     ) then (
                       select s.last_synced_at from integration.legacy_game_roster_sync_state s
                        where s.tenant_id = g.tenant_id and s.game_id = g.id and s.mode = 'MIRROR' and s.conflict_code is null
                          and s.last_synced_game_revision = p.aggregate_revision
                          and exists (
                            select 1 from integration.external_entity_map verified
                             where verified.tenant_id = g.tenant_id and verified.internal_id = g.id
                               and verified.external_system = 'LK_LEGACY_SNAPSHOT' and verified.entity_type = 'game'
                               and verified.external_version = s.source_external_version
                               and verified.sync_status = 'synced' and verified.sync_error_code is null
                          )
                     ) else p.projected_at end else null end
                     from games.games g where g.tenant_id = p.tenant_id and g.id = p.game_id
                  ) as roster_verified_at
             from unnest($2::uuid[]) as requested(id)
             left join integration.legacy_game_merge_redirects r
               on r.tenant_id = $1 and r.source_game_id = requested.id
             join games.card_projections p
               on p.tenant_id = $1 and p.game_id = coalesce(r.target_game_id, requested.id)`,
          [tenantId, [...new Set(gameIds)].slice(0, 50)],
        );
        return new Map(result.rows.map((row) => [row.requested_id, mapProjection(row)]));
      });
    },

    getCardProjection(tenantId, gameId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<ProjectionRow>(
          client,
          `select game_id, aggregate_revision, projection_revision, lifecycle_state,
                  visibility, starts_at, ends_at, base_payload, projected_at,
                  ${localCancellationOrganizerSql('games.card_projections')}
             from games.card_projections
            where tenant_id = $1
              and game_id = coalesce((
                select target_game_id
                  from integration.legacy_game_merge_redirects
                 where tenant_id = $1 and source_game_id = $2
              ), $2)`,
          [tenantId, gameId],
        );
        return row ? mapProjection(row) : undefined;
      });
    },

    listViewerCardProjections(input) {
      const limit = Math.max(1, Math.min(input.limit, 100));
      const history = input.scope === 'HISTORY';
      const retained = `exists (select 1 from games.games canonical
        where canonical.tenant_id = games.card_projections.tenant_id
          and canonical.id = games.card_projections.game_id
          and canonical.lifecycle_state = 'FINISHED'
          and canonical.result_state in ('AWAITING_SUBMISSION', 'PENDING_CONFIRMATION', 'DISPUTED')
          and canonical.ends_at + interval '12 hours' > now())`;
      const lifecyclePredicate = history
        ? `(lifecycle_state in ('FINISHED', 'CANCELLED') and not ${retained})`
        : `(lifecycle_state in ('SCHEDULED', 'IN_PROGRESS') or ${retained})`;
      const cursorPredicate = history
        ? 'or (starts_at, game_id) < ($3::timestamptz, $4::uuid)'
        : 'or (starts_at, game_id) > ($3::timestamptz, $4::uuid)';
      const order = history ? 'starts_at desc, game_id desc' : 'starts_at, game_id';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const includeTestCourts =
          Boolean(options.testCourtsEnabled) &&
          (await hasGameTestCourtAccess(client, input.tenantId, input.viewerUserId));
        const result = await client.query<ProjectionRow>(
          `select game_id, aggregate_revision, projection_revision, lifecycle_state,
                  visibility, starts_at, ends_at, base_payload, projected_at,
                  ${localCancellationOrganizerSql('games.card_projections')}
             from games.card_projections
            where tenant_id = $1
              and not exists (
                select 1
                 from integration.legacy_game_merge_redirects redirect
                 where redirect.tenant_id = $1
                   and redirect.source_game_id = games.card_projections.game_id
              )
              and ${lifecyclePredicate}
              ${input.retainedResultsOnly ? `and ${retained}` : ''}
              and (${GAME_TEST_COURT_PUBLIC_FILTER} or $6::boolean)
              and (
                base_payload ->> 'organizerUserId' = $2
                or base_payload @> jsonb_build_object(
                  'participants', jsonb_build_array(jsonb_build_object('userId', $2))
                )
                or exists (
                  select 1
                    from jsonb_array_elements(
                      coalesce(base_payload -> 'seatReservations', '[]'::jsonb)
                    ) as reservation
                   where reservation ->> 'userId' = $2
                     and (reservation -> 'ownerSettlementPending' = 'true'::jsonb
                       or (reservation ->> 'expiresAt')::timestamptz > now())
                )
                or base_payload @> jsonb_build_object(
                  'waitlist', jsonb_build_array(jsonb_build_object('userId', $2))
                )
              )
              and ($3::timestamptz is null ${cursorPredicate})
            order by ${order}
            limit $5`,
          [
            input.tenantId,
            input.viewerUserId,
            input.after?.startsAt ?? null,
            input.after?.gameId ?? null,
            limit + 1,
            includeTestCourts,
          ],
        );
        const visible = result.rows.slice(0, limit).map(mapProjection);
        const last = visible.at(-1);
        return {
          items: visible,
          ...(result.rows.length > limit && last
            ? { next: { startsAt: last.startsAt, gameId: last.gameId } }
            : {}),
        };
      });
    },

    listRecommendationCardProjections(input) {
      const candidateLimit = Math.max(1, Math.min(input.candidateLimit, 100));
      const historyLimit = Math.max(1, Math.min(input.historyLimit, 100));
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const result = await client.query<RecommendationProjectionRow>(
          `with candidates as (
             select game_id, aggregate_revision, projection_revision, lifecycle_state,
                    visibility, starts_at, ends_at, base_payload, projected_at,
                  ${localCancellationOrganizerSql('games.card_projections')}
               from games.card_projections
              where tenant_id = $1
                and not exists (
                  select 1
                    from integration.legacy_game_merge_redirects redirect
                   where redirect.tenant_id = $1
                     and redirect.source_game_id = games.card_projections.game_id
                )
                and lifecycle_state = 'SCHEDULED'
                and visibility = 'PUBLIC'
                and ${GAME_TEST_COURT_PUBLIC_FILTER}
                and starts_at > now()
                and ($5::date is null or (
                  starts_at >= ($5::date::timestamp at time zone 'Europe/Moscow')
                  and starts_at < (($5::date + 1)::timestamp at time zone 'Europe/Moscow')
                ))
              order by starts_at, game_id
              limit $3
           ), history as (
             select game_id, aggregate_revision, projection_revision, lifecycle_state,
                    visibility, starts_at, ends_at, base_payload, projected_at,
                  ${localCancellationOrganizerSql('games.card_projections')}
               from games.card_projections
              where tenant_id = $1
                and not exists (
                  select 1
                    from integration.legacy_game_merge_redirects redirect
                   where redirect.tenant_id = $1
                     and redirect.source_game_id = games.card_projections.game_id
                )
                and lifecycle_state in ('FINISHED', 'CANCELLED')
                and (
                  base_payload ->> 'organizerUserId' = $2
                  or base_payload @> jsonb_build_object(
                    'participants', jsonb_build_array(jsonb_build_object('userId', $2))
                  )
                )
              order by starts_at desc, game_id desc
              limit $4
           )
           select 'candidate'::text as input_kind, candidates.* from candidates
           union all
           select 'history'::text as input_kind, history.* from history`,
          [
            input.tenantId,
            input.viewerUserId,
            candidateLimit,
            historyLimit,
            input.localDate ?? null,
          ],
        );
        return {
          candidates: result.rows
            .filter((row) => row.input_kind === 'candidate')
            .map(mapProjection),
          history: result.rows.filter((row) => row.input_kind === 'history').map(mapProjection),
        };
      });
    },

    listCardProjectionLag(input) {
      const limit = Math.max(1, Math.min(input.limit, 500));
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const result = await client.query<{
          game_id: string;
          aggregate_revision: string | number;
          projection_revision: string | number | null;
          lifecycle_state: Exclude<GameLifecycleState, 'DRAFT' | 'PROVISIONING'>;
        }>(
          `select g.id as game_id,
                  g.revision as aggregate_revision,
                  projection.projection_revision,
                  g.lifecycle_state
             from games.games g
             left join games.card_projections projection
               on projection.tenant_id = g.tenant_id and projection.game_id = g.id
            where g.tenant_id = $1
              and g.lifecycle_state in ('SCHEDULED', 'IN_PROGRESS', 'FINISHED', 'CANCELLED')
              and coalesce(projection.projection_revision, 0) < g.revision
              and not exists (
                select 1
                  from integration.legacy_game_merge_redirects redirect
                 where redirect.tenant_id = g.tenant_id
                   and redirect.source_game_id = g.id
              )
            order by g.updated_at, g.id
            limit $2`,
          [input.tenantId, limit],
        );
        return result.rows.map((row) => ({
          gameId: row.game_id,
          aggregateRevision: positiveInteger(row.aggregate_revision),
          projectionRevision: nullablePositiveInteger(row.projection_revision),
          lifecycleState: row.lifecycle_state,
        }));
      });
    },

    projectCardEvent(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const consumerName = 'games-card-projector-v1';
        const inbox = await client.query(
          `insert into audit.inbox_events (consumer_name, event_id, tenant_id)
           values ($1, $2, $3)
           on conflict (consumer_name, event_id) do nothing
           returning event_id`,
          [consumerName, input.eventId, input.tenantId],
        );
        if (inbox.rowCount === 0) return 'duplicate';
        const finish = async <
          T extends Exclude<Awaited<ReturnType<GameRepository['projectCardEvent']>>, 'duplicate'>,
        >(
          outcome: T,
        ): Promise<T> => {
          if (outcome === 'dependency_missing') {
            // The broker will redeliver this event. Do not commit an inbox claim that would turn
            // the retry into a duplicate after the missing result facts become visible.
            await client.query(
              `delete from audit.inbox_events
                where consumer_name = $1 and event_id = $2 and processed_at is null`,
              [consumerName, input.eventId],
            );
            return outcome;
          }
          await client.query(
            `update audit.inbox_events set processed_at = now()
              where consumer_name = $1 and event_id = $2`,
            [consumerName, input.eventId],
          );
          return outcome;
        };

        const source = await queryOne<ProjectionSourceGameRow>(
          client,
          `select g.*,
                  coalesce(nullif(lp.short_title, ''), nullif(lp.title, ''), 'Площадка') as station_name,
                  lp.address as station_short_address
             from games.games g
             left join locations.profiles lp
               on lp.tenant_id = g.tenant_id and lp.id = g.station_id
            where g.tenant_id = $1 and g.id = $2
              and not exists (
                select 1
                  from integration.legacy_game_merge_redirects redirect
                 where redirect.tenant_id = g.tenant_id
                   and redirect.source_game_id = g.id
              )
            for update of g`,
          [input.tenantId, input.gameId],
        );
        if (!source) return finish('game_not_found');
        const game = mapGame(source);
        if (game.lifecycleState === 'DRAFT' || game.lifecycleState === 'PROVISIONING') {
          return finish('not_card_visible');
        }

        // A PoolClient has one PostgreSQL connection. Keep dependency reads sequential so the
        // transaction never attempts overlapping client.query calls (deprecated by pg and not
        // actually parallel on the wire).
        const participants = await client.query<ProjectionParticipantRow>(
          `select p.user_id,
                    coalesce(nullif(btrim(summary.display_name), ''), 'Игрок') as display_name,
                    summary.photo_url,
                    case when cup.player_id is not null then summary.level_label end as level_label,
                    case when cup.player_id is not null then summary.level_value end as level_value,
                    p.role, p.payment_state
               from games.participations p
               left join profile.user_summaries summary
                 on summary.tenant_id = p.tenant_id and summary.user_id = p.user_id
               left join eligibility.cup_player_level_projections cup
                 on cup.tenant_id = summary.tenant_id and cup.player_id = summary.user_id
                and cup.sport_code = 'PADEL'
              where p.tenant_id = $1 and p.game_id = $2 and p.state = 'ACTIVE'
              order by case p.role when 'ORGANIZER' then 0 else 1 end, p.joined_at, p.id`,
          [input.tenantId, input.gameId],
        );
        const reservations = await client.query<ProjectionReservationRow>(
          `select seat.id, seat.user_id, seat.expires_at, seat.payment_state,
                  (select entry.id from eligibility.payment_snapshots snapshot
                     join games.waitlist_entries entry on entry.tenant_id = seat.tenant_id
                      and entry.game_id = seat.game_id and entry.user_id = seat.user_id
                      and entry.eligibility_decision_id = seat.eligibility_decision_id
                      and entry.id::text = snapshot.snapshot->>'waitlistEntryId' and entry.state = 'ACTIVE'
                    where snapshot.tenant_id = seat.tenant_id and snapshot.activity_type = 'GAME'
                      and snapshot.activity_id = seat.game_id and snapshot.player_id = seat.user_id
                      and snapshot.decision_id = seat.eligibility_decision_id
                      and snapshot.snapshot->>'reservationId' = seat.id::text
                      and snapshot.snapshot->>'paymentMode' = 'SPLIT'
                      and nullif(snapshot.snapshot->>'legacyOwnerOperationId', '') is not null
                      and seat.payment_state in ('REQUIRES_ACTION', 'PROCESSING')
                    limit 1) as owner_waitlist_entry_id
               from games.seat_reservations seat
              where seat.tenant_id = $1 and seat.game_id = $2 and seat.state = 'ACTIVE'
              order by seat.created_at, seat.id`,
          [input.tenantId, input.gameId],
        );
        const waitlist = await client.query<ProjectionWaitlistRow>(
          `select id, user_id, position
               from games.waitlist_entries
              where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
              order by position, created_at, id`,
          [input.tenantId, input.gameId],
        );
        // Keep the accepted row durable. Only the exact owner-bound seat represents it on the card.
        const ownerWaitlistIds = new Set(
          reservations.rows.flatMap(({ owner_waitlist_entry_id: entryId }) =>
            entryId ? [entryId] : [],
          ),
        );

        let result: GameCardProjectionInput['result'];
        if (game.resultState !== 'NOT_AVAILABLE') {
          if (game.resultState === 'AWAITING_SUBMISSION' || game.resultState === 'VOID') {
            result = {
              state: game.resultState,
              requiredConfirmationUserIds: [],
              confirmedByUserIds: [],
            };
          } else {
            const submission = await queryOne<ProjectionResultRow>(
              client,
              `select id, submitted_by_user_id, submitted_at, confirmation_quorum,
                      score_payload, roster_snapshot
                 from games.result_submissions
                where tenant_id = $1 and game_id = $2
                order by revision desc, id desc
                limit 1`,
              [input.tenantId, input.gameId],
            );
            if (!submission) return finish('dependency_missing');
            const reviews = await client.query<ProjectionReviewRow>(
              `select reviewer_user_id, decision
                 from games.result_submission_reviews
                where tenant_id = $1 and game_id = $2
                  and submission_id = (
                    select id from games.result_submissions
                     where tenant_id = $1 and game_id = $2
                     order by revision desc, id desc limit 1
                  )
                order by reviewer_user_id`,
              [input.tenantId, input.gameId],
            );
            const sets = scoreSets(submission.score_payload);
            if (!Array.isArray(sets)) return finish('dependency_missing');
            const confirmedResult = await queryOne<{ confirmed_by_user_id: string | null }>(
              client,
              `select confirmed_by_user_id
                 from games.results
                where tenant_id = $1 and game_id = $2 and state = 'CONFIRMED'
                order by revision desc, id desc
                limit 1`,
              [input.tenantId, input.gameId],
            );
            const autoConfirmed =
              game.resultState === 'CONFIRMED' &&
              confirmedResult !== undefined &&
              confirmedResult.confirmed_by_user_id === null;
            result = {
              state: game.resultState,
              submissionId: submission.id,
              submittedByUserId: submission.submitted_by_user_id,
              submittedAt: timestamp(submission.submitted_at),
              requiredConfirmationUserIds: resultRoster(submission.roster_snapshot).filter(
                (userId) => userId !== submission.submitted_by_user_id,
              ),
              confirmedByUserIds: reviews.rows
                .filter((row) => row.decision === 'CONFIRMED')
                .map((row) => row.reviewer_user_id),
              ...(autoConfirmed ? { autoConfirmed: true } : {}),
              confirmationQuorum: submission.confirmation_quorum,
              sets: sets as GameResultSetInput[],
            };
          }
        }

        const snapshot = gameCardProjectionInputSchema.parse({
          id: game.id,
          tenantId: game.tenantId,
          revision: game.revision,
          organizerUserId: game.organizerUserId,
          title: game.title,
          kind: game.kind,
          visibility: game.visibility,
          lifecycleState: game.lifecycleState,
          startsAt: game.startsAt,
          endsAt: game.endsAt,
          timezone: game.timezone,
          station: {
            id: game.stationId,
            name: source.station_name,
            shortAddress: source.station_short_address,
          },
          court: game.courtId
            ? {
                id: game.courtId,
                name:
                  source.court_name ??
                  (isRestrictedGameTestCourt(input.tenantId, game.courtId)
                    ? (GAME_TEST_COURT_SCOPE.courts.find((court) => court.id === game.courtId)
                        ?.title ?? null)
                    : null),
              }
            : null,
          levelRange:
            game.levelFrom === null && game.levelTo === null
              ? null
              : { from: game.levelFrom, to: game.levelTo },
          capacity: game.capacity,
          participants: participants.rows.map((participant) => ({
            userId: participant.user_id,
            displayName: participant.display_name,
            avatarUrl: participant.photo_url,
            level: participant.level_label,
            levelValue: participant.level_value === null ? null : Number(participant.level_value),
            role: participant.role,
            paymentState: participant.payment_state,
          })),
          seatReservations: reservations.rows
            .filter(
              (reservation) =>
                !reservation.owner_waitlist_entry_id || game.lifecycleState === 'SCHEDULED',
            )
            .map((reservation) => ({
              id: reservation.id,
              userId: reservation.user_id,
              expiresAt: timestamp(reservation.expires_at),
              paymentState: reservation.payment_state,
              ...(reservation.owner_waitlist_entry_id ? { ownerSettlementPending: true } : {}),
            })),
          waitlist: waitlist.rows
            .filter((entry) => !ownerWaitlistIds.has(entry.id))
            .map((entry) => ({
              userId: entry.user_id,
              position: positiveInteger(entry.position),
            })),
          waitlistEnabled: game.waitlistEnabled,
          joinCutoffAt: game.joinCutoffAt,
          priceSummary: null,
          ...(result ? { result } : {}),
        });
        const applied = await client.query(
          `insert into games.card_projections (
             tenant_id, game_id, aggregate_revision, projection_revision,
             lifecycle_state, visibility, starts_at, ends_at, base_payload
           ) values ($1, $2, $3, $3, $4, $5, $6, $7, $8::jsonb)
           on conflict (tenant_id, game_id) do update set
             aggregate_revision = excluded.aggregate_revision,
             projection_revision = excluded.projection_revision,
             lifecycle_state = excluded.lifecycle_state,
             visibility = excluded.visibility,
             starts_at = excluded.starts_at,
             ends_at = excluded.ends_at,
             base_payload = excluded.base_payload,
             projected_at = now()
           where games.card_projections.projection_revision < excluded.projection_revision`,
          [
            input.tenantId,
            game.id,
            game.revision,
            game.lifecycleState,
            game.visibility,
            game.startsAt,
            game.endsAt,
            JSON.stringify(snapshot),
          ],
        );
        if (applied.rowCount === 0) return finish('stale');
        await client.query(
          `update games.games set card_projection_revision = $3, updated_at = now()
            where tenant_id = $1 and id = $2`,
          [input.tenantId, game.id, game.revision],
        );
        return finish('applied');
      });
    },

    claimScheduledCommands(input) {
      const limit = Math.max(1, Math.min(input.limit, 100));
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query(
          `update games.scheduled_commands
              set state = 'FAILED', available_at = now(),
                  locked_at = null, locked_by = null,
                  last_error_code = 'GAME_COMMAND_CLAIM_EXPIRED'
            where tenant_id = $1 and state = 'PROCESSING'
              and ($2::text[] is null or command_type = any($2::text[]))
              and locked_at < now() - interval '60 seconds'`,
          [input.tenantId, input.commandTypes ? [...input.commandTypes] : null],
        );
        const result = await client.query<ScheduledCommandRow>(
          `with due as (
             select tenant_id, id
               from games.scheduled_commands
              where tenant_id = $1
                and state in ('PENDING', 'FAILED')
                and ($4::text[] is null or command_type = any($4::text[]))
                and due_at <= now()
                and available_at <= now()
                and attempts < 20
              order by due_at, id
              for update skip locked
              limit $3
           )
           update games.scheduled_commands command set
             state = 'PROCESSING', attempts = command.attempts + 1,
             locked_at = now(), locked_by = $2, last_error_code = null
           from due
           where command.tenant_id = due.tenant_id and command.id = due.id
           returning command.id, command.game_id, command.command_type,
                     command.expected_revision, command.payload, command.attempts`,
          [
            input.tenantId,
            input.workerId,
            limit,
            input.commandTypes ? [...input.commandTypes] : null,
          ],
        );
        return result.rows.map(mapScheduledCommand);
      });
    },

    executeLifecycleCommand(input) {
      const occurredAt = input.occurredAt ?? new Date();
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const command = await queryOne<ClaimedLifecycleCommandRow>(
          client,
          `select id, game_id, command_type, due_at, expected_revision
             from games.scheduled_commands
            where tenant_id = $1 and id = $2
              and state = 'PROCESSING' and locked_by = $3
              and command_type in ('game.lifecycle.start.v1', 'game.lifecycle.finish.v1')
            for update`,
          [input.tenantId, input.commandId, input.workerId],
        );
        if (!command) return { outcome: 'not_claimed' };

        const game = await queryOne<LifecycleGameRow>(
          client,
          `select id, revision, lifecycle_state, starts_at, ends_at
             from games.games
            where tenant_id = $1 and id = $2
            for update`,
          [input.tenantId, command.game_id],
        );
        if (!game) throw new Error('GAME_LIFECYCLE_COMMAND_GAME_NOT_FOUND');

        const completeClaim = async (): Promise<void> => {
          const completed = await client.query(
            `update games.scheduled_commands
                set state = 'COMPLETED', completed_at = $4,
                    locked_at = null, locked_by = null, last_error_code = null
              where tenant_id = $1 and id = $2
                and state = 'PROCESSING' and locked_by = $3`,
            [input.tenantId, command.id, input.workerId, occurredAt.toISOString()],
          );
          if (completed.rowCount !== 1) {
            throw new Error('GAME_LIFECYCLE_COMMAND_COMPLETION_LOST');
          }
        };

        const alreadyApplied =
          command.command_type === 'game.lifecycle.start.v1'
            ? ['IN_PROGRESS', 'FINISHED', 'CANCELLED'].includes(game.lifecycle_state)
            : ['FINISHED', 'CANCELLED'].includes(game.lifecycle_state);
        if (alreadyApplied) {
          await completeClaim();
          return { outcome: 'already_applied', gameId: game.id };
        }

        const expectedSourceState =
          command.command_type === 'game.lifecycle.start.v1' ? 'SCHEDULED' : 'IN_PROGRESS';
        if (game.lifecycle_state !== expectedSourceState) {
          throw new Error('GAME_LIFECYCLE_COMMAND_NOT_READY');
        }

        const dueAt = timestamp(
          command.command_type === 'game.lifecycle.start.v1' ? game.starts_at : game.ends_at,
        );
        const revision = positiveInteger(game.revision);
        const storedExpectedRevision =
          command.expected_revision === null ? null : positiveInteger(command.expected_revision);
        if (
          timestamp(command.due_at) !== dueAt ||
          storedExpectedRevision !== revision ||
          Date.parse(dueAt) > occurredAt.getTime()
        ) {
          const rescheduled = await client.query(
            `update games.scheduled_commands
                set state = 'FAILED', due_at = $4,
                    available_at = greatest($4::timestamptz, $5::timestamptz),
                    expected_revision = $6::bigint,
                    payload = jsonb_build_object(
                      'gameId', game_id,
                      'expectedRevision', $6::bigint::text
                    ),
                    locked_at = null, locked_by = null,
                    last_error_code = 'GAME_COMMAND_RESCHEDULED'
              where tenant_id = $1 and id = $2
                and state = 'PROCESSING' and locked_by = $3`,
            [input.tenantId, command.id, input.workerId, dueAt, occurredAt.toISOString(), revision],
          );
          if (rescheduled.rowCount !== 1) {
            throw new Error('GAME_LIFECYCLE_COMMAND_RESCHEDULE_LOST');
          }
          return {
            outcome: 'rescheduled',
            gameId: game.id,
            dueAt,
            expectedRevision: revision,
          };
        }

        const lifecycleState =
          command.command_type === 'game.lifecycle.start.v1' ? 'IN_PROGRESS' : 'FINISHED';
        const updated = await queryOne<{ readonly revision: string | number } & QueryResultRow>(
          client,
          `update games.games
              set lifecycle_state = $4,
                  result_state = case
                    when $4 = 'FINISHED' and result_state = 'NOT_AVAILABLE'
                      then 'AWAITING_SUBMISSION'
                    else result_state
                  end,
                  started_at = coalesce(started_at, starts_at),
                  finished_at = case
                    when $4 = 'FINISHED' then coalesce(finished_at, ends_at)
                    else finished_at
                  end,
                  revision = revision + 1,
                  updated_at = $5
            where tenant_id = $1 and id = $2
              and revision = $3 and lifecycle_state = $6
            returning revision`,
          [
            input.tenantId,
            game.id,
            revision,
            lifecycleState,
            occurredAt.toISOString(),
            expectedSourceState,
          ],
        );
        if (!updated) throw new Error('GAME_LIFECYCLE_COMMAND_REVISION_CONFLICT');
        const nextRevision = positiveInteger(updated.revision);
        // Native lifecycle transitions do not change the verified roster. Carry its exact
        // revision fence forward without claiming a new provider read or clearing quarantine.
        await client.query(
          `update integration.legacy_game_roster_sync_state set last_synced_game_revision = $4
            where tenant_id = $1 and game_id = $2 and mode = 'MIRROR' and conflict_code is null
              and last_synced_game_revision = $3`,
          [input.tenantId, game.id, revision, nextRevision],
        );

        const participants = await client.query<{ readonly user_id: string } & QueryResultRow>(
          `select user_id
             from games.participations
            where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
            order by joined_at, id`,
          [input.tenantId, game.id],
        );
        const eventId = randomUUID();
        await insertOutboxEvent(client, {
          id: eventId,
          type:
            command.command_type === 'game.lifecycle.start.v1'
              ? 'game.started.v1'
              : 'game.finished.v1',
          aggregateId: game.id,
          tenantId: input.tenantId,
          occurredAt: occurredAt.toISOString(),
          correlationId: input.correlationId,
          payload: {
            gameId: game.id,
            aggregateRevision: String(nextRevision),
            causationId: command.id,
            actorUserId: null,
            participantUserIds: participants.rows.map((row) => row.user_id),
          },
        });
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id, result,
             reason, correlation_id, old_value, new_value, occurred_at
           ) values ($1, null, $2, 'GAME', $3, 'SUCCESS',
                     'SCHEDULED_COMMAND', $4, $5::jsonb, $6::jsonb, $7)`,
          [
            input.tenantId,
            lifecycleState === 'IN_PROGRESS' ? 'GAME_LIFECYCLE_STARTED' : 'GAME_LIFECYCLE_FINISHED',
            game.id,
            input.correlationId,
            JSON.stringify({ revision, lifecycleState: game.lifecycle_state }),
            JSON.stringify({ revision: nextRevision, lifecycleState }),
            occurredAt.toISOString(),
          ],
        );
        await completeClaim();
        return {
          outcome: 'applied',
          gameId: game.id,
          lifecycleState,
          revision: nextRevision,
          eventId,
        };
      });
    },

    completeScheduledCommand(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const result = await client.query(
          `update games.scheduled_commands
              set state = 'COMPLETED', completed_at = now(), locked_at = null, locked_by = null
            where tenant_id = $1 and id = $2 and state = 'PROCESSING' and locked_by = $3`,
          [input.tenantId, input.commandId, input.workerId],
        );
        return result.rowCount === 1;
      });
    },

    retryScheduledCommand(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const current = await queryOne<AttemptsRow>(
          client,
          `select attempts from games.scheduled_commands
            where tenant_id = $1 and id = $2 and state = 'PROCESSING' and locked_by = $3
            for update`,
          [input.tenantId, input.commandId, input.workerId],
        );
        if (!current) return 'not_claimed';
        const exhausted = current.attempts >= 20;
        await client.query(
          `update games.scheduled_commands set
             state = 'FAILED', available_at = $4, last_error_code = $5,
             locked_at = null, locked_by = null
           where tenant_id = $1 and id = $2 and state = 'PROCESSING' and locked_by = $3`,
          [input.tenantId, input.commandId, input.workerId, input.availableAt, input.errorCode],
        );
        return exhausted ? 'attempts_exhausted' : 'retry_scheduled';
      });
    },
  };
}

/** Notifications use the same public discovery filter, fenced against the canonical game revision. */
export async function readNotificationGameCandidate(
  client: PoolClient,
  tenantId: string,
  gameId: string,
  minimumRevision: string,
) {
  const result = await client.query<{ base_payload: unknown; revision: string }>(
    `select p.base_payload,g.revision::text revision from
       (select * from games.card_projections where tenant_id=$1 and game_id=$2 and ${GAME_TEST_COURT_PUBLIC_FILTER}) p
     join games.games g on g.tenant_id=p.tenant_id and g.id=p.game_id
     where g.tenant_id=$1 and g.id=$2 and g.lifecycle_state='SCHEDULED' and g.visibility='PUBLIC'
       and g.starts_at>now() and p.aggregate_revision=g.revision and p.projection_revision >= $3::bigint
       and not exists(select 1 from integration.legacy_game_merge_redirects r where r.tenant_id=$1 and r.source_game_id=$2)
     for share of g`,
    [tenantId, gameId, minimumRevision],
  );
  return result.rows[0]
    ? gameCardProjectionInputSchema.parse(result.rows[0].base_payload)
    : undefined;
}

export interface WholeCourtCheckoutScope {
  readonly tenantId: string;
  readonly userId: string;
  readonly operationId: string;
  readonly idempotencyKey: string;
}

interface WholeCourtCheckoutRow {
  readonly game_id: string;
  readonly state: string;
  readonly lifecycle_state: string;
  readonly revision: string;
  readonly starts_at: Date;
  readonly ends_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly binding: unknown;
  readonly receipt: unknown;
  readonly projection_event_id: string | null;
}

async function wholeCourtCheckoutRow(
  client: PoolClient,
  scope: WholeCourtCheckoutScope,
  lock = false,
) {
  return queryOne<WholeCourtCheckoutRow>(
    client,
    `select g.id as game_id, o.state, g.lifecycle_state, g.revision, g.starts_at, g.ends_at,
            o.created_at, o.updated_at, j.result_payload->'wholeCourtCheckout' as binding,
            j.result_payload->'wholeCourtReceipt' as receipt,
            j.result_payload->>'wholeCourtProjectionEventId' as projection_event_id
       from games.command_idempotency j
       join games.operations o on o.tenant_id=j.tenant_id and o.id=j.id and o.game_id=j.aggregate_id
       join games.games g on g.tenant_id=j.tenant_id and g.id=j.aggregate_id
      where j.tenant_id=$1 and j.actor_user_id=$2 and j.id=$3 and j.idempotency_key=$4
        and j.command_type='game.create.v1' and j.state='COMPLETED'
        and j.result_payload ? 'wholeCourtCheckout'
        and o.kind='CREATE_GAME' and o.requested_by_user_id=$2
        and g.organizer_user_id=$2 and g.payment_mode='ORGANIZER_PAYS' and g.visibility='PRIVATE'
        and not exists (select 1 from integration.legacy_game_merge_redirects r
                         where r.tenant_id=g.tenant_id and r.source_game_id=g.id)
      ${lock ? 'for update of j, o, g' : ''}`,
    [scope.tenantId, scope.userId, scope.operationId, scope.idempotencyKey],
  );
}

export function createWholeCourtCheckoutRepository(pool: Pool) {
  return {
    async read(scope: WholeCourtCheckoutScope) {
      return withTenantTransaction(pool, scope.tenantId, async (client) => {
        const row = await wholeCourtCheckoutRow(client, scope);
        return row
          ? {
              gameId: row.game_id,
              state: row.state,
              revision: positiveInteger(row.revision),
              startsAt: timestamp(row.starts_at),
              endsAt: timestamp(row.ends_at),
              createdAt: timestamp(row.created_at),
              updatedAt: timestamp(row.updated_at),
              binding: row.binding,
              receipt: row.receipt,
              projectionEventId: row.projection_event_id,
            }
          : undefined;
      });
    },
    async finalize(
      input: WholeCourtCheckoutScope & {
        readonly gameId: string;
        readonly correlationId: string;
        readonly binding: WholeCourtCheckoutBinding;
        readonly receipt: WholeCourtCheckoutReceipt;
      },
    ): Promise<void> {
      const [{ isDeepStrictEqual }, { qcId, qcIso }] = await Promise.all([
        import('node:util'),
        import('@phub/domain/quarter-create'),
      ]);
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await wholeCourtCheckoutRow(client, input, true);
        const paid = input.receipt;
        if (
          !row ||
          row.game_id !== input.gameId ||
          !validWholeCourtBinding(input.binding, qcId) ||
          !isDeepStrictEqual(row.binding, input.binding) ||
          input.binding.amountMinor !== paid.amountMinor ||
          Object.keys(paid).sort().join() !==
            'amountMinor,bookingId,confirmedAt,currency,exerciseId,provider,transactionId' ||
          ![paid.bookingId, paid.exerciseId, paid.transactionId].every(qcId) ||
          paid.provider !== 'VIVA' ||
          paid.currency !== 'RUB' ||
          !qcIso(paid.confirmedAt) ||
          Date.parse(paid.confirmedAt) + 5_000 < Date.parse(timestamp(row.created_at))
        )
          throw new Error('WHOLE_COURT_CONFIRM_BINDING_MISMATCH');
        // If a concurrent request committed, the caller reads only the already stored receipt.
        if (row.state === 'SUCCEEDED') {
          if (!isDeepStrictEqual(row.receipt, input.receipt))
            throw new Error('WHOLE_COURT_RECEIPT_CONFLICT');
          return;
        }
        if (row.state !== 'PENDING' || row.lifecycle_state !== 'PROVISIONING')
          throw new Error('WHOLE_COURT_CONFIRM_STATE_CONFLICT');

        // Reserve all three provider identities in the same transaction as the only game update.
        // A provider exercise with a pre-existing canonical game is never adopted or overwritten.
        await client.query(
          `insert into integration.external_entity_map
             (tenant_id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at)
           values ($1,'VIVA','exercise',$2,$3,'synced',now()),
                  ($1,'VIVA','game_checkout_booking',$2,$4,'synced',now()),
                  ($1,'VIVA','game_checkout_transaction',$2,$5,'synced',now())
           on conflict do nothing`,
          [input.tenantId, input.gameId, paid.exerciseId, paid.bookingId, paid.transactionId],
        );
        const claims = await client.query<{ entity_type: string; external_id: string }>(
          `select entity_type,external_id from integration.external_entity_map
            where tenant_id=$1 and external_system='VIVA' and internal_id=$2
              and entity_type in ('exercise','game_checkout_booking','game_checkout_transaction')
              and sync_status='synced' and sync_error_code is null for share`,
          [input.tenantId, input.gameId],
        );
        const ids = new Map(claims.rows.map((claim) => [claim.entity_type, claim.external_id]));
        if (
          ids.size !== 3 ||
          ids.get('exercise') !== paid.exerciseId ||
          ids.get('game_checkout_booking') !== paid.bookingId ||
          ids.get('game_checkout_transaction') !== paid.transactionId
        )
          throw new Error('WHOLE_COURT_PROVIDER_ID_CONFLICT');
        const game = await queryOne<{ revision: string; updated_at: Date }>(
          client,
          `update games.games set lifecycle_state='SCHEDULED',revision=revision+1,updated_at=clock_timestamp()
            where tenant_id=$1 and id=$2 and lifecycle_state='PROVISIONING' and booking_id is null
            returning revision,updated_at`,
          [input.tenantId, input.gameId],
        );
        if (!game) throw new Error('WHOLE_COURT_CONFIRM_GAME_LOST');
        const organizer = await client.query(
          `update games.participations set payment_state='PAID'
            where tenant_id=$1 and game_id=$2 and user_id=$3 and role='ORGANIZER' and state='ACTIVE'
              and payment_state='NOT_REQUIRED'`,
          [input.tenantId, input.gameId, input.userId],
        );
        if (organizer.rowCount !== 1) throw new Error('WHOLE_COURT_CONFIRM_ORGANIZER_LOST');
        const revision = positiveInteger(game.revision);
        const occurredAt = timestamp(game.updated_at);
        const eventId = randomUUID();
        const operation = await client.query(
          `update games.operations set state='SUCCEEDED',updated_at=$3,completed_at=$3
            where tenant_id=$1 and id=$2 and state='PENDING' and game_id=$4 and requested_by_user_id=$5`,
          [input.tenantId, input.operationId, occurredAt, input.gameId, input.userId],
        );
        const command = await client.query(
          `update games.command_idempotency set result_payload=result_payload || $3::jsonb
            where tenant_id=$1 and id=$2 and command_type='game.create.v1' and aggregate_id=$4
              and actor_user_id=$5 and not (result_payload ? 'wholeCourtReceipt')`,
          [
            input.tenantId,
            input.operationId,
            JSON.stringify({
              revision,
              committedAt: occurredAt,
              wholeCourtReceipt: paid,
              wholeCourtProjectionEventId: eventId,
            }),
            input.gameId,
            input.userId,
          ],
        );
        if (operation.rowCount !== 1 || command.rowCount !== 1)
          throw new Error('WHOLE_COURT_CONFIRM_CUSTODY_LOST');
        await client.query(
          `insert into games.scheduled_commands
             (tenant_id,game_id,command_type,due_at,expected_revision,payload)
           values ($1,$2,'game.lifecycle.start.v1',$3,$5,$6::jsonb),
                  ($1,$2,'game.lifecycle.finish.v1',$4,$5,$6::jsonb)`,
          [
            input.tenantId,
            input.gameId,
            row.starts_at,
            row.ends_at,
            revision,
            JSON.stringify({ gameId: input.gameId, expectedRevision: String(revision) }),
          ],
        );
        await client.query(
          `insert into audit.audit_log
             (tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
           values ($1,$2,'GAME_WHOLE_COURT_CONFIRMED','GAME',$3,'SUCCESS',$4,$5::jsonb)`,
          [
            input.tenantId,
            input.userId,
            input.gameId,
            input.correlationId,
            JSON.stringify({ operationId: input.operationId, revision }),
          ],
        );
        await insertOutboxEvent(client, {
          id: eventId,
          tenantId: input.tenantId,
          aggregateId: input.gameId,
          type: 'game.scheduled.v1',
          correlationId: input.correlationId,
          occurredAt,
          payload: {
            gameId: input.gameId,
            aggregateRevision: String(revision),
            causationId: input.operationId,
            actorUserId: input.userId,
            organizerUserId: input.userId,
          },
        });
        const recipients = await client.query<{ recipient_user_id: string }>(
          `select recipient_user_id from games.friend_invitations
            where tenant_id = $1 and game_id = $2 and issued_at is null`,
          [input.tenantId, input.gameId],
        );
        if (recipients.rows.length) {
          const allowed = await lockInviteableGameFriends(
            client,
            input.tenantId,
            input.userId,
            recipients.rows.map((invite) => invite.recipient_user_id),
          );
          await issueGameFriendInvitations(
            client,
            {
              tenantId: input.tenantId,
              gameId: input.gameId,
              organizerId: input.userId,
              correlationId: input.correlationId,
            },
            allowed,
          );
        }
      });
    },
  };
}
