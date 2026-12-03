import { createHash, randomUUID } from 'node:crypto';

import {
  gameDomainEventSchema,
  type GameKind,
  type GameLifecycleState,
  type GamePlayerLevel,
  type GameVisibility,
} from '@phub/games';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import { insertGameLevelD04Anchor, isValidGameLevelD04IndividualRule } from './game-level-d04.js';
import { readFinishedUnscoredUiPreimage } from './legacy-game-finished-roster-preimage.js';
export { readFinishedUnscoredUiPreimage } from './legacy-game-finished-roster-preimage.js';

const EXTERNAL_SYSTEM = 'LK_LEGACY_SNAPSHOT';
const VIVA_EXTERNAL_SYSTEM = 'VIVA';

export interface LegacyGameImportParticipant {
  readonly externalId: string;
  /** Integration-only aliases; never serialized into Games or Home DTOs. */
  readonly externalAliases?: readonly string[];
  readonly displayName: string;
  readonly level: GamePlayerLevel | null;
  readonly levelValue: number | null;
  readonly role: 'ORGANIZER' | 'PLAYER';
  readonly paymentState: 'NOT_REQUIRED' | 'PAID';
}

export interface LegacyGameImportSnapshot {
  readonly externalId: string;
  /** Integration-only aliases; never serialized into Games or Home DTOs. */
  readonly externalAliases?: readonly string[];
  readonly externalVersion: string;
  /** Integration-only VIVA exercise key. It must never reach a Games or Home DTO. */
  readonly vivaExerciseExternalId: string | null;
  readonly title: string;
  readonly kind: GameKind;
  readonly visibility: GameVisibility;
  readonly cancelled: boolean;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly timezone: string;
  readonly station: {
    readonly externalId: string;
    readonly externalAliases?: readonly string[];
    readonly name: string;
    readonly courtExternalId: string | null;
    readonly courtExternalAliases?: readonly string[];
    readonly courtName: string | null;
  };
  readonly capacity: number;
  readonly waitlistEnabled: boolean;
  readonly paymentMode: 'ORGANIZER_PAYS' | 'SPLIT';
  readonly levelFrom: GamePlayerLevel | null;
  readonly levelTo: GamePlayerLevel | null;
  readonly organizerExternalId: string;
  readonly participants: readonly LegacyGameImportParticipant[];
}

export interface LegacyGameOrganizerObservation {
  readonly externalId: string;
  readonly externalVersion: string;
  readonly providerTenantKey: string;
  readonly organizerClientId: string;
}

export interface LegacyGameCreateAnchorObservation extends LegacyGameOrganizerObservation {
  readonly sourceUpdatedAt: string;
  readonly ratingNumeric: number;
  readonly capturedAt: string;
  readonly individualRule: { readonly minLevel: number; readonly maxLevel: number } | null;
}

export interface LegacyGameImportResult {
  readonly tenantId: string;
  readonly imported: readonly { readonly gameId: string; readonly projectionEventId: string }[];
  readonly existing: readonly { readonly gameId: string; readonly projectionEventId: string }[];
  readonly skipped: number;
  readonly conflicts?: readonly LegacyGameImportConflict[];
}

export interface LegacyGameImportConflict {
  readonly code: 'LEGACY_GAME_CREATE_ANCHOR_CONFLICT';
  readonly gameId: string;
  readonly externalId: string;
}

export interface LegacyGameParticipantSyncResult {
  readonly tenantId: string;
  readonly synced: readonly { readonly gameId: string; readonly projectionEventId: string }[];
  readonly bootstrapped: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly skipped: number;
}

export interface LegacyGameRosterRebaselineResult {
  readonly tenantId: string;
  readonly rebaselined: readonly { readonly gameId: string; readonly externalId: string }[];
  readonly deferred: readonly {
    readonly gameId: string;
    readonly externalId: string;
    readonly code: 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL';
    readonly removableParticipantCount: number;
  }[];
  readonly skipped: number;
}

export interface LegacyGameExactRepairFence {
  readonly gameId: string;
  readonly revision: number;
  readonly sourceVersion: string;
  readonly syncSourceVersion: string;
  readonly playerMappingsSha256: string;
  /** Explicit exact replacement; never inferred from the batch removal flag. */
  readonly replacement?: {
    readonly participationsSha256: string;
    readonly retainedParticipationIdsSha256: string;
    readonly uiObservation?: LegacyGameUiObservationFence;
  };
}

export interface LegacyGameUiObservationFence {
  readonly policy: 'OPERATOR_REVIEWED_VIVA_UI_SUBSCRIPTION_OBSERVATION_V1';
  readonly originAuthenticated: false;
  readonly proofSha256: string;
  readonly reviewSha256: string;
  readonly captureSetSha256: string;
  readonly observationSetSha256: string;
  readonly sourceObservationSha256: string;
  readonly legacySourceIdentityPreimageSha256: string;
  readonly exerciseMappingSha256: string;
  readonly capturedAt: string;
  readonly reviewedAt: string;
  readonly expiresAt: string;
  readonly finishedUnscored?: {
    readonly policy: 'EXACT_UI_PROOF_FINISHED_UNSCORED';
    readonly preimageSha256: string;
  };
}

export type ExactRosterParticipation = readonly [string, string, string, string, string];

/** Shared private preimage for the read-only plan and the row-locked writer. */
export function exactRosterParticipations(value: unknown): readonly ExactRosterParticipation[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (row: unknown) =>
        !Array.isArray(row) ||
        row.length !== 5 ||
        row.some((field: unknown) => typeof field !== 'string' || !field),
    )
  )
    throw new Error('LEGACY_GAME_EXACT_REPAIR_PARTICIPATIONS');
  const rows = value as ExactRosterParticipation[];
  if (new Set(rows.map((row) => row[0])).size !== rows.length)
    throw new Error('LEGACY_GAME_EXACT_REPAIR_PARTICIPATIONS');
  return [...rows].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

export function exactRosterValueSha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export interface LegacyGameExactPlayerMapping {
  readonly external_id: string;
  readonly internal_id: string;
  readonly sync_status: string;
  readonly sync_error_code: string | null;
}

/** Private identity preimage, shared by the read-only plan and the locked exact repair.
 * Exact recovery adopts existing synced aliases only; it never creates or rebinds an account.
 */
export function attestExactRosterPlayerMappings(
  snapshot: {
    readonly participants: readonly Pick<
      LegacyGameImportParticipant,
      'externalId' | 'externalAliases'
    >[];
  },
  rows: readonly LegacyGameExactPlayerMapping[],
): { readonly sha256: string; readonly users: ReadonlyMap<string, string> } {
  const aliases = new Set(
    snapshot.participants.flatMap((p) => canonicalAndAliases(p.externalId, p.externalAliases)),
  );
  if (
    rows.length !== aliases.size ||
    new Set(rows.map((r) => r.external_id)).size !== rows.length ||
    rows.some(
      (r) =>
        !aliases.has(r.external_id) ||
        !r.internal_id ||
        r.sync_status !== 'synced' ||
        r.sync_error_code !== null,
    )
  )
    throw new Error('LEGACY_GAME_EXACT_REPAIR_IDENTITY');
  const byAlias = new Map(rows.map((r) => [r.external_id, r.internal_id]));
  const users = new Map<string, string>();
  for (const participant of snapshot.participants) {
    const owners = new Set(
      canonicalAndAliases(participant.externalId, participant.externalAliases).map((a) =>
        byAlias.get(a),
      ),
    );
    if (owners.size !== 1 || owners.has(undefined))
      throw new Error('LEGACY_GAME_EXACT_REPAIR_IDENTITY');
    users.set(participant.externalId, [...owners][0]!);
  }
  if (users.size !== snapshot.participants.length || new Set(users.values()).size !== users.size)
    throw new Error('LEGACY_GAME_EXACT_REPAIR_IDENTITY');
  const canonical = [...rows]
    .sort((a, b) => (a.external_id < b.external_id ? -1 : a.external_id > b.external_id ? 1 : 0))
    .map((r) => [r.external_id, r.internal_id, r.sync_status, r.sync_error_code]);
  return { sha256: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'), users };
}

/** The existing legacy raw UUID + one-way association fallback grants roster identity only.
 * Missing direct Viva mappings are retained as absence; no identity row is created or rebound. */
export async function readExactRosterUiIdentityPreimage(
  client: PoolClient,
  input: {
    tenantId: string;
    gameId: string;
    source: {
      vivaExerciseExternalId: string | null;
      participants: readonly Pick<LegacyGameImportParticipant, 'externalId' | 'externalAliases'>[];
    };
    mappings: readonly LegacyGameExactPlayerMapping[];
    lock: boolean;
  },
): Promise<{ legacySourceIdentityPreimageSha256: string; exerciseMappingSha256: string }> {
  const identity = attestExactRosterPlayerMappings(input.source, input.mappings);
  const clients = new Map<string, string>();
  for (const p of input.source.participants) {
    const raw = canonicalAndAliases(p.externalId, p.externalAliases).filter((a) =>
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(a),
    );
    if (
      raw.length !== 1 ||
      createHash('sha256')
        .update('phub-local-public-clone-v1:player:' + raw[0]!)
        .digest('hex') !== p.externalId
    )
      throw new Error('LEGACY_GAME_UI_OBSERVATION_IDENTITY');
    clients.set(identity.users.get(p.externalId)!, raw[0]!);
  }
  const aliases = [
    ...new Set(
      input.source.participants.flatMap((p) =>
        canonicalAndAliases(p.externalId, p.externalAliases),
      ),
    ),
  ].sort();
  const bindings = await client.query<
    {
      source_player_association_id: string;
      user_id: string;
      proof_kind: string;
      created_at: Date;
      updated_at: Date;
    } & QueryResultRow
  >(
    `select source_player_association_id,user_id,proof_kind,created_at,updated_at from integration.legacy_game_player_bindings
      where tenant_id=$1 and (source_player_association_id=any($2::text[]) or user_id=any($3::uuid[])) order by source_player_association_id${input.lock ? ' for update' : ''}`,
    [input.tenantId, aliases, [...clients.keys()].sort()],
  );
  const ownerByAlias = new Map(input.mappings.map((m) => [m.external_id, m.internal_id]));
  if (bindings.rows.some((b) => ownerByAlias.get(b.source_player_association_id) !== b.user_id))
    throw new Error('LEGACY_GAME_UI_OBSERVATION_IDENTITY');
  const viva = await client.query<LegacyGameExactPlayerMapping & QueryResultRow>(
    `select external_id,internal_id,sync_status,sync_error_code from integration.external_entity_map where tenant_id=$1 and external_system='VIVA' and entity_type='viva_profile'
      and (internal_id=any($2::uuid[]) or lower(external_id)=any($3::text[])) order by external_id${input.lock ? ' for update' : ''}`,
    [input.tenantId, [...clients.keys()].sort(), [...clients.values()].sort()],
  );
  if (
    viva.rows.some(
      (v) =>
        clients.get(v.internal_id) !== v.external_id.toLowerCase() ||
        v.sync_status !== 'synced' ||
        v.sync_error_code !== null,
    )
  )
    throw new Error('LEGACY_GAME_UI_OBSERVATION_IDENTITY');
  const exercise = await client.query<LegacyGameExactPlayerMapping & QueryResultRow>(
    `select external_id,internal_id,sync_status,sync_error_code from integration.external_entity_map where tenant_id=$1 and external_system='VIVA' and entity_type='exercise'
      and (internal_id=$2 or external_id=$3) order by external_id${input.lock ? ' for update' : ''}`,
    [input.tenantId, input.gameId, input.source.vivaExerciseExternalId],
  );
  if (
    exercise.rows.length !== 1 ||
    exercise.rows[0]!.internal_id !== input.gameId ||
    exercise.rows[0]!.external_id !== input.source.vivaExerciseExternalId ||
    exercise.rows[0]!.sync_status !== 'synced' ||
    exercise.rows[0]!.sync_error_code !== null
  )
    throw new Error('LEGACY_GAME_UI_OBSERVATION_EXERCISE_MAPPING');
  return {
    legacySourceIdentityPreimageSha256: exactRosterValueSha256({
      policy: 'EXISTING_LEGACY_SOURCE_ALIAS_BINDING',
      mappings: [...input.mappings].sort((a, b) => a.external_id.localeCompare(b.external_id)),
      bindings: bindings.rows,
      viva: viva.rows,
    }),
    exerciseMappingSha256: exactRosterValueSha256(exercise.rows),
  };
}

type ProtectedLegacyGame = { readonly legacyId: string; readonly canonicalId: string };

export interface LegacyGameImportRepository {
  /** Server-only lookup used to bind the authenticated viewer to a sanitized CUP participant. */
  resolveVivaProfileExternalId(input: {
    readonly tenantId: string;
    readonly userId: string;
  }): Promise<string | undefined>;
  /** Server-only lookup; used solely by the CUP history adapter and never serialized. */
  resolveViewerPhoneE164(input: {
    readonly tenantId: string;
    readonly userId: string;
  }): Promise<string | undefined>;
  /**
   * Advances only already-associated Games aggregates selected by fresh Viva history exercise
   * references. The provider identifiers remain inside integration storage.
   */
  refreshVivaExerciseGameLifecycles(input: {
    readonly tenantId: string;
    readonly vivaExerciseAssociationIds: readonly string[];
    readonly correlationId: string;
    readonly now: Date;
  }): Promise<readonly { readonly gameId: string; readonly projectionEventId: string }[]>;
  importSnapshots(input: {
    readonly tenantKey: string;
    readonly snapshots: readonly LegacyGameImportSnapshot[];
    readonly correlationId: string;
    /** From the private primary/majority LK1 roster reader only. */
    readonly trustedCreateAnchors?: readonly LegacyGameCreateAnchorObservation[];
    /** Verified organizer evidence from the private primary/majority LK1 roster reader. */
    readonly trustedOrganizers?: readonly LegacyGameOrganizerObservation[];
    readonly participantUserBindings?: readonly {
      readonly externalId: string;
      readonly sourcePlayerAssociationId?: string;
      readonly userId: string;
      readonly proofKind?: 'VIVA_PROFILE' | 'VIEWER_PHONE';
    }[];
    readonly now?: Date;
  }): Promise<LegacyGameImportResult>;
  /**
   * Mirrors an imported roster only while its canonical aggregate still has the revision that
   * the previous mirror run wrote. A local command therefore produces a durable conflict instead
   * of being overwritten by the old LK source.
   */
  synchronizeParticipants(input: {
    readonly tenantKey: string;
    readonly snapshots: readonly LegacyGameImportSnapshot[];
    readonly correlationId: string;
    readonly now?: Date;
  }): Promise<LegacyGameParticipantSyncResult>;
  /**
   * Audited operator repair for quarantined rosters. Only Games whose sync state is `CONFLICT` are
   * touched. With `allowLocalRemovals: false` a Game whose source omits an active local participant
   * stays quarantined and is reported, so the repair can never move a paid participant unnoticed.
   */
  rebaselineParticipants(input: {
    readonly tenantKey: string;
    readonly snapshots: readonly LegacyGameImportSnapshot[];
    readonly correlationId: string;
    readonly allowLocalRemovals?: boolean;
    readonly expected?: LegacyGameExactRepairFence;
    readonly now?: Date;
  }): Promise<LegacyGameRosterRebaselineResult>;
}

interface TenantRow extends QueryResultRow {
  readonly id: string;
}

interface MappingRow extends QueryResultRow {
  readonly internal_id: string;
  readonly external_id: string;
  readonly external_version?: string | null;
}

interface LegacyGameRow extends QueryResultRow {
  readonly id: string;
  readonly revision: string | number;
  readonly organizer_user_id: string;
  readonly lifecycle_state: GameLifecycleState;
}

interface AssociatedLifecycleGameRow extends QueryResultRow {
  readonly id: string;
  readonly revision: string | number;
  readonly lifecycle_state: 'SCHEDULED' | 'IN_PROGRESS';
  readonly starts_at: Date | string;
  readonly ends_at: Date | string;
}

interface ActiveParticipantRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly role: 'ORGANIZER' | 'PLAYER';
  readonly payment_state: 'NOT_REQUIRED' | 'PAID';
  readonly external_id: string | null;
}

