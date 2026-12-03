import { fenceStationMarker } from './station-membership-repository.js';
import { parseStationMarker, type StationMarker } from '@phub/subscription-runtime-adapter';
import { randomUUID } from 'node:crypto';

import {
  GameDomainError,
  assertCanJoinGameFacts,
  assertCanJoinWaitlistFacts,
  assertCanLeaveGameFacts,
  assertCanLeaveWaitlistFacts,
  gameDomainEventSchema,
  type GameDomainErrorCode,
  type GameLifecycleState,
  type GameRosterCommandFacts,
  type GameViewerRelation,
  type GameVisibility,
} from '@phub/games';
import {
  evaluateLevelEligibility,
  parseCommercialBindingRefs,
  parseManagedJoinBinding,
  parseManagedJoinReceipt,
  managedJoinReceiptMatchesEntitlement,
  type ManagedJoinBinding,
  type ManagedJoinReceipt,
  type CommercialBindingRefs,
  type LevelEligibilityReasonCode,
  type LevelEligibilityPolicy,
  type LevelEligibilityContext,
} from '@phub/domain';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import { gameLevelD04Unavailable, type GameLevelD04 } from './game-level-d04.js';
import {
  readActiveGamePersonalInvitation,
  recheckLegacyGamePersonalInvitation,
  type LegacyGameInvitationSource,
} from './game-personal-invitation.js';
import {
  auditGameTestCourtDenial,
  hasGameTestCourtAccess,
  isExactGameTestCourtPair,
  isRestrictedGameTestCourt,
  lockGameFriendPair,
  readGameFriendInvitation,
} from './game-repository.js';
import type { GamePaymentMode } from './game-repository.js';

export type GameRosterCommandErrorCode =
  | GameDomainErrorCode
  | LevelEligibilityReasonCode
  | typeof gameLevelD04Unavailable
  | 'GAME_NOT_FOUND'
  | 'GAME_REVISION_CONFLICT'
  | 'GAME_NOT_CONFIRMABLE'
  | 'GAME_PAYMENT_EVIDENCE_CONFLICT'
  | 'GAME_PAYMENT_REQUIRED'
  | 'GAME_PAYMENT_MODE_MISMATCH'
  | 'GAME_PAYMENT_SNAPSHOT_MISSING'
  | 'GAME_RESERVATION_EXPIRED'
  | 'GAME_RESERVATION_NOT_FOUND';

export type GameRosterCommandResult =
  | {
      readonly outcome: 'applied';
      readonly commandId: string;
      readonly gameId: string;
      readonly revision: number;
      readonly viewerRelation: Exclude<GameViewerRelation, 'ANONYMOUS' | 'ORGANIZER'>;
      readonly participationId?: string;
      readonly reservationId?: string;
      readonly waitlistEntryId?: string;
      readonly position?: number;
      readonly expiresAt?: string;
      readonly committedAt: string;
      readonly replayed: boolean;
    }
  | {
      readonly outcome: 'rejected';
      readonly code: GameRosterCommandErrorCode;
      readonly currentRevision?: number;
      readonly replayed: boolean;
    }
  | { readonly outcome: 'idempotency_conflict' };

export type GameRosterProcessResult =
  | {
      readonly outcome: 'applied' | 'no_op';
      readonly commandId: string;
      readonly gameId: string;
      readonly revision: number;
      readonly replayed: boolean;
    }
  | {
      readonly outcome: 'not_due';
      readonly availableAt: string;
    }
  | { readonly outcome: 'idempotency_conflict' };

export interface GameRosterUserCommandInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly gameId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
  readonly expectedRevision?: number;
  readonly invitationId?: string;
}

export interface LegacySplitWaitlistPaymentInput extends GameRosterUserCommandInput {
  readonly externalGameId: string;
  readonly waitlistEntryId: string;
  readonly ownerOperationId: string;
  readonly amountMinor: number;
  readonly exerciseId: string;
  readonly exerciseAssociationId: string;
}

export interface AbandonLegacySplitWaitlistPaymentInput extends GameRosterUserCommandInput {
  readonly reservationId: string;
  readonly ownerOperationId: string;
}

export interface ConfirmGamePaymentInput extends GameRosterUserCommandInput {
  readonly reservationId: string;
  /** Only the authenticated LK1 roster bridge can identify an unbound legacy confirmation. */
  readonly legacyBridge?: {
    readonly previousRequestHash: string;
    readonly replayOnly?: boolean;
    readonly ownerOperationId?: string;
  };
  /** Required for new paid JOIN snapshots. The repository validates it in the confirmation transaction. */
  readonly paidJoinBinding?: PaidJoinProviderBinding;
  readonly managedJoinReceipt?: ManagedJoinReceipt;
  readonly evidence: {
    readonly provider: 'VIVA';
    readonly operationType: 'TRANSACTION' | 'SUBSCRIPTION_BOOKING';
    readonly operationId: string;
    readonly bookingId: string;
    readonly exerciseId?: string;
    readonly clientPhoneE164?: string;
    readonly evidenceHash: string;
    readonly verifiedAt: string;
    readonly verifiedBy: 'LEGACY_NODE_RED';
    readonly amountMinor?: number;
    readonly currency?: string;
  };
}

export interface LevelEligibilityDecisionTelemetry {
  readonly decisionId: string;
  readonly tenantId: string;
  readonly sportId: string;
  readonly activityType: 'GAME';
  readonly activityId: string;
  readonly playerId: string;
  readonly action: 'JOIN' | 'JOIN_WAITLIST' | 'PROMOTE_WAITLIST';
  readonly ruleCode: 'LEVEL_RANGE';
  readonly mode: LevelEligibilityPolicy['mode'];
  readonly outcome: ReturnType<typeof evaluateLevelEligibility>['outcome'];
  readonly reasonCode: ReturnType<typeof evaluateLevelEligibility>['reasonCode'];
  readonly policyVersion: number;
  readonly levelScaleVersion: number | null;
  readonly constraintSource: string;
  readonly invitationId: string | null;
  readonly correlationId: string;
}

interface ProcessCommandInput {
  readonly tenantId: string;
  readonly gameId: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
}

export interface ExpireGameReservationInput extends ProcessCommandInput {
  readonly reservationId: string;
}

export interface PromoteGameWaitlistInput extends ProcessCommandInput {
  readonly waitlistEntryId: string;
}

export interface LegacyJoinSettlementInput {
  readonly tenantId: string;
  readonly gameId: string;
  readonly actorUserId: string;
  readonly exerciseId: string;
  readonly bookingId: string;
  readonly transactionId: string;
  readonly amountMinor: number;
}

export type LegacyJoinSettlement =
  | { readonly state: 'PENDING' | 'CONFLICT' }
  | { readonly state: 'CONFIRMED'; readonly reservationId: string };

export interface GameRosterRepository {
  readLegacyJoinSettlement(input: LegacyJoinSettlementInput): Promise<LegacyJoinSettlement>;
  join(input: GameRosterUserCommandInput): Promise<GameRosterCommandResult>;
  joinFromLegacyBridge(
    input: GameRosterUserCommandInput & {
      readonly externalGameId: string;
      readonly noPaymentOnly?: boolean;
    },
  ): Promise<GameRosterCommandResult>;
  prepareLegacySplitWaitlistPayment(
    input: LegacySplitWaitlistPaymentInput,
  ): Promise<GameRosterCommandResult>;
  abandonLegacySplitWaitlistPayment(
    input: AbandonLegacySplitWaitlistPaymentInput,
  ): Promise<GameRosterCommandResult>;
  beginPaidJoin(input: BeginPaidJoinInput): Promise<BeginPaidJoinResult>;
  getPaidJoinAttempt(input: GameRosterOperationInput): Promise<PaidJoinAttemptView | null>;
  failPaidJoinAttempt(input: FailPaidJoinInput): Promise<FailPaidJoinResult>;
  joinWaitlist(input: GameRosterUserCommandInput): Promise<GameRosterCommandResult>;
  confirmPayment(input: ConfirmGamePaymentInput): Promise<GameRosterCommandResult>;
  leave(input: GameRosterUserCommandInput): Promise<GameRosterCommandResult>;
  leaveWaitlist(input: GameRosterUserCommandInput): Promise<GameRosterCommandResult>;
  expireReservation(input: ExpireGameReservationInput): Promise<GameRosterProcessResult>;
  promoteWaitlist(input: PromoteGameWaitlistInput): Promise<GameRosterProcessResult>;
  getOperation(input: GameRosterOperationInput): Promise<GameRosterOperation | undefined>;
}

export interface GameRosterOperationInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly operationId: string;
}

export interface GameRosterOperation {
  readonly commandId: string;
  readonly commandType:
    'game.join.v1' | 'game.leave.v1' | 'game.waitlist.join.v1' | 'game.waitlist.leave.v1';
  readonly gameId: string | null;
  readonly state: 'COMPLETED' | 'FAILED';
  readonly committedAt: string;
  readonly result?: Extract<GameRosterCommandResult, { outcome: 'applied' }>;
  readonly errorCode?: GameRosterCommandErrorCode;
}

export type PaidJoinAttemptState = 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export type PaidJoinReservationState = 'ACTIVE' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';

export type PaidJoinReservationPaymentState =
  'REQUIRES_ACTION' | 'PROCESSING' | 'PAID' | 'FAILED' | 'EXPIRED';

/** Server-owned price echo stored in the trusted payment snapshot. Never client-decided. */
export interface PaidJoinPriceSnapshot {
  readonly amountMinor: number;
  readonly currency: 'RUB';
  readonly basePriceMinor: number;
  readonly freeMinutes: number;
  readonly paidMinutes: number;
  readonly evaluatedAt: string;
  readonly expiresAt: string;
}

/**
 * Opens one durable commercial JOIN attempt. The attempt row and the seat reservation are written
 * in the same transaction before the API calls the external owner, so an ambiguous owner outcome is
 * recoverable instead of becoming a replacement payment.
 */
export interface PaidJoinProviderBinding {
  readonly providerClientId: string;
  readonly providerMappingId: string;
  readonly providerClientSubscriptionId: string;
  readonly providerExerciseId: string;
  readonly targetMappingId: string;
  readonly targetVersion: string;
  readonly startsAt: string;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly admissible: boolean;
  readonly requestSha256: string;
  readonly idempotencyKeySha256: string;
}

/**
 * Policy/usage binding evidence for one paid JOIN attempt (B2). Values are opaque to the database
 * layer: both the API and this repository validate them strictly, and LK2 never derives
 * entitlement, counters or booking state from them.
 */
export type PaidJoinBindingRefs = CommercialBindingRefs;

export interface BeginPaidJoinInput {
  readonly stationMembership?: StationMarker;
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly gameId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly correlationId: string;
  readonly expectedRevision: number;
  /** Deterministic public operation id; it is also the owner operation id and the attempt row id. */
  readonly operationId: string;
  readonly subscriptionInstanceId: string;
  readonly price: PaidJoinPriceSnapshot;
  readonly invitationId?: string;
  readonly reservationTtlSeconds: number;
  readonly providerBinding?: PaidJoinProviderBinding;
  /** Optional B2 binding loaded from a binding quote; absent means legacy/unbound behavior. */
  readonly bindingRefs?: PaidJoinBindingRefs;
  readonly managedJoin?: ManagedJoinBinding;
}

export interface PaidJoinAttemptResult {
  readonly commandId: string;
  readonly gameId: string;
  readonly revision: number;
  readonly viewerRelation: 'PARTICIPANT' | 'SEAT_RESERVED';
  readonly participationId?: string;
  readonly reservationId?: string;
  readonly committedAt: string;
}

export type BeginPaidJoinResult =
  | {
      readonly outcome: 'reserved';
      readonly operationId: string;
      readonly reservationId: string;
      readonly eligibilityDecisionId: string;
      readonly expiresAt: string;
      readonly revision: number;
    }
  | {
      readonly outcome: 'replayed';
      readonly operationId: string;
      readonly state: PaidJoinAttemptState;
      readonly result?: PaidJoinAttemptResult;
      readonly errorCode?: GameRosterCommandErrorCode;
    }
  | {
      readonly outcome: 'rejected';
      readonly code: GameRosterCommandErrorCode;
      readonly currentRevision?: number;
    }
  | { readonly outcome: 'idempotency_conflict' }
  | { readonly outcome: 'reservation_conflict' };

export interface PaidJoinAttemptView {
  readonly requestHash?: string;
  readonly managedReceipt?: ManagedJoinReceipt;
  readonly providerBinding?: PaidJoinProviderBinding;
  readonly bindingRefs?: PaidJoinBindingRefs;
  readonly managedJoin?: ManagedJoinBinding;
  readonly commandId: string;
  readonly gameId: string;
  readonly state: PaidJoinAttemptState;
  readonly result: PaidJoinAttemptResult | null;
  readonly errorCode: GameRosterCommandErrorCode | null;
  readonly reservation: {
    readonly id: string;
    readonly state: PaidJoinReservationState;
    readonly paymentState: PaidJoinReservationPaymentState;
    readonly expiresAt: string;
  } | null;
  readonly receipt: {
    readonly provider: 'VIVA';
    readonly status: 'CONFIRMED';
    readonly confirmedAt: string;
  } | null;
}

/**
 * Marks a durable paid-JOIN attempt as definitively failed. Callers must only use this for a
 * definitive owner rejection; an unknown outcome stays IN_PROGRESS and keeps the reservation.
 */
export interface FailPaidJoinInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly operationId: string;
  readonly gameId: string;
  readonly code: GameRosterCommandErrorCode;
  readonly correlationId: string;
}

export interface FailPaidJoinResult {
  readonly operationId: string;
  readonly state: PaidJoinAttemptState | null;
  readonly reservationState: PaidJoinReservationState | null;
  readonly transitioned: boolean;
}

interface CommandRow extends QueryResultRow {
  readonly id: string;
  readonly command_type: string;
  readonly request_hash: string;
  readonly state: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  readonly result_payload: unknown;
  readonly error_code: string | null;
}

interface OperationRow extends CommandRow {
  readonly aggregate_id: string | null;
  readonly completed_at: Date | string;
}

interface LockedGameRow extends QueryResultRow {
  readonly id: string;
  readonly station_id: string;
  readonly court_id: string | null;
  readonly revision: string | number;
  readonly lifecycle_state: GameLifecycleState;
  readonly visibility: GameVisibility;
  readonly organizer_user_id: string;
  readonly starts_at: Date | string;
  readonly ends_at: Date | string;
  readonly join_cutoff_at: Date | string | null;
  readonly capacity: number;
  readonly waitlist_enabled: boolean;
  readonly payment_mode: GamePaymentMode;
  readonly sport_code: string;
  readonly level_from: string | null;
  readonly level_to: string | null;
  readonly min_level_id: string | null;
  readonly max_level_id: string | null;
  readonly database_now: Date | string;
}

interface RosterFactsRow extends QueryResultRow {
  readonly active_participant_count: number;
  readonly active_reservation_count: number;
  readonly participation_id: string | null;
  readonly participation_role: 'ORGANIZER' | 'PLAYER' | null;
  readonly reservation_id: string | null;
  readonly waitlist_entry_id: string | null;
  readonly waitlist_position: string | number | null;
}

interface IdentifierRow extends QueryResultRow {
  readonly id: string;
}

interface ReservationRow extends IdentifierRow {
  readonly expires_at: Date | string;
}

interface ConfirmableReservationRow extends ReservationRow {
  readonly user_id: string;
  readonly state: 'ACTIVE' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  readonly payment_state: 'REQUIRES_ACTION' | 'PROCESSING' | 'PAID' | 'FAILED' | 'EXPIRED';
  readonly eligibility_decision_id: string | null;
  readonly payment_snapshot_exists: boolean;
  readonly paid_snapshot?: {
    operation_id: string;
    provider_binding: PaidJoinProviderBinding | null;
    binding_snapshot?: unknown;
  };
}

interface PaymentEvidenceRow extends QueryResultRow {
  readonly id: string;
  readonly reservation_id: string;
  readonly provider: 'VIVA';
  readonly provider_operation_type: 'TRANSACTION' | 'SUBSCRIPTION_BOOKING';
  readonly provider_operation_id: string;
  readonly provider_booking_id: string;
  readonly provider_exercise_id: string | null;
  readonly client_phone_e164: string;
  readonly amount_minor: string | number | null;
  readonly currency: string | null;
  readonly verified_by: string;
  readonly game_id: string;
  readonly user_id: string;
  readonly evidence_hash: string;
  readonly resolution: 'RECEIVED' | 'APPLIED' | 'REJECTED';
  readonly error_code: string | null;
  readonly participation_id: string | null;
  readonly aggregate_revision: string | number | null;
  readonly resolved_at: Date | string | null;
}

interface WaitlistRow extends IdentifierRow {
  readonly position: string | number;
}

interface RevisionRow extends QueryResultRow {
  readonly revision: string | number;
}

interface ParticipantIdsRow extends QueryResultRow {
  readonly user_ids: readonly string[];
}

interface WaitlistPromotionRow extends QueryResultRow {
  readonly id: string;
}

interface ExpirableReservationRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly state: 'ACTIVE' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  readonly expires_at: Date | string;
  readonly legacy_owner_unresolved?: boolean;
}

interface PromotableWaitlistRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly position: string | number;
  readonly state: 'ACTIVE' | 'PROMOTED' | 'LEFT' | 'EXPIRED';
  readonly eligibility_decision_id: string | null;
  readonly personal_invitation_id: string | null;
}

interface EligibilityFactsRow extends QueryResultRow {
  readonly mode: LevelEligibilityPolicy['mode'] | null;
  readonly lower_tolerance_steps: number | null;
  readonly upper_tolerance_steps: number | null;
  readonly missing_activity_constraint_action:
    LevelEligibilityPolicy['missingActivityConstraintAction'] | null;
  readonly legacy_text_constraint_action:
    LevelEligibilityPolicy['legacyTextConstraintAction'] | null;
  readonly policy_version: number | null;
  readonly player_level_id: string | null;
  readonly player_rank: number | null;
  readonly player_level_source: string | null;
  readonly player_scale_version: number | null;
  readonly minimum_level_id: string | null;
  readonly maximum_level_id: string | null;
  readonly minimum_rank: number | null;
  readonly maximum_rank: number | null;
  readonly constraint_scale_version: number | null;
  readonly valid_invitation_id: string | null;
}

interface CapacityRow extends QueryResultRow {
  readonly active_participant_count: number;
  readonly active_reservation_count: number;
}

interface PaidJoinCommandRow extends CommandRow {
  readonly aggregate_id: string | null;
}

interface PaidJoinReservationRow extends QueryResultRow {
  readonly id: string;
  readonly state: PaidJoinReservationState;
  readonly payment_state: PaidJoinReservationPaymentState;
  readonly expires_at: Date | string;
  readonly provider_binding?: PaidJoinProviderBinding;
  readonly binding_snapshot?: unknown;
}

interface PaidJoinReservationLockRow extends QueryResultRow {
  readonly id: string;
  readonly state: PaidJoinReservationState;
}