interface RosterSyncStateRow extends QueryResultRow {
  readonly source_external_version: string;
  readonly last_synced_game_revision: string | number;
  readonly mode: 'MIRROR' | 'CONFLICT' | 'DISABLED';
  readonly conflict_code?: string | null;
}

function cleanText(value: string, maxLength: number, fallback: string): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  return (clean || fallback).slice(0, maxLength);
}

function lifecycle(snapshot: LegacyGameImportSnapshot, now: Date): GameLifecycleState {
  if (snapshot.cancelled) return 'CANCELLED';
  if (Date.parse(snapshot.endsAt) <= now.getTime()) return 'FINISHED';
  if (Date.parse(snapshot.startsAt) <= now.getTime()) return 'IN_PROGRESS';
  return 'SCHEDULED';
}

function createdAt(snapshot: LegacyGameImportSnapshot, now: Date): string {
  return new Date(
    Math.min(now.getTime(), Date.parse(snapshot.startsAt) - 86_400_000),
  ).toISOString();
}

function generatedLegacyTitle(snapshot: LegacyGameImportSnapshot): string {
  return `${snapshot.kind === 'RATING' ? 'Рейтинговая' : 'Открытая'} игра ${snapshot.capacity === 2 ? '1×1' : '2×2'}`;
}

async function reconcileLifecycleCommands(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly desiredLifecycleState: GameLifecycleState;
    readonly now: Date;
  },
): Promise<void> {
  if (input.desiredLifecycleState === 'FINISHED' || input.desiredLifecycleState === 'CANCELLED') {
    await client.query(
      `update games.scheduled_commands
          set state = 'COMPLETED', completed_at = coalesce(completed_at, $3::timestamptz),
              locked_at = null, locked_by = null
        where tenant_id = $1 and game_id = $2
          and command_type in ('game.lifecycle.start.v1', 'game.lifecycle.finish.v1')
          and state in ('PENDING', 'FAILED')`,
      [input.tenantId, input.gameId, input.now.toISOString()],
    );
    return;
  }

  if (input.desiredLifecycleState === 'IN_PROGRESS') {
    await client.query(
      `update games.scheduled_commands
          set state = 'COMPLETED', completed_at = coalesce(completed_at, $3::timestamptz),
              locked_at = null, locked_by = null
        where tenant_id = $1 and game_id = $2
          and command_type = 'game.lifecycle.start.v1'
          and state in ('PENDING', 'FAILED')`,
      [input.tenantId, input.gameId, input.now.toISOString()],
    );
  }

  // The advisory import lock serializes repeated CUP snapshots for the tenant. Keep one durable
  // start and finish command per game, and refresh a still-pending command if the aggregate
  // revision changed while the roster was being bound.
  await client.query(
    `with desired(command_type, due_at, expected_revision) as (
       select 'game.lifecycle.start.v1'::text, game.starts_at, game.revision
         from games.games game
        where game.tenant_id = $1 and game.id = $2
          and game.lifecycle_state = $3 and $3 = 'SCHEDULED'
       union all
       select 'game.lifecycle.finish.v1'::text, game.ends_at,
              game.revision + case when $3 = 'SCHEDULED' then 1 else 0 end
         from games.games game
        where game.tenant_id = $1 and game.id = $2
          and game.lifecycle_state = $3 and $3 in ('SCHEDULED', 'IN_PROGRESS')
     ), refreshed as (
       update games.scheduled_commands command set
          due_at = desired.due_at,
          expected_revision = desired.expected_revision,
          payload = jsonb_build_object(
            'gameId', command.game_id,
            'expectedRevision', desired.expected_revision::text
          ),
          available_at = case
            when command.state = 'PENDING' then least(command.available_at, desired.due_at)
            else command.available_at
          end
         from desired
        where command.tenant_id = $1 and command.game_id = $2
          and command.command_type::text = desired.command_type
          and command.state in ('PENDING', 'FAILED')
       returning command.command_type
     )
     insert into games.scheduled_commands (
       tenant_id, game_id, command_type, due_at, available_at, expected_revision, payload
     )
     select $1, $2, desired.command_type,
            desired.due_at, desired.due_at, desired.expected_revision,
            jsonb_build_object(
              'gameId', $2::uuid,
              'expectedRevision', desired.expected_revision::text
            )
       from desired
      where not exists (
        select 1
          from games.scheduled_commands command
         where command.tenant_id = $1 and command.game_id = $2
           and command.command_type::text = desired.command_type
      )`,
    [input.tenantId, input.gameId, input.desiredLifecycleState],
  );
}

function canonicalAndAliases(
  externalId: string,
  aliases: readonly string[] | undefined,
): readonly string[] {
  return [
    ...new Set(
      [externalId, ...(aliases ?? [])].map((value) => value.trim()).filter((value) => value.length),
    ),
  ];
}

async function findMappings(
  client: PoolClient,
  tenantId: string,
  entityType: 'game' | 'game_player' | 'game_station' | 'game_court',
  externalIds: readonly string[],
  lockRows = true,
): Promise<readonly MappingRow[]> {
  if (externalIds.length === 0) return [];
  const result = await client.query<MappingRow>(
    `select internal_id, external_id, external_version
       from integration.external_entity_map
      where tenant_id = $1 and external_system = $2 and entity_type = $3
        and external_id = any($4::text[])
      order by case when external_id = $5 then 0 else 1 end, last_synced_at desc nulls last
      ${lockRows ? 'for update' : ''}`,
    [tenantId, EXTERNAL_SYSTEM, entityType, externalIds, externalIds[0]],
  );
  return result.rows;
}

async function upsertMappingAliases(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly entityType: 'game' | 'game_player' | 'game_station' | 'game_court';
    readonly internalId: string;
    readonly externalIds: readonly string[];
    readonly externalVersion: string;
  },
): Promise<void> {
  for (const externalId of input.externalIds) {
    await client.query(
      `insert into integration.external_entity_map (
         tenant_id, external_system, entity_type, internal_id, external_id,
         external_version, last_synced_at, sync_status, sync_error_code
       ) values ($1, $2, $3, $4, $5, $6, now(), 'synced', null)
       on conflict (tenant_id, external_system, entity_type, external_id) do update set
         internal_id = excluded.internal_id,
         external_version = excluded.external_version,
         last_synced_at = excluded.last_synced_at,
         sync_status = 'synced',
         sync_error_code = null`,
      [
        input.tenantId,
        EXTERNAL_SYSTEM,
        input.entityType,
        input.internalId,
        externalId,
        input.externalVersion,
      ],
    );
  }
}

async function associateVivaExercise(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly vivaExerciseExternalId: string | null;
    readonly externalVersion: string;
  },
): Promise<void> {
  if (!input.vivaExerciseExternalId) return;
  const existing = await queryOne<MappingRow>(
    client,
    `select internal_id
       from integration.external_entity_map
      where tenant_id = $1 and external_system = $2 and entity_type = 'exercise' and external_id = $3
      for update`,
    [input.tenantId, VIVA_EXTERNAL_SYSTEM, input.vivaExerciseExternalId],
  );
  const existingTarget = existing
    ? await canonicalRedirectTarget(client, input.tenantId, existing.internal_id)
    : undefined;
  if (existingTarget && existingTarget !== input.gameId) {
    throw new Error('VIVA_EXERCISE_GAME_ASSOCIATION_CONFLICT');
  }
  if (existing) {
    await client.query(
      `update integration.external_entity_map
          set external_version = $4, last_synced_at = now(), sync_status = 'synced',
              sync_error_code = null
        where tenant_id = $1 and external_system = $2 and entity_type = 'exercise' and external_id = $3`,
      [input.tenantId, VIVA_EXTERNAL_SYSTEM, input.vivaExerciseExternalId, input.externalVersion],
    );
    return;
  }
  const existingForGame = await queryOne<{ readonly external_id: string } & QueryResultRow>(
    client,
    `select external_id
       from integration.external_entity_map
      where tenant_id = $1 and external_system = $2 and entity_type = 'exercise' and internal_id = $3
      for update`,
    [input.tenantId, VIVA_EXTERNAL_SYSTEM, input.gameId],
  );
  if (existingForGame) {
    await client.query(
      `update integration.external_entity_map
          set external_id = $4, external_version = $5, last_synced_at = now(),
              sync_status = 'synced', sync_error_code = null
        where tenant_id = $1 and external_system = $2 and entity_type = 'exercise' and internal_id = $3`,
      [
        input.tenantId,
        VIVA_EXTERNAL_SYSTEM,
        input.gameId,
        input.vivaExerciseExternalId,
        input.externalVersion,
      ],
    );
    return;
  }
  await client.query(
    `insert into integration.external_entity_map (
       tenant_id, external_system, entity_type, internal_id, external_id,
       external_version, last_synced_at, sync_status, sync_error_code
     ) values ($1, $2, 'exercise', $3, $4, $5, now(), 'synced', null)`,
    [
      input.tenantId,
      VIVA_EXTERNAL_SYSTEM,
      input.gameId,
      input.vivaExerciseExternalId,
      input.externalVersion,
    ],
  );
}

async function resolvePlayer(
  client: PoolClient,
  tenantId: string,
  participant: LegacyGameImportParticipant,
  externalVersion: string,
  boundUserId?: string,
  proofKind: 'VIVA_PROFILE' | 'VIEWER_PHONE' = 'VIVA_PROFILE',
  sourcePlayerAssociationId = participant.externalId,
  preserveExistingProfile = false,
): Promise<string> {
  const persistedBinding = await queryOne<{ readonly user_id: string } & QueryResultRow>(
    client,
    `select user_id
       from integration.legacy_game_player_bindings
      where tenant_id = $1 and source_player_association_id = $2
      for update`,
    [tenantId, sourcePlayerAssociationId],
  );
  if (persistedBinding && boundUserId && persistedBinding.user_id !== boundUserId) {
    throw new Error('LEGACY_GAME_PARTICIPANT_USER_BINDING_CONFLICT');
  }
  const provenUserId = boundUserId ?? persistedBinding?.user_id;
  if (boundUserId && !persistedBinding) {
    const boundUser = await queryOne<{ readonly id: string } & QueryResultRow>(
      client,
      `select id from identity.users
        where tenant_id = $1 and id = $2 and status = 'ACTIVE'
        for share`,
      [tenantId, boundUserId],
    );
    if (!boundUser) throw new Error('LEGACY_GAME_PARTICIPANT_BOUND_USER_NOT_FOUND');
    await client.query(
      `insert into integration.legacy_game_player_bindings (
         tenant_id, source_player_association_id, user_id, proof_kind
       ) values ($1, $2, $3, $4)`,
      [tenantId, sourcePlayerAssociationId, boundUserId, proofKind],
    );
  }
  const externalIds = canonicalAndAliases(participant.externalId, participant.externalAliases);
  const mappings = await findMappings(client, tenantId, 'game_player', externalIds);
  if (new Set(mappings.map((row) => row.internal_id)).size > 1)
    throw new Error('LEGACY_GAME_PARTICIPANT_ALIAS_CONFLICT');
  const existing = mappings[0]?.internal_id;
  const userId = provenUserId ?? existing ?? randomUUID();
  if (!existing && !provenUserId) {
    await client.query(`insert into identity.users (id, tenant_id) values ($1, $2)`, [
      userId,
      tenantId,
    ]);
  }
  await upsertMappingAliases(client, {
    tenantId,
    entityType: 'game_player',
    internalId: userId,
    externalIds,
    externalVersion,
  });
  await client.query(
    `insert into profile.user_summaries (
       tenant_id, user_id, display_name
     ) values ($1, $2, $3)
     on conflict (tenant_id, user_id) ${
       preserveExistingProfile
         ? 'do nothing'
         : `do update set
       display_name = excluded.display_name,
       updated_at = now()`
     }`,
    [tenantId, userId, cleanText(participant.displayName, 200, 'Игрок')],
  );
  return userId;
}

async function refreshMappedPlayerSummary(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly participant: LegacyGameImportParticipant;
  },
): Promise<void> {
  const userId = (
    await findMappings(
      client,
      input.tenantId,
      'game_player',
      canonicalAndAliases(input.participant.externalId, input.participant.externalAliases),
    )
  )[0]?.internal_id;
  if (!userId) return;
  await client.query(
    `update profile.user_summaries summary
        set display_name = $3,
            updated_at = now()
      where summary.tenant_id = $1 and summary.user_id = $2
        and (
          summary.display_name = 'Организатор'
          or summary.display_name ~ '^Игрок( [0-9]+)?$'
          or not exists (
            select 1
              from integration.legacy_game_player_bindings binding
             where binding.tenant_id = summary.tenant_id
               and binding.user_id = summary.user_id
          )
        )`,
    [input.tenantId, userId, cleanText(input.participant.displayName, 200, 'Игрок')],
  );
}

async function bindExistingGameParticipant(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly participant: LegacyGameImportParticipant;
    readonly externalVersion: string;
    readonly userId: string;
    readonly proofKind: 'VIVA_PROFILE' | 'VIEWER_PHONE';
    readonly sourcePlayerAssociationId?: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const previousUserId = (
    await findMappings(
      client,
      input.tenantId,
      'game_player',
      canonicalAndAliases(input.participant.externalId, input.participant.externalAliases),
    )
  )[0]?.internal_id;
  const userId = await resolvePlayer(
    client,
    input.tenantId,
    input.participant,
    input.externalVersion,
    input.userId,
    input.proofKind,
    input.sourcePlayerAssociationId,
  );
  if (!previousUserId || previousUserId === userId) return false;

  const source = await queryOne<
    {
      readonly id: string;
      readonly role: 'ORGANIZER' | 'PLAYER';
    } & QueryResultRow
  >(
    client,
    `select id, role
       from games.participations
      where tenant_id = $1 and game_id = $2 and user_id = $3 and state = 'ACTIVE'
      for update`,
    [input.tenantId, input.gameId, previousUserId],
  );
  if (!source) return false;
  const target = await queryOne<{ readonly id: string } & QueryResultRow>(
    client,
    `select id
       from games.participations
      where tenant_id = $1 and game_id = $2 and user_id = $3 and state = 'ACTIVE'
      for update`,
    [input.tenantId, input.gameId, userId],
  );
  if (target) {
    await client.query(
      `update games.participations
          set state = 'LEFT', left_at = $4, updated_at = $4
        where tenant_id = $1 and game_id = $2 and id = $3`,
      [input.tenantId, input.gameId, source.id, input.now.toISOString()],
    );
    await client.query(
      `update games.participations
          set role = $4, payment_state = $5, updated_at = $6
        where tenant_id = $1 and game_id = $2 and id = $3`,
      [
        input.tenantId,
        input.gameId,
        target.id,
        source.role,
        input.participant.paymentState,
        input.now.toISOString(),
      ],
    );
  } else {
    await client.query(
      `update games.participations
          set user_id = $4, payment_state = $5, updated_at = $6
        where tenant_id = $1 and game_id = $2 and id = $3`,
      [
        input.tenantId,
        input.gameId,
        source.id,
        userId,
        input.participant.paymentState,
        input.now.toISOString(),
      ],
    );
  }
  if (source.role === 'ORGANIZER') {
    await client.query(
      `update games.games set organizer_user_id = $3, updated_at = $4
        where tenant_id = $1 and id = $2 and organizer_user_id = $5`,
      [input.tenantId, input.gameId, userId, input.now.toISOString(), previousUserId],
    );
  }
  return true;
}

async function resolveStation(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly externalAliases?: readonly string[];
    readonly externalVersion: string;
    readonly name: string;
    readonly actorUserId: string;
  },
): Promise<string> {
  const externalIds = canonicalAndAliases(input.externalId, input.externalAliases);
  const mappings = await findMappings(client, input.tenantId, 'game_station', externalIds);
  const existing = mappings[0]?.internal_id;
  if (existing) {
    await upsertMappingAliases(client, {
      tenantId: input.tenantId,
      entityType: 'game_station',
      internalId: existing,
      externalIds,
      externalVersion: input.externalVersion,
    });
    return existing;
  }
  const stationId = randomUUID();
  await client.query(
    `insert into locations.profiles (
       tenant_id, id, slug, title, short_title, timezone, publication_status,
       created_by, updated_by, published_at
     ) values ($1, $2, $3, $4, $4, 'Europe/Moscow', 'PUBLISHED', $5, $5, now())`,
    [
      input.tenantId,
      stationId,
      `legacy-${stationId.slice(0, 8)}`,
      cleanText(input.name, 80, 'Площадка'),
      input.actorUserId,
    ],
  );
  await upsertMappingAliases(client, {
    tenantId: input.tenantId,
    entityType: 'game_station',
    internalId: stationId,
    externalIds,
    externalVersion: input.externalVersion,
  });
  return stationId;
}

async function resolveCourt(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly externalId: string | null;
    readonly externalAliases?: readonly string[];
    readonly externalVersion: string;
  },
): Promise<string | null> {
  if (!input.externalId) return null;
  const externalIds = canonicalAndAliases(input.externalId, input.externalAliases);
  const mappings = await findMappings(client, input.tenantId, 'game_court', externalIds);
  const existing = mappings[0]?.internal_id;
  if (existing) {
    await upsertMappingAliases(client, {
      tenantId: input.tenantId,
      entityType: 'game_court',
      internalId: existing,
      externalIds,
      externalVersion: input.externalVersion,
    });
    return existing;
  }
  const courtId = randomUUID();
  await upsertMappingAliases(client, {
    tenantId: input.tenantId,
    entityType: 'game_court',
    internalId: courtId,
    externalIds,
    externalVersion: input.externalVersion,
  });
  return courtId;
}

async function canonicalRedirectTarget(
  client: PoolClient,
  tenantId: string,
  gameId: string,
): Promise<string> {
  const redirect = await queryOne<{ readonly target_game_id: string } & QueryResultRow>(
    client,
    `select target_game_id
       from integration.legacy_game_merge_redirects
      where tenant_id = $1 and source_game_id = $2`,
    [tenantId, gameId],
  );
  return redirect?.target_game_id ?? gameId;
}

/**
 * Losslessly folds a duplicate legacy aggregate into its canonical identity. Child rows that
 * carry immutable game history remain attached to the source tombstone; the redirect preserves
 * access while projections, source mappings and user activity history switch atomically.
 */