interface PaidJoinSnapshotRow extends QueryResultRow {
  readonly operation_id: string;
}

interface PaidJoinReceiptRow extends QueryResultRow {
  readonly provider: 'VIVA';
  readonly resolved_at: Date | string;
}

const PAID_JOIN_COMMAND_TYPE = 'game.join.paid.v1';

function timestamp(value: Date | string): string {
  return new Date(value).toISOString();
}

function positiveInteger(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error('GAME_REVISION_INVALID');
  return parsed;
}

function principalKey(actorUserId: string): string {
  return `user:${actorUserId}`;
}

const USER_ROSTER_COMMAND_TYPES = [
  'game.join.v1',
  'game.leave.v1',
  'game.waitlist.join.v1',
  'game.waitlist.leave.v1',
] as const;

function isUserRosterCommandType(value: string): value is GameRosterOperation['commandType'] {
  return (USER_ROSTER_COMMAND_TYPES as readonly string[]).includes(value);
}

async function lockIdempotency(
  client: PoolClient,
  input: GameRosterUserCommandInput,
): Promise<CommandRow | undefined> {
  const principal = principalKey(input.actorUserId);
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `game-command:${input.tenantId}:${principal}:${input.idempotencyKey}`,
  ]);
  return queryOne<CommandRow>(
    client,
    `select id, command_type, request_hash, state, result_payload, error_code
       from games.command_idempotency
      where tenant_id = $1 and principal_key = $2 and idempotency_key = $3
      for update`,
    [input.tenantId, principal, input.idempotencyKey],
  );
}

function parseAppliedResult(
  value: unknown,
): Extract<GameRosterCommandResult, { outcome: 'applied' }> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  if (
    result.outcome !== 'applied' ||
    typeof result.commandId !== 'string' ||
    typeof result.gameId !== 'string' ||
    typeof result.revision !== 'number' ||
    !Number.isSafeInteger(result.revision) ||
    typeof result.committedAt !== 'string' ||
    Number.isNaN(Date.parse(result.committedAt)) ||
    !['NONE', 'SEAT_RESERVED', 'PARTICIPANT', 'WAITLISTED'].includes(String(result.viewerRelation))
  ) {
    return undefined;
  }
  return {
    ...(result as Omit<Extract<GameRosterCommandResult, { outcome: 'applied' }>, 'replayed'>),
    replayed: true,
  };
}

function replayCommand(
  row: CommandRow | undefined,
  commandType: string,
  requestHash: string,
): GameRosterCommandResult | undefined {
  if (!row) return undefined;
  if (row.command_type !== commandType || row.request_hash !== requestHash) {
    return { outcome: 'idempotency_conflict' };
  }
  if (row.state === 'FAILED' && row.error_code) {
    return {
      outcome: 'rejected',
      code: row.error_code as GameRosterCommandErrorCode,
      replayed: true,
    };
  }
  if (row.state !== 'COMPLETED') return { outcome: 'idempotency_conflict' };
  const parsed = parseAppliedResult(row.result_payload);
  if (!parsed) throw new Error('GAME_IDEMPOTENCY_RESULT_INVALID');
  return parsed;
}

const PROCESS_PRINCIPAL = 'service:games-process-manager';

async function lockProcessIdempotency(
  client: PoolClient,
  input: ProcessCommandInput,
): Promise<CommandRow | undefined> {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `game-command:${input.tenantId}:${PROCESS_PRINCIPAL}:${input.idempotencyKey}`,
  ]);
  return queryOne<CommandRow>(
    client,
    `select id, command_type, request_hash, state, result_payload, error_code
       from games.command_idempotency
      where tenant_id = $1 and principal_key = $2 and idempotency_key = $3
      for update`,
    [input.tenantId, PROCESS_PRINCIPAL, input.idempotencyKey],
  );
}

function parseProcessResult(value: unknown): GameRosterProcessResult | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  if (
    !['applied', 'no_op'].includes(String(result.outcome)) ||
    typeof result.commandId !== 'string' ||
    typeof result.gameId !== 'string' ||
    typeof result.revision !== 'number' ||
    !Number.isSafeInteger(result.revision)
  ) {
    return undefined;
  }
  return {
    outcome: result.outcome as 'applied' | 'no_op',
    commandId: result.commandId,
    gameId: result.gameId,
    revision: result.revision,
    replayed: true,
  };
}

function replayProcessCommand(
  row: CommandRow | undefined,
  commandType: string,
  requestHash: string,
): GameRosterProcessResult | undefined {
  if (!row) return undefined;
  if (row.command_type !== commandType || row.request_hash !== requestHash) {
    return { outcome: 'idempotency_conflict' };
  }
  if (row.state !== 'COMPLETED') return { outcome: 'idempotency_conflict' };
  const parsed = parseProcessResult(row.result_payload);
  if (!parsed) throw new Error('GAME_PROCESS_IDEMPOTENCY_RESULT_INVALID');
  return parsed;
}

async function storeProcessResult(
  client: PoolClient,
  input: ProcessCommandInput,
  commandType: string,
  result: Extract<GameRosterProcessResult, { outcome: 'applied' | 'no_op' }>,
): Promise<void> {
  await client.query(
    `insert into games.command_idempotency (
       tenant_id, id, actor_user_id, principal_key, idempotency_key,
       command_type, request_hash, aggregate_id, state, result_payload, completed_at
     ) values ($1, $2, null, $3, $4, $5, $6, $7, 'COMPLETED', $8::jsonb, now())`,
    [
      input.tenantId,
      input.commandId,
      PROCESS_PRINCIPAL,
      input.idempotencyKey,
      commandType,
      input.requestHash,
      input.gameId,
      JSON.stringify({ ...result, replayed: undefined }),
    ],
  );
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id,
       result, correlation_id, new_value
     ) values ($1, null, $2, 'GAME', $3, $4, $5, $6::jsonb)`,
    [
      input.tenantId,
      commandType.toUpperCase().replaceAll('.', '_'),
      input.gameId,
      result.outcome === 'applied' ? 'SUCCESS' : 'NO_OP',
      input.correlationId,
      JSON.stringify({ revision: result.revision }),
    ],
  );
}

async function lockGame(
  client: PoolClient,
  input: GameRosterUserCommandInput,
): Promise<LockedGameRow | undefined> {
  return queryOne<LockedGameRow>(
    client,
    `select id, station_id, court_id, revision, lifecycle_state, visibility, organizer_user_id, starts_at, ends_at, join_cutoff_at,
            capacity, waitlist_enabled, payment_mode, sport_code, level_from, level_to,
            min_level_id, max_level_id, now()::text as database_now
       from games.games
      where tenant_id = $1 and id = $2
      for update`,
    [input.tenantId, input.gameId],
  );
}

async function lockProcessGame(
  client: PoolClient,
  input: ProcessCommandInput,
): Promise<LockedGameRow | undefined> {
  return queryOne<LockedGameRow>(
    client,
    `select id, station_id, court_id, revision, lifecycle_state, visibility, organizer_user_id, starts_at, ends_at, join_cutoff_at,
            capacity, waitlist_enabled, payment_mode, sport_code, level_from, level_to,
            min_level_id, max_level_id, now()::text as database_now
       from games.games
      where tenant_id = $1 and id = $2
      for update`,
    [input.tenantId, input.gameId],
  );
}

// A dispatch bound to the existing owner stays reserved after its checkout TTL until the owner
// proves the outcome. The expired TTL blocks a new checkout; it does not release capacity.
const capacityReservation = `seat.state = 'ACTIVE' and (seat.expires_at > now() or exists (
  select 1 from eligibility.payment_snapshots snapshot
   where snapshot.tenant_id = seat.tenant_id and snapshot.activity_type = 'GAME'
     and snapshot.activity_id = seat.game_id and snapshot.player_id = seat.user_id
     and snapshot.decision_id = seat.eligibility_decision_id
     and snapshot.snapshot->>'reservationId' = seat.id::text
     and snapshot.snapshot ? 'legacyOwnerOperationId'
))`;

async function loadCapacity(
  client: PoolClient,
  tenantId: string,
  gameId: string,
): Promise<CapacityRow> {
  const row = await queryOne<CapacityRow>(
    client,
    `select
       (select count(*)::integer from games.participations
         where tenant_id = $1 and game_id = $2 and state = 'ACTIVE') as active_participant_count,
       (select count(*)::integer from games.seat_reservations seat
         where seat.tenant_id = $1 and seat.game_id = $2 and ${capacityReservation})
         as active_reservation_count`,
    [tenantId, gameId],
  );
  if (!row) throw new Error('GAME_CAPACITY_FACTS_MISSING');
  return row;
}

async function loadRosterFacts(
  client: PoolClient,
  input: GameRosterUserCommandInput,
): Promise<RosterFactsRow> {
  const row = await queryOne<RosterFactsRow>(
    client,
    `select
       (select count(*)::integer
          from games.participations
         where tenant_id = $1 and game_id = $2 and state = 'ACTIVE') as active_participant_count,
       (select count(*)::integer
          from games.seat_reservations seat
         where seat.tenant_id = $1 and seat.game_id = $2 and ${capacityReservation})
         as active_reservation_count,
       participant.id as participation_id,
       participant.role as participation_role,
       reservation.id as reservation_id,
       waitlist.id as waitlist_entry_id,
       waitlist.position as waitlist_position
      from (values (1)) source(marker)
      left join lateral (
        select id, role
          from games.participations
         where tenant_id = $1 and game_id = $2 and user_id = $3 and state = 'ACTIVE'
         limit 1
      ) participant on true
      left join lateral (
        select id
          from games.seat_reservations
         where tenant_id = $1 and game_id = $2 and user_id = $3 and state = 'ACTIVE'
         limit 1
      ) reservation on true
      left join lateral (
        select id, position
          from games.waitlist_entries
         where tenant_id = $1 and game_id = $2 and user_id = $3 and state = 'ACTIVE'
         limit 1
      ) waitlist on true`,
    [input.tenantId, input.gameId, input.actorUserId],
  );
  if (!row) throw new Error('GAME_ROSTER_FACTS_MISSING');
  return row;
}

function viewerRelation(facts: RosterFactsRow): GameRosterCommandFacts['viewerRelation'] {
  if (facts.participation_role === 'ORGANIZER') return 'ORGANIZER';
  if (facts.participation_id) return 'PARTICIPANT';
  if (facts.reservation_id) return 'SEAT_RESERVED';
  if (facts.waitlist_entry_id) return 'WAITLISTED';
  return 'NONE';
}

function commandFacts(game: LockedGameRow, facts: RosterFactsRow): GameRosterCommandFacts {
  return {
    lifecycleState: game.lifecycle_state,
    startsAt: timestamp(game.starts_at),
    joinCutoffAt: game.join_cutoff_at === null ? null : timestamp(game.join_cutoff_at),
    capacity: game.capacity,
    activeParticipantCount: facts.active_participant_count,
    activeReservationCount: facts.active_reservation_count,
    waitlistEnabled: game.waitlist_enabled,
    viewerRelation: viewerRelation(facts),
  };
}

async function evaluateGameParticipationEligibility(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly playerId: string;
    readonly invitationId?: string;
    readonly action: 'JOIN' | 'JOIN_WAITLIST';
    readonly providerIdentity?: Pick<
      PaidJoinProviderBinding,
      'providerClientId' | 'providerMappingId'
    >;
    readonly correlationId: string;
  },
  game: LockedGameRow,
  onEligibilityDecision: ((event: LevelEligibilityDecisionTelemetry) => void) | undefined,
  levelD04: GameLevelD04 | undefined,
): Promise<
  | {
      readonly decisionId: string;
      readonly deniedCode?: LevelEligibilityReasonCode;
      readonly validatedInvitationId?: string;
      readonly waitlistInvitationId?: string;
    }
  | { readonly unavailable: true }
> {
  if (levelD04?.appliesTo(input.tenantId)) {
    const joinGrant =
      input.action === 'JOIN'
        ? await readActiveGamePersonalInvitation(client, input, true)
        : undefined;
    const verdict = await levelD04.evaluate(client, {
      tenantId: input.tenantId,
      gameId: input.gameId,
      playerId: input.playerId,
      revision: String(game.revision),
      action: 'JOIN_GAME',
      levelFrom: game.level_from,
      levelTo: game.level_to,
      minimumLevelId: game.min_level_id,
      maximumLevelId: game.max_level_id,
      ...(joinGrant ? { verifiedInvitationId: joinGrant } : {}),
      ...(input.providerIdentity
        ? {
            expectedProviderClientId: input.providerIdentity.providerClientId,
            expectedProviderMappingId: input.providerIdentity.providerMappingId,
          }
        : {}),
    });
    if (!verdict) return { unavailable: true };
    const grantId =
      input.action === 'JOIN_WAITLIST' && !verdict.deniedCode
        ? await readActiveGamePersonalInvitation(client, input, true)
        : undefined;
    const usedInvitationId =
      joinGrant && verdict.personalInvitationId === joinGrant ? joinGrant : undefined;
    const deniedCode = verdict.deniedCode;
    const decisionId = randomUUID();
    const outcome = deniedCode
      ? 'FAIL'
      : verdict.mode === 'OFF'
        ? 'SKIP'
        : verdict.code === 'ELIGIBLE'
          ? 'PASS'
          : 'WARN';
    const status = outcome === 'FAIL' ? 'DENIED' : outcome === 'WARN' ? 'WARNING' : 'ALLOWED';
    await client.query(
      `insert into eligibility.decisions (
         tenant_id, id, player_id, activity_type, activity_id, action, status,
         rule_code, outcome, reason_code, policy_version, constraint_source, details, invitation_id
       ) values ($1,$2,$3,'GAME',$4,$5,$6,'LEVEL_RANGE',$7,$8,$9,'CUP_D04',$10::jsonb,$11)`,
      [
        input.tenantId,
        decisionId,
        input.playerId,
        input.gameId,
        input.action,
        status,
        outcome,
        usedInvitationId ? 'PERSONAL_INVITE_BYPASS' : (deniedCode ?? verdict.code),
        verdict.policyRevision,
        JSON.stringify({
          mode: verdict.mode,
          code: verdict.code,
          correlationId: input.correlationId,
        }),
        usedInvitationId ?? null,
      ],
    );
    return {
      decisionId,
      ...(deniedCode ? { deniedCode } : {}),
      ...(usedInvitationId ? { validatedInvitationId: usedInvitationId } : {}),
      ...(input.action === 'JOIN_WAITLIST' && grantId ? { waitlistInvitationId: grantId } : {}),
    };
  }
  const facts = await queryOne<EligibilityFactsRow>(
    client,
    `select
       policy.mode,
       policy.lower_tolerance_steps,
       policy.upper_tolerance_steps,
       policy.missing_activity_constraint_action,
       policy.legacy_text_constraint_action,
       policy.version as policy_version,
       player.level_id as player_level_id,
       player_level.rank as player_rank,
       player.source as player_level_source,
       player.scale_version as player_scale_version,
       minimum.id as minimum_level_id,
       maximum.id as maximum_level_id,
       minimum.rank as minimum_rank,
       maximum.rank as maximum_rank,
       greatest(minimum.scale_version, maximum.scale_version) as constraint_scale_version,
       invitation.id as valid_invitation_id
      from (values (1)) source(marker)
      left join lateral (
        select mode, lower_tolerance_steps, upper_tolerance_steps,
               missing_activity_constraint_action, legacy_text_constraint_action, version
          from eligibility.level_policies
         where tenant_id = $1 and sport_code = $3 and activity_type = 'GAME' and active
         limit 1
      ) policy on true
      left join eligibility.player_sport_levels player
        on player.tenant_id = $1 and player.player_id = $2 and player.sport_code = $3
           and (player.sport_code <> 'PADEL' or exists (
             select 1 from eligibility.cup_player_level_projections cup
              where cup.tenant_id = player.tenant_id and cup.player_id = player.player_id
                and cup.sport_code = player.sport_code and cup.level_id = player.level_id
           ))
      left join eligibility.canonical_levels player_level
        on player_level.tenant_id = player.tenant_id
       and player_level.sport_code = player.sport_code
       and player_level.id = player.level_id
      left join lateral (
        select id, rank, scale_version
          from eligibility.canonical_levels
         where tenant_id = $1 and sport_code = $3 and active
           and (($4::uuid is not null and id = $4::uuid) or ($4::uuid is null and code = $5))
         order by scale_version desc
         limit 1
      ) minimum on true
      left join lateral (
        select id, rank, scale_version
          from eligibility.canonical_levels
         where tenant_id = $1 and sport_code = $3 and active
           and (($6::uuid is not null and id = $6::uuid) or ($6::uuid is null and code = $7))
         order by scale_version desc
         limit 1
      ) maximum on true
      left join lateral (
        select id
          from eligibility.personal_invitations
         where tenant_id = $1
           and id = $8::uuid
           and activity_type = 'GAME'
           and activity_id = $9
           and invitation_type = 'PERSONAL'
           and recipient_player_id = $2
           and status = 'ACTIVE'
           and revoked_at is null
           and expires_at > now()
           and use_count < max_uses
         limit 1
         for update
      ) invitation on $8::uuid is not null`,
    [
      input.tenantId,
      input.playerId,
      game.sport_code,
      game.min_level_id,
      game.level_from,
      game.max_level_id,
      game.level_to,
      input.invitationId ?? null,
      input.gameId,
    ],
  );
  if (!facts) throw new Error('GAME_ELIGIBILITY_FACTS_MISSING');

  const policy: LevelEligibilityPolicy = facts.mode
    ? {
        mode: facts.mode,
        lowerToleranceSteps: Number(facts.lower_tolerance_steps),
        upperToleranceSteps: Number(facts.upper_tolerance_steps),
        missingActivityConstraintAction: facts.missing_activity_constraint_action!,
        legacyTextConstraintAction: facts.legacy_text_constraint_action!,
        version: Number(facts.policy_version),
      }
    : {
        mode: 'OFF',
        lowerToleranceSteps: 0,
        upperToleranceSteps: 0,
        missingActivityConstraintAction: 'ALLOW',
        legacyTextConstraintAction: 'ALLOW',
        version: 0,
      };
  const hasDeclaredRange =
    game.min_level_id !== null ||
    game.max_level_id !== null ||
    game.level_from !== null ||
    game.level_to !== null;
  const hasCompleteCanonicalRange =
    facts.minimum_level_id !== null &&
    facts.maximum_level_id !== null &&
    facts.minimum_rank !== null &&
    facts.maximum_rank !== null;
  const source = game.min_level_id && game.max_level_id ? 'CANONICAL' : 'LEGACY_GAME_SETTINGS';
  const decision = evaluateLevelEligibility(
    {
      action: input.action,
      activityType: 'GAME',
      activityId: input.gameId,
      sportId: game.sport_code,
      playerId: input.playerId,
      playerLevel:
        facts.player_level_id && facts.player_rank !== null && facts.player_level_source
          ? {
              playerId: input.playerId,
              sportId: game.sport_code,
              levelId: facts.player_level_id,
              rank: Number(facts.player_rank),
              source: facts.player_level_source as NonNullable<
                LevelEligibilityContext['playerLevel']
              >['source'],
              scaleVersion: Number(facts.player_scale_version),
            }
          : null,
      activityLevelConstraint: !hasDeclaredRange
        ? { mode: 'NONE', source, dataQuality: 'VALID' }
        : {
            mode: 'RANGE',
            ...(facts.minimum_level_id ? { minLevelId: facts.minimum_level_id } : {}),
            ...(facts.maximum_level_id ? { maxLevelId: facts.maximum_level_id } : {}),
            ...(facts.minimum_rank === null ? {} : { minRank: Number(facts.minimum_rank) }),
            ...(facts.maximum_rank === null ? {} : { maxRank: Number(facts.maximum_rank) }),
            source,
            dataQuality: hasCompleteCanonicalRange ? 'VALID' : 'INVALID',
            ...(facts.constraint_scale_version === null
              ? {}
              : { scaleVersion: Number(facts.constraint_scale_version) }),
          },
      ...(input.action === 'JOIN' && facts.valid_invitation_id
        ? { validPersonalInvitationId: facts.valid_invitation_id }
        : {}),
    },
    policy,
  );
  const decisionId = randomUUID();
  const usedInvitationId =
    decision.reasonCode === 'PERSONAL_INVITE_BYPASS' ? facts.valid_invitation_id : null;
  const status =
    decision.outcome === 'FAIL' ? 'DENIED' : decision.outcome === 'WARN' ? 'WARNING' : 'ALLOWED';
  await client.query(
    `insert into eligibility.decisions (
       tenant_id, id, player_id, activity_type, activity_id, action, status,
       rule_code, outcome, reason_code, policy_version, level_scale_version,
       constraint_source, invitation_id, details
     ) values ($1, $2, $3, 'GAME', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
    [
      input.tenantId,
      decisionId,
      input.playerId,
      input.gameId,
      input.action,
      status,
      decision.ruleCode,
      decision.outcome,
      decision.reasonCode,
      policy.version,
      facts.constraint_scale_version ?? facts.player_scale_version,
      source,
      usedInvitationId,
      JSON.stringify({ ...decision.metadata, correlationId: input.correlationId }),
    ],
  );
  try {
    onEligibilityDecision?.({
      decisionId,
      tenantId: input.tenantId,
      sportId: game.sport_code,
      activityType: 'GAME',
      activityId: input.gameId,
      playerId: input.playerId,
      action: input.action,
      ruleCode: decision.ruleCode,
      mode: policy.mode,
      outcome: decision.outcome,
      reasonCode: decision.reasonCode,
      policyVersion: policy.version,
      levelScaleVersion:
        facts.constraint_scale_version === null && facts.player_scale_version === null
          ? null
          : Number(facts.constraint_scale_version ?? facts.player_scale_version),
      constraintSource: source,
      invitationId: usedInvitationId,
      correlationId: input.correlationId,
    });
  } catch {
    // Telemetry must never change an eligibility decision or roster transaction.
  }
  return {
    decisionId,
    ...(decision.outcome === 'FAIL' ? { deniedCode: decision.reasonCode } : {}),
    ...(usedInvitationId ? { validatedInvitationId: usedInvitationId } : {}),
    // Keep the validated reference for promotion even when today's policy needs no bypass.
    // Only a bypass actually used by a final join/promotion consumes the invitation.
    ...(facts.valid_invitation_id ? { waitlistInvitationId: facts.valid_invitation_id } : {}),
  };
}