async function mergeLegacyGameAliasPair(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly sourceGameId: string;
    readonly targetGameId: string;
    readonly correlationId: string;
    readonly now: Date;
  },
): Promise<void> {
  if (input.sourceGameId === input.targetGameId) return;
  const sourceGameId = await canonicalRedirectTarget(client, input.tenantId, input.sourceGameId);
  const targetGameId = await canonicalRedirectTarget(client, input.tenantId, input.targetGameId);
  if (sourceGameId === targetGameId) return;
  const locked = await client.query<{ readonly id: string } & QueryResultRow>(
    `select id
       from games.games
      where tenant_id = $1 and id = any($2::uuid[])
      order by id
      for update`,
    [input.tenantId, [sourceGameId, targetGameId]],
  );
  if (locked.rows.length !== 2) throw new Error('LEGACY_GAME_ALIAS_MERGE_GAME_NOT_FOUND');

  await client.query(
    `insert into integration.legacy_game_merge_redirects (
       tenant_id, source_game_id, target_game_id, merge_reason, merged_at
     ) values ($1, $2, $3, 'SOURCE_AND_PSEUDONYMOUS_ID_ALIAS', $4)
     on conflict (tenant_id, source_game_id) do update set
       target_game_id = excluded.target_game_id,
       merge_reason = excluded.merge_reason,
       merged_at = excluded.merged_at`,
    [input.tenantId, sourceGameId, targetGameId, input.now.toISOString()],
  );
  await client.query(
    `update integration.external_entity_map
        set internal_id = $3, last_synced_at = now(), sync_status = 'synced',
            sync_error_code = null
      where tenant_id = $1 and internal_id = $2
        and external_system = $4 and entity_type = 'game'`,
    [input.tenantId, sourceGameId, targetGameId, EXTERNAL_SYSTEM],
  );
  await client.query(
    `update integration.external_entity_map mapping
        set internal_id = $3, last_synced_at = now(), sync_status = 'synced',
            sync_error_code = null
      where mapping.tenant_id = $1 and mapping.internal_id = $2
        and mapping.external_system = $4 and mapping.entity_type = 'exercise'
        and not exists (
          select 1
            from integration.external_entity_map target_mapping
           where target_mapping.tenant_id = $1
             and target_mapping.external_system = mapping.external_system
             and target_mapping.entity_type = mapping.entity_type
             and target_mapping.internal_id = $3
        )`,
    [input.tenantId, sourceGameId, targetGameId, VIVA_EXTERNAL_SYSTEM],
  );
  await client.query(
    `update booking.activity_history_projection
        set game_id = $3, updated_at = $4
      where tenant_id = $1 and game_id = $2`,
    [input.tenantId, sourceGameId, targetGameId, input.now.toISOString()],
  );
  await client.query(
    `update integration.legacy_game_roster_sync_state
        set mode = 'DISABLED', conflict_code = null, updated_at = $3
      where tenant_id = $1 and game_id = $2`,
    [input.tenantId, sourceGameId, input.now.toISOString()],
  );
  await client.query(
    `update games.scheduled_commands
        set state = 'COMPLETED', completed_at = coalesce(completed_at, $3),
            locked_at = null, locked_by = null
      where tenant_id = $1 and game_id = $2 and state in ('PENDING', 'FAILED')`,
    [input.tenantId, sourceGameId, input.now.toISOString()],
  );
  await client.query(`delete from games.card_projections where tenant_id = $1 and game_id = $2`, [
    input.tenantId,
    sourceGameId,
  ]);
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id, result,
       reason, correlation_id, old_value, new_value
     ) values ($1, null, 'LEGACY_GAME_ALIAS_PAIR_MERGED', 'GAME', $3,
               'SUCCESS', 'SOURCE_AND_PSEUDONYMOUS_ID_ALIAS', $4, $5::jsonb, $6::jsonb)`,
    [
      input.tenantId,
      sourceGameId,
      targetGameId,
      input.correlationId,
      JSON.stringify({ sourceGameId }),
      JSON.stringify({ targetGameId }),
    ],
  );
}

function getTrustedCreateOrganizerParticipant(
  snapshot: LegacyGameImportSnapshot,
  observation: LegacyGameCreateAnchorObservation,
  now: Date,
): LegacyGameImportParticipant | undefined {
  const organizer = snapshot.participants.find(
    (participant) =>
      participant.externalId === snapshot.organizerExternalId && participant.role === 'ORGANIZER',
  );
  const canonicalTime = (value: string) => {
    if (typeof value !== 'string') return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString() === value;
  };
  if (
    !organizer ||
    snapshot.cancelled ||
    snapshot.paymentMode !== 'SPLIT' ||
    observation.externalId !== snapshot.externalId ||
    observation.externalVersion !== snapshot.externalVersion ||
    !/^[a-f0-9]{64}$/.test(organizer.externalId) ||
    !organizer.externalAliases?.includes(observation.organizerClientId) ||
    typeof observation.organizerClientId !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(observation.organizerClientId) ||
    typeof observation.providerTenantKey !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(observation.providerTenantKey) ||
    !canonicalTime(observation.capturedAt) ||
    !canonicalTime(observation.sourceUpdatedAt) ||
    observation.capturedAt > observation.sourceUpdatedAt ||
    observation.capturedAt > snapshot.startsAt ||
    Date.parse(observation.sourceUpdatedAt) > now.getTime() + 1000 ||
    !Number.isFinite(observation.ratingNumeric) ||
    observation.ratingNumeric < 1 ||
    observation.ratingNumeric > 7 ||
    Number(observation.ratingNumeric.toFixed(5)) !== observation.ratingNumeric ||
    !isValidGameLevelD04IndividualRule(observation.individualRule)
  ) {
    return undefined;
  }
  return organizer;
}

async function resolveObservedOrganizerIdentity(
  client: PoolClient,
  tenantId: string,
  organizer: LegacyGameImportParticipant,
  observation: LegacyGameOrganizerObservation,
  suppliedUserId?: string,
  lockBindings = true,
): Promise<string | undefined> {
  const mapping = await client.query<{ internal_id: string }>(
    `select m.internal_id
       from integration.external_entity_map m
       join identity.users u on u.tenant_id=m.tenant_id and u.id=m.internal_id and u.status='ACTIVE'
       join integration.identity_provider_bindings b on b.tenant_id=m.tenant_id and b.provider='VIVA'
      where m.tenant_id=$1 and b.provider_tenant_key=$2 and m.external_id=$3
        and m.external_system='VIVA' and m.entity_type='viva_profile'
        and m.sync_status='synced' and m.sync_error_code is null and m.last_synced_at is not null
        and not exists (
          select 1 from integration.external_entity_map other
           where other.tenant_id=m.tenant_id and other.external_system='VIVA'
             and other.entity_type='viva_profile' and other.id<>m.id
             and (other.internal_id=m.internal_id or other.external_id=m.external_id)
        )
      limit 2 ${lockBindings ? 'for share of m, u, b' : ''}`,
    [tenantId, observation.providerTenantKey, observation.organizerClientId],
  );
  const userId = mapping.rows.length === 1 ? mapping.rows[0]?.internal_id : undefined;
  if (!userId || (suppliedUserId && suppliedUserId !== userId)) return undefined;
  const aliases = canonicalAndAliases(organizer.externalId, organizer.externalAliases);
  const known = await findMappings(client, tenantId, 'game_player', aliases, lockBindings);
  if (known.some((row) => row.internal_id !== userId)) return undefined;
  const binding = await queryOne<{ user_id: string }>(
    client,
    `select user_id from integration.legacy_game_player_bindings
       where tenant_id=$1 and source_player_association_id=$2 ${lockBindings ? 'for share' : ''}`,
    [tenantId, organizer.externalId],
  );
  return !binding || binding.user_id === userId ? userId : undefined;
}

async function resolveTrustedCreateOrganizer(
  client: PoolClient,
  tenantId: string,
  snapshot: LegacyGameImportSnapshot,
  observation: LegacyGameCreateAnchorObservation | undefined,
  now: Date,
  suppliedUserId?: string,
  lockBindings = true,
): Promise<string | undefined> {
  if (!observation) return undefined;
  const organizer = getTrustedCreateOrganizerParticipant(snapshot, observation, now);
  if (!organizer) return undefined;
  return resolveObservedOrganizerIdentity(
    client,
    tenantId,
    organizer,
    observation,
    suppliedUserId,
    lockBindings,
  );
}

async function resolveVerifiedImportedOrganizer(
  client: PoolClient,
  tenantId: string,
  snapshot: LegacyGameImportSnapshot,
  observation: LegacyGameOrganizerObservation | undefined,
  now: Date,
  suppliedUserId?: string,
): Promise<string | undefined> {
  if (
    !observation ||
    snapshot.cancelled ||
    snapshot.visibility !== 'PRIVATE' ||
    !(Date.parse(snapshot.startsAt) > now.getTime()) ||
    observation.externalId !== snapshot.externalId ||
    observation.externalVersion !== snapshot.externalVersion ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(observation.organizerClientId) ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(observation.providerTenantKey)
  )
    return undefined;

  const organizers = snapshot.participants.filter(
    (participant) => participant.role === 'ORGANIZER',
  );
  const organizer = organizers.length === 1 ? organizers[0] : undefined;
  if (
    !organizer ||
    organizer.externalId !== snapshot.organizerExternalId ||
    !/^[a-f0-9]{64}$/.test(organizer.externalId) ||
    organizer.paymentState !== 'PAID' ||
    organizer.externalAliases?.length !== 1 ||
    organizer.externalAliases[0] !== observation.organizerClientId ||
    snapshot.participants.some(
      (participant) =>
        participant !== organizer &&
        (participant.externalId === organizer.externalId ||
          canonicalAndAliases(participant.externalId, participant.externalAliases).includes(
            observation.organizerClientId,
          )),
    )
  )
    return undefined;

  return resolveObservedOrganizerIdentity(client, tenantId, organizer, observation, suppliedUserId);
}

async function findConflictingCreateAnchor(
  client: PoolClient,
  tenantId: string,
  gameMappings: readonly MappingRow[],
  snapshot: LegacyGameImportSnapshot,
  observation: LegacyGameCreateAnchorObservation | undefined,
  now: Date,
  suppliedUserId?: string,
): Promise<string | undefined> {
  if (!observation || observation.externalVersion !== snapshot.externalVersion) return undefined;
  if (
    !gameMappings.some((mapping) => mapping.external_version === snapshot.externalVersion) ||
    !getTrustedCreateOrganizerParticipant(snapshot, observation, now)
  ) {
    return undefined;
  }
  // Compare persisted numerics and timestamps at database precision. Check both the source
  // and redirect target of every alias before the existing path can merge or rewrite them.
  const mappedIds = [...new Set(gameMappings.map((mapping) => mapping.internal_id))];
  const conflict = await queryOne<{ game_id: string }>(
    client,
    `select a.game_id
       from integration.game_level_d04_anchors a
      where a.tenant_id = $1 and a.individual_rule_bound
        and (a.game_id = any($2::uuid[]) or a.game_id in (
          select target_game_id from integration.legacy_game_merge_redirects
           where tenant_id = $1 and source_game_id = any($2::uuid[])
        ))
        and (a.organizer_client_id, a.rating_numeric, a.captured_at,
             a.individual_min_level, a.individual_max_level)
          is distinct from ($3::text, $4::numeric, $5::timestamptz, $6::numeric, $7::numeric)
      order by a.game_id
      limit 1`,
    [
      tenantId,
      mappedIds,
      observation.organizerClientId,
      observation.ratingNumeric,
      observation.capturedAt,
      observation.individualRule?.minLevel ?? null,
      observation.individualRule?.maxLevel ?? null,
    ],
  );
  if (!conflict) return undefined;
  // Player row locks here would invert the roster sync lock order.
  const organizer = await resolveTrustedCreateOrganizer(
    client,
    tenantId,
    snapshot,
    observation,
    now,
    suppliedUserId,
    false,
  );
  return organizer ? conflict.game_id : undefined;
}

async function isProtectedLegacyGame(
  client: PoolClient,
  tenantId: string,
  externalIds: readonly string[],
  mappings: readonly MappingRow[],
  protectedGames: readonly ProtectedLegacyGame[] = [],
): Promise<boolean> {
  if (!protectedGames.length) return false;
  if (protectedGames.some(({ legacyId }) => externalIds.includes(legacyId))) return true;
  for (const id of new Set(mappings.map(({ internal_id }) => internal_id))) {
    const canonicalId = await canonicalRedirectTarget(client, tenantId, id);
    if (
      protectedGames.some((game) => game.canonicalId === id || game.canonicalId === canonicalId)
    ) {
      return true;
    }
  }
  return false;
}

async function importOne(
  pool: Pool,
  input: {
    readonly tenantId: string;
    readonly protectedGames?: readonly ProtectedLegacyGame[];
    readonly snapshot: LegacyGameImportSnapshot;
    readonly trustedCreateAnchor?: LegacyGameCreateAnchorObservation;
    readonly trustedOrganizer?: LegacyGameOrganizerObservation;
    readonly correlationId: string;
    readonly now: Date;
    readonly participantUserBindings: ReadonlyMap<
      string,
      {
        readonly userId: string;
        readonly proofKind: 'VIVA_PROFILE' | 'VIEWER_PHONE';
        readonly sourcePlayerAssociationId?: string;
      }
    >;
  },
): Promise<
  | {
      readonly outcome: 'imported' | 'existing';
      readonly gameId: string;
      readonly projectionEventId: string;
    }
  | { readonly outcome: 'protected' }
  | {
      readonly outcome: 'conflict';
      readonly conflict: LegacyGameImportConflict;
    }
> {
  return withTenantTransaction(pool, input.tenantId, async (client) => {
    // Compatibility marker for a later trigger migration. It is harmless until that migration
    // ships, and deploying it first keeps old/new application rollouts and rollback safe.
    await client.query("select set_config('app.profile_level_history_origin', $1, true)", [
      EXTERNAL_SYSTEM,
    ]);
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `legacy-game-import:${input.tenantId}`,
    ]);
    const gameExternalIds = canonicalAndAliases(
      input.snapshot.externalId,
      input.snapshot.externalAliases,
    );
    const gameMappings = await findMappings(client, input.tenantId, 'game', gameExternalIds);
    if (
      await isProtectedLegacyGame(
        client,
        input.tenantId,
        gameExternalIds,
        gameMappings,
        input.protectedGames,
      )
    ) {
      return { outcome: 'protected' };
    }

    const conflictingGameId = await findConflictingCreateAnchor(
      client,
      input.tenantId,
      gameMappings,
      input.snapshot,
      input.trustedCreateAnchor,
      input.now,
      input.participantUserBindings.get(input.snapshot.organizerExternalId)?.userId,
    );
    if (conflictingGameId) {
      return {
        outcome: 'conflict',
        conflict: {
          code: 'LEGACY_GAME_CREATE_ANCHOR_CONFLICT',
          gameId: conflictingGameId,
          externalId: input.snapshot.externalId,
        },
      };
    }
    let existingGameId = gameMappings[0]?.internal_id;
    if (existingGameId) {
      existingGameId = await canonicalRedirectTarget(client, input.tenantId, existingGameId);
      for (const duplicateGameId of new Set(gameMappings.map((mapping) => mapping.internal_id))) {
        const resolvedDuplicateGameId = await canonicalRedirectTarget(
          client,
          input.tenantId,
          duplicateGameId,
        );
        if (resolvedDuplicateGameId === existingGameId) continue;
        await mergeLegacyGameAliasPair(client, {
          tenantId: input.tenantId,
          sourceGameId: resolvedDuplicateGameId,
          targetGameId: existingGameId,
          correlationId: input.correlationId,
          now: input.now,
        });
      }
      await upsertMappingAliases(client, {
        tenantId: input.tenantId,
        entityType: 'game',
        internalId: existingGameId,
        externalIds: gameExternalIds,
        externalVersion: input.snapshot.externalVersion,
      });
    }
    if (existingGameId) {
      let aggregateChanged = false;
      let lifecycleChanged = false;
      const desiredLifecycleState = lifecycle(input.snapshot, input.now);
      const projectionEventId = randomUUID();
      // Refresh legacy presentation fields only when the previous import used a generated
      // fallback title. Deliberately preserve a later canonical title or any local edit.
      const generatedTitle = generatedLegacyTitle(input.snapshot);
      const sourceTitle = cleanText(input.snapshot.title, 160, generatedTitle);
      if (input.snapshot.station.courtName || sourceTitle !== generatedTitle) {
        const updated = await client.query(
          `update games.games
              set title = case when title = $4 then $3 else title end,
                  court_name = coalesce($5, court_name),
                  updated_at = now()
            where tenant_id = $1 and id = $2
              and (title = $4 or court_name is distinct from coalesce($5, court_name))`,
          [
            input.tenantId,
            existingGameId,
            sourceTitle,
            generatedTitle,
            input.snapshot.station.courtName
              ? cleanText(input.snapshot.station.courtName, 120, 'Корт')
              : null,
          ],
        );
        aggregateChanged = (updated.rowCount ?? 0) > 0;
      }
      if (desiredLifecycleState !== 'SCHEDULED') {
        const lifecycleUpdate = await client.query(
          `update games.games
              set lifecycle_state = $3,
                  result_state = case
                    when $3 = 'FINISHED' and result_state = 'NOT_AVAILABLE'
                      then 'AWAITING_SUBMISSION'
                    when $3 = 'CANCELLED' then 'VOID'
                    else result_state
                  end,
                  started_at = case
                    when $3 in ('IN_PROGRESS', 'FINISHED')
                      then coalesce(started_at, $5::timestamptz)
                    else started_at
                  end,
                  finished_at = case
                    when $3 = 'FINISHED' then coalesce(finished_at, $6::timestamptz)
                    else finished_at
                  end,
                  cancelled_at = case
                    when $3 = 'CANCELLED' then coalesce(cancelled_at, $4::timestamptz)
                    else cancelled_at
                  end,
                  cancellation_reason_code = case
                    when $3 = 'CANCELLED' then coalesce(cancellation_reason_code, 'OTHER')
                    else cancellation_reason_code
                  end,
                  updated_at = $4
            where tenant_id = $1 and id = $2
              and (
                ($3 = 'IN_PROGRESS' and lifecycle_state = 'SCHEDULED')
                or ($3 = 'FINISHED' and lifecycle_state in ('SCHEDULED', 'IN_PROGRESS'))
                or ($3 = 'CANCELLED' and lifecycle_state in ('SCHEDULED', 'IN_PROGRESS'))
              )`,
          [
            input.tenantId,
            existingGameId,
            desiredLifecycleState,
            input.now.toISOString(),
            input.snapshot.startsAt,
            input.snapshot.endsAt,
          ],
        );
        lifecycleChanged = (lifecycleUpdate.rowCount ?? 0) > 0;
        aggregateChanged = lifecycleChanged || aggregateChanged;
      }
      await associateVivaExercise(client, {
        tenantId: input.tenantId,
        gameId: existingGameId,
        vivaExerciseExternalId: input.snapshot.vivaExerciseExternalId,
        externalVersion: input.snapshot.externalVersion,
      });
      for (const participant of input.snapshot.participants) {
        await refreshMappedPlayerSummary(client, {
          tenantId: input.tenantId,
          participant,
        });
      }
      for (const participant of input.snapshot.participants) {
        const binding = input.participantUserBindings.get(participant.externalId);
        if (!binding) continue;
        aggregateChanged =
          (await bindExistingGameParticipant(client, {
            tenantId: input.tenantId,
            gameId: existingGameId,
            participant,
            externalVersion: input.snapshot.externalVersion,
            userId: binding.userId,
            proofKind: binding.proofKind,
            ...(binding.sourcePlayerAssociationId
              ? { sourcePlayerAssociationId: binding.sourcePlayerAssociationId }
              : {}),
            now: input.now,
          })) || aggregateChanged;
      }
      let aggregateRevision: string | undefined;
      if (aggregateChanged) {
        const revision = await queryOne<{ readonly revision: string | number } & QueryResultRow>(
          client,
          `update games.games
              set revision = revision + 1, updated_at = $3
            where tenant_id = $1 and id = $2
            returning revision`,
          [input.tenantId, existingGameId, input.now.toISOString()],
        );
        aggregateRevision = revision ? String(revision.revision) : undefined;
      }
      if (lifecycleChanged && aggregateRevision) {
        const participants = await client.query<{ readonly user_id: string } & QueryResultRow>(
          `select user_id
             from games.participations
            where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
            order by joined_at, id`,
          [input.tenantId, existingGameId],
        );
        const participantUserIds = participants.rows.map((row) => row.user_id);
        const eventType =
          desiredLifecycleState === 'CANCELLED'
            ? 'game.cancelled.v1'
            : desiredLifecycleState === 'FINISHED'
              ? 'game.finished.v1'
              : 'game.started.v1';
        const commonPayload = {
          gameId: existingGameId,
          aggregateRevision,
          causationId: projectionEventId,
          actorUserId: null,
          participantUserIds,
        };
        const event = gameDomainEventSchema.parse({
          id: projectionEventId,
          type: eventType,
          aggregateId: existingGameId,
          tenantId: input.tenantId,
          occurredAt: input.now.toISOString(),
          correlationId: input.correlationId,
          payload:
            eventType === 'game.cancelled.v1'
              ? { ...commonPayload, reasonCode: 'OTHER' as const }
              : commonPayload,
        });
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
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id, result,
             reason, correlation_id, new_value
           ) values ($1, null, 'LEGACY_GAME_LIFECYCLE_REFRESHED', 'GAME', $2,
                     'SUCCESS', 'EXACT_CUP_SNAPSHOT', $3, $4::jsonb)`,
          [
            input.tenantId,
            existingGameId,
            input.correlationId,
            JSON.stringify({
              revision: Number(aggregateRevision),
              lifecycleState: desiredLifecycleState,
            }),
          ],
        );
      }
      await reconcileLifecycleCommands(client, {
        tenantId: input.tenantId,
        gameId: existingGameId,
        desiredLifecycleState,
        now: input.now,
      });
      return { outcome: 'existing', gameId: existingGameId, projectionEventId };
    }

    const anchoredOrganizer = await resolveTrustedCreateOrganizer(
      client,
      input.tenantId,
      input.snapshot,
      input.trustedCreateAnchor,
      input.now,
      input.participantUserBindings.get(input.snapshot.organizerExternalId)?.userId,
    );
    // Fresh import only. Existing associations are left to their established owner/repair path.
    const trustedOrganizer =
      anchoredOrganizer ??
      (await resolveVerifiedImportedOrganizer(
        client,
        input.tenantId,
        input.snapshot,
        input.trustedOrganizer,
        input.now,
        input.participantUserBindings.get(input.snapshot.organizerExternalId)?.userId,
      ));
    const participantIds = new Map<string, string>();
    for (const participant of input.snapshot.participants) {
      const isTrustedOrganizer =
        trustedOrganizer !== undefined &&
        participant.externalId === input.snapshot.organizerExternalId;
      participantIds.set(
        participant.externalId,
        await resolvePlayer(
          client,
          input.tenantId,
          participant,
          input.snapshot.externalVersion,
          isTrustedOrganizer
            ? trustedOrganizer
            : input.participantUserBindings.get(participant.externalId)?.userId,
          isTrustedOrganizer
            ? 'VIVA_PROFILE'
            : input.participantUserBindings.get(participant.externalId)?.proofKind,
          isTrustedOrganizer
            ? participant.externalId
            : input.participantUserBindings.get(participant.externalId)?.sourcePlayerAssociationId,
          isTrustedOrganizer,
        ),
      );
    }
    const organizerUserId = participantIds.get(input.snapshot.organizerExternalId);
    if (!organizerUserId) throw new Error('LEGACY_GAME_ORGANIZER_MAPPING_MISSING');

    const stationId = await resolveStation(client, {
      tenantId: input.tenantId,
      externalId: input.snapshot.station.externalId,
      ...(input.snapshot.station.externalAliases
        ? { externalAliases: input.snapshot.station.externalAliases }
        : {}),
      externalVersion: input.snapshot.externalVersion,
      name: input.snapshot.station.name,
      actorUserId: organizerUserId,
    });
    const courtId = await resolveCourt(client, {
      tenantId: input.tenantId,
      externalId: input.snapshot.station.courtExternalId,
      ...(input.snapshot.station.courtExternalAliases
        ? { externalAliases: input.snapshot.station.courtExternalAliases }
        : {}),
      externalVersion: input.snapshot.externalVersion,
    });
    const gameId = randomUUID();
    const state = lifecycle(input.snapshot, input.now);
    const initialCreatedAt = createdAt(input.snapshot, input.now);
    await client.query(
      `insert into games.games (
         tenant_id, id, revision, organizer_user_id, title, kind, visibility,
         lifecycle_state, station_id, court_id, court_name, starts_at, ends_at, timezone,
         capacity, waitlist_enabled, payment_mode, level_from, level_to, result_state,
         cancellation_reason_code, cancelled_at, started_at, finished_at, created_at, updated_at
       ) values (
         $1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
         $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $24
       )`,
      [
        input.tenantId,
        gameId,
        organizerUserId,
        cleanText(input.snapshot.title, 160, 'Игра'),
        input.snapshot.kind,
        input.snapshot.visibility,
        state,
        stationId,
        courtId,
        input.snapshot.station.courtName
          ? cleanText(input.snapshot.station.courtName, 120, 'Корт')
          : null,
        input.snapshot.startsAt,
        input.snapshot.endsAt,
        input.snapshot.timezone,
        input.snapshot.capacity,
        input.snapshot.waitlistEnabled,
        input.snapshot.paymentMode,
        input.snapshot.levelFrom,
        input.snapshot.levelTo,
        state === 'FINISHED'
          ? 'AWAITING_SUBMISSION'
          : state === 'CANCELLED'
            ? 'VOID'
            : 'NOT_AVAILABLE',
        state === 'CANCELLED' ? 'OTHER' : null,
        state === 'CANCELLED' ? input.now.toISOString() : null,
        state === 'IN_PROGRESS' || state === 'FINISHED' ? input.snapshot.startsAt : null,
        state === 'FINISHED' ? input.snapshot.endsAt : null,
        initialCreatedAt,
      ],
    );
    await upsertMappingAliases(client, {
      tenantId: input.tenantId,
      entityType: 'game',
      internalId: gameId,
      externalIds: gameExternalIds,
      externalVersion: input.snapshot.externalVersion,
    });
    await associateVivaExercise(client, {
      tenantId: input.tenantId,
      gameId,
      vivaExerciseExternalId: input.snapshot.vivaExerciseExternalId,
      externalVersion: input.snapshot.externalVersion,
    });

    const trustedAnchor = input.trustedCreateAnchor;
    if (anchoredOrganizer === organizerUserId && trustedAnchor) {
      await insertGameLevelD04Anchor(
        client,
        input.tenantId,
        gameId,
        {
          organizerClientId: trustedAnchor.organizerClientId,
          ratingNumeric: trustedAnchor.ratingNumeric,
          capturedAt: trustedAnchor.capturedAt,
          scale: 'padel-rating-grade-v1',
          source: 'CUP_CANONICAL',
        },
        trustedAnchor.individualRule,
      );
    }

    const uniqueParticipants = input.snapshot.participants.slice(0, input.snapshot.capacity);
    for (const participant of uniqueParticipants) {
      const userId = participantIds.get(participant.externalId);
      if (!userId) throw new Error('LEGACY_GAME_PARTICIPANT_MAPPING_MISSING');
      await client.query(
        `insert into games.participations (
           tenant_id, game_id, user_id, role, state, payment_state, joined_at, updated_at
         ) values ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6)`,
        [
          input.tenantId,
          gameId,
          userId,
          participant.externalId === input.snapshot.organizerExternalId ? 'ORGANIZER' : 'PLAYER',
          participant.paymentState,
          initialCreatedAt,
        ],
      );
    }

    await reconcileLifecycleCommands(client, {
      tenantId: input.tenantId,
      gameId,
      desiredLifecycleState: state,
      now: input.now,
    });

    const projectionEventId = randomUUID();
    const occurredAt = input.now.toISOString();
    const participantUserIds = uniqueParticipants
      .map((participant) => participantIds.get(participant.externalId))
      .filter((id): id is string => Boolean(id));
    const eventType =
      state === 'CANCELLED'
        ? 'game.cancelled.v1'
        : state === 'FINISHED'
          ? 'game.finished.v1'
          : state === 'IN_PROGRESS'
            ? 'game.started.v1'
            : 'game.scheduled.v1';
    const commonPayload = {
      gameId,
      aggregateRevision: '1',
      causationId: projectionEventId,
      actorUserId: null,
    };
    const payload =
      eventType === 'game.scheduled.v1'
        ? { ...commonPayload, organizerUserId }
        : eventType === 'game.cancelled.v1'
          ? { ...commonPayload, participantUserIds, reasonCode: 'OTHER' as const }
          : { ...commonPayload, participantUserIds };
    const event = gameDomainEventSchema.parse({
      id: projectionEventId,
      type: eventType,
      aggregateId: gameId,
      tenantId: input.tenantId,
      occurredAt,
      correlationId: input.correlationId,
      payload,
    });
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
    await client.query(
      `insert into audit.audit_log (
         tenant_id, actor_id, action, resource_type, resource_id, result,
         reason, correlation_id, new_value
       ) values ($1, null, 'GAME_IMPORTED_FROM_LEGACY_SNAPSHOT', 'GAME', $2,
                 'SUCCESS', 'READ_ONLY_LOCAL_CLONE', $3, $4::jsonb)`,
      [
        input.tenantId,
        gameId,
        input.correlationId,
        JSON.stringify({
          revision: 1,
          lifecycleState: state,
          visibility: input.snapshot.visibility,
          participantCount: uniqueParticipants.length,
        }),
      ],
    );
    return { outcome: 'imported', gameId, projectionEventId };
  });
}

function participantFingerprint(input: {
  readonly externalId: string;
  readonly role: 'ORGANIZER' | 'PLAYER';
  readonly paymentState: 'NOT_REQUIRED' | 'PAID';
}): string {
  return `${input.externalId}\u0000${input.role}\u0000${input.paymentState}`;
}

/** A player may have both a raw and a pseudonymous integration alias. The SQL join
 * locks each active participation but returns one row per alias; business comparisons and
 * audit counts must use one participation, resolved to the source's canonical player key.
 * Ambiguous aliases never authorize merging accounts or dropping a participant.
 */
function normalizeActiveParticipants(
  rows: readonly ActiveParticipantRow[],
  snapshot: LegacyGameImportSnapshot,
): readonly ActiveParticipantRow[] {
  const groups = new Map<string, { row: ActiveParticipantRow; aliases: Set<string> }>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (group) {
      if (
        group.row.user_id !== row.user_id ||
        group.row.role !== row.role ||
        group.row.payment_state !== row.payment_state
      )
        throw new Error('LEGACY_GAME_PARTICIPANT_ALIAS_CONFLICT');
      if (row.external_id) group.aliases.add(row.external_id);
    } else groups.set(row.id, { row, aliases: new Set(row.external_id ? [row.external_id] : []) });
  }
  const ownerBySourcePlayer = new Map<string, { userId: string; participationId: string }>();
  return [...groups.values()].map(({ row, aliases }) => {
    const matches = new Set(
      snapshot.participants
        .filter((p) =>
          canonicalAndAliases(p.externalId, p.externalAliases).some((alias) => aliases.has(alias)),
        )
        .map((p) => p.externalId),
    );
    if (matches.size > 1) throw new Error('LEGACY_GAME_PARTICIPANT_ALIAS_CONFLICT');
    const sourcePlayer = [...matches][0];
    if (sourcePlayer) {
      const owner = ownerBySourcePlayer.get(sourcePlayer);
      if (owner && (owner.userId !== row.user_id || owner.participationId !== row.id))
        throw new Error('LEGACY_GAME_PARTICIPANT_ALIAS_CONFLICT');
      ownerBySourcePlayer.set(sourcePlayer, { userId: row.user_id, participationId: row.id });
    }
    return { ...row, external_id: [...matches][0] ?? [...aliases].sort()[0] ?? null };
  });
}

function sameRoster(
  current: readonly ActiveParticipantRow[],
  snapshot: LegacyGameImportSnapshot,
): boolean {
  if (current.some((item) => !item.external_id)) return false;
  const currentRoster = current
    .map((item) =>
      participantFingerprint({
        externalId: item.external_id as string,
        role: item.role,
        paymentState: item.payment_state,
      }),
    )
    .sort();
  const sourceRoster = snapshot.participants
    .map((item) =>
      participantFingerprint({
        externalId: item.externalId,
        role: item.externalId === snapshot.organizerExternalId ? 'ORGANIZER' : 'PLAYER',
        paymentState: item.paymentState,
      }),
    )
    .sort();
  return (
    currentRoster.length === sourceRoster.length &&
    currentRoster.every((item, i) => item === sourceRoster[i])
  );
}