async function consumePersonalInvitation(
  client: PoolClient,
  tenantId: string,
  invitationId: string | undefined,
): Promise<void> {
  if (!invitationId) return;
  await client.query(
    `update eligibility.personal_invitations
        set use_count = use_count + 1,
            used_at = now(),
            status = case when use_count + 1 >= max_uses then 'USED' else status end,
            updated_at = now()
      where tenant_id = $1 and id = $2 and status = 'ACTIVE' and use_count < max_uses`,
    [tenantId, invitationId],
  );
}

async function storeCompleted(
  client: PoolClient,
  input: GameRosterUserCommandInput,
  commandType: string,
  commandId: string,
  result: Extract<GameRosterCommandResult, { outcome: 'applied' }>,
): Promise<void> {
  await client.query(
    `insert into games.command_idempotency (
       tenant_id, id, actor_user_id, principal_key, idempotency_key,
       command_type, request_hash, aggregate_id, state, result_payload, completed_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'COMPLETED', $9::jsonb, now())`,
    [
      input.tenantId,
      commandId,
      input.actorUserId,
      principalKey(input.actorUserId),
      input.idempotencyKey,
      commandType,
      input.requestHash,
      input.gameId,
      JSON.stringify({ ...result, replayed: undefined }),
    ],
  );
}

async function readOriginalLegacyPaymentCommand(
  client: PoolClient,
  input: ConfirmGamePaymentInput,
  receipt: { participationId: string; revision: number },
): Promise<Extract<GameRosterCommandResult, { outcome: 'applied' }>> {
  const commands = await client.query<{ id: string; result_payload: unknown }>(
    `select command.id, command.result_payload
       from audit.outbox_events event
       join games.command_idempotency command
         on command.tenant_id = event.tenant_id
        and command.id::text = event.payload->>'causationId'
      where event.tenant_id = $1 and event.aggregate_id = $2
        and event.event_type = 'game.participation.confirmed.v1'
        and event.payload->>'aggregateRevision' = $3
        and event.payload->>'participationId' = $4
        and event.payload->>'actorUserId' = $5
        and command.aggregate_id = $2 and command.actor_user_id = $5::uuid
        and command.command_type = 'game.payment.confirm.v1' and command.state = 'COMPLETED'
      limit 2`,
    [
      input.tenantId,
      input.gameId,
      String(receipt.revision),
      receipt.participationId,
      input.actorUserId,
    ],
  );
  const original =
    commands.rows.length === 1 ? parseAppliedResult(commands.rows[0]?.result_payload) : undefined;
  if (
    !original ||
    original.commandId !== commands.rows[0]?.id ||
    original.gameId !== input.gameId ||
    original.reservationId !== input.reservationId ||
    original.participationId !== receipt.participationId ||
    original.revision !== receipt.revision
  )
    throw new Error('GAME_PAYMENT_EVIDENCE_RESULT_INVALID');
  return original;
}

async function storeRejected(
  client: PoolClient,
  input: GameRosterUserCommandInput,
  commandType: string,
  commandId: string,
  code: GameRosterCommandErrorCode,
  aggregateExists: boolean,
  currentRevision?: number,
): Promise<GameRosterCommandResult> {
  await client.query(
    `insert into games.command_idempotency (
       tenant_id, id, actor_user_id, principal_key, idempotency_key,
       command_type, request_hash, aggregate_id, state, error_code, completed_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'FAILED', $9, now())`,
    [
      input.tenantId,
      commandId,
      input.actorUserId,
      principalKey(input.actorUserId),
      input.idempotencyKey,
      commandType,
      input.requestHash,
      aggregateExists ? input.gameId : null,
      code,
    ],
  );
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id,
       result, reason, correlation_id, new_value
     ) values ($1, $2, $3, 'GAME', $4, 'REJECTED', $5, $6, $7::jsonb)`,
    [
      input.tenantId,
      input.actorUserId,
      commandType.toUpperCase().replaceAll('.', '_'),
      input.gameId,
      code,
      input.correlationId,
      JSON.stringify(currentRevision === undefined ? {} : { currentRevision }),
    ],
  );
  return {
    outcome: 'rejected',
    code,
    ...(currentRevision === undefined ? {} : { currentRevision }),
    replayed: false,
  };
}

/**
 * Durable, auditable refusal of a paid attempt that reached the eligibility decision. The command
 * row keeps the caller's key so a repeat replays the refusal; no reservation, snapshot or owner call
 * exists at this point.
 */
async function storePaidJoinRejection(
  client: PoolClient,
  input: BeginPaidJoinInput,
  code: GameRosterCommandErrorCode,
  currentRevision: number,
): Promise<void> {
  await client.query(
    `insert into games.command_idempotency (
       tenant_id, id, actor_user_id, principal_key, idempotency_key,
       command_type, request_hash, aggregate_id, state, error_code, completed_at${input.managedJoin ? ', result_payload' : ''}
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'FAILED', $9, now()${input.managedJoin ? ', $10::jsonb' : ''})
     on conflict (tenant_id, principal_key, idempotency_key) do nothing`,
    [
      input.tenantId,
      input.operationId,
      input.actorUserId,
      principalKey(input.actorUserId),
      input.idempotencyKey,
      PAID_JOIN_COMMAND_TYPE,
      input.requestHash,
      input.gameId,
      code,
      ...(input.managedJoin
        ? [JSON.stringify({ managedJoin: input.managedJoin, ...input.bindingRefs })]
        : []),
    ],
  );
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id,
       result, reason, correlation_id, new_value
     ) values ($1, $2, $3, 'GAME', $4, 'REJECTED', $5, $6, $7::jsonb)`,
    [
      input.tenantId,
      input.actorUserId,
      PAID_JOIN_COMMAND_TYPE.toUpperCase().replaceAll('.', '_'),
      input.gameId,
      code,
      input.correlationId,
      JSON.stringify({ currentRevision }),
    ],
  );
}