async function recordRosterConflict(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly gameId: string;
    readonly sourceExternalVersion: string;
    readonly currentRevision: number;
    readonly code:
      | 'LEGACY_GAME_ROSTER_BASELINE_MISMATCH'
      | 'LEGACY_GAME_ROSTER_LOCAL_REVISION_CHANGED'
      | 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL';
    readonly correlationId: string;
  },
): Promise<void> {
  await client.query(
    `insert into integration.legacy_game_roster_sync_state (
       tenant_id, game_id, source_external_version, last_synced_game_revision,
       mode, conflict_code, last_synced_at, updated_at
     ) values ($1, $2, $3, $4, 'CONFLICT', $5, now(), now())
     on conflict (tenant_id, game_id) do update set
       mode = 'CONFLICT', conflict_code = excluded.conflict_code,
       source_external_version = excluded.source_external_version,
       updated_at = now()`,
    [input.tenantId, input.gameId, input.sourceExternalVersion, input.currentRevision, input.code],
  );
  await client.query(
    `update integration.external_entity_map
        set sync_status = 'conflict', sync_error_code = $4, last_synced_at = now()
      where tenant_id = $1 and external_system = $2 and entity_type = 'game' and internal_id = $3`,
    [input.tenantId, EXTERNAL_SYSTEM, input.gameId, input.code],
  );
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id, result, reason, correlation_id,
       new_value
     ) values ($1, null, 'LEGACY_GAME_ROSTER_SYNC_QUARANTINED', 'GAME', $2,
               'CONFLICT', $3, $4, $5::jsonb)`,
    [
      input.tenantId,
      input.gameId,
      input.code,
      input.correlationId,
      JSON.stringify({ currentRevision: input.currentRevision }),
    ],
  );
}

async function synchronizeOne(
  pool: Pool,
  input: {
    readonly tenantId: string;
    readonly protectedGames?: readonly ProtectedLegacyGame[];
    readonly snapshot: LegacyGameImportSnapshot;
    readonly correlationId: string;
    readonly now: Date;
  },
): Promise<
  | { readonly outcome: 'synced'; readonly gameId: string; readonly projectionEventId: string }
  | { readonly outcome: 'bootstrapped' | 'unchanged' | 'conflict' | 'skipped' }
> {
  return withTenantTransaction(pool, input.tenantId, async (client) => {
    // Keep this marker in both legacy write paths before the database trigger begins consuming it.
    await client.query("select set_config('app.profile_level_history_origin', $1, true)", [
      EXTERNAL_SYSTEM,
    ]);
    const externalIds = canonicalAndAliases(
      input.snapshot.externalId,
      input.snapshot.externalAliases,
    );
    const mappings = await findMappings(client, input.tenantId, 'game', externalIds);
    if (
      await isProtectedLegacyGame(
        client,
        input.tenantId,
        externalIds,
        mappings,
        input.protectedGames,
      )
    ) {
      return { outcome: 'skipped' };
    }
    const mapping = mappings[0];
    if (!mapping) return { outcome: 'skipped' };
    const gameId = await canonicalRedirectTarget(client, input.tenantId, mapping.internal_id);
    const game = await queryOne<LegacyGameRow>(
      client,
      `select id, revision, organizer_user_id, lifecycle_state
         from games.games where tenant_id = $1 and id = $2 for update`,
      [input.tenantId, gameId],
    );
    if (!game || game.lifecycle_state !== 'SCHEDULED') return { outcome: 'skipped' };
    const currentRevision = Number(game.revision);
    const currentParticipants = await client.query<ActiveParticipantRow>(
      `select p.id, p.user_id, p.role, p.payment_state, player.external_id
         from games.participations p
         left join integration.external_entity_map player
           on player.tenant_id = p.tenant_id and player.external_system = $3
          and player.entity_type = 'game_player' and player.internal_id = p.user_id
          and player.sync_status = 'synced' and player.sync_error_code is null
        where p.tenant_id = $1 and p.game_id = $2 and p.state = 'ACTIVE'
        order by p.joined_at, p.id
        for update of p`,
      [input.tenantId, game.id, EXTERNAL_SYSTEM],
    );
    const state = await queryOne<RosterSyncStateRow>(
      client,
      `select source_external_version, last_synced_game_revision, mode, conflict_code
         from integration.legacy_game_roster_sync_state
        where tenant_id = $1 and game_id = $2 for update`,
      [input.tenantId, game.id],
    );
    if (state && state.mode !== 'MIRROR') return { outcome: 'conflict' };
    const participants = normalizeActiveParticipants(currentParticipants.rows, input.snapshot);
    if (!state) {
      // Never take ownership of an old imported game whose source has already drifted: an
      // operator must reconcile it explicitly. Fresh imports have matching fingerprints.
      if (
        mapping.external_version !== input.snapshot.externalVersion ||
        !sameRoster(participants, input.snapshot)
      ) {
        await recordRosterConflict(client, {
          tenantId: input.tenantId,
          gameId: game.id,
          sourceExternalVersion: input.snapshot.externalVersion,
          currentRevision,
          code: 'LEGACY_GAME_ROSTER_BASELINE_MISMATCH',
          correlationId: input.correlationId,
        });
        return { outcome: 'conflict' };
      }
      await client.query(
        `insert into integration.legacy_game_roster_sync_state (
           tenant_id, game_id, source_external_version, last_synced_game_revision, mode,
           conflict_code, last_synced_at, updated_at
         ) values ($1, $2, $3, $4, 'MIRROR', null, now(), now())`,
        [input.tenantId, game.id, input.snapshot.externalVersion, currentRevision],
      );
      return { outcome: 'bootstrapped' };
    }
    if (Number(state.last_synced_game_revision) !== currentRevision) {
      await recordRosterConflict(client, {
        tenantId: input.tenantId,
        gameId: game.id,
        sourceExternalVersion: input.snapshot.externalVersion,
        currentRevision,
        code: 'LEGACY_GAME_ROSTER_LOCAL_REVISION_CHANGED',
        correlationId: input.correlationId,
      });
      return { outcome: 'conflict' };
    }
    if (state.source_external_version === input.snapshot.externalVersion) {
      if (!sameRoster(participants, input.snapshot)) {
        await recordRosterConflict(client, {
          tenantId: input.tenantId,
          gameId: game.id,
          sourceExternalVersion: input.snapshot.externalVersion,
          currentRevision,
          code: 'LEGACY_GAME_ROSTER_BASELINE_MISMATCH',
          correlationId: input.correlationId,
        });
        return { outcome: 'conflict' };
      }
      // This is the actual bounded source read/reconciliation time, not a new card revision.
      await client.query(
        `update integration.legacy_game_roster_sync_state
          set last_synced_at = now(), updated_at = now()
        where tenant_id = $1 and game_id = $2 and mode = 'MIRROR'`,
        [input.tenantId, game.id],
      );
      await client.query(
        `update integration.external_entity_map
          set last_synced_at = now(), sync_status = 'synced', sync_error_code = null
        where tenant_id = $1 and external_system = $2 and entity_type = 'game'
          and internal_id = $3 and external_version = $4`,
        [input.tenantId, EXTERNAL_SYSTEM, game.id, input.snapshot.externalVersion],
      );
      return { outcome: 'unchanged' };
    }

    await applySourceRoster(client, {
      tenantId: input.tenantId,
      game,
      snapshot: input.snapshot,
      correlationId: input.correlationId,
      now: input.now,
      currentParticipants: participants,
      auditAction: 'GAME_PARTICIPANTS_SYNCED_FROM_LEGACY_SNAPSHOT',
      auditReason: 'MIRROR',
      stateWrite: 'mirror-only',
    });
    return { outcome: 'synced', gameId: game.id, projectionEventId: randomUUID() };
  });
}

/**
 * Applies one source roster to the canonical aggregate in a single transaction. `mirror-only` keeps
 * the existing mirror contract (the state row must already be `MIRROR`); `upsert` is the audited
 * repair path, where an operator has accepted the source roster for a quarantined game.
 */
async function readExactParticipations(
  client: PoolClient,
  tenantId: string,
  gameId: string,
  lock: boolean,
): Promise<readonly ExactRosterParticipation[]> {
  const result = await client.query<
    {
      id: string;
      user_id: string;
      role: string;
      state: string;
      payment_state: string;
    } & QueryResultRow
  >(
    `select id,user_id,role,state,payment_state from games.participations
      where tenant_id=$1 and game_id=$2 order by id${lock ? ' for update' : ''}`,
    [tenantId, gameId],
  );
  return exactRosterParticipations(
    result.rows.map((p) => [p.id, p.user_id, p.role, p.state, p.payment_state]),
  );
}

async function applySourceRoster(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly game: LegacyGameRow;
    readonly snapshot: LegacyGameImportSnapshot;
    readonly correlationId: string;
    readonly now: Date;
    readonly currentParticipants: readonly ActiveParticipantRow[];
    readonly auditAction: string;
    readonly auditReason: string;
    readonly stateWrite: 'mirror-only' | 'upsert';
    readonly verifiedParticipantUsers?: ReadonlyMap<string, string>;
    readonly playerMappingsSha256?: string;
    readonly exactReplacement?: {
      readonly before: readonly ExactRosterParticipation[];
      readonly retainedParticipationIdsSha256: string;
      readonly uiObservation?: LegacyGameUiObservationFence;
    };
  },
): Promise<{ readonly nextRevision: number; readonly activeParticipantCount: number }> {
  const sourceUsers = new Map<
    string,
    { userId: string; participant: LegacyGameImportParticipant }
  >();
  for (const participant of input.snapshot.participants) {
    const verifiedUser = input.verifiedParticipantUsers?.get(participant.externalId);
    if (input.verifiedParticipantUsers && !verifiedUser)
      throw new Error('LEGACY_GAME_EXACT_REPAIR_IDENTITY');
    sourceUsers.set(participant.externalId, {
      userId:
        verifiedUser ??
        (await resolvePlayer(
          client,
          input.tenantId,
          participant,
          input.snapshot.externalVersion,
          undefined,
          undefined,
          undefined,
          input.stateWrite === 'upsert',
        )),
      participant,
    });
  }
  if (
    sourceUsers.size !== input.snapshot.participants.length ||
    new Set([...sourceUsers.values()].map((item) => item.userId)).size !== sourceUsers.size
  )
    throw new Error('LEGACY_GAME_PARTICIPANT_ALIAS_CONFLICT');
  const organizer = sourceUsers.get(input.snapshot.organizerExternalId);
  if (!organizer) throw new Error('LEGACY_GAME_ORGANIZER_MAPPING_MISSING');
  const sourceByUserId = new Map(
    [...sourceUsers.values()].map((item) => [item.userId, item.participant]),
  );
  const activeByUserId = new Map(input.currentParticipants.map((item) => [item.user_id, item]));
  for (const participant of input.currentParticipants) {
    if (sourceByUserId.has(participant.user_id)) continue;
    await client.query(
      `update games.participations
          set state = 'LEFT', left_at = $4, updated_at = $4
        where tenant_id = $1 and game_id = $2 and id = $3 and state = 'ACTIVE'`,
      [input.tenantId, input.game.id, participant.id, input.now.toISOString()],
    );
  }
  // The partial unique organizer index requires demoting a previous organizer before a new
  // organizer can be promoted in the same mirror transaction.
  await client.query(
    `update games.participations set role = 'PLAYER', updated_at = $4
      where tenant_id = $1 and game_id = $2 and user_id <> $3
        and state = 'ACTIVE' and role = 'ORGANIZER'`,
    [input.tenantId, input.game.id, organizer.userId, input.now.toISOString()],
  );
  for (const { userId, participant } of sourceUsers.values()) {
    const current = activeByUserId.get(userId);
    const role: 'ORGANIZER' | 'PLAYER' =
      participant.externalId === input.snapshot.organizerExternalId ? 'ORGANIZER' : 'PLAYER';
    if (!current) {
      await client.query(
        `insert into games.participations (
           tenant_id, game_id, user_id, role, state, payment_state, joined_at, updated_at
         ) values ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6)`,
        [
          input.tenantId,
          input.game.id,
          userId,
          role,
          participant.paymentState,
          input.now.toISOString(),
        ],
      );
    } else {
      await client.query(
        `update games.participations set role = $4, payment_state = $5, updated_at = $6
          where tenant_id = $1 and game_id = $2 and id = $3`,
        [
          input.tenantId,
          input.game.id,
          current.id,
          role,
          participant.paymentState,
          input.now.toISOString(),
        ],
      );
    }
  }
  const updatedGame = await queryOne<{ revision: string | number }>(
    client,
    `update games.games
        set organizer_user_id = $3, revision = revision + 1, updated_at = $4
      where tenant_id = $1 and id = $2
      returning revision`,
    [input.tenantId, input.game.id, organizer.userId, input.now.toISOString()],
  );
  if (!updatedGame) throw new Error('LEGACY_GAME_ROSTER_GAME_UPDATE_FAILED');
  const nextRevision = Number(updatedGame.revision);
  await client.query(
    `update integration.external_entity_map
        set external_version = $5, last_synced_at = now(), sync_status = 'synced', sync_error_code = null
      where tenant_id = $1 and external_system = $2 and entity_type = 'game' and internal_id = $3
        and external_id = $4`,
    [
      input.tenantId,
      EXTERNAL_SYSTEM,
      input.game.id,
      input.snapshot.externalId,
      input.snapshot.externalVersion,
    ],
  );
  if (input.stateWrite === 'upsert') {
    await client.query(
      `insert into integration.legacy_game_roster_sync_state (
         tenant_id, game_id, source_external_version, last_synced_game_revision, mode,
         conflict_code, last_synced_at, updated_at
       ) values ($1, $2, $3, $4, 'MIRROR', null, now(), now())
       on conflict (tenant_id, game_id) do update set
         source_external_version = excluded.source_external_version,
         last_synced_game_revision = excluded.last_synced_game_revision,
         mode = 'MIRROR', conflict_code = null, last_synced_at = now(), updated_at = now()`,
      [input.tenantId, input.game.id, input.snapshot.externalVersion, nextRevision],
    );
  } else {
    await client.query(
      `update integration.legacy_game_roster_sync_state
          set source_external_version = $3, last_synced_game_revision = $4,
              last_synced_at = now(), updated_at = now()
        where tenant_id = $1 and game_id = $2 and mode = 'MIRROR'`,
      [input.tenantId, input.game.id, input.snapshot.externalVersion, nextRevision],
    );
  }
  const projectionEventId = randomUUID();
  let replacementAudit: Record<string, unknown> | undefined;
  if (input.exactReplacement) {
    const after = await readExactParticipations(client, input.tenantId, input.game.id, false);
    const byId = new Map(after.map((p) => [p[0], p]));
    const retired = input.exactReplacement.before.filter(
      (p) => p[3] === 'ACTIVE' && !sourceByUserId.has(p[1]),
    );
    for (const before of input.exactReplacement.before) {
      const actual = byId.get(before[0]);
      const expectedState = retired.some((p) => p[0] === before[0]) ? 'LEFT' : before[3];
      if (
        !actual ||
        actual[1] !== before[1] ||
        actual[4] !== before[4] ||
        actual[3] !== expectedState ||
        (expectedState === 'LEFT' && actual[2] !== before[2]) ||
        (before[3] !== 'ACTIVE' && actual[2] !== before[2])
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_RETENTION');
    }
    replacementAudit = {
      participationsBeforeSha256: exactRosterValueSha256(input.exactReplacement.before),
      participationsAfterSha256: exactRosterValueSha256(after),
      retainedParticipationIdsSha256: input.exactReplacement.retainedParticipationIdsSha256,
      retainedParticipationCount: retired.length,
      retainedPaidParticipationCount: retired.filter((p) => p[4] === 'PAID').length,
      ...(input.exactReplacement.uiObservation
        ? { uiObservation: input.exactReplacement.uiObservation }
        : {}),
    };
  }
  const event = gameDomainEventSchema.parse({
    id: projectionEventId,
    type: 'game.scheduled.v1',
    aggregateId: input.game.id,
    tenantId: input.tenantId,
    occurredAt: input.now.toISOString(),
    correlationId: input.correlationId,
    payload: {
      gameId: input.game.id,
      aggregateRevision: String(nextRevision),
      causationId: projectionEventId,
      actorUserId: null,
      organizerUserId: organizer.userId,
    },
  });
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
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id, result, reason, correlation_id,
       old_value, new_value
     ) values ($1, null, $2, 'GAME', $3,
               'SUCCESS', $4, $5, $6::jsonb, $7::jsonb)`,
    [
      input.tenantId,
      input.auditAction,
      input.game.id,
      input.auditReason,
      input.correlationId,
      JSON.stringify({ activeParticipantCount: input.currentParticipants.length }),
      JSON.stringify({
        activeParticipantCount: sourceUsers.size,
        revision: nextRevision,
        ...(input.playerMappingsSha256 ? { playerMappingsSha256: input.playerMappingsSha256 } : {}),
        ...(replacementAudit ? { replacement: replacementAudit } : {}),
      }),
    ],
  );
  return { nextRevision, activeParticipantCount: sourceUsers.size };
}

/**
 * Audited repair for a quarantined roster. It never takes ownership silently: the operator decides
 * whether a repair may move a local participant to `LEFT`. With `allowLocalRemovals: false` a game
 * whose source omits an active local participant stays quarantined and is reported instead.
 */
async function rebaselineOne(
  pool: Pool,
  input: {
    readonly tenantId: string;
    readonly snapshot: LegacyGameImportSnapshot;
    readonly correlationId: string;
    readonly now: Date;
    readonly allowLocalRemovals: boolean;
    readonly expected?: LegacyGameExactRepairFence;
  },
): Promise<
  | { readonly outcome: 'rebaselined'; readonly gameId: string }
  | {
      readonly outcome: 'deferred';
      readonly gameId: string;
      readonly code: 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL';
      readonly removableParticipantCount: number;
    }
  | { readonly outcome: 'skipped' }
> {
  return withTenantTransaction(pool, input.tenantId, async (client) => {
    if (input.expected?.replacement?.uiObservation) {
      // One-operation exclusion covers absent mappings, including writers that do not use the
      // provider advisory lock and a different client UUID claiming the same existing user.
      // Ordinary SELECT remains available. Never wait table->advisory: auth uses the reverse order.
      await client.query('lock table integration.external_entity_map in exclusive mode nowait');
      const acquire = async (key: string): Promise<void> => {
        const locked = await queryOne<{ locked: boolean } & QueryResultRow>(
          client,
          'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked',
          [key],
        );
        if (locked?.locked !== true) throw new Error('LEGACY_GAME_UI_OBSERVATION_WRITER_BUSY');
      };
      await acquire(`legacy-game-import:${input.tenantId}`);
      const clients = [
        ...new Set(
          input.snapshot.participants
            .flatMap((p) => canonicalAndAliases(p.externalId, p.externalAliases))
            .filter((a) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(a)),
        ),
      ].sort();
      if (clients.length !== 4) throw new Error('LEGACY_GAME_UI_OBSERVATION_IDENTITY');
      for (const id of clients) await acquire(`${input.tenantId}\u001fVIVA\u001f${id}`);
    }
    await client.query("select set_config('app.profile_level_history_origin', $1, true)", [
      EXTERNAL_SYSTEM,
    ]);
    const mappings = await findMappings(
      client,
      input.tenantId,
      'game',
      canonicalAndAliases(input.snapshot.externalId, input.snapshot.externalAliases),
    );
    const mapping = mappings[0];
    if (!mapping) return { outcome: 'skipped' as const };
    if (
      input.expected?.replacement &&
      mappings.some((m) => m.internal_id !== input.expected!.gameId)
    )
      throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
    const gameId = await canonicalRedirectTarget(client, input.tenantId, mapping.internal_id);
    const finishedFence = input.expected?.replacement?.uiObservation?.finishedUnscored;
    const finished = finishedFence
      ? await readFinishedUnscoredUiPreimage(client, {
          tenantId: input.tenantId,
          gameId: gameId,
          lock: true,
        })
      : undefined;
    if (finished && finished.sha256 !== finishedFence!.preimageSha256)
      throw new Error('LEGACY_GAME_UI_FINISHED_PREIMAGE_DRIFT');
    const game = await queryOne<
      LegacyGameRow & {
        starts_at: Date | string;
        ends_at: Date | string;
        capacity: number;
        before_start: boolean;
      }
    >(
      client,
      `select id, revision, organizer_user_id, lifecycle_state, starts_at, ends_at, capacity, starts_at > clock_timestamp() as before_start
         from games.games where tenant_id = $1 and id = $2 for update`,
      [input.tenantId, gameId],
    );
    if (!game || game.lifecycle_state !== (finished ? 'FINISHED' : 'SCHEDULED'))
      return { outcome: 'skipped' as const };
    const state = await queryOne<RosterSyncStateRow>(
      client,
      `select source_external_version, last_synced_game_revision, mode, conflict_code
         from integration.legacy_game_roster_sync_state
        where tenant_id = $1 and game_id = $2 for update`,
      [input.tenantId, game.id],
    );
    if (
      input.expected &&
      (input.expected.gameId !== game.id ||
        input.expected.revision !== Number(game.revision) ||
        input.expected.sourceVersion !== input.snapshot.externalVersion ||
        input.expected.syncSourceVersion !== state?.source_external_version)
    )
      throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
    // Only a quarantined game is repaired here; mirror-owned and never-seen games keep their own path.
    if (
      state?.mode !== 'CONFLICT' ||
      (state.conflict_code !== 'LEGACY_GAME_ROSTER_BASELINE_MISMATCH' &&
        !(
          input.allowLocalRemovals &&
          state.conflict_code === 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL'
        )) ||
      Number(state.last_synced_game_revision) + (finished ? 2 : 0) !== Number(game.revision) ||
      input.snapshot.cancelled
    )
      return { outcome: 'skipped' as const };
    let verifiedParticipantUsers: ReadonlyMap<string, string> | undefined;
    let replacementBefore: readonly ExactRosterParticipation[] | undefined;
    if (input.expected) {
      const aliasIds = [
        ...new Set(
          input.snapshot.participants.flatMap((p) =>
            canonicalAndAliases(p.externalId, p.externalAliases),
          ),
        ),
      ].sort();
      const mappingRows = await client.query<LegacyGameExactPlayerMapping & QueryResultRow>(
        `select external_id,internal_id,sync_status,sync_error_code from integration.external_entity_map
          where tenant_id=$1 and external_system='LK_LEGACY_SNAPSHOT' and entity_type='game_player'
            and external_id=any($2::text[]) order by external_id for update`,
        [input.tenantId, aliasIds],
      );
      const identity = attestExactRosterPlayerMappings(input.snapshot, mappingRows.rows);
      if (identity.sha256 !== input.expected.playerMappingsSha256)
        throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
      const bindings = await client.query<
        { source_player_association_id: string; user_id: string } & QueryResultRow
      >(
        `select source_player_association_id,user_id from integration.legacy_game_player_bindings
          where tenant_id=$1 and source_player_association_id=any($2::text[]) for update`,
        [input.tenantId, aliasIds],
      );
      const ownerByAlias = new Map(
        mappingRows.rows.map((row) => [row.external_id, row.internal_id]),
      );
      if (
        bindings.rows.some(
          (row) => ownerByAlias.get(row.source_player_association_id) !== row.user_id,
        )
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
      verifiedParticipantUsers = identity.users;
      if (input.expected.replacement) {
        if (input.expected.replacement.uiObservation) {
          const binding = await readExactRosterUiIdentityPreimage(client, {
            tenantId: input.tenantId,
            gameId: game.id,
            source: input.snapshot,
            mappings: mappingRows.rows,
            lock: true,
          });
          if (
            binding.legacySourceIdentityPreimageSha256 !==
              input.expected.replacement.uiObservation.legacySourceIdentityPreimageSha256 ||
            binding.exerciseMappingSha256 !==
              input.expected.replacement.uiObservation.exerciseMappingSha256
          )
            throw new Error('LEGACY_GAME_UI_OBSERVATION_IDENTITY_DRIFT');
        }
        const ids = [...new Set(identity.users.values())].sort();
        const accounts = await client.query<{ id: string } & QueryResultRow>(
          "select id from identity.users where tenant_id=$1 and id=any($2::uuid[]) and status='ACTIVE' order by id for share",
          [input.tenantId, ids],
        );
        const profiles = await client.query<{ user_id: string } & QueryResultRow>(
          'select user_id from profile.user_summaries where tenant_id=$1 and user_id=any($2::uuid[]) order by user_id for share',
          [input.tenantId, ids],
        );
        if (accounts.rows.length !== ids.length || profiles.rows.length !== ids.length)
          throw new Error('LEGACY_GAME_EXACT_REPAIR_IDENTITY');
        if (
          (!finished && game.before_start !== true) ||
          input.snapshot.participants.length < 1 ||
          input.snapshot.participants.length > input.snapshot.capacity ||
          input.snapshot.capacity !== Number(game.capacity) ||
          Date.parse(input.snapshot.startsAt) !== new Date(game.starts_at).getTime() ||
          Date.parse(input.snapshot.endsAt) !== new Date(game.ends_at).getTime()
        )
          throw new Error('LEGACY_GAME_EXACT_REPAIR_SCHEDULE');
        const reservations = await client.query(
          "select id from games.seat_reservations where tenant_id=$1 and game_id=$2 and state='ACTIVE' limit 1 for update",
          [input.tenantId, game.id],
        );
        const waitlist = await client.query(
          "select id from games.waitlist_entries where tenant_id=$1 and game_id=$2 and state='ACTIVE' limit 1 for update",
          [input.tenantId, game.id],
        );
        if (reservations.rows.length || waitlist.rows.length)
          throw new Error('LEGACY_GAME_EXACT_REPAIR_PENDING_CAPACITY');
        replacementBefore = await readExactParticipations(client, input.tenantId, game.id, true);
        if (
          exactRosterValueSha256(replacementBefore) !==
          input.expected.replacement.participationsSha256
        )
          throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
      }
    }
    const currentParticipants = await client.query<ActiveParticipantRow>(
      `select p.id, p.user_id, p.role, p.payment_state, player.external_id
         from games.participations p
         left join integration.external_entity_map player
           on player.tenant_id = p.tenant_id and player.external_system = $3
          and player.entity_type = 'game_player' and player.internal_id = p.user_id
          and player.sync_status = 'synced' and player.sync_error_code is null
        where p.tenant_id = $1 and p.game_id = $2 and p.state = 'ACTIVE'
        order by p.joined_at, p.id
        for update of p`,
      [input.tenantId, game.id, EXTERNAL_SYSTEM],
    );
    const participants = normalizeActiveParticipants(currentParticipants.rows, input.snapshot);
    const sourceExternalIds = new Set(input.snapshot.participants.map((item) => item.externalId));
    // No identity/profile/mapping writes are allowed before the no-removal decision.
    const removable = participants.filter(
      (participant) => !participant.external_id || !sourceExternalIds.has(participant.external_id),
    );
    let writeAt = input.now;
    if (input.expected?.replacement) {
      const retainedIds = removable.map((p) => p.id).sort();
      if (
        !retainedIds.length ||
        exactRosterValueSha256(retainedIds) !==
          input.expected.replacement.retainedParticipationIdsSha256
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_DRIFT');
      const payments = new Map(
        input.snapshot.participants.map((p) => [
          verifiedParticipantUsers!.get(p.externalId),
          p.paymentState,
        ]),
      );
      if (
        input.snapshot.participants.some(
          (p) => !['PAID', 'NOT_REQUIRED'].includes(p.paymentState),
        ) ||
        participants.some(
          (p) =>
            !['PAID', 'NOT_REQUIRED'].includes(p.payment_state) ||
            (payments.has(p.user_id) && payments.get(p.user_id) !== p.payment_state),
        )
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_PAYMENT_STATE');
    }
    if (removable.length > 0 && !input.allowLocalRemovals) {
      await recordRosterConflict(client, {
        tenantId: input.tenantId,
        gameId: game.id,
        sourceExternalVersion: input.snapshot.externalVersion,
        currentRevision: Number(game.revision),
        code: 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL',
        correlationId: input.correlationId,
      });
      return {
        outcome: 'deferred' as const,
        gameId: game.id,
        code: 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL' as const,
        removableParticipantCount: removable.length,
      };
    }
    if (input.expected?.replacement) {
      const timing = await queryOne<{ checked_at: Date } & QueryResultRow>(
        client,
        'select clock_timestamp() as checked_at',
      );
      let checkedAt = timing ? new Date(timing.checked_at) : new Date(NaN);
      if (
        !Number.isFinite(checkedAt.getTime()) ||
        (!finished && checkedAt.getTime() >= new Date(game.starts_at).getTime())
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_SCHEDULE');
      if (finished) {
        const phase = await readFinishedUnscoredUiPreimage(client, {
          tenantId: input.tenantId,
          gameId: game.id,
          lock: false,
        });
        if (phase.sha256 !== finished.sha256)
          throw new Error('LEGACY_GAME_UI_FINISHED_PREIMAGE_DRIFT');
        checkedAt = phase.checkedAt;
      }
      const proof = input.expected.replacement.uiObservation;
      if (
        proof &&
        (checkedAt.getTime() < Date.parse(proof.capturedAt) ||
          checkedAt.getTime() < Date.parse(proof.reviewedAt) ||
          checkedAt.getTime() > Date.parse(proof.expiresAt))
      )
        throw new Error('LEGACY_GAME_UI_OBSERVATION_EXPIRED');
      if (proof) writeAt = checkedAt;
    }
    await applySourceRoster(client, {
      tenantId: input.tenantId,
      game,
      snapshot: input.snapshot,
      correlationId: input.correlationId,
      now: writeAt,
      currentParticipants: participants,
      auditAction: 'GAME_PARTICIPANTS_REBASELINED_FROM_LEGACY_SNAPSHOT',
      auditReason: input.expected?.replacement
        ? 'OPERATOR_EXACT_SOURCE_REPLACEMENT'
        : input.allowLocalRemovals
          ? 'OPERATOR_REPAIR_WITH_LOCAL_REMOVALS'
          : 'OPERATOR_REPAIR_ADDITIVE',
      stateWrite: 'upsert',
      ...(verifiedParticipantUsers
        ? { verifiedParticipantUsers, playerMappingsSha256: input.expected!.playerMappingsSha256 }
        : {}),
      ...(replacementBefore && input.expected?.replacement
        ? {
            exactReplacement: {
              before: replacementBefore,
              retainedParticipationIdsSha256:
                input.expected.replacement.retainedParticipationIdsSha256,
              ...(input.expected.replacement.uiObservation
                ? { uiObservation: input.expected.replacement.uiObservation }
                : {}),
            },
          }
        : {}),
    });
    return { outcome: 'rebaselined' as const, gameId: game.id };
  });
}

export function createLegacyGameImportRepository(
  pool: Pool,
  scope?: { readonly tenantKey: string; readonly games: readonly ProtectedLegacyGame[] },
): LegacyGameImportRepository {
  return {
    resolveVivaProfileExternalId(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<{ readonly external_id: string } & QueryResultRow>(
          client,
          `select external_id
             from integration.external_entity_map
            where tenant_id = $1 and external_system = 'VIVA'
              and entity_type = 'viva_profile' and internal_id = $2
            order by last_synced_at desc
            limit 1`,
          [input.tenantId, input.userId],
        );
        return row?.external_id;
      });
    },

    resolveViewerPhoneE164(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<{ readonly phone_e164: string | null } & QueryResultRow>(
          client,
          `select phone_e164
             from profile.user_summaries
            where tenant_id = $1 and user_id = $2`,
          [input.tenantId, input.userId],
        );
        return row?.phone_e164 ?? undefined;
      });
    },

    async refreshVivaExerciseGameLifecycles(input) {
      const vivaExerciseAssociationIds = [
        ...new Set(input.vivaExerciseAssociationIds.map((id) => id.trim())),
      ]
        .filter(Boolean)
        .slice(0, 100);
      if (vivaExerciseAssociationIds.length === 0) return [];
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const candidates = await client.query<AssociatedLifecycleGameRow>(
          `with candidate_ids as (
             select distinct coalesce(redirect.target_game_id, mapping.internal_id) as game_id
               from integration.external_entity_map mapping
               left join integration.legacy_game_merge_redirects redirect
                 on redirect.tenant_id = mapping.tenant_id
                and redirect.source_game_id = mapping.internal_id
              where mapping.tenant_id = $1 and mapping.external_system = $2
                and mapping.entity_type = 'exercise'
                and mapping.external_id = any($3::text[])
           )
           select game.id, game.revision, game.lifecycle_state, game.starts_at, game.ends_at
             from candidate_ids
             join games.games game
               on game.tenant_id = $1 and game.id = candidate_ids.game_id
            where game.lifecycle_state in ('SCHEDULED', 'IN_PROGRESS')
              and game.starts_at <= $4::timestamptz
            order by game.starts_at, game.id
            for update of game`,
          [
            input.tenantId,
            VIVA_EXTERNAL_SYSTEM,
            vivaExerciseAssociationIds,
            input.now.toISOString(),
          ],
        );
        const refreshed: { gameId: string; projectionEventId: string }[] = [];
        for (const candidate of candidates.rows) {
          const desiredLifecycleState =
            (candidate.ends_at instanceof Date
              ? candidate.ends_at.getTime()
              : Date.parse(candidate.ends_at)) <= input.now.getTime()
              ? ('FINISHED' as const)
              : ('IN_PROGRESS' as const);
          if (candidate.lifecycle_state === desiredLifecycleState) continue;
          const updated = await queryOne<{ readonly revision: string | number } & QueryResultRow>(
            client,
            `update games.games
                set lifecycle_state = $3,
                    result_state = case
                      when $3 = 'FINISHED' and result_state = 'NOT_AVAILABLE'
                        then 'AWAITING_SUBMISSION'
                      else result_state
                    end,
                    started_at = coalesce(started_at, starts_at),
                    finished_at = case
                      when $3 = 'FINISHED' then coalesce(finished_at, ends_at)
                      else finished_at
                    end,
                    revision = revision + 1,
                    updated_at = $4::timestamptz
              where tenant_id = $1 and id = $2
                and lifecycle_state = $5
              returning revision`,
            [
              input.tenantId,
              candidate.id,
              desiredLifecycleState,
              input.now.toISOString(),
              candidate.lifecycle_state,
            ],
          );
          if (!updated) continue;
          const participants = await client.query<{ readonly user_id: string } & QueryResultRow>(
            `select user_id
               from games.participations
              where tenant_id = $1 and game_id = $2 and state = 'ACTIVE'
              order by joined_at, id`,
            [input.tenantId, candidate.id],
          );
          const projectionEventId = randomUUID();
          const event = gameDomainEventSchema.parse({
            id: projectionEventId,
            type: desiredLifecycleState === 'FINISHED' ? 'game.finished.v1' : 'game.started.v1',
            aggregateId: candidate.id,
            tenantId: input.tenantId,
            occurredAt: input.now.toISOString(),
            correlationId: input.correlationId,
            payload: {
              gameId: candidate.id,
              aggregateRevision: String(updated.revision),
              causationId: projectionEventId,
              actorUserId: null,
              participantUserIds: participants.rows.map((row) => row.user_id),
            },
          });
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
          await client.query(
            `insert into audit.audit_log (
               tenant_id, actor_id, action, resource_type, resource_id, result,
               reason, correlation_id, new_value
             ) values ($1, null, 'VIVA_HISTORY_GAME_LIFECYCLE_REFRESHED', 'GAME', $2,
                       'SUCCESS', 'FRESH_VIVA_EXERCISE_ASSOCIATION', $3, $4::jsonb)`,
            [
              input.tenantId,
              candidate.id,
              input.correlationId,
              JSON.stringify({
                revision: Number(updated.revision),
                lifecycleState: desiredLifecycleState,
              }),
            ],
          );
          await reconcileLifecycleCommands(client, {
            tenantId: input.tenantId,
            gameId: candidate.id,
            desiredLifecycleState,
            now: input.now,
          });
          refreshed.push({ gameId: candidate.id, projectionEventId });
        }
        return refreshed;
      });
    },

    async importSnapshots(input) {
      const tenant = (
        await pool.query<TenantRow>(
          `select id from identity.tenants where tenant_key = $1 and active = true`,
          [input.tenantKey],
        )
      ).rows[0];
      if (!tenant) throw new Error('LEGACY_GAME_IMPORT_TENANT_NOT_FOUND');
      if (!input.correlationId.trim() || input.correlationId.length < 8) {
        throw new Error('LEGACY_GAME_IMPORT_CORRELATION_ID_INVALID');
      }
      const imported: { gameId: string; projectionEventId: string }[] = [];
      const existing: { gameId: string; projectionEventId: string }[] = [];
      const conflicts: LegacyGameImportConflict[] = [];
      const participantUserBindings = new Map<
        string,
        {
          readonly userId: string;
          readonly proofKind: 'VIVA_PROFILE' | 'VIEWER_PHONE';
          readonly sourcePlayerAssociationId?: string;
        }
      >();
      for (const binding of input.participantUserBindings ?? []) {
        const previous = participantUserBindings.get(binding.externalId);
        if (previous && previous.userId !== binding.userId) {
          throw new Error('LEGACY_GAME_PARTICIPANT_USER_BINDING_CONFLICT');
        }
        participantUserBindings.set(binding.externalId, {
          userId: binding.userId,
          proofKind: binding.proofKind ?? 'VIVA_PROFILE',
          ...(binding.sourcePlayerAssociationId
            ? { sourcePlayerAssociationId: binding.sourcePlayerAssociationId }
            : {}),
        });
      }
      const anchors = new Map<string, LegacyGameCreateAnchorObservation | null>();
      for (const observation of input.trustedCreateAnchors ?? []) {
        anchors.set(
          observation.externalId,
          anchors.has(observation.externalId) ? null : observation,
        );
      }
      const organizers = new Map<string, LegacyGameOrganizerObservation | null>();
      for (const observation of input.trustedOrganizers ?? []) {
        organizers.set(
          observation.externalId,
          organizers.has(observation.externalId) ? null : observation,
        );
      }
      let skipped = 0;
      for (const snapshot of input.snapshots) {
        const trustedCreateAnchor = anchors.get(snapshot.externalId);
        const trustedOrganizer = organizers.get(snapshot.externalId);
        const result = await importOne(pool, {
          tenantId: tenant.id,
          snapshot,
          ...(scope?.tenantKey === input.tenantKey ? { protectedGames: scope.games } : {}),
          ...(trustedCreateAnchor ? { trustedCreateAnchor } : {}),
          ...(trustedOrganizer ? { trustedOrganizer } : {}),
          correlationId: input.correlationId,
          now: input.now ?? new Date(),
          participantUserBindings,
        });
        if (result.outcome === 'protected') {
          skipped += 1;
          continue;
        }
        if (result.outcome === 'conflict') {
          conflicts.push(result.conflict);
          continue;
        }
        const target = { gameId: result.gameId, projectionEventId: result.projectionEventId };
        if (result.outcome === 'imported') imported.push(target);
        else {
          existing.push(target);
          skipped += 1;
        }
      }
      return {
        tenantId: tenant.id,
        imported,
        existing,
        skipped,
        ...(conflicts.length ? { conflicts } : {}),
      };
    },

    async synchronizeParticipants(input) {
      const tenant = (
        await pool.query<TenantRow>(
          `select id from identity.tenants where tenant_key = $1 and active = true`,
          [input.tenantKey],
        )
      ).rows[0];
      if (!tenant) throw new Error('LEGACY_GAME_IMPORT_TENANT_NOT_FOUND');
      if (!input.correlationId.trim() || input.correlationId.length < 8) {
        throw new Error('LEGACY_GAME_IMPORT_CORRELATION_ID_INVALID');
      }
      const synced: { gameId: string; projectionEventId: string }[] = [];
      let bootstrapped = 0;
      let unchanged = 0;
      let conflicts = 0;
      let skipped = 0;
      for (const snapshot of input.snapshots) {
        const result = await synchronizeOne(pool, {
          tenantId: tenant.id,
          snapshot,
          ...(scope?.tenantKey === input.tenantKey ? { protectedGames: scope.games } : {}),
          correlationId: input.correlationId,
          now: input.now ?? new Date(),
        });
        if (result.outcome === 'synced') synced.push(result);
        else if (result.outcome === 'bootstrapped') bootstrapped += 1;
        else if (result.outcome === 'unchanged') unchanged += 1;
        else if (result.outcome === 'conflict') conflicts += 1;
        else skipped += 1;
      }
      return { tenantId: tenant.id, synced, bootstrapped, unchanged, conflicts, skipped };
    },

    async rebaselineParticipants(input) {
      if (
        input.expected &&
        (input.snapshots.length !== 1 ||
          (input.allowLocalRemovals === true) !== Boolean(input.expected.replacement) ||
          (input.expected.replacement &&
            (Object.keys(input.expected.replacement).sort().join(',') !==
              (input.expected.replacement.uiObservation
                ? 'participationsSha256,retainedParticipationIdsSha256,uiObservation'
                : 'participationsSha256,retainedParticipationIdsSha256') ||
              !/^[a-f0-9]{64}$/.test(input.expected.replacement.participationsSha256) ||
              !/^[a-f0-9]{64}$/.test(input.expected.replacement.retainedParticipationIdsSha256))))
      )
        throw new Error('LEGACY_GAME_EXACT_REPAIR_SCOPE');
      const ui = input.expected?.replacement?.uiObservation;
      if (ui) {
        const fields = [
          'policy',
          'originAuthenticated',
          'proofSha256',
          'reviewSha256',
          'captureSetSha256',
          'observationSetSha256',
          'sourceObservationSha256',
          'legacySourceIdentityPreimageSha256',
          'exerciseMappingSha256',
          'capturedAt',
          'reviewedAt',
          'expiresAt',
          ...(ui.finishedUnscored ? ['finishedUnscored'] : []),
        ].sort();
        if (
          Object.keys(ui).sort().join(',') !== fields.join(',') ||
          ui.policy !== 'OPERATOR_REVIEWED_VIVA_UI_SUBSCRIPTION_OBSERVATION_V1' ||
          ui.originAuthenticated !== false ||
          (ui.finishedUnscored !== undefined &&
            (Object.keys(ui.finishedUnscored).sort().join(',') !== 'policy,preimageSha256' ||
              ui.finishedUnscored.policy !== 'EXACT_UI_PROOF_FINISHED_UNSCORED' ||
              !/^[a-f0-9]{64}$/.test(ui.finishedUnscored.preimageSha256))) ||
          fields
            .filter((k) => k.endsWith('Sha256'))
            .some(
              (k) => !/^[a-f0-9]{64}$/.test(ui[k as keyof LegacyGameUiObservationFence] as string),
            ) ||
          !Number.isFinite(Date.parse(ui.capturedAt)) ||
          !Number.isFinite(Date.parse(ui.reviewedAt)) ||
          !Number.isFinite(Date.parse(ui.expiresAt)) ||
          Date.parse(ui.expiresAt) <= Date.parse(ui.capturedAt) ||
          Date.parse(ui.reviewedAt) < Date.parse(ui.capturedAt) ||
          Date.parse(ui.reviewedAt) > Date.parse(ui.expiresAt) ||
          Date.parse(ui.expiresAt) - Date.parse(ui.capturedAt) > 900000
        )
          throw new Error('LEGACY_GAME_UI_OBSERVATION_SCOPE');
      }

      const tenant = (
        await pool.query<TenantRow>(
          `select id from identity.tenants where tenant_key = $1 and active = true`,
          [input.tenantKey],
        )
      ).rows[0];
      if (!tenant) throw new Error('LEGACY_GAME_IMPORT_TENANT_NOT_FOUND');
      if (!input.correlationId.trim() || input.correlationId.length < 8) {
        throw new Error('LEGACY_GAME_IMPORT_CORRELATION_ID_INVALID');
      }
      const rebaselined: { gameId: string; externalId: string }[] = [];
      const deferred: {
        gameId: string;
        externalId: string;
        code: 'LEGACY_GAME_ROSTER_REPAIR_REQUIRES_LOCAL_REMOVAL';
        removableParticipantCount: number;
      }[] = [];
      let skipped = 0;
      for (const snapshot of input.snapshots) {
        const result = await rebaselineOne(pool, {
          tenantId: tenant.id,
          snapshot,
          correlationId: input.correlationId,
          now: input.now ?? new Date(),
          allowLocalRemovals: input.allowLocalRemovals === true,
          ...(input.expected ? { expected: input.expected } : {}),
        });
        if (result.outcome === 'rebaselined') {
          rebaselined.push({ gameId: result.gameId, externalId: snapshot.externalId });
        } else if (result.outcome === 'deferred') {
          deferred.push({
            gameId: result.gameId,
            externalId: snapshot.externalId,
            code: result.code,
            removableParticipantCount: result.removableParticipantCount,
          });
        } else {
          skipped += 1;
        }
      }
      return { tenantId: tenant.id, rebaselined, deferred, skipped };
    },
  };
}