async function appendEvent(client: PoolClient, rawEvent: unknown): Promise<void> {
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

async function bumpRevision(
  client: PoolClient,
  input: Pick<GameRosterUserCommandInput, 'tenantId' | 'gameId'>,
): Promise<number> {
  const row = await queryOne<RevisionRow>(
    client,
    `update games.games set revision = revision + 1, updated_at = now()
      where tenant_id = $1 and id = $2
      returning revision`,
    [input.tenantId, input.gameId],
  );
  if (!row) throw new Error('GAME_REVISION_WRITE_LOST');
  return positiveInteger(row.revision);
}

async function participantUserIds(
  client: PoolClient,
  input: Pick<GameRosterUserCommandInput, 'tenantId' | 'gameId'>,
): Promise<readonly string[]> {
  const row = await queryOne<ParticipantIdsRow>(
    client,
    `select coalesce(array_agg(user_id order by joined_at, id), '{}'::uuid[]) as user_ids
       from games.participations
      where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'`,
    [input.tenantId, input.gameId],
  );
  return row?.user_ids ?? [];
}

async function recordSuccess(
  client: PoolClient,
  input: GameRosterUserCommandInput,
  commandType: string,
  result: Extract<GameRosterCommandResult, { outcome: 'applied' }>,
): Promise<void> {
  await storeCompleted(client, input, commandType, result.commandId, result);
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id,
       result, correlation_id, new_value
     ) values ($1, $2, $3, 'GAME', $4, 'SUCCESS', $5, $6::jsonb)`,
    [
      input.tenantId,
      input.actorUserId,
      commandType.toUpperCase().replaceAll('.', '_'),
      input.gameId,
      input.correlationId,
      JSON.stringify({
        revision: result.revision,
        viewerRelation: result.viewerRelation,
        ...(result.participationId ? { participationId: result.participationId } : {}),
        ...(result.reservationId ? { reservationId: result.reservationId } : {}),
        ...(result.waitlistEntryId ? { waitlistEntryId: result.waitlistEntryId } : {}),
      }),
    ],
  );
}

function assertPaidJoinInput(input: BeginPaidJoinInput): void {
  if (!Number.isSafeInteger(input.reservationTtlSeconds) || input.reservationTtlSeconds <= 0) {
    throw new Error('GAME_PAID_JOIN_TTL_INVALID');
  }
  const price = input.price;
  if (
    !Number.isSafeInteger(price.amountMinor) ||
    price.amountMinor < 0 ||
    !Number.isSafeInteger(price.basePriceMinor) ||
    price.basePriceMinor < 0 ||
    !Number.isSafeInteger(price.freeMinutes) ||
    price.freeMinutes < 0 ||
    !Number.isSafeInteger(price.paidMinutes) ||
    price.paidMinutes < 0 ||
    Number.isNaN(Date.parse(price.evaluatedAt)) ||
    Number.isNaN(Date.parse(price.expiresAt))
  ) {
    throw new Error('GAME_PAID_JOIN_PRICE_INVALID');
  }
}

function parsePaidJoinAttemptResult(value: unknown): PaidJoinAttemptResult | undefined {
  const applied = parseAppliedResult(value);
  if (!applied) return undefined;
  if (applied.viewerRelation !== 'PARTICIPANT' && applied.viewerRelation !== 'SEAT_RESERVED') {
    return undefined;
  }
  return {
    commandId: applied.commandId,
    gameId: applied.gameId,
    revision: applied.revision,
    viewerRelation: applied.viewerRelation,
    ...(applied.participationId ? { participationId: applied.participationId } : {}),
    ...(applied.reservationId ? { reservationId: applied.reservationId } : {}),
    committedAt: applied.committedAt,
  };
}

function replayPaidJoin(
  row: CommandRow | undefined,
  requestHash: string,
): BeginPaidJoinResult | undefined {
  if (!row) return undefined;
  if (row.command_type !== PAID_JOIN_COMMAND_TYPE || row.request_hash !== requestHash) {
    return { outcome: 'idempotency_conflict' };
  }
  if (row.state === 'IN_PROGRESS') {
    // Recovery read: the API must not dispatch a second owner call for this key.
    return { outcome: 'replayed', operationId: row.id, state: 'IN_PROGRESS' };
  }
  if (row.state === 'FAILED') {
    if (!row.error_code) throw new Error('GAME_PAID_JOIN_ERROR_CODE_MISSING');
    return {
      outcome: 'replayed',
      operationId: row.id,
      state: 'FAILED',
      errorCode: row.error_code as GameRosterCommandErrorCode,
    };
  }
  const result = parsePaidJoinAttemptResult(row.result_payload);
  if (!result) throw new Error('GAME_PAID_JOIN_RESULT_INVALID');
  return { outcome: 'replayed', operationId: row.id, state: 'COMPLETED', result };
}

/**
 * Links the trusted confirmation back to the durable attempt it belongs to.
 * The link is `reservation.eligibility_decision_id` -> `payment_snapshots.operation_id`; no
 * reservation or evidence column is added and the provider identifiers never leave the journal.
 */
async function completePaidJoinAttempt(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly gameId: string;
    readonly reservationId: string;
    readonly eligibilityDecisionId: string;
    readonly revision: number;
    readonly participationId: string;
    readonly committedAt: string;
    readonly expectedOperationId?: string;
  },
): Promise<void> {
  const snapshot = await queryOne<PaidJoinSnapshotRow>(
    client,
    `select snapshot.operation_id
       from eligibility.payment_snapshots snapshot
      where snapshot.tenant_id = $1
        and snapshot.decision_id = $2
        and snapshot.player_id = $3
        and snapshot.activity_type = 'GAME'
        and snapshot.activity_id = $4
      order by snapshot.created_at desc
      limit 1`,
    [input.tenantId, input.eligibilityDecisionId, input.actorUserId, input.gameId],
  );
  if (input.expectedOperationId && snapshot?.operation_id !== input.expectedOperationId)
    throw new Error('GAME_PAID_JOIN_COMPLETION_CONFLICT');
  if (!snapshot) return;
  const completed = await client.query(
    `update games.command_idempotency
        set state = 'COMPLETED', result_payload = $4::jsonb, completed_at = now()
      where tenant_id = $1 and id = $2 and actor_user_id = $3
        and aggregate_id = $5
        and command_type = $6 and state = 'IN_PROGRESS'`,
    [
      input.tenantId,
      snapshot.operation_id,
      input.actorUserId,
      JSON.stringify({
        outcome: 'applied',
        commandId: snapshot.operation_id,
        gameId: input.gameId,
        revision: input.revision,
        viewerRelation: 'PARTICIPANT',
        participationId: input.participationId,
        reservationId: input.reservationId,
        committedAt: input.committedAt,
      }),
      input.gameId,
      PAID_JOIN_COMMAND_TYPE,
    ],
  );
  if (completed.rowCount !== 1) {
    const existing = await queryOne<{ state: string }>(
      client,
      'select state from games.command_idempotency where tenant_id=$1 and id=$2 and actor_user_id=$3',
      [input.tenantId, snapshot.operation_id, input.actorUserId],
    );
    if ((input.expectedOperationId || existing) && existing?.state !== 'COMPLETED')
      throw new Error('GAME_PAID_JOIN_COMPLETION_CONFLICT');
  }
}

/** Missing keys are legacy; present-invalid binding evidence must never downgrade to legacy. */
function paidJoinBindingRefsFromSnapshot(snapshot: unknown): PaidJoinBindingRefs | undefined {
  if (snapshot === undefined) return undefined;
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot))
    throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
  const row = snapshot as Record<string, unknown>;
  const keys = ['policyRef', 'usageRef', 'decisionId'].filter((key) =>
    Object.prototype.hasOwnProperty.call(row, key),
  );
  if (keys.length === 0) return undefined;
  try {
    const refs = parseCommercialBindingRefs(Object.fromEntries(keys.map((key) => [key, row[key]])));
    // The existing payment snapshot stores local level eligibility at decisionId/decision.
    // It is not a CUP commercial decision: v2 carries only policy expectations until
    // the owner supplies its canonical usage receipt. Validate the local pair before
    // excluding it; a missing/mismatched pair must never hide a forged commercial ref.
    if (
      Object.prototype.hasOwnProperty.call(row, 'managedJoin') &&
      (Object.prototype.hasOwnProperty.call(row, 'decisionId') ||
        Object.prototype.hasOwnProperty.call(row, 'decision'))
    ) {
      const decision = row.decision;
      if (
        refs.decisionId === undefined ||
        typeof decision !== 'object' ||
        decision === null ||
        Array.isArray(decision) ||
        (decision as Record<string, unknown>).decisionId !== refs.decisionId ||
        (decision as Record<string, unknown>).status !== 'ALLOWED'
      )
        throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
      return {
        policyRef: refs.policyRef,
        ...(refs.usageRef === undefined ? {} : { usageRef: refs.usageRef }),
      };
    }
    return refs;
  } catch {
    throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
  }
}

function managedJoinFromSnapshot(snapshot: unknown): ManagedJoinBinding | undefined {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot))
    return undefined;
  const row = snapshot as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(row, 'managedJoin')) return undefined;
  const binding = parseManagedJoinBinding(row.managedJoin);
  const refs = paidJoinBindingRefsFromSnapshot(snapshot);
  if (
    !refs ||
    refs.decisionId !== undefined ||
    refs.usageRef !== undefined ||
    refs.policyRef.policyVersion !== binding.entitlement.expectations.policyVersion ||
    refs.policyRef.policyDigest !== binding.entitlement.expectations.policyDigest
  )
    throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
  return binding;
}

/** Exact historical paid JOIN authority for SELF LEAVE; never selects a latest reservation. */
export async function loadManagedSelfLeaveJoinAuthority(
  client: PoolClient,
  input: {
    tenantId: string;
    gameId: string;
    actorUserId: string;
    participationId: string;
    eligibilityDecisionId: string;
    /** Station delivery also accepts a verified subscription booking on a SPLIT game. */
    allowSplitSubscription?: true;
  },
): Promise<{
  receipt: ManagedJoinReceipt;
  evidenceId: string;
  reservationId: string;
  eligibilityDecisionId: string;
} | null> {
  const rows = await client.query<{
    evidence_id: string;
    reservation_id: string;
    eligibility_decision_id: string;
    snapshot: unknown;
    join_request_hash: string;
    evidence_hash: string;
    provider_booking_id: string;
    provider_exercise_id: string;
    provider_operation_id: string;
    verified_at: Date | string;
    result_payload: Record<string, unknown>;
  }>(
    `select e.id as evidence_id,e.reservation_id,e.eligibility_decision_id,s.snapshot,c.request_hash as join_request_hash,
    e.evidence_hash,e.provider_booking_id,s.snapshot->'providerBinding'->>'providerExerciseId' as provider_exercise_id,e.provider_operation_id,e.verified_at,c.result_payload
    from games.payment_confirmation_evidence e
    join games.seat_reservations r on r.tenant_id=e.tenant_id and r.game_id=e.game_id and r.id=e.reservation_id
      and r.user_id=e.user_id and r.eligibility_decision_id=e.eligibility_decision_id and r.state='CONFIRMED' and r.payment_state='PAID'
    join eligibility.payment_snapshots s on s.tenant_id=e.tenant_id and s.operation_id::text=e.provider_operation_id
      and s.decision_id=e.eligibility_decision_id and s.player_id=e.user_id and s.activity_type='GAME' and s.activity_id=e.game_id
    join games.command_idempotency c on c.tenant_id=s.tenant_id and c.id=s.operation_id and c.actor_user_id=e.user_id
      and c.aggregate_id=e.game_id and c.command_type='game.join.paid.v1' and c.state='COMPLETED'
    where e.tenant_id=$1 and e.game_id=$2 and e.user_id=$3 and e.participation_id=$4 and e.eligibility_decision_id=$5
      and e.resolution='APPLIED' and e.provider='VIVA' and e.provider_operation_type='SUBSCRIPTION_BOOKING'
      and (e.payment_mode='SUBSCRIPTION' or ($6::boolean and e.payment_mode='SPLIT')) and e.verified_by='LEGACY_NODE_RED'`,
    [
      input.tenantId,
      input.gameId,
      input.actorUserId,
      input.participationId,
      input.eligibilityDecisionId,
      input.allowSplitSubscription === true,
    ],
  );
  if (rows.rows.length !== 1) return null;
  const row = rows.rows[0]!;
  const receipt = managedReceiptFromSnapshot(row.snapshot);
  const managed = managedJoinFromSnapshot(row.snapshot);
  const snapshot = row.snapshot as Record<string, unknown>;
  const result = row.result_payload;
  if (
    !receipt ||
    !managed ||
    snapshot.decisionId !== input.eligibilityDecisionId ||
    row.join_request_hash !== (await managedRequestHash(managed)) ||
    result?.participationId !== input.participationId ||
    result.reservationId !== row.reservation_id ||
    result.commandId !== receipt.operationId ||
    result.gameId !== input.gameId ||
    !(await managedConfirmationMatches(
      row.snapshot,
      {
        ...input,
        idempotencyKey: 'managed-self-leave-authority',
        requestHash: row.evidence_hash,
        correlationId: 'managed-self-leave-authority',
        reservationId: row.reservation_id,
        managedJoinReceipt: receipt,
        paidJoinBinding: snapshot.providerBinding as PaidJoinProviderBinding,
        evidence: {
          provider: 'VIVA',
          operationType: 'SUBSCRIPTION_BOOKING',
          operationId: row.provider_operation_id,
          bookingId: row.provider_booking_id,
          exerciseId: row.provider_exercise_id,
          evidenceHash: row.evidence_hash,
          verifiedAt: timestamp(row.verified_at),
          verifiedBy: 'LEGACY_NODE_RED',
        },
      },
      true,
    ))
  )
    return null;
  return {
    receipt,
    evidenceId: row.evidence_id,
    reservationId: row.reservation_id,
    eligibilityDecisionId: row.eligibility_decision_id,
  };
}

function managedReceiptFromSnapshot(snapshot: unknown): ManagedJoinReceipt | undefined {
  const row = snapshot as Record<string, unknown> | undefined;
  return row && Object.prototype.hasOwnProperty.call(row, 'managedJoinReceipt')
    ? parseManagedJoinReceipt(row.managedJoinReceipt)
    : undefined;
}

async function managedRequestHash(binding: ManagedJoinBinding): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256')
    .update('game.join.managed.v2\0' + JSON.stringify(parseManagedJoinBinding(binding)))
    .digest('hex');
}

async function managedReceiptHash(receipt: ManagedJoinReceipt): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256')
    .update(
      JSON.stringify(
        Object.entries(parseManagedJoinReceipt(receipt)).sort(([a], [b]) => a.localeCompare(b)),
      ),
    )
    .digest('hex');
}

/** Both initial settlement and an already applied replay must prove the original full binding. */
async function managedConfirmationMatches(
  snapshot: unknown,
  input: ConfirmGamePaymentInput,
  replay: boolean,
): Promise<boolean> {
  const managed = managedJoinFromSnapshot(snapshot);
  if (!managed)
    return (
      input.managedJoinReceipt === undefined &&
      paidJoinBindingRefsFromSnapshot(snapshot) === undefined
    );
  if (!input.managedJoinReceipt) return false;
  const receipt = parseManagedJoinReceipt(input.managedJoinReceipt);
  const row = snapshot as Record<string, unknown>;
  const price = row.price as Record<string, unknown> | undefined;
  if (
    !price ||
    price.amountMinor !== 0 ||
    price.currency !== 'RUB' ||
    !Number.isSafeInteger(price.freeMinutes) ||
    Number(price.freeMinutes) <= 0 ||
    price.paidMinutes !== 0
  )
    return false;
  const binding = row.providerBinding as PaidJoinProviderBinding | undefined;
  const stored = managedReceiptFromSnapshot(snapshot);
  if (
    !binding ||
    (replay && !stored) ||
    (stored && (await managedReceiptHash(stored)) !== (await managedReceiptHash(receipt)))
  )
    return false;
  return (
    managedJoinReceiptMatchesEntitlement(receipt, managed.entitlement) &&
    receipt.tenantId === input.tenantId &&
    receipt.userId === input.actorUserId &&
    receipt.gameId === input.gameId &&
    receipt.reservationId === input.reservationId &&
    receipt.operationId === row.operationId &&
    receipt.operationId === input.evidence.operationId &&
    input.evidence.operationType === 'SUBSCRIPTION_BOOKING' &&
    input.evidence.provider === 'VIVA' &&
    input.evidence.verifiedBy === 'LEGACY_NODE_RED' &&
    receipt.bookingId === input.evidence.bookingId &&
    receipt.providerExerciseId === input.evidence.exerciseId &&
    receipt.verifiedAt === input.evidence.verifiedAt &&
    (await managedReceiptHash(receipt)) === input.evidence.evidenceHash &&
    input.requestHash === input.evidence.evidenceHash &&
    (
      [
        'providerClientId',
        'providerClientSubscriptionId',
        'providerExerciseId',
        'providerMappingId',
        'targetMappingId',
        'targetVersion',
        'requestSha256',
        'idempotencyKeySha256',
      ] as const
    ).every((key) => receipt[key] === binding[key] && binding[key] === input.paidJoinBinding?.[key])
  );
}

/** The legacy bridge may confirm a locally reserved seat without a CUP commercial binding. */
async function matchLegacyJoinSnapshot(
  client: PoolClient,
  input: ConfirmGamePaymentInput,
  snapshot: unknown,
  local: { decisionId: string; operationId: string | undefined; paymentMode: string },
): Promise<boolean | undefined> {
  if (!input.legacyBridge || input.paidJoinBinding || input.managedJoinReceipt) return undefined;
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot))
    return undefined;
  const row = snapshot as Record<string, unknown>;
  const { decisionId, operationId, paymentMode } = local;
  if (
    !Object.hasOwn(row, 'decisionId') ||
    [
      'providerBinding',
      'policyRef',
      'usageRef',
      'managedJoin',
      'managedJoinReceipt',
      'stationMembership',
    ].some((key) => Object.hasOwn(row, key))
  )
    return undefined;
  if (
    row.decisionId !== decisionId ||
    (paymentMode !== 'SPLIT' && paymentMode !== 'SUBSCRIPTION') ||
    row.paymentMode !== paymentMode ||
    (Object.hasOwn(row, 'legacyProviderExerciseId') &&
      (typeof row.legacyProviderExerciseId !== 'string' ||
        !row.legacyProviderExerciseId ||
        row.legacyProviderExerciseId !== input.evidence.exerciseId))
  )
    return false;

  const waitlistEntryId = typeof row.waitlistEntryId === 'string' ? row.waitlistEntryId : undefined;
  if (
    Object.hasOwn(row, 'waitlistEntryId') &&
    (!waitlistEntryId ||
      paymentMode !== 'SPLIT' ||
      !row.legacyProviderExerciseId ||
      row.reservationId !== input.reservationId ||
      typeof row.legacyOwnerOperationId !== 'string' ||
      row.legacyOwnerOperationId !== input.legacyBridge.ownerOperationId ||
      input.evidence.operationType !== 'TRANSACTION' ||
      input.evidence.operationId === input.evidence.bookingId ||
      !Number.isSafeInteger(row.amountMinor) ||
      Number(row.amountMinor) <= 0 ||
      row.amountMinor !== input.evidence.amountMinor ||
      row.currency !== 'RUB' ||
      row.currency !== input.evidence.currency)
  )
    return false;
  const decision = await queryOne<{ status: string; outcome: string }>(
    client,
    `select status, outcome from eligibility.decisions
      where tenant_id=$1 and id=$2 and player_id=$3 and activity_type='GAME' and activity_id=$4
        and action=$5 and status in ('ALLOWED','WARNING') and outcome <> 'FAIL'`,
    [
      input.tenantId,
      decisionId,
      input.actorUserId,
      input.gameId,
      waitlistEntryId ? 'JOIN_WAITLIST' : 'JOIN',
    ],
  );
  if (!decision) return false;
  if (!Object.hasOwn(row, 'decision'))
    return row.status === decision.status && row.outcome === decision.outcome;
  // The formerly unbound paid-attempt writer stored a local decision and a server price.
  const nested = row.decision as { decisionId?: unknown; status?: unknown } | null;
  const price = row.price as { amountMinor?: unknown; currency?: unknown } | null;
  if (
    !operationId ||
    row.operationId !== operationId ||
    nested?.decisionId !== decisionId ||
    nested.status !== 'ALLOWED' ||
    input.evidence.operationType !== 'TRANSACTION' ||
    typeof price?.amountMinor !== 'number' ||
    !Number.isSafeInteger(price.amountMinor) ||
    price.amountMinor <= 0 ||
    price.currency !== 'RUB' ||
    price.amountMinor !== input.evidence.amountMinor ||
    price.currency !== input.evidence.currency
  )
    return false;
  const attempt = await queryOne<IdentifierRow>(
    client,
    `select id from games.command_idempotency
      where tenant_id=$1 and id=$2 and actor_user_id=$3 and aggregate_id=$4
        and command_type=$5 and state in ('IN_PROGRESS','COMPLETED')`,
    [input.tenantId, operationId, input.actorUserId, input.gameId, PAID_JOIN_COMMAND_TYPE],
  );
  return Boolean(attempt);
}

function legacyPaymentReceiptMatches(
  row: PaymentEvidenceRow,
  input: ConfirmGamePaymentInput,
): boolean {
  const { evidence } = input;
  return (
    input.legacyBridge !== undefined &&
    row.resolution === 'APPLIED' &&
    row.game_id === input.gameId &&
    row.user_id === input.actorUserId &&
    row.reservation_id === input.reservationId &&
    row.provider === evidence.provider &&
    row.provider_operation_type === evidence.operationType &&
    row.provider_operation_id === evidence.operationId &&
    row.provider_booking_id === evidence.bookingId &&
    Boolean(evidence.exerciseId) &&
    row.provider_exercise_id === evidence.exerciseId &&
    row.client_phone_e164 === evidence.clientPhoneE164 &&
    (row.amount_minor === null ? undefined : Number(row.amount_minor)) === evidence.amountMinor &&
    (row.currency ?? undefined) === evidence.currency &&
    row.verified_by === evidence.verifiedBy
  );
}

async function loadPaidJoinAttempt(
  client: PoolClient,
  input: GameRosterOperationInput,
): Promise<PaidJoinAttemptView | null> {
  const row = await queryOne<PaidJoinCommandRow>(
    client,
    `select id, command_type, request_hash, state, result_payload, error_code, aggregate_id
       from games.command_idempotency
      where tenant_id = $1 and id = $2 and actor_user_id = $3 and command_type = $4`,
    [input.tenantId, input.operationId, input.actorUserId, PAID_JOIN_COMMAND_TYPE],
  );
  if (!row) return null;
  if (!row.aggregate_id) throw new Error('GAME_PAID_JOIN_AGGREGATE_MISSING');
  let result: PaidJoinAttemptResult | null = null;
  if (row.state === 'COMPLETED') {
    const parsed = parsePaidJoinAttemptResult(row.result_payload);
    if (!parsed) throw new Error('GAME_PAID_JOIN_RESULT_INVALID');
    result = parsed;
  }
  if (row.state === 'FAILED' && !row.error_code) {
    throw new Error('GAME_PAID_JOIN_ERROR_CODE_MISSING');
  }
  const reservationRow = await queryOne<PaidJoinReservationRow>(
    client,
    `select reservation.id, reservation.state, reservation.payment_state,
            reservation.expires_at, snapshot.snapshot->'providerBinding' as provider_binding,
            snapshot.snapshot as binding_snapshot
       from eligibility.payment_snapshots snapshot
       join games.seat_reservations reservation
         on reservation.tenant_id = snapshot.tenant_id
        and reservation.game_id = snapshot.activity_id
        and reservation.user_id = snapshot.player_id
        and reservation.eligibility_decision_id = snapshot.decision_id
      where snapshot.tenant_id = $1
        and snapshot.operation_id = $2
        and snapshot.player_id = $3
        and snapshot.activity_type = 'GAME'
      order by reservation.created_at desc
      limit 1`,
    [input.tenantId, input.operationId, input.actorUserId],
  );
  let receipt: PaidJoinAttemptView['receipt'] = null;
  if (reservationRow) {
    const receiptRow = await queryOne<PaidJoinReceiptRow>(
      client,
      `select provider, resolved_at
         from games.payment_confirmation_evidence
        where tenant_id = $1 and reservation_id = $2 and resolution = 'APPLIED'
        limit 1`,
      [input.tenantId, reservationRow.id],
    );
    if (receiptRow) {
      receipt = {
        provider: receiptRow.provider,
        status: 'CONFIRMED',
        confirmedAt: timestamp(receiptRow.resolved_at),
      };
    }
  }
  const bindingRefs = paidJoinBindingRefsFromSnapshot(reservationRow?.binding_snapshot);
  const managedJoin = managedJoinFromSnapshot(
    reservationRow?.binding_snapshot ?? (row.state === 'FAILED' ? row.result_payload : undefined),
  );
  const managedReceipt = managedReceiptFromSnapshot(reservationRow?.binding_snapshot);
  if (managedJoin && row.request_hash !== (await managedRequestHash(managedJoin)))
    throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
  if (
    managedReceipt &&
    (!managedJoin ||
      !reservationRow ||
      !(await managedConfirmationMatches(
        reservationRow.binding_snapshot,
        {
          ...input,
          gameId: row.aggregate_id,
          reservationId: reservationRow.id,
          idempotencyKey: 'stored-receipt',
          requestHash: await managedReceiptHash(managedReceipt),
          correlationId: 'stored-receipt',
          ...(reservationRow.provider_binding
            ? { paidJoinBinding: reservationRow.provider_binding }
            : {}),
          managedJoinReceipt: managedReceipt,
          evidence: {
            provider: 'VIVA',
            operationType: 'SUBSCRIPTION_BOOKING',
            operationId: input.operationId,
            bookingId: managedReceipt.bookingId,
            exerciseId: managedReceipt.providerExerciseId,
            evidenceHash: await managedReceiptHash(managedReceipt),
            verifiedAt: managedReceipt.verifiedAt,
            verifiedBy: 'LEGACY_NODE_RED',
          },
        },
        true,
      )))
  )
    throw new Error('GAME_PAYMENT_EVIDENCE_CONFLICT');
  return {
    requestHash: row.request_hash,
    ...(managedJoin ? { managedJoin } : {}),
    ...(managedReceipt ? { managedReceipt } : {}),
    ...(bindingRefs ? { bindingRefs } : {}),
    ...(reservationRow?.provider_binding
      ? { providerBinding: reservationRow.provider_binding }
      : {}),
    commandId: row.id,
    gameId: row.aggregate_id,
    state: row.state,
    result,
    errorCode: row.state === 'FAILED' ? (row.error_code as GameRosterCommandErrorCode) : null,
    reservation: reservationRow
      ? {
          id: reservationRow.id,
          state: reservationRow.state,
          paymentState: reservationRow.payment_state,
          expiresAt: timestamp(reservationRow.expires_at),
        }
      : null,
    receipt,
  };
}

function eventBase(
  input: GameRosterUserCommandInput,
  commandId: string,
  revision: number,
  occurredAt: string,
) {
  return {
    id: randomUUID(),
    aggregateId: input.gameId,
    tenantId: input.tenantId,
    occurredAt,
    correlationId: input.correlationId,
    payload: {
      gameId: input.gameId,
      aggregateRevision: String(revision),
      causationId: commandId,
      actorUserId: input.actorUserId,
    },
  };
}

function processEventBase(input: ProcessCommandInput, revision: number, occurredAt: string) {
  return {
    id: randomUUID(),
    aggregateId: input.gameId,
    tenantId: input.tenantId,
    occurredAt,
    correlationId: input.correlationId,
    payload: {
      gameId: input.gameId,
      aggregateRevision: String(revision),
      causationId: input.commandId,
      actorUserId: null,
    },
  };
}

async function privateFriendAccessDenied(
  client: PoolClient,
  input: { tenantId: string; gameId: string },
  game: LockedGameRow,
  playerId: string,
  invitationId?: string,
  legacyInvitationSource?: LegacyGameInvitationSource,
): Promise<boolean> {
  if (game.visibility !== 'PRIVATE') return false;
  const invitation = await readGameFriendInvitation(client, input.tenantId, input.gameId, playerId);
  if (!invitation.invited) {
    if (invitation.restricted) return true;
    // A mapped LK1 game can be imported without a verified recipient list.
    // An empty import must never turn that private roster into an open one.
    const mapped = await queryOne<{ legacy: boolean }>(
      client,
      `select exists (
         select 1 from integration.external_entity_map mapping
          left join integration.legacy_game_merge_redirects redirect
            on redirect.tenant_id = mapping.tenant_id and redirect.source_game_id = mapping.internal_id
         where mapping.tenant_id = $1 and mapping.external_system = 'LK_LEGACY_SNAPSHOT'
           and mapping.entity_type = 'game'
           and coalesce(redirect.target_game_id, mapping.internal_id) = $2
       ) as legacy`,
      [input.tenantId, input.gameId],
    );
    if (mapped?.legacy === false) return false;
    if (!mapped?.legacy || !invitationId) return true;
    await lockGameFriendPair(client, input.tenantId, game.organizer_user_id, playerId);
    const grantInput = { ...input, playerId, invitationId };
    return (
      !(await readActiveGamePersonalInvitation(client, grantInput, true, true)) ||
      !(await recheckLegacyGamePersonalInvitation(client, grantInput, legacyInvitationSource))
    );
  }
  await lockGameFriendPair(client, input.tenantId, game.organizer_user_id, playerId);
  const locked = await readGameFriendInvitation(client, input.tenantId, input.gameId, playerId);
  return locked.restricted && !locked.invited;
}

async function prepareCommand(
  client: PoolClient,
  input: GameRosterUserCommandInput,
  commandType: string,
  testCourtsEnabled = false,
  legacyGrantEnabled = false,
  legacyInvitationSource?: LegacyGameInvitationSource,
): Promise<
  | {
      readonly ready: true;
      readonly commandId: string;
      readonly game: LockedGameRow;
      readonly facts: RosterFactsRow;
    }
  | { readonly ready: false; readonly result: GameRosterCommandResult }
> {
  const replay = replayCommand(
    await lockIdempotency(client, input),
    commandType,
    input.requestHash,
  );
  if (replay) return { ready: false, result: replay };
  const commandId = randomUUID();
  const game = await lockGame(client, input);
  if (!game) {
    return {
      ready: false,
      result: await storeRejected(client, input, commandType, commandId, 'GAME_NOT_FOUND', false),
    };
  }
  const currentRevision = positiveInteger(game.revision);
  if (
    (commandType === 'game.join.v1' || commandType === 'game.waitlist.join.v1') &&
    isRestrictedGameTestCourt(input.tenantId, game.court_id) &&
    (!testCourtsEnabled ||
      !isExactGameTestCourtPair(input.tenantId, game.station_id, game.court_id) ||
      game.payment_mode !== 'NO_PAYMENT' ||
      !(await hasGameTestCourtAccess(client, input.tenantId, input.actorUserId)))
  ) {
    await auditGameTestCourtDenial(client, { ...input, commandType });
    return {
      ready: false,
      result: { outcome: 'rejected', code: 'GAME_NOT_FOUND', replayed: false },
    };
  }
  const facts = await loadRosterFacts(client, input);
  if (
    (commandType === 'game.join.v1' || commandType === 'game.waitlist.join.v1') &&
    viewerRelation(facts) === 'NONE' &&
    (await privateFriendAccessDenied(
      client,
      input,
      game,
      input.actorUserId,
      legacyGrantEnabled ? input.invitationId : undefined,
      legacyInvitationSource,
    ))
  ) {
    return {
      ready: false,
      result: await storeRejected(client, input, commandType, commandId, 'GAME_NOT_FOUND', false),
    };
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
    return {
      ready: false,
      result: await storeRejected(
        client,
        input,
        commandType,
        commandId,
        'GAME_REVISION_CONFLICT',
        true,
        currentRevision,
      ),
    };
  }
  return { ready: true, commandId, game, facts };
}

async function policyRejection(
  client: PoolClient,
  input: GameRosterUserCommandInput,
  commandType: string,
  commandId: string,
  game: LockedGameRow,
  policy: () => void,
): Promise<GameRosterCommandResult | undefined> {
  try {
    policy();
    return undefined;
  } catch (error) {
    if (!(error instanceof GameDomainError)) throw error;
    return storeRejected(
      client,
      input,
      commandType,
      commandId,
      error.code,
      true,
      positiveInteger(game.revision),
    );
  }
}

async function scheduleWaitlistPromotion(
  client: PoolClient,
  input: Pick<GameRosterUserCommandInput, 'tenantId' | 'gameId'>,
  revision: number,
): Promise<void> {
  const entry = await queryOne<WaitlistPromotionRow>(
    client,
    `select id
       from games.waitlist_entries
      where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
      order by position, created_at, id
      for update skip locked
      limit 1`,
    [input.tenantId, input.gameId],
  );
  if (!entry) return;
  await client.query(
    `insert into games.scheduled_commands (
       tenant_id, game_id, command_type, due_at, expected_revision, payload
     ) values ($1, $2, 'game.waitlist.promote.v1', now(), $3, $4::jsonb)`,
    [input.tenantId, input.gameId, revision, JSON.stringify({ waitlistEntryId: entry.id })],
  );
}

/** Called only inside the concrete SELF journal transaction after its exact owner receipt check. */
export async function finalizeManagedSelfLeaveParticipation(
  client: PoolClient,
  input: GameRosterUserCommandInput & {
    readonly operationId: string;
    readonly participationId: string;
    readonly eligibilityDecisionId: string;
  },
): Promise<Extract<GameRosterCommandResult, { outcome: 'applied' }>> {
  const game = await lockGame(client, input);
  if (!game) throw new Error('GAME_NOT_FOUND');
  const capacity = await loadCapacity(client, input.tenantId, input.gameId);
  const changed = await client.query(
    `update games.participations set state='LEFT',left_at=now(),updated_at=now()
 where tenant_id=$1 and game_id=$2 and id=$3 and user_id=$4 and role='PLAYER' and state='ACTIVE'
 and eligibility_decision_id=$5 returning id`,
    [
      input.tenantId,
      input.gameId,
      input.participationId,
      input.actorUserId,
      input.eligibilityDecisionId,
    ],
  );
  if (changed.rowCount !== 1) throw new Error('MANAGED_SELF_LEAVE_GENERATION_CONFLICT');
  const revision = await bumpRevision(client, input),
    now = timestamp(game.database_now);
  const result = {
    outcome: 'applied' as const,
    commandId: input.operationId,
    gameId: input.gameId,
    revision,
    viewerRelation: 'NONE' as const,
    participationId: input.participationId,
    committedAt: now,
    replayed: false,
  };
  const base = eventBase(input, input.operationId, revision, now);
  await appendEvent(client, {
    ...base,
    type: 'game.participation.left.v1',
    payload: { ...base.payload, userId: input.actorUserId, participationId: input.participationId },
  });
  if (
    game.lifecycle_state === 'SCHEDULED' &&
    capacity.active_participant_count + capacity.active_reservation_count >= game.capacity
  ) {
    await appendEvent(client, {
      ...eventBase(input, input.operationId, revision, now),
      type: 'game.roster.reopened.v1',
      payload: { ...base.payload, participantUserIds: await participantUserIds(client, input) },
    });
    await scheduleWaitlistPromotion(client, input, revision);
  }
  await client.query(
    `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,'GAME_LEAVE_V1','GAME',$3,'SUCCESS',$4,$5::jsonb)`,
    [
      input.tenantId,
      input.actorUserId,
      input.gameId,
      input.correlationId,
      JSON.stringify({ revision, viewerRelation: 'NONE', participationId: input.participationId }),
    ],
  );
  return result;
}

export function createGameRosterRepository(
  pool: Pool,
  options: {
    readonly onEligibilityDecision?: (event: LevelEligibilityDecisionTelemetry) => void;
    readonly testCourtsEnabled?: boolean;
    readonly levelD04?: GameLevelD04;
    readonly legacyInvitationSource?: LegacyGameInvitationSource;
  } = {},
): GameRosterRepository {
  function join(
    input: GameRosterUserCommandInput,
    externalGameId?: string,
    waitlistPayment?: Pick<
      LegacySplitWaitlistPaymentInput,
      | 'waitlistEntryId'
      | 'ownerOperationId'
      | 'amountMinor'
      | 'exerciseId'
      | 'exerciseAssociationId'
    >,
    noPaymentOnly = false,
  ): Promise<GameRosterCommandResult> {
    const commandType = waitlistPayment ? 'game.waitlist.split.prepare.v1' : 'game.join.v1';
    return withTenantTransaction(pool, input.tenantId, async (client) => {
      const prepared = await prepareCommand(
        client,
        input,
        commandType,
        options.testCourtsEnabled,
        options.levelD04?.appliesTo(input.tenantId),
        options.legacyInvitationSource,
      );
      if (prepared.ready && noPaymentOnly && prepared.game.payment_mode !== 'NO_PAYMENT') {
        return { outcome: 'rejected', code: 'GAME_PAYMENT_MODE_MISMATCH', replayed: false };
      }
      if (!prepared.ready) {
        const result = prepared.result;
        if (
          noPaymentOnly &&
          result.outcome === 'applied' &&
          result.viewerRelation === 'SEAT_RESERVED'
        ) {
          return { outcome: 'rejected', code: 'GAME_PAYMENT_MODE_MISMATCH', replayed: true };
        }
        if (
          externalGameId &&
          result.outcome === 'applied' &&
          result.viewerRelation === 'SEAT_RESERVED'
        ) {
          const reservation = await queryOne<IdentifierRow>(
            client,
            `select id from games.seat_reservations
              where tenant_id=$1 and game_id=$2 and user_id=$3 and id=$4
                and state='ACTIVE' and expires_at > now()
              for share`,
            [input.tenantId, input.gameId, input.actorUserId, result.reservationId],
          );
          if (!reservation)
            return { outcome: 'rejected', code: 'GAME_RESERVATION_NOT_FOUND', replayed: true };
        }
        return result;
      }
      const paymentMode = prepared.game.payment_mode;
      const needsPayment = paymentMode === 'SPLIT' || paymentMode === 'SUBSCRIPTION';
      if (waitlistPayment && paymentMode !== 'SPLIT') {
        return { outcome: 'rejected', code: 'GAME_PAYMENT_MODE_MISMATCH', replayed: false };
      }

      if (needsPayment && !externalGameId) {
        return storeRejected(
          client,
          input,
          commandType,
          prepared.commandId,
          'GAME_PAYMENT_REQUIRED',
          true,
          positiveInteger(prepared.game.revision),
        );
      }
      let legacyExerciseId: string | undefined;
      if (needsPayment && externalGameId) {
        // Pin the owner and its Viva exercise under the game lock before allowing LK1 to pay.
        const { rows } = await client.query<{ exercise_id: string }>(
          `select exercise.external_id as exercise_id
             from integration.external_entity_map mapping
             left join integration.legacy_game_merge_redirects redirect
               on redirect.tenant_id=mapping.tenant_id and redirect.source_game_id=mapping.internal_id
             join integration.external_entity_map exercise
               on exercise.tenant_id=mapping.tenant_id and exercise.internal_id=$3
              and exercise.external_system='VIVA' and exercise.entity_type='exercise'
              and exercise.sync_status='synced'
             where mapping.tenant_id=$1 and mapping.external_system='LK_LEGACY_SNAPSHOT'
               and mapping.entity_type='game' and mapping.external_id=$2
               and coalesce(redirect.target_game_id,mapping.internal_id)=$3
             limit 2
             for share of mapping, exercise`,
          [input.tenantId, externalGameId, input.gameId],
        );
        legacyExerciseId = rows.length === 1 ? rows[0]?.exercise_id : undefined;
        if (waitlistPayment && legacyExerciseId) {
          if (
            ![waitlistPayment.exerciseId, waitlistPayment.exerciseAssociationId].includes(
              legacyExerciseId,
            )
          )
            return { outcome: 'rejected', code: 'GAME_PAYMENT_EVIDENCE_CONFLICT', replayed: false };
          legacyExerciseId = waitlistPayment.exerciseId;
        }
        if (!legacyExerciseId)
          return storeRejected(
            client,
            input,
            commandType,
            prepared.commandId,
            'GAME_NOT_FOUND',
            true,
          );
      }
      const now = timestamp(prepared.game.database_now);
      const entry = waitlistPayment
        ? await queryOne<PromotableWaitlistRow>(
            client,
            `select entry.id, entry.user_id, entry.position, entry.state, entry.personal_invitation_id,
                    entry.eligibility_decision_id
               from games.waitlist_entries entry
               join eligibility.decisions decision on decision.tenant_id = entry.tenant_id
                and decision.id = entry.eligibility_decision_id and decision.player_id = entry.user_id
                and decision.activity_type = 'GAME' and decision.activity_id = entry.game_id
                and decision.action = 'JOIN_WAITLIST' and decision.status in ('ALLOWED','WARNING')
                and decision.outcome <> 'FAIL'
              where entry.tenant_id = $1 and entry.game_id = $2 and entry.user_id = $3
                and entry.id = $4 and entry.state = 'ACTIVE'
                and entry.position = (select min(first.position) from games.waitlist_entries first
                  where first.tenant_id = entry.tenant_id and first.game_id = entry.game_id
                    and first.state = 'ACTIVE')
              for update of entry`,
            [input.tenantId, input.gameId, input.actorUserId, waitlistPayment.waitlistEntryId],
          )
        : undefined;
      if (waitlistPayment) {
        if (
          !entry?.eligibility_decision_id ||
          isRestrictedGameTestCourt(input.tenantId, prepared.game.court_id) ||
          (await privateFriendAccessDenied(
            client,
            input,
            prepared.game,
            input.actorUserId,
            entry.personal_invitation_id ?? undefined,
            options.legacyInvitationSource,
          ))
        ) {
          return { outcome: 'rejected', code: 'GAME_NOT_FOUND', replayed: false };
        }
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `game-legacy-split-owner:${input.tenantId}:${waitlistPayment.ownerOperationId}`,
        ]);
        const previous = await queryOne<IdentifierRow>(
          client,
          `select operation_id as id from eligibility.payment_snapshots
            where tenant_id=$1 and activity_type='GAME'
              and ((activity_id=$2 and player_id=$3 and decision_id=$4)
                or snapshot->>'legacyOwnerOperationId'=$5)
            limit 1`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            entry.eligibility_decision_id,
            waitlistPayment.ownerOperationId,
          ],
        );
        if (previous)
          return { outcome: 'rejected', code: 'GAME_ALREADY_RESERVED', replayed: false };
      }
      const rejected = await policyRejection(
        client,
        input,
        commandType,
        prepared.commandId,
        prepared.game,
        () =>
          assertCanJoinGameFacts(
            commandFacts(
              prepared.game,
              entry
                ? { ...prepared.facts, waitlist_entry_id: null, waitlist_position: null }
                : prepared.facts,
            ),
            now,
          ),
      );
      if (rejected) return rejected;

      const eligibility: Awaited<ReturnType<typeof evaluateGameParticipationEligibility>> =
        entry?.eligibility_decision_id
          ? { decisionId: entry.eligibility_decision_id }
          : await evaluateGameParticipationEligibility(
              client,
              {
                tenantId: input.tenantId,
                gameId: input.gameId,
                playerId: input.actorUserId,
                ...(input.invitationId ? { invitationId: input.invitationId } : {}),
                action: 'JOIN',
                correlationId: input.correlationId,
              },
              prepared.game,
              options.onEligibilityDecision,
              options.levelD04,
            );
      if ('unavailable' in eligibility) {
        return { outcome: 'rejected', code: gameLevelD04Unavailable, replayed: false };
      }
      if (eligibility.deniedCode) {
        return storeRejected(
          client,
          input,
          commandType,
          prepared.commandId,
          eligibility.deniedCode,
          true,
          positiveInteger(prepared.game.revision),
        );
      }

      if (legacyExerciseId) {
        const reservation = await queryOne<ReservationRow>(
          client,
          `insert into games.seat_reservations (
             tenant_id, game_id, user_id, state, payment_state, expires_at, eligibility_decision_id
           ) values ($1, $2, $3, 'ACTIVE', $4, now() + interval '15 minutes', $5)
           returning id, expires_at::text as expires_at`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            paymentMode === 'SPLIT' ? 'REQUIRES_ACTION' : 'PROCESSING',
            eligibility.decisionId,
          ],
        );
        if (!reservation) throw new Error('GAME_RESERVATION_WRITE_LOST');
        const snapshot = await client.query(
          `insert into eligibility.payment_snapshots
             (tenant_id, operation_id, decision_id, player_id, activity_type, activity_id, snapshot)
           select $1, $2, id, $4, 'GAME', $5,
                  jsonb_build_object(
                    'decisionId', id, 'status', status, 'outcome', outcome, 'ruleCode', rule_code,
                    'reasonCode', reason_code, 'policyVersion', policy_version,
                    'levelScaleVersion', level_scale_version, 'constraintSource', constraint_source,
                    'invitationId', invitation_id, 'details', details, 'evaluatedAt', evaluated_at,
                    'paymentMode', $6::text, 'legacyProviderExerciseId', $7::text
                  ) || $9::jsonb
             from eligibility.decisions
            where tenant_id=$1 and id=$3 and player_id=$4 and activity_type='GAME' and activity_id=$5
              and action=$8 and status in ('ALLOWED','WARNING') and outcome <> 'FAIL'`,
          [
            input.tenantId,
            prepared.commandId,
            eligibility.decisionId,
            input.actorUserId,
            input.gameId,
            paymentMode,
            legacyExerciseId,
            waitlistPayment ? 'JOIN_WAITLIST' : 'JOIN',
            JSON.stringify(
              waitlistPayment
                ? {
                    waitlistEntryId: waitlistPayment.waitlistEntryId,
                    legacyOwnerOperationId: waitlistPayment.ownerOperationId,
                    amountMinor: waitlistPayment.amountMinor,
                    currency: 'RUB',
                    reservationId: reservation.id,
                  }
                : {},
            ),
          ],
        );
        if (snapshot.rowCount !== 1) throw new Error('GAME_PAYMENT_SNAPSHOT_MISSING');
        const revision = await bumpRevision(client, input);
        const expiresAt = timestamp(reservation.expires_at);
        await client.query(
          `insert into games.scheduled_commands
             (tenant_id, game_id, command_type, due_at, expected_revision, payload)
           values ($1, $2, 'game.reservation.expire.v1', $3, $4, $5::jsonb)`,
          [
            input.tenantId,
            input.gameId,
            expiresAt,
            revision,
            JSON.stringify({ reservationId: reservation.id }),
          ],
        );
        const base = eventBase(input, prepared.commandId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.participation.reserved.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            reservationId: reservation.id,
            expiresAt,
          },
        });
        const result = {
          outcome: 'applied' as const,
          commandId: prepared.commandId,
          gameId: input.gameId,
          revision,
          viewerRelation: 'SEAT_RESERVED' as const,
          reservationId: reservation.id,
          ...(waitlistPayment ? { waitlistEntryId: waitlistPayment.waitlistEntryId } : {}),
          expiresAt,
          committedAt: now,
          replayed: false,
        };
        await consumePersonalInvitation(client, input.tenantId, eligibility.validatedInvitationId);
        await recordSuccess(client, input, commandType, result);
        return result;
      }

      const participation = await queryOne<IdentifierRow>(
        client,
        `insert into games.participations (
           tenant_id, game_id, user_id, role, state, payment_state, eligibility_decision_id
         ) values ($1, $2, $3, 'PLAYER', 'ACTIVE', 'NOT_REQUIRED', $4)
         returning id`,
        [input.tenantId, input.gameId, input.actorUserId, eligibility.decisionId ?? null],
      );
      if (!participation) throw new Error('GAME_PARTICIPATION_WRITE_LOST');
      const revision = await bumpRevision(client, input);
      const result = {
        outcome: 'applied' as const,
        commandId: prepared.commandId,
        gameId: input.gameId,
        revision,
        viewerRelation: 'PARTICIPANT' as const,
        participationId: participation.id,
        committedAt: now,
        replayed: false,
      };
      const base = eventBase(input, prepared.commandId, revision, now);
      await appendEvent(client, {
        ...base,
        type: 'game.participation.confirmed.v1',
        payload: {
          ...base.payload,
          userId: input.actorUserId,
          participationId: participation.id,
        },
      });
      const users = await participantUserIds(client, input);
      if (users.length === prepared.game.capacity) {
        await appendEvent(client, {
          ...eventBase(input, prepared.commandId, revision, now),
          type: 'game.roster.completed.v1',
          payload: {
            ...eventBase(input, prepared.commandId, revision, now).payload,
            participantUserIds: users,
          },
        });
      }
      await consumePersonalInvitation(client, input.tenantId, eligibility.validatedInvitationId);
      await recordSuccess(client, input, commandType, result);
      return result;
    });
  }

  return {
    join: (input) => join(input),
    joinFromLegacyBridge: ({ externalGameId, noPaymentOnly, ...input }) =>
      join(input, externalGameId, undefined, noPaymentOnly),
    prepareLegacySplitWaitlistPayment: ({
      externalGameId,
      waitlistEntryId,
      ownerOperationId,
      amountMinor,
      exerciseId,
      exerciseAssociationId,
      ...input
    }) =>
      join(input, externalGameId, {
        waitlistEntryId,
        ownerOperationId,
        amountMinor,
        exerciseId,
        exerciseAssociationId,
      }),

    abandonLegacySplitWaitlistPayment(input) {
      const commandType = 'game.waitlist.split.abandon.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const replay = replayCommand(
          await lockIdempotency(client, input),
          commandType,
          input.requestHash,
        );
        if (replay) return replay;
        const game = await lockGame(client, input);
        if (!game || game.payment_mode !== 'SPLIT') {
          return { outcome: 'rejected', code: 'GAME_NOT_FOUND', replayed: false };
        }
        // Only the existing owner can attest a terminal no-effect outcome for its operation.
        const closed = await queryOne<{ waitlist_entry_id: string }>(
          client,
          `update games.seat_reservations seat
              set state='CANCELLED', payment_state='FAILED', terminal_at=now(), updated_at=now()
             from eligibility.payment_snapshots snapshot, games.waitlist_entries entry
            where seat.tenant_id=$1 and seat.game_id=$2 and seat.user_id=$3 and seat.id=$4 and seat.state='ACTIVE'
              and snapshot.tenant_id=seat.tenant_id and snapshot.activity_type='GAME'
              and snapshot.activity_id=seat.game_id and snapshot.player_id=seat.user_id
              and snapshot.decision_id=seat.eligibility_decision_id
              and snapshot.snapshot->>'reservationId'=seat.id::text
              and snapshot.snapshot->>'legacyOwnerOperationId'=$5
              and entry.tenant_id=seat.tenant_id and entry.game_id=seat.game_id and entry.user_id=seat.user_id
              and entry.state='ACTIVE' and entry.eligibility_decision_id=seat.eligibility_decision_id
              and entry.id::text=snapshot.snapshot->>'waitlistEntryId'
              and not exists (select 1 from games.payment_confirmation_evidence evidence
                where evidence.tenant_id=seat.tenant_id and evidence.reservation_id=seat.id)
            returning entry.id as waitlist_entry_id`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            input.reservationId,
            input.ownerOperationId,
          ],
        );
        if (!closed)
          return { outcome: 'rejected', code: 'GAME_PAYMENT_EVIDENCE_CONFLICT', replayed: false };
        const revision = await bumpRevision(client, input);
        const commandId = randomUUID();
        const now = timestamp(game.database_now);
        const base = eventBase(input, commandId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.participation.expired.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            reservationId: input.reservationId,
            reasonCode: 'PAYMENT_FAILED',
          },
        });
        const result = {
          outcome: 'applied' as const,
          commandId,
          gameId: input.gameId,
          revision,
          committedAt: now,
          viewerRelation: 'WAITLISTED' as const,
          waitlistEntryId: closed.waitlist_entry_id,
          replayed: false,
        };
        await recordSuccess(client, input, commandType, result);
        return result;
      });
    },

    async beginPaidJoin(input) {
      const bindingRefs =
        input.bindingRefs === undefined ? undefined : parseCommercialBindingRefs(input.bindingRefs);
      const managedJoin =
        input.managedJoin === undefined ? undefined : parseManagedJoinBinding(input.managedJoin);
      if (
        managedJoin &&
        (!input.providerBinding ||
          input.price.amountMinor !== 0 ||
          input.price.freeMinutes <= 0 ||
          input.price.paidMinutes !== 0 ||
          input.requestHash !== (await managedRequestHash(managedJoin)) ||
          !managedJoinFromSnapshot({ managedJoin, ...bindingRefs }))
      )
        throw new Error('GAME_PAID_JOIN_BINDING_REFS_INVALID');
      assertPaidJoinInput(input);
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const replay = replayPaidJoin(await lockIdempotency(client, input), input.requestHash);
        if (replay) return replay;
        const existingOperation = await queryOne<IdentifierRow>(
          client,
          `select id from games.command_idempotency where tenant_id = $1 and id = $2`,
          [input.tenantId, input.operationId],
        );
        if (existingOperation) return { outcome: 'idempotency_conflict' as const };
        const game = await lockGame(client, input);
        if (!game) return { outcome: 'rejected' as const, code: 'GAME_NOT_FOUND' as const };
        const currentRevision = positiveInteger(game.revision);
        if (game.payment_mode !== 'SPLIT' && game.payment_mode !== 'SUBSCRIPTION') {
          return {
            outcome: 'rejected' as const,
            code: 'GAME_PAYMENT_MODE_MISMATCH' as const,
            currentRevision,
          };
        }
        if (input.expectedRevision !== currentRevision) {
          return {
            outcome: 'rejected' as const,
            code: 'GAME_REVISION_CONFLICT' as const,
            currentRevision,
          };
        }
        if (isRestrictedGameTestCourt(input.tenantId, game.court_id)) {
          await auditGameTestCourtDenial(client, {
            ...input,
            commandType: PAID_JOIN_COMMAND_TYPE,
          });
          return { outcome: 'rejected' as const, code: 'GAME_NOT_FOUND' as const };
        }
        if (input.providerBinding) {
          const binding = input.providerBinding;
          const mappings = await client.query<{
            id: string;
            external_id: string;
            external_version: string;
          }>(
            `select id, external_id, external_version from integration.external_entity_map
              where tenant_id=$1 and internal_id=$2 and external_system='VIVA' and entity_type='exercise'
                and sync_status='synced' and sync_error_code is null and last_synced_at is not null
                and external_version is not null and external_version<>'' for share`,
            [input.tenantId, input.gameId],
          );
          const mapping = mappings.rows.length === 1 ? mappings.rows[0] : undefined;
          if (
            !binding.admissible ||
            !mapping ||
            mapping.id !== binding.targetMappingId ||
            mapping.external_id !== binding.providerExerciseId ||
            mapping.external_version !== binding.targetVersion ||
            timestamp(game.starts_at) !== binding.startsAt ||
            game.capacity !== binding.capacity ||
            (Date.parse(timestamp(game.ends_at)) - Date.parse(timestamp(game.starts_at))) /
              60000 !==
              binding.durationMinutes
          ) {
            return {
              outcome: 'rejected' as const,
              code: 'GAME_REVISION_CONFLICT' as const,
              currentRevision,
            };
          }
        }
        if (
          options.levelD04?.appliesTo(input.tenantId) &&
          (await privateFriendAccessDenied(
            client,
            input,
            game,
            input.actorUserId,
            input.invitationId,
          ))
        ) {
          return { outcome: 'rejected' as const, code: 'GAME_NOT_FOUND' as const };
        }
        const facts = await loadRosterFacts(client, input);
        const now = timestamp(game.database_now);
        try {
          assertCanJoinGameFacts(commandFacts(game, facts), now);
        } catch (error) {
          if (!(error instanceof GameDomainError)) throw error;
          return { outcome: 'rejected' as const, code: error.code, currentRevision };
        }
        const eligibility = await evaluateGameParticipationEligibility(
          client,
          {
            tenantId: input.tenantId,
            gameId: input.gameId,
            playerId: input.actorUserId,
            ...(input.invitationId ? { invitationId: input.invitationId } : {}),
            ...(input.providerBinding ? { providerIdentity: input.providerBinding } : {}),
            action: 'JOIN',
            correlationId: input.correlationId,
          },
          game,
          options.onEligibilityDecision,
          options.levelD04,
        );
        if ('unavailable' in eligibility) {
          return { outcome: 'rejected' as const, code: gameLevelD04Unavailable, currentRevision };
        }
        if (eligibility.deniedCode) {
          // Parity with the free join command: an eligibility refusal of a paid attempt is durable
          // and auditable, and a repeat with the same key replays the refusal instead of re-deciding.
          await storePaidJoinRejection(client, input, eligibility.deniedCode, currentRevision);
          return {
            outcome: 'rejected' as const,
            code: eligibility.deniedCode,
            currentRevision,
          };
        }
        // The unique ACTIVE reservation index for (tenant, game, user) makes this ON CONFLICT
        // path reachable only for a concurrent duplicate, never for a normal retry.
        const reservation = await queryOne<PaidJoinReservationRow>(
          client,
          `insert into games.seat_reservations (
             tenant_id, game_id, user_id, state, payment_state, expires_at,
             eligibility_decision_id
           ) values (
             $1, $2, $3, 'ACTIVE', 'PROCESSING', now() + make_interval(secs => $4), $5
           )
           on conflict do nothing
           returning id, state, payment_state, expires_at`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            input.reservationTtlSeconds,
            eligibility.decisionId,
          ],
        );
        if (!reservation) return { outcome: 'reservation_conflict' as const };
        const expiresAt = timestamp(reservation.expires_at);
        if (
          managedJoin &&
          input.stationMembership?.outcome === 'OWNER_ADMISSION' &&
          input.stationMembership.request.requestSha256 !==
            'sha256:' + managedJoin.requestFingerprint
        )
          throw new Error('STATION_MEMBERSHIP_BINDING_INVALID');
        const stationMembership = managedJoin
          ? await fenceStationMarker(
              client,
              input,
              input.stationMembership ?? {
                version: 1,
                outcome: 'NO_ENROLLMENT',
                reason: 'DISABLED',
              },
            )
          : undefined;
        const snapshot = await client.query(
          `insert into eligibility.payment_snapshots (
             tenant_id, operation_id, decision_id, player_id, activity_type, activity_id,
             snapshot
           ) values ($1, $2, $3, $4, 'GAME', $5, $6::jsonb)
           on conflict (tenant_id, operation_id) do nothing`,
          [
            input.tenantId,
            input.operationId,
            eligibility.decisionId,
            input.actorUserId,
            input.gameId,
            JSON.stringify({
              operationId: input.operationId,
              decisionId: eligibility.decisionId,
              decision: { decisionId: eligibility.decisionId, status: 'ALLOWED' },
              paymentMode: game.payment_mode,
              subscriptionInstanceId: input.subscriptionInstanceId,
              ...(input.providerBinding ? { providerBinding: input.providerBinding } : {}),
              ...(managedJoin ? { managedJoin } : {}),
              ...(stationMembership
                ? { stationMembership: parseStationMarker(stationMembership) }
                : {}),
              ...(bindingRefs
                ? {
                    policyRef: bindingRefs.policyRef,
                    ...(bindingRefs.usageRef ? { usageRef: bindingRefs.usageRef } : {}),
                    ...(bindingRefs.decisionId ? { decisionId: bindingRefs.decisionId } : {}),
                  }
                : {}),
              price: input.price,
              ...(input.invitationId ? { invitationId: input.invitationId } : {}),
              correlationId: input.correlationId,
            }),
          ],
        );
        if (snapshot.rowCount !== 1) throw new Error('GAME_PAYMENT_SNAPSHOT_CONFLICT');
        // Durable attempt row last: the attempt id is the owner operation id (external operationId).
        await client.query(
          `insert into games.command_idempotency (
             tenant_id, id, actor_user_id, principal_key, idempotency_key,
             command_type, request_hash, aggregate_id, state
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'IN_PROGRESS')`,
          [
            input.tenantId,
            input.operationId,
            input.actorUserId,
            principalKey(input.actorUserId),
            input.idempotencyKey,
            PAID_JOIN_COMMAND_TYPE,
            input.requestHash,
            input.gameId,
          ],
        );
        // A single-use personal invitation used for this bypass is consumed atomically with the
        // durable attempt: replaying the same key cannot spend it twice, and a definitive owner
        // failure cannot hand the same invitation to a second paid enrollment.
        await consumePersonalInvitation(client, input.tenantId, eligibility.validatedInvitationId);
        const revision = await bumpRevision(client, input);
        const base = eventBase(input, input.operationId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.participation.reserved.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            reservationId: reservation.id,
            expiresAt,
          },
        });
        return {
          outcome: 'reserved' as const,
          operationId: input.operationId,
          reservationId: reservation.id,
          eligibilityDecisionId: eligibility.decisionId,
          expiresAt,
          revision,
        };
      });
    },

    getPaidJoinAttempt(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) =>
        loadPaidJoinAttempt(client, input),
      );
    },

    failPaidJoinAttempt(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        // Lock order is reservation -> command row, matching confirmPayment, so a definitive
        // failure and a trusted confirmation cannot deadlock on the same attempt.
        const reservation = await queryOne<PaidJoinReservationLockRow>(
          client,
          `select reservation.id, reservation.state
             from eligibility.payment_snapshots snapshot
             join games.seat_reservations reservation
               on reservation.tenant_id = snapshot.tenant_id
              and reservation.game_id = snapshot.activity_id
              and reservation.user_id = snapshot.player_id
              and reservation.eligibility_decision_id = snapshot.decision_id
            where snapshot.tenant_id = $1
              and snapshot.operation_id = $2
              and snapshot.player_id = $3
              and snapshot.activity_type = 'GAME'
            order by reservation.created_at desc
            limit 1
            for update of reservation`,
          [input.tenantId, input.operationId, input.actorUserId],
        );
        const row = await queryOne<CommandRow>(
          client,
          `select id, command_type, request_hash, state, result_payload, error_code
             from games.command_idempotency
            where tenant_id = $1 and id = $2 and actor_user_id = $3
              and aggregate_id = $4 and command_type = $5
            for update`,
          [
            input.tenantId,
            input.operationId,
            input.actorUserId,
            input.gameId,
            PAID_JOIN_COMMAND_TYPE,
          ],
        );
        if (!row) {
          return {
            operationId: input.operationId,
            state: null,
            reservationState: reservation?.state ?? null,
            transitioned: false,
          };
        }
        if (row.state !== 'IN_PROGRESS') {
          // A terminal attempt is idempotent: a repeated rejection never overwrites the first
          // outcome and a trusted confirmation is never cancelled.
          return {
            operationId: row.id,
            state: row.state,
            reservationState: reservation?.state ?? null,
            transitioned: false,
          };
        }
        if (reservation && reservation.state === 'ACTIVE') {
          const cancelled = await client.query(
            `update games.seat_reservations
                set state = 'CANCELLED', payment_state = 'FAILED', terminal_at = now(),
                    updated_at = now()
              where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
            [input.tenantId, input.gameId, reservation.id],
          );
          if (cancelled.rowCount !== 1) throw new Error('GAME_RESERVATION_CANCEL_WRITE_LOST');
        }
        const failed = await client.query(
          `update games.command_idempotency
              set state = 'FAILED', error_code = $4, completed_at = now()
            where tenant_id = $1 and id = $2 and actor_user_id = $3 and state = 'IN_PROGRESS'`,
          [input.tenantId, input.operationId, input.actorUserId, input.code],
        );
        if (failed.rowCount !== 1) throw new Error('GAME_PAID_JOIN_FAIL_WRITE_LOST');
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id,
             result, reason, correlation_id, new_value
           ) values ($1, $2, $3, 'GAME', $4, 'REJECTED', $5, $6, $7::jsonb)`,
          [
            input.tenantId,
            input.actorUserId,
            PAID_JOIN_COMMAND_TYPE.toUpperCase().replaceAll('.', '_'),
            input.gameId,
            input.code,
            input.correlationId,
            JSON.stringify(
              reservation ? { reservationId: reservation.id, reservationState: 'CANCELLED' } : {},
            ),
          ],
        );
        return {
          operationId: input.operationId,
          state: 'FAILED' as const,
          reservationState: reservation ? ('CANCELLED' as const) : null,
          transitioned: true,
        };
      });
    },

    readLegacyJoinSettlement(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<{
          reservation_id: string | null;
          exact: boolean | null;
          actor_has_applied_payment: boolean;
        }>(
          client,
          `select e.reservation_id,
                  (e.game_id = $2 and e.user_id = $3 and e.provider_exercise_id = $4
                   and e.provider_booking_id = $5 and e.amount_minor = $7 and e.currency = 'RUB'
                   and e.resolution = 'APPLIED'
                   and r.state = 'CONFIRMED' and r.payment_state = 'PAID'
                   and p.role = 'PLAYER' and p.state = 'ACTIVE' and p.payment_state = 'PAID') as exact,
                  exists (select 1 from games.payment_confirmation_evidence other
                     where other.tenant_id = $1 and other.game_id = $2 and other.user_id = $3
                       and other.provider = 'VIVA' and other.provider_booking_id = $5
                       and other.resolution = 'APPLIED') as actor_has_applied_payment
             from (select 1) probe
             left join games.payment_confirmation_evidence e
               on e.tenant_id = $1 and e.game_id = $2 and e.user_id = $3 and e.provider = 'VIVA'
              and e.provider_operation_type = 'TRANSACTION' and e.provider_operation_id = $6
             left join games.seat_reservations r
               on r.tenant_id = e.tenant_id and r.game_id = e.game_id and r.id = e.reservation_id
              and r.user_id = e.user_id and r.eligibility_decision_id = e.eligibility_decision_id
             left join games.participations p
               on p.tenant_id = e.tenant_id and p.game_id = e.game_id and p.id = e.participation_id
              and p.user_id = e.user_id and p.eligibility_decision_id = e.eligibility_decision_id`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            input.exerciseId,
            input.bookingId,
            input.transactionId,
            input.amountMinor,
          ],
        );
        if (row?.exact && row.reservation_id) {
          return { state: 'CONFIRMED', reservationId: row.reservation_id };
        }
        return {
          state:
            row && !row.reservation_id && !row.actor_has_applied_payment ? 'PENDING' : 'CONFLICT',
        };
      });
    },

    confirmPayment(input) {
      const commandType = 'game.payment.confirm.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        let command = await lockIdempotency(client, input);
        if (!command && input.legacyBridge?.replayOnly) {
          const previous = await client.query<CommandRow>(
            `select id, command_type, request_hash, state, result_payload, error_code
               from games.command_idempotency
              where tenant_id=$1 and actor_user_id=$2 and aggregate_id=$3
                and command_type=$4 and state='COMPLETED'
                and result_payload->>'reservationId'=$5 and id::text = result_payload->>'commandId'
              limit 2`,
            [input.tenantId, input.actorUserId, input.gameId, commandType, input.reservationId],
          );
          if (previous.rows.length === 1) command = previous.rows[0];
        }
        const previousRequestHash = input.legacyBridge?.previousRequestHash;
        const replayHash =
          previousRequestHash && previousRequestHash === command?.request_hash
            ? previousRequestHash
            : input.requestHash;
        let replay = replayCommand(command, commandType, replayHash);
        let replayingHistoricalReceipt = false;
        if (
          input.legacyBridge &&
          (replay?.outcome === 'idempotency_conflict' || input.legacyBridge.replayOnly) &&
          command?.command_type === commandType &&
          command.state === 'COMPLETED'
        ) {
          const saved = parseAppliedResult(command.result_payload);
          if (
            saved?.gameId === input.gameId &&
            saved.reservationId === input.reservationId &&
            saved.participationId
          ) {
            const receipt = await queryOne<PaymentEvidenceRow>(
              client,
              `select game_id, user_id, reservation_id, provider, provider_operation_type,
                      provider_operation_id, provider_booking_id, provider_exercise_id,
                      client_phone_e164, amount_minor, currency, verified_by, resolution
                 from games.payment_confirmation_evidence
                where tenant_id=$1 and game_id=$2 and reservation_id=$3 and user_id=$4
                  and participation_id=$5 and resolution='APPLIED'`,
              [
                input.tenantId,
                input.gameId,
                input.reservationId,
                input.actorUserId,
                saved.participationId,
              ],
            );
            if (receipt && legacyPaymentReceiptMatches(receipt, input)) {
              replay = saved;
              replayingHistoricalReceipt = true;
            }
          }
        }
        if (input.legacyBridge?.replayOnly && !replayingHistoricalReceipt) {
          return { outcome: 'rejected', code: 'GAME_PAYMENT_EVIDENCE_CONFLICT', replayed: false };
        }
        if (replay?.outcome === 'applied') {
          // Recheck the original actor/reservation snapshot without repeating any mutation.
          const snapshot = await queryOne<{
            binding_snapshot: unknown;
            decision_id: string;
            operation_id: string;
            payment_mode: string;
          }>(
            client,
            `select snapshot.snapshot as binding_snapshot, snapshot.decision_id,
                    snapshot.operation_id, game.payment_mode
               from games.seat_reservations reservation
               join eligibility.payment_snapshots snapshot
                 on snapshot.tenant_id = reservation.tenant_id
                and snapshot.decision_id = reservation.eligibility_decision_id
                and snapshot.player_id = reservation.user_id
                and snapshot.activity_type = 'GAME'
                and snapshot.activity_id = reservation.game_id
               join games.games game on game.tenant_id=reservation.tenant_id and game.id=reservation.game_id
              where reservation.tenant_id = $1 and reservation.game_id = $2
                and reservation.id = $3 and reservation.user_id = $4
              order by snapshot.created_at desc limit 1`,
            [input.tenantId, input.gameId, input.reservationId, input.actorUserId],
          );
          if (!snapshot) throw new Error('GAME_PAYMENT_SNAPSHOT_MISSING');
          const legacyMatch = await matchLegacyJoinSnapshot(
            client,
            input,
            snapshot.binding_snapshot,
            {
              decisionId: snapshot.decision_id,
              operationId: snapshot.operation_id,
              paymentMode: snapshot.payment_mode,
            },
          );
          if (replayingHistoricalReceipt && legacyMatch !== true)
            return { outcome: 'idempotency_conflict' };
          if (!(
            legacyMatch ??
            (await managedConfirmationMatches(snapshot.binding_snapshot, input, true))
          )) {
            return {
              outcome: 'rejected' as const,
              code: 'GAME_PAYMENT_EVIDENCE_CONFLICT' as const,
              replayed: true,
            };
          }
        }
        if (replay) return replay;
        const commandId = randomUUID();
        const game = await lockGame(client, input);
        if (!game) {
          return storeRejected(client, input, commandType, commandId, 'GAME_NOT_FOUND', false);
        }
        const currentRevision = positiveInteger(game.revision);
        const reservation = await queryOne<ConfirmableReservationRow>(
          client,
          `select id, user_id, state, payment_state, expires_at::text as expires_at,
                  eligibility_decision_id,
                  exists (
                    select 1
                      from eligibility.payment_snapshots snapshot
                     where snapshot.tenant_id = games.seat_reservations.tenant_id
                       and snapshot.decision_id = games.seat_reservations.eligibility_decision_id
                       and snapshot.player_id = games.seat_reservations.user_id
                       and snapshot.activity_type = 'GAME'
                       and snapshot.activity_id = games.seat_reservations.game_id
                  ) as payment_snapshot_exists,
                  (select jsonb_build_object('operation_id', snapshot.operation_id,
                            'provider_binding', snapshot.snapshot->'providerBinding',
                            'binding_snapshot', snapshot.snapshot)
                     from eligibility.payment_snapshots snapshot
                    where snapshot.tenant_id=games.seat_reservations.tenant_id
                      and snapshot.decision_id=games.seat_reservations.eligibility_decision_id
                      and snapshot.player_id=games.seat_reservations.user_id
                      and snapshot.activity_type='GAME' and snapshot.activity_id=games.seat_reservations.game_id
                    order by snapshot.created_at desc limit 1) as paid_snapshot
             from games.seat_reservations
            where tenant_id = $1 and game_id = $2 and id = $3 and user_id = $4
            for update`,
          [input.tenantId, input.gameId, input.reservationId, input.actorUserId],
        );
        if (!reservation) {
          return storeRejected(
            client,
            input,
            commandType,
            commandId,
            'GAME_RESERVATION_NOT_FOUND',
            true,
            currentRevision,
          );
        }
        if (!reservation.eligibility_decision_id || !reservation.payment_snapshot_exists) {
          return storeRejected(
            client,
            input,
            commandType,
            commandId,
            'GAME_PAYMENT_SNAPSHOT_MISSING',
            true,
            currentRevision,
          );
        }

        let clientPhoneE164 = input.evidence.clientPhoneE164;
        const paidSnapshot = reservation.paid_snapshot;
        // Legacy confirmation evidence has no policy/usage proof. Do not let a callback bypass
        // the orchestrator guard and settle a bound reservation as an ordinary v1 operation.
        // Malformed stored binding throws and rolls back; a valid bound attempt stays unresolved.
        const legacyMatch = await matchLegacyJoinSnapshot(
          client,
          input,
          paidSnapshot?.binding_snapshot,
          {
            decisionId: reservation.eligibility_decision_id,
            operationId: paidSnapshot?.operation_id,
            paymentMode: game.payment_mode,
          },
        );
        if (!(
          legacyMatch ??
          (await managedConfirmationMatches(paidSnapshot?.binding_snapshot, input, false))
        )) {
          return {
            outcome: 'rejected' as const,
            code: 'GAME_PAYMENT_EVIDENCE_CONFLICT' as const,
            currentRevision,
            replayed: false,
          };
        }
        if (paidSnapshot?.provider_binding || input.paidJoinBinding) {
          const original = paidSnapshot?.provider_binding;
          const supplied = input.paidJoinBinding;
          const matches =
            original &&
            supplied &&
            Object.keys(original).every(
              (key) =>
                original[key as keyof PaidJoinProviderBinding] ===
                supplied[key as keyof PaidJoinProviderBinding],
            ) &&
            Object.keys(original).length === Object.keys(supplied).length;
          if (
            !matches ||
            paidSnapshot.operation_id !== input.evidence.operationId ||
            input.evidence.operationType !== 'SUBSCRIPTION_BOOKING' ||
            input.evidence.exerciseId !== original.providerExerciseId
          ) {
            return storeRejected(
              client,
              input,
              commandType,
              commandId,
              'GAME_PAYMENT_EVIDENCE_CONFLICT',
              true,
              currentRevision,
            );
          }
          const attempt = await queryOne<{ state: string }>(
            client,
            `select state from games.command_idempotency where tenant_id=$1 and id=$2 and actor_user_id=$3
              and aggregate_id=$4 and command_type=$5 for update`,
            [
              input.tenantId,
              paidSnapshot.operation_id,
              input.actorUserId,
              input.gameId,
              PAID_JOIN_COMMAND_TYPE,
            ],
          );
          if (!attempt || !['IN_PROGRESS', 'COMPLETED'].includes(attempt.state)) {
            return storeRejected(
              client,
              input,
              commandType,
              commandId,
              'GAME_PAYMENT_EVIDENCE_CONFLICT',
              true,
              currentRevision,
            );
          }
          const actor = await queryOne<{ phone_e164: string | null }>(
            client,
            'select phone_e164 from profile.user_summaries where tenant_id=$1 and user_id=$2 for share',
            [input.tenantId, input.actorUserId],
          );
          if (!actor?.phone_e164 || !/^\+[1-9][0-9]{7,14}$/.test(actor.phone_e164)) {
            // A delayed verified-profile projection is repairable. Roll back so the
            // fixed reconciliation key is not poisoned by a durable rejection.
            throw new Error('GAME_PAYMENT_ACTOR_PHONE_UNAVAILABLE');
          }
          clientPhoneE164 = actor.phone_e164;
        }
        if (!clientPhoneE164) throw new Error('GAME_PAYMENT_ACTOR_PHONE_MISSING');

        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `game-payment-evidence:${input.tenantId}:${input.evidence.provider}:${input.evidence.operationType}:${input.evidence.operationId}`,
        ]);

        const existingEvidence = await client.query<PaymentEvidenceRow>(
          `select id, game_id, user_id, reservation_id, provider, provider_operation_type,
                  provider_operation_id, provider_booking_id, provider_exercise_id,
                  client_phone_e164, amount_minor, currency, verified_by, evidence_hash,
                  resolution, error_code, participation_id, aggregate_revision, resolved_at
             from games.payment_confirmation_evidence
            where tenant_id = $1
              and (
                reservation_id = $2
                or (provider = $3 and provider_operation_type = $4 and provider_operation_id = $5)
              )
            for update`,
          [
            input.tenantId,
            input.reservationId,
            input.evidence.provider,
            input.evidence.operationType,
            input.evidence.operationId,
          ],
        );
        const exactEvidence = existingEvidence.rows.find(
          (row) =>
            row.reservation_id === input.reservationId &&
            row.provider === input.evidence.provider &&
            row.provider_operation_type === input.evidence.operationType &&
            row.provider_operation_id === input.evidence.operationId &&
            (row.evidence_hash === input.evidence.evidenceHash ||
              row.evidence_hash === previousRequestHash ||
              (legacyMatch === true && legacyPaymentReceiptMatches(row, input))),
        );
        if (existingEvidence.rows.length > 0 && !exactEvidence) {
          return storeRejected(
            client,
            input,
            commandType,
            commandId,
            'GAME_PAYMENT_EVIDENCE_CONFLICT',
            true,
            currentRevision,
          );
        }
        if (exactEvidence?.resolution === 'APPLIED') {
          if (!(
            legacyMatch ??
            (await managedConfirmationMatches(paidSnapshot?.binding_snapshot, input, true))
          ))
            return {
              outcome: 'rejected' as const,
              code: 'GAME_PAYMENT_EVIDENCE_CONFLICT' as const,
              replayed: true,
            };
          if (
            !exactEvidence.participation_id ||
            exactEvidence.aggregate_revision === null ||
            exactEvidence.resolved_at === null
          ) {
            throw new Error('GAME_PAYMENT_EVIDENCE_RESULT_INVALID');
          }
          if (input.legacyBridge) {
            // Different transport keys may acknowledge the same provider operation.
            // LK1 must see the command that actually changed the canonical roster.
            const original = await readOriginalLegacyPaymentCommand(client, input, {
              participationId: exactEvidence.participation_id,
              revision: positiveInteger(exactEvidence.aggregate_revision),
            });
            await storeCompleted(client, input, commandType, commandId, original);
            return original;
          }
          const result = {
            outcome: 'applied' as const,
            commandId,
            gameId: input.gameId,
            revision: positiveInteger(exactEvidence.aggregate_revision),
            viewerRelation: 'PARTICIPANT' as const,
            participationId: exactEvidence.participation_id,
            reservationId: input.reservationId,
            committedAt: timestamp(exactEvidence.resolved_at),
            replayed: false,
          };
          await recordSuccess(client, input, commandType, result);
          await completePaidJoinAttempt(client, {
            tenantId: input.tenantId,
            actorUserId: input.actorUserId,
            gameId: input.gameId,
            reservationId: input.reservationId,
            eligibilityDecisionId: reservation.eligibility_decision_id,
            ...(input.paidJoinBinding ? { expectedOperationId: input.evidence.operationId } : {}),
            revision: result.revision,
            participationId: result.participationId,
            committedAt: result.committedAt,
          });
          return result;
        }
        if (exactEvidence?.resolution === 'REJECTED') {
          if (!exactEvidence.error_code) throw new Error('GAME_PAYMENT_EVIDENCE_RESULT_INVALID');
          return storeRejected(
            client,
            input,
            commandType,
            commandId,
            exactEvidence.error_code as GameRosterCommandErrorCode,
            true,
            currentRevision,
          );
        }
        if (exactEvidence) {
          return storeRejected(
            client,
            input,
            commandType,
            commandId,
            'GAME_PAYMENT_EVIDENCE_CONFLICT',
            true,
            currentRevision,
          );
        }

        const evidence = await queryOne<IdentifierRow>(
          client,
          `insert into games.payment_confirmation_evidence (
             tenant_id, game_id, reservation_id, user_id, eligibility_decision_id,
             provider, provider_operation_type, provider_operation_id, payment_mode,
             provider_booking_id, provider_exercise_id, client_phone_e164, amount_minor, currency,
             evidence_hash, verified_at, verified_by
           ) values (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
           )
           returning id`,
          [
            input.tenantId,
            input.gameId,
            input.reservationId,
            input.actorUserId,
            reservation.eligibility_decision_id,
            input.evidence.provider,
            input.evidence.operationType,
            input.evidence.operationId,
            game.payment_mode,
            input.evidence.bookingId,
            input.evidence.exerciseId ?? null,
            clientPhoneE164,
            input.evidence.amountMinor ?? null,
            input.evidence.currency ?? null,
            input.evidence.evidenceHash,
            input.evidence.verifiedAt,
            input.evidence.verifiedBy,
          ],
        );
        if (!evidence) throw new Error('GAME_PAYMENT_EVIDENCE_WRITE_LOST');
        const rejectEvidence = async (
          code: GameRosterCommandErrorCode,
        ): Promise<GameRosterCommandResult> => {
          const rejectedEvidence = await client.query(
            `update games.payment_confirmation_evidence
                set resolution = 'REJECTED', error_code = $3,
                    aggregate_revision = $4, resolved_at = now()
              where tenant_id = $1 and id = $2 and resolution = 'RECEIVED'`,
            [input.tenantId, evidence.id, code, currentRevision],
          );
          if (rejectedEvidence.rowCount !== 1) {
            throw new Error('GAME_PAYMENT_EVIDENCE_REJECT_LOST');
          }
          return storeRejected(client, input, commandType, commandId, code, true, currentRevision);
        };

        if (!['SCHEDULED', 'IN_PROGRESS'].includes(game.lifecycle_state)) {
          return rejectEvidence('GAME_NOT_CONFIRMABLE');
        }
        if (reservation.state !== 'ACTIVE') {
          return rejectEvidence('GAME_RESERVATION_NOT_FOUND');
        }
        const now = timestamp(game.database_now);
        if (Date.parse(timestamp(reservation.expires_at)) <= Date.parse(now)) {
          // A paid attempt with an unresolved owner outcome deliberately keeps its seat ACTIVE past
          // the reservation TTL. A trusted receipt for exactly that attempt proves the charge, so it
          // is reconciled into the original operation instead of being rejected as expired.
          const pendingPaidAttempt = await queryOne<IdentifierRow>(
            client,
            `select command.id
               from eligibility.payment_snapshots snapshot
               join games.command_idempotency command
                 on command.tenant_id = snapshot.tenant_id
                and command.id = snapshot.operation_id
              where snapshot.tenant_id = $1
                and snapshot.decision_id = $2
                and command.command_type = $3
                and command.state = 'IN_PROGRESS'
              limit 1`,
            [input.tenantId, reservation.eligibility_decision_id, PAID_JOIN_COMMAND_TYPE],
          );
          const ownerSnapshot = paidSnapshot?.binding_snapshot as
            { waitlistEntryId?: string } | undefined;
          if (!pendingPaidAttempt && !(ownerSnapshot?.waitlistEntryId && legacyMatch === true))
            return rejectEvidence('GAME_RESERVATION_EXPIRED');
        }
        const operationTypeAllowed =
          (game.payment_mode === 'SPLIT' &&
            ['TRANSACTION', 'SUBSCRIPTION_BOOKING'].includes(input.evidence.operationType)) ||
          (game.payment_mode === 'SUBSCRIPTION' &&
            input.evidence.operationType === 'SUBSCRIPTION_BOOKING');
        if (!operationTypeAllowed) {
          return rejectEvidence('GAME_PAYMENT_MODE_MISMATCH');
        }
        if (!['REQUIRES_ACTION', 'PROCESSING'].includes(reservation.payment_state)) {
          return rejectEvidence('GAME_NOT_CONFIRMABLE');
        }

        const binding = paidSnapshot?.binding_snapshot as { waitlistEntryId?: string } | undefined;
        const promotion =
          binding?.waitlistEntryId && legacyMatch === true
            ? await queryOne<{ id: string; position: string }>(
                client,
                `update games.waitlist_entries set state='PROMOTED', terminal_at=now(), updated_at=now()
                where tenant_id=$1 and game_id=$2 and user_id=$3 and id=$4
                  and eligibility_decision_id=$5 and state='ACTIVE' returning id, position`,
                [
                  input.tenantId,
                  input.gameId,
                  input.actorUserId,
                  binding.waitlistEntryId,
                  reservation.eligibility_decision_id,
                ],
              )
            : undefined;
        if (binding?.waitlistEntryId && !promotion) {
          return rejectEvidence('GAME_PAYMENT_EVIDENCE_CONFLICT');
        }

        const participation = await queryOne<IdentifierRow>(
          client,
          `insert into games.participations (
             tenant_id, game_id, user_id, role, state, payment_state, eligibility_decision_id
           ) values ($1, $2, $3, 'PLAYER', 'ACTIVE', 'PAID', $4)
           returning id`,
          [input.tenantId, input.gameId, input.actorUserId, reservation.eligibility_decision_id],
        );
        if (!participation) throw new Error('GAME_PARTICIPATION_WRITE_LOST');
        const reservationUpdate = await client.query(
          `update games.seat_reservations
              set state = 'CONFIRMED', payment_state = 'PAID', terminal_at = now(), updated_at = now()
            where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
          [input.tenantId, input.gameId, input.reservationId],
        );
        if (reservationUpdate.rowCount !== 1)
          throw new Error('GAME_RESERVATION_CONFIRM_WRITE_LOST');
        const revision = await bumpRevision(client, input);
        const appliedEvidence = await client.query(
          `update games.payment_confirmation_evidence
              set resolution = 'APPLIED', participation_id = $3,
                  aggregate_revision = $4, resolved_at = now()
            where tenant_id = $1 and id = $2 and resolution = 'RECEIVED'`,
          [input.tenantId, evidence.id, participation.id, revision],
        );
        if (appliedEvidence.rowCount !== 1) throw new Error('GAME_PAYMENT_EVIDENCE_APPLY_LOST');
        if (input.managedJoinReceipt) {
          const receiptStored = await client.query(
            `update eligibility.payment_snapshots set snapshot = jsonb_set(snapshot, '{managedJoinReceipt}', $5::jsonb)
              where tenant_id=$1 and operation_id=$2 and player_id=$3 and decision_id=$4
                and activity_type='GAME' and activity_id=$6 and snapshot ? 'managedJoin'
                and not (snapshot ? 'managedJoinReceipt')`,
            [
              input.tenantId,
              input.evidence.operationId,
              input.actorUserId,
              reservation.eligibility_decision_id,
              JSON.stringify(parseManagedJoinReceipt(input.managedJoinReceipt)),
              input.gameId,
            ],
          );
          if (receiptStored.rowCount !== 1) throw new Error('GAME_PAYMENT_EVIDENCE_APPLY_LOST');
        }
        const result = {
          outcome: 'applied' as const,
          commandId,
          gameId: input.gameId,
          revision,
          viewerRelation: 'PARTICIPANT' as const,
          participationId: participation.id,
          reservationId: reservation.id,
          ...(promotion ? { waitlistEntryId: promotion.id } : {}),
          committedAt: now,
          replayed: false,
        };
        const base = eventBase(input, commandId, revision, now);
        if (promotion) {
          await appendEvent(client, {
            ...base,
            id: randomUUID(),
            type: 'game.waitlist.promoted.v1',
            payload: {
              ...base.payload,
              userId: input.actorUserId,
              waitlistEntryId: promotion.id,
              position: positiveInteger(promotion.position),
              targetRelation: 'PARTICIPANT',
              targetId: participation.id,
            },
          });
        }
        await appendEvent(client, {
          ...base,
          type: 'game.participation.confirmed.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            participationId: participation.id,
          },
        });
        await recordSuccess(client, input, commandType, result);
        await completePaidJoinAttempt(client, {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          gameId: input.gameId,
          reservationId: input.reservationId,
          eligibilityDecisionId: reservation.eligibility_decision_id,
          revision: result.revision,
          participationId: result.participationId,
          committedAt: result.committedAt,
        });
        return result;
      });
    },

    joinWaitlist(input) {
      const commandType = 'game.waitlist.join.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const prepared = await prepareCommand(
          client,
          input,
          commandType,
          options.testCourtsEnabled,
          options.levelD04?.appliesTo(input.tenantId),
          options.legacyInvitationSource,
        );
        if (!prepared.ready) return prepared.result;
        const now = timestamp(prepared.game.database_now);
        const rejected = await policyRejection(
          client,
          input,
          commandType,
          prepared.commandId,
          prepared.game,
          () => assertCanJoinWaitlistFacts(commandFacts(prepared.game, prepared.facts), now),
        );
        if (rejected) return rejected;
        const eligibility = await evaluateGameParticipationEligibility(
          client,
          {
            tenantId: input.tenantId,
            gameId: input.gameId,
            playerId: input.actorUserId,
            ...(input.invitationId ? { invitationId: input.invitationId } : {}),
            action: 'JOIN_WAITLIST',
            correlationId: input.correlationId,
          },
          prepared.game,
          options.onEligibilityDecision,
          options.levelD04,
        );
        if ('unavailable' in eligibility) {
          return { outcome: 'rejected' as const, code: gameLevelD04Unavailable, replayed: false };
        }
        if (eligibility.deniedCode) {
          return storeRejected(
            client,
            input,
            commandType,
            prepared.commandId,
            eligibility.deniedCode,
            true,
            positiveInteger(prepared.game.revision),
          );
        }
        const entry = await queryOne<WaitlistRow>(
          client,
          `insert into games.waitlist_entries (
             tenant_id, game_id, user_id, position, eligibility_decision_id, personal_invitation_id
           )
           select $1, $2, $3, coalesce(max(position), 0) + 1, $4, $5
             from games.waitlist_entries
            where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
           returning id, position`,
          [
            input.tenantId,
            input.gameId,
            input.actorUserId,
            eligibility.decisionId ?? null,
            eligibility.waitlistInvitationId ?? null,
          ],
        );
        if (!entry) throw new Error('GAME_WAITLIST_WRITE_LOST');
        const revision = await bumpRevision(client, input);
        const position = positiveInteger(entry.position);
        const result = {
          outcome: 'applied' as const,
          commandId: prepared.commandId,
          gameId: input.gameId,
          revision,
          viewerRelation: 'WAITLISTED' as const,
          waitlistEntryId: entry.id,
          position,
          committedAt: now,
          replayed: false,
        };
        const base = eventBase(input, prepared.commandId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.waitlist.joined.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            waitlistEntryId: entry.id,
            position,
          },
        });
        await recordSuccess(client, input, commandType, result);
        return result;
      });
    },

    leave(input) {
      const commandType = 'game.leave.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const prepared = await prepareCommand(client, input, commandType);
        if (!prepared.ready) return prepared.result;
        const now = timestamp(prepared.game.database_now);
        if (prepared.game.payment_mode !== 'NO_PAYMENT') {
          return storeRejected(
            client,
            input,
            commandType,
            prepared.commandId,
            'GAME_PAYMENT_REQUIRED',
            true,
            positiveInteger(prepared.game.revision),
          );
        }
        const rejected = await policyRejection(
          client,
          input,
          commandType,
          prepared.commandId,
          prepared.game,
          () => assertCanLeaveGameFacts(commandFacts(prepared.game, prepared.facts), now),
        );
        if (rejected) return rejected;
        if (!prepared.facts.participation_id) throw new Error('GAME_PARTICIPATION_FACT_MISSING');
        await client.query(
          `update games.participations
              set state = 'LEFT', left_at = now(), updated_at = now()
            where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
          [input.tenantId, input.gameId, prepared.facts.participation_id],
        );
        const revision = await bumpRevision(client, input);
        const result = {
          outcome: 'applied' as const,
          commandId: prepared.commandId,
          gameId: input.gameId,
          revision,
          viewerRelation: 'NONE' as const,
          participationId: prepared.facts.participation_id,
          committedAt: now,
          replayed: false,
        };
        const base = eventBase(input, prepared.commandId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.participation.left.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            participationId: prepared.facts.participation_id,
          },
        });
        if (
          prepared.facts.active_participant_count + prepared.facts.active_reservation_count >=
          prepared.game.capacity
        ) {
          const users = await participantUserIds(client, input);
          await appendEvent(client, {
            ...eventBase(input, prepared.commandId, revision, now),
            type: 'game.roster.reopened.v1',
            payload: {
              ...eventBase(input, prepared.commandId, revision, now).payload,
              participantUserIds: users,
            },
          });
          await scheduleWaitlistPromotion(client, input, revision);
        }
        await recordSuccess(client, input, commandType, result);
        return result;
      });
    },

    leaveWaitlist(input) {
      const commandType = 'game.waitlist.leave.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const prepared = await prepareCommand(client, input, commandType);
        if (!prepared.ready) return prepared.result;
        if (prepared.facts.reservation_id && prepared.facts.waitlist_entry_id) {
          return { outcome: 'rejected', code: 'GAME_ALREADY_RESERVED', replayed: false };
        }

        const now = timestamp(prepared.game.database_now);
        const rejected = await policyRejection(
          client,
          input,
          commandType,
          prepared.commandId,
          prepared.game,
          () => assertCanLeaveWaitlistFacts(commandFacts(prepared.game, prepared.facts), now),
        );
        if (rejected) return rejected;
        if (!prepared.facts.waitlist_entry_id || prepared.facts.waitlist_position === null) {
          throw new Error('GAME_WAITLIST_FACT_MISSING');
        }
        await client.query(
          `update games.waitlist_entries
              set state = 'LEFT', terminal_at = now(), updated_at = now()
            where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
          [input.tenantId, input.gameId, prepared.facts.waitlist_entry_id],
        );
        const revision = await bumpRevision(client, input);
        const position = positiveInteger(prepared.facts.waitlist_position);
        const result = {
          outcome: 'applied' as const,
          commandId: prepared.commandId,
          gameId: input.gameId,
          revision,
          viewerRelation: 'NONE' as const,
          waitlistEntryId: prepared.facts.waitlist_entry_id,
          position,
          committedAt: now,
          replayed: false,
        };
        const base = eventBase(input, prepared.commandId, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.waitlist.left.v1',
          payload: {
            ...base.payload,
            userId: input.actorUserId,
            waitlistEntryId: prepared.facts.waitlist_entry_id,
            position,
          },
        });
        await recordSuccess(client, input, commandType, result);
        return result;
      });
    },

    expireReservation(input) {
      const commandType = 'game.reservation.expire.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const replay = replayProcessCommand(
          await lockProcessIdempotency(client, input),
          commandType,
          input.requestHash,
        );
        if (replay) return replay;
        const game = await lockProcessGame(client, input);
        if (!game) throw new Error('GAME_NOT_FOUND');
        const reservation = await queryOne<ExpirableReservationRow>(
          client,
          `select seat.id, seat.user_id, seat.state, seat.expires_at::text as expires_at,
                  exists (
                    select 1 from eligibility.payment_snapshots snapshot
                     where snapshot.tenant_id=seat.tenant_id and snapshot.activity_type='GAME'
                       and snapshot.activity_id=seat.game_id and snapshot.player_id=seat.user_id
                       and snapshot.decision_id=seat.eligibility_decision_id
                       and snapshot.snapshot->>'reservationId'=seat.id::text
                       and snapshot.snapshot ? 'legacyOwnerOperationId'
                  ) as legacy_owner_unresolved
             from games.seat_reservations seat
            where seat.tenant_id = $1 and seat.game_id = $2 and seat.id = $3
            for update of seat`,
          [input.tenantId, input.gameId, input.reservationId],
        );
        const currentRevision = positiveInteger(game.revision);
        if (!reservation || reservation.state !== 'ACTIVE' || reservation.legacy_owner_unresolved) {
          const result = {
            outcome: 'no_op' as const,
            commandId: input.commandId,
            gameId: input.gameId,
            revision: currentRevision,
            replayed: false,
          };
          await storeProcessResult(client, input, commandType, result);
          return result;
        }
        const expiresAt = timestamp(reservation.expires_at);
        const now = timestamp(game.database_now);
        if (Date.parse(expiresAt) > Date.parse(now)) {
          return { outcome: 'not_due' as const, availableAt: expiresAt };
        }
        const before = await loadCapacity(client, input.tenantId, input.gameId);
        await client.query(
          `update games.seat_reservations
              set state = 'EXPIRED', payment_state = 'EXPIRED', terminal_at = now(), updated_at = now()
            where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
          [input.tenantId, input.gameId, input.reservationId],
        );
        const revision = await bumpRevision(client, input);
        const base = processEventBase(input, revision, now);
        await appendEvent(client, {
          ...base,
          type: 'game.participation.expired.v1',
          payload: {
            ...base.payload,
            userId: reservation.user_id,
            reservationId: reservation.id,
            reasonCode: 'RESERVATION_EXPIRED',
          },
        });
        if (
          before.active_participant_count + before.active_reservation_count + 1 >=
          game.capacity
        ) {
          const users = await participantUserIds(client, input);
          const reopened = processEventBase(input, revision, now);
          await appendEvent(client, {
            ...reopened,
            type: 'game.roster.reopened.v1',
            payload: { ...reopened.payload, participantUserIds: users },
          });
          await scheduleWaitlistPromotion(client, input, revision);
        }
        const result = {
          outcome: 'applied' as const,
          commandId: input.commandId,
          gameId: input.gameId,
          revision,
          replayed: false,
        };
        await storeProcessResult(client, input, commandType, result);
        return result;
      });
    },

    promoteWaitlist(input) {
      const commandType = 'game.waitlist.promote.v1';
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const replay = replayProcessCommand(
          await lockProcessIdempotency(client, input),
          commandType,
          input.requestHash,
        );
        if (replay) return replay;
        const game = await lockProcessGame(client, input);
        if (!game) throw new Error('GAME_NOT_FOUND');
        const currentRevision = positiveInteger(game.revision);
        if (game.payment_mode !== 'NO_PAYMENT' && game.payment_mode !== 'ORGANIZER_PAYS') {
          const result = {
            outcome: 'no_op' as const,
            commandId: input.commandId,
            gameId: input.gameId,
            revision: currentRevision,
            replayed: false,
          };
          await storeProcessResult(client, input, commandType, result);
          return result;
        }
        const capacity = await loadCapacity(client, input.tenantId, input.gameId);
        const entry = await queryOne<PromotableWaitlistRow>(
          client,
          `select id, user_id, position, state, eligibility_decision_id, personal_invitation_id
             from games.waitlist_entries
            where tenant_id = $1 and game_id = $2 and id = $3
              and position = (
                select min(position) from games.waitlist_entries
                 where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
              )
            for update`,
          [input.tenantId, input.gameId, input.waitlistEntryId],
        );
        if (
          game.lifecycle_state !== 'SCHEDULED' ||
          capacity.active_participant_count + capacity.active_reservation_count >= game.capacity ||
          !entry ||
          entry.state !== 'ACTIVE'
        ) {
          const result = {
            outcome: 'no_op' as const,
            commandId: input.commandId,
            gameId: input.gameId,
            revision: currentRevision,
            replayed: false,
          };
          await storeProcessResult(client, input, commandType, result);
          return result;
        }

        const testCourtAccessDenied =
          isRestrictedGameTestCourt(input.tenantId, game.court_id) &&
          (!options.testCourtsEnabled ||
            game.payment_mode !== 'NO_PAYMENT' ||
            !isExactGameTestCourtPair(input.tenantId, game.station_id, game.court_id) ||
            !(await hasGameTestCourtAccess(client, input.tenantId, entry.user_id)));
        const inviteAccessDenied =
          options.levelD04?.appliesTo(input.tenantId) &&
          (await privateFriendAccessDenied(
            client,
            input,
            game,
            entry.user_id,
            entry.personal_invitation_id ?? undefined,
            options.legacyInvitationSource,
          ));
        if (testCourtAccessDenied || inviteAccessDenied) {
          await client.query(
            `update games.waitlist_entries
                set state = 'EXPIRED', terminal_at = now(), updated_at = now()
              where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
            [input.tenantId, input.gameId, entry.id],
          );
          const revision = await bumpRevision(client, input);
          await scheduleWaitlistPromotion(client, input, revision);
          const result = {
            outcome: 'applied' as const,
            commandId: input.commandId,
            gameId: input.gameId,
            revision,
            replayed: false,
          };
          await storeProcessResult(client, input, commandType, result);
          return result;
        }

        await client.query(
          `update games.waitlist_entries
              set state = 'PROMOTED', terminal_at = now(), updated_at = now()
            where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
          [input.tenantId, input.gameId, entry.id],
        );
        const now = timestamp(game.database_now);
        const participation = await queryOne<IdentifierRow>(
          client,
          `insert into games.participations (
             tenant_id, game_id, user_id, role, state, payment_state, eligibility_decision_id
           ) values ($1, $2, $3, 'PLAYER', 'ACTIVE', 'NOT_REQUIRED', $4)
           returning id`,
          [input.tenantId, input.gameId, entry.user_id, entry.eligibility_decision_id],
        );
        if (!participation) throw new Error('GAME_PROMOTION_PARTICIPATION_WRITE_LOST');
        const targetRelation = 'PARTICIPANT' as const;
        const targetId = participation.id;
        const revision = await bumpRevision(client, input);
        const promoted = processEventBase(input, revision, now);
        await appendEvent(client, {
          ...promoted,
          type: 'game.waitlist.promoted.v1',
          payload: {
            ...promoted.payload,
            userId: entry.user_id,
            waitlistEntryId: entry.id,
            position: positiveInteger(entry.position),
            targetRelation,
            targetId,
          },
        });
        const participationEvent = processEventBase(input, revision, now);
        await appendEvent(client, {
          ...participationEvent,
          type: 'game.participation.confirmed.v1',
          payload: {
            ...participationEvent.payload,
            userId: entry.user_id,
            participationId: targetId,
          },
        });
        const users = await participantUserIds(client, input);
        if (users.length === game.capacity) {
          const completed = processEventBase(input, revision, now);
          await appendEvent(client, {
            ...completed,
            type: 'game.roster.completed.v1',
            payload: { ...completed.payload, participantUserIds: users },
          });
        }
        const result = {
          outcome: 'applied' as const,
          commandId: input.commandId,
          gameId: input.gameId,
          revision,
          replayed: false,
        };
        await storeProcessResult(client, input, commandType, result);
        return result;
      });
    },

    getOperation(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<OperationRow>(
          client,
          `select id, command_type, request_hash, state, result_payload, error_code,
                  aggregate_id, completed_at::text as completed_at
             from games.command_idempotency
            where tenant_id = $1 and id = $2 and actor_user_id = $3
              and command_type = any($4::text[])
              and state in ('COMPLETED', 'FAILED')`,
          [input.tenantId, input.operationId, input.actorUserId, USER_ROSTER_COMMAND_TYPES],
        );
        if (!row || !isUserRosterCommandType(row.command_type)) return undefined;
        const committedAt = timestamp(row.completed_at);
        if (row.state === 'FAILED') {
          if (!row.error_code) throw new Error('GAME_OPERATION_ERROR_MISSING');
          return {
            commandId: row.id,
            commandType: row.command_type,
            gameId: row.aggregate_id,
            state: 'FAILED',
            committedAt,
            errorCode: row.error_code as GameRosterCommandErrorCode,
          };
        }
        const result = parseAppliedResult(row.result_payload);
        if (!result) throw new Error('GAME_OPERATION_RESULT_INVALID');
        return {
          commandId: row.id,
          commandType: row.command_type,
          gameId: row.aggregate_id,
          state: 'COMPLETED',
          committedAt,
          result,
        };
      });
    },
  };
}
