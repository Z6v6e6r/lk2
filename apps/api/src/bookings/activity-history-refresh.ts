import { createHash } from 'node:crypto';

import type {
  ActivityHistoryRepository,
  ActivityHistorySyncState,
  PersistActivityHistoryItemInput,
  PersistActivityHistorySyncInput,
} from '@phub/database';
import {
  localVivaExerciseAssociationId,
  type LegacyTournamentResult,
  type LegacyTournamentResultSource,
} from '@phub/legacy-games-adapter';
import type { VivaBookingHistoryPage, VivaBookingHistorySourcePort } from '@phub/viva-adapter';

import { projectLeague } from './league-history.js';
import type { AdminProgress } from './history-scan.js';
import type { ActivityHistoryRefreshService } from './activity-history-routes.js';

export type ActivityHistoryRefreshReason = 'UNCOVERED' | 'STALE' | 'NEXT_PAGE';

export interface ActivityHistoryProjectionCoordinatorOptions {
  readonly repository: ActivityHistoryRepository;
  readonly adminSync?: boolean;
  readonly freshSeconds: number;
  readonly backfillGames?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly exerciseOccurrences: readonly {
      readonly exerciseExternalId: string;
      readonly startsAt: string;
    }[];
    readonly now: Date;
  }) => Promise<unknown>;
  readonly readLocalGames?: (input: {
    readonly gameIds?: readonly string[];
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<
    readonly {
      readonly id: string;
      readonly revision: number;
      readonly displayState: string;
      readonly title: string;
      readonly startsAt: string;
      readonly endsAt: string;
      readonly station: { readonly name: string };
      readonly deepLink: string;
    }[]
  >;
  readonly tournamentResultSource?: LegacyTournamentResultSource;
  readonly resolveLeagueCommunities?: (
    tenantId: string,
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  readonly resolveTournamentProfileIds?: (input: {
    readonly tenantId: string;
    readonly externalClientIds: readonly string[];
  }) => Promise<ReadonlyMap<string, string>>;
  readonly now?: () => Date;
}

export interface ActivityHistoryRefreshCoordinatorOptions extends ActivityHistoryProjectionCoordinatorOptions {
  readonly source: VivaBookingHistorySourcePort;
  readonly getAccessToken: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
  }) => Promise<string>;
  readonly pageSize: number;
}

function revision(page: VivaBookingHistoryPage): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        page: page.page,
        size: page.size,
        totalElements: page.totalElements,
        records: page.records,
      }),
    )
    .digest('hex');
}

function providerPage(state: ActivityHistorySyncState, reason: ActivityHistoryRefreshReason) {
  if (reason !== 'NEXT_PAGE') return 0;
  const parsed = Number(state.nextProviderCursor);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error('ACTIVITY_HISTORY_CURSOR_INVALID');
  return parsed;
}

function oldestCoveredAt(
  state: ActivityHistorySyncState,
  page: VivaBookingHistoryPage,
): string | undefined {
  const candidates = [state.oldestSyncedAt, ...page.records.map((record) => record.startsAt)]
    .filter((value): value is string => typeof value === 'string')
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return candidates[0];
}

function syncInput(input: {
  readonly state: ActivityHistorySyncState;
  readonly page: VivaBookingHistoryPage;
  readonly reason: ActivityHistoryRefreshReason;
  readonly now: Date;
  readonly freshSeconds: number;
  readonly sourceRevision: string;
}): PersistActivityHistorySyncInput {
  const oldestSyncedAt = oldestCoveredAt(input.state, input.page);
  const common: {
    readonly lastSuccessAt: string;
    readonly staleAt: string;
    readonly oldestSyncedAt?: string;
    readonly sourceRevision: string;
  } = {
    lastSuccessAt: input.now.toISOString(),
    staleAt: new Date(input.now.getTime() + input.freshSeconds * 1_000).toISOString(),
    ...(oldestSyncedAt ? { oldestSyncedAt } : {}),
    sourceRevision: input.sourceRevision,
  };
  if (input.reason === 'STALE' && input.state.coverageStatus === 'COMPLETE') {
    return { ...common, coverageStatus: 'COMPLETE' };
  }
  if (
    input.reason === 'STALE' &&
    input.state.coverageStatus === 'PARTIAL' &&
    input.state.nextProviderCursor
  ) {
    return {
      ...common,
      coverageStatus: 'PARTIAL',
      nextProviderCursor: input.state.nextProviderCursor,
    };
  }
  if (input.page.isLastPage || input.page.nextPage === null) {
    return { ...common, coverageStatus: 'COMPLETE' };
  }
  return {
    ...common,
    coverageStatus: 'PARTIAL',
    nextProviderCursor: String(input.page.nextPage),
  };
}

function safeErrorCode(error: unknown): string {
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { readonly code?: unknown }).code
      : undefined;
  const candidate = typeof rawCode === 'string' ? rawCode : '';
  return /^[A-Z][A-Z0-9_]{2,127}$/.test(candidate) ? candidate : 'ACTIVITY_HISTORY_REFRESH_FAILED';
}

function exerciseAssociationIds(exerciseRef: string | undefined): string[] {
  if (!exerciseRef) return [];
  try {
    // Imported games use a one-way key. Checkout maps the original exercise UUID.
    const normalized = exerciseRef.trim().toLowerCase();
    return [
      ...new Set([
        localVivaExerciseAssociationId(normalized),
        normalized,
        localVivaExerciseAssociationId(exerciseRef),
        exerciseRef.trim(),
      ]),
    ];
  } catch {
    return [];
  }
}

interface ProjectedTournamentResult {
  readonly tournamentId: string;
  readonly league: ReturnType<typeof projectLeague>;
  readonly details?: {
    readonly status: 'CONFIRMED';
    readonly podium: readonly {
      readonly profileId: string | null;
      readonly displayName: string;
      readonly avatarUrl: null;
      readonly place: number;
    }[];
    readonly viewer: {
      readonly profileId: string;
      readonly displayName: string;
      readonly avatarUrl: null;
      readonly place: number;
    };
  };
}

function projectedTournamentResult(
  result: LegacyTournamentResult,
  profileIds: ReadonlyMap<string, string>,
  viewerUserId: string,
  communities: ReadonlyMap<string, string>,
): ProjectedTournamentResult | undefined {
  const viewerRows = result.standings.filter(
    (standing) => profileIds.get(standing.externalParticipantId) === viewerUserId,
  );
  if (viewerRows.length !== 1) return undefined;
  const viewer = viewerRows[0];
  if (!viewer || viewer.ineligible) return undefined;
  const league = projectLeague(result, viewer, viewerUserId, communities);
  // A pair podium cannot be represented by the old three individual winners.
  if (result.paired) return { tournamentId: result.id, league };
  if (!result.podium) return undefined;
  return {
    tournamentId: result.id,
    league,
    details: {
      status: 'CONFIRMED',
      podium: result.podium.map((standing) => ({
        profileId: profileIds.get(standing.externalParticipantId) ?? null,
        displayName: standing.displayName,
        avatarUrl: null,
        place: standing.place,
      })),
      viewer: {
        profileId: viewerUserId,
        displayName: viewer.displayName,
        avatarUrl: null,
        place: viewer.place,
      },
    },
  };
}

export class ActivityHistoryRefreshCoordinator implements ActivityHistoryRefreshService {
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly projector: ActivityHistoryProjectionCoordinator;

  public constructor(private readonly options: ActivityHistoryRefreshCoordinatorOptions) {
    this.projector = new ActivityHistoryProjectionCoordinator(options);
  }

  public refresh(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly reason: ActivityHistoryRefreshReason;
  }): Promise<void> {
    const key = `${input.tenantId}:${input.userId}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const operation = this.run(input).finally(() => {
      if (this.inflight.get(key) === operation) this.inflight.delete(key);
    });
    this.inflight.set(key, operation);
    return operation;
  }

  private async run(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly reason: ActivityHistoryRefreshReason;
  }): Promise<void> {
    try {
      const state = await this.options.repository.getSyncState({
        tenantId: input.tenantId,
        userId: input.userId,
      });
      const accessToken = await this.options.getAccessToken(input);
      const page = await this.options.source.readPage({
        accessToken,
        correlationId: input.correlationId,
        page: providerPage(state, input.reason),
        size: this.options.pageSize,
      });
      await this.projector.project({ ...input, page });
    } catch (error) {
      await this.options.repository
        .recordSyncFailure({
          tenantId: input.tenantId,
          userId: input.userId,
          errorCode: safeErrorCode(error),
        })
        .catch(() => undefined);
      throw error;
    }
  }
}

/**
 * Validates and persists a provider-neutral history page. The caller owns the
 * transport; this coordinator never acquires a Viva token or performs egress.
 */
export class ActivityHistoryProjectionCoordinator {
  private readonly now: () => Date;

  public constructor(private readonly options: ActivityHistoryProjectionCoordinatorOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private readonly continuations = new Map<string, number>();

  private async readTournamentResults(
    input: {
      readonly tenantId: string;
      readonly userId: string;
      readonly page: VivaBookingHistoryPage;
    },
    checked: Set<string>,
  ): Promise<ReadonlyMap<string, ProjectedTournamentResult>> {
    if (!this.options.tournamentResultSource || !this.options.resolveTournamentProfileIds) {
      return new Map();
    }
    const exerciseRefs = [
      ...new Set(
        input.page.records.flatMap((record) =>
          record.kind === 'TOURNAMENT' &&
          record.status === 'COMPLETED' &&
          record.sourceRef.exerciseRef
            ? [record.sourceRef.exerciseRef]
            : [],
        ),
      ),
    ];
    // One bounded provider page. Four concurrent reads and a wall-clock budget
    // prevent long scans. Resume an interrupted page first on the next refresh.
    const key = createHash('sha256')
      .update(JSON.stringify([input.tenantId, input.userId, exerciseRefs]))
      .digest('hex');
    const offset = this.continuations.get(key) ?? 0;
    this.continuations.delete(key);
    const ordered = exerciseRefs.slice(offset).concat(exerciseRefs.slice(0, offset));
    const deadline = Date.now() + 8000;
    const results = new Map<string, LegacyTournamentResult>();
    for (let index = 0; index < ordered.length; index += 4) {
      if (index >= 50 || Date.now() >= deadline) {
        if (this.continuations.size >= 512)
          this.continuations.delete(this.continuations.keys().next().value!);
        this.continuations.set(key, (offset + index) % ordered.length);
        break;
      }
      const batch = ordered.slice(index, Math.min(index + 4, 50));
      const settled = await Promise.allSettled(
        batch.map((exerciseRef) => this.options.tournamentResultSource!.read(exerciseRef)),
      );
      settled.forEach((outcome, resultIndex) => {
        const exerciseRef = batch[resultIndex];
        if (exerciseRef && outcome.status === 'fulfilled') checked.add(exerciseRef);
        if (exerciseRef && outcome.status === 'fulfilled' && outcome.value) {
          results.set(exerciseRef, outcome.value);
        }
      });
    }
    if (results.size === 0) return new Map();
    const externalClientIds = [
      ...new Set(
        [...results.values()].flatMap((result) =>
          result.standings.map((row) => row.externalParticipantId),
        ),
      ),
    ];
    const profileIds = new Map<string, string>();
    try {
      // resolveVivaProfileIds is bounded to 100 IDs per call.
      for (let i = 0; i < externalClientIds.length; i += 100) {
        const ids = await this.options.resolveTournamentProfileIds({
          tenantId: input.tenantId,
          externalClientIds: externalClientIds.slice(i, i + 100),
        });
        for (const [id, profile] of ids) profileIds.set(id, profile);
      }
    } catch {
      checked.clear();
      return new Map();
    }
    const ids = [
      ...new Set(
        [...results.values()].flatMap((r) => {
          const mine = r.standings.filter(
            (row) => profileIds.get(row.externalParticipantId) === input.userId,
          );
          return mine.length === 1 && !mine[0]?.ineligible
            ? (r.publications ?? []).map((p) => p.externalId)
            : [];
        }),
      ),
    ];
    const communities = new Map<string, string>();
    if (this.options.resolveLeagueCommunities) {
      for (let i = 0; i < ids.length; i += 50) {
        const mapped = await this.options
          .resolveLeagueCommunities(input.tenantId, ids.slice(i, i + 50))
          .catch(() => new Map<string, string>());
        for (const [id, publicId] of mapped) communities.set(id, publicId);
      }
    }
    return new Map(
      [...results].flatMap(([exerciseRef, result]) => {
        const projected = projectedTournamentResult(result, profileIds, input.userId, communities);
        return projected ? [[exerciseRef, projected] as const] : [];
      }),
    );
  }

  public async project(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly reason: ActivityHistoryRefreshReason;
    readonly page: VivaBookingHistoryPage;
    readonly admin?: AdminProgress;
  }): Promise<void> {
    const state = await this.options.repository.getSyncState({
      tenantId: input.tenantId,
      userId: input.userId,
    });
    const admin = input.admin;
    if (admin && admin.expectedRevision !== state.sourceRevision)
      throw new Error('ACTIVITY_HISTORY_SUPERSEDED');
    const wasAdmin = state.sourceRevision?.startsWith('admin1:');
    if (!admin && wasAdmin && this.options.adminSync) return;
    const expectedPage = admin ? input.page.page : wasAdmin ? 0 : providerPage(state, input.reason);
    if (input.page.page !== expectedPage) throw new Error('ACTIVITY_HISTORY_PAGE_MISMATCH');
    const fetchedAt = this.now();
    const sourceRevision = admin?.generation ?? revision(input.page);
    const checked = new Set<string>();
    const tournamentResults = await this.readTournamentResults(input, checked);
    const items: PersistActivityHistoryItemInput[] = [];
    const supersededItemIds = new Set<string>();
    const exerciseOccurrences = input.page.records.flatMap((record) =>
      record.kind === 'GAME' && record.sourceRef.exerciseRef
        ? [
            {
              exerciseExternalId: record.sourceRef.exerciseRef,
              startsAt: record.startsAt,
            },
          ]
        : [],
    );
    if (!admin && this.options.backfillGames && exerciseOccurrences.length > 0) {
      await this.options.backfillGames({
        tenantId: input.tenantId,
        userId: input.userId,
        correlationId: input.correlationId,
        exerciseOccurrences,
        now: fetchedAt,
      });
    }
    const gameRecords = input.page.records.filter((record) => record.kind === 'GAME');
    const keys = new Map(
      gameRecords.map((record) => [record, exerciseAssociationIds(record.sourceRef.exerciseRef)]),
    );
    const associations = await this.options.repository.resolveVivaExerciseGameAssociations({
      tenantId: input.tenantId,
      associationIds: [...new Set([...keys.values()].flat())],
    });
    const matchedIds = new Map<(typeof gameRecords)[number], string>();
    const ambiguous = new Set<(typeof gameRecords)[number]>();
    for (const [record, aliases] of keys) {
      const ids = new Set(
        associations.filter((row) => aliases.includes(row.associationId)).map((row) => row.gameId),
      );
      const [id] = ids;
      if (ids.size > 1) ambiguous.add(record);
      if (id && ids.size === 1) matchedIds.set(record, id);
    }
    const continuation = input.reason === 'NEXT_PAGE';
    // On continuation, read only games associated with this page after any backfill.
    const localGames =
      this.options.readLocalGames && (!continuation || matchedIds.size > 0)
        ? await this.options.readLocalGames({
            tenantId: input.tenantId,
            userId: input.userId,
            ...(continuation ? { gameIds: [...new Set(matchedIds.values())] } : {}),
          })
        : [];
    const viewerGames = new Map(localGames.map((game) => [game.id, game]));
    const gamesToPersist = continuation
      ? new Map<string, (typeof localGames)[number]>()
      : viewerGames;
    for (const record of input.page.records) {
      const mapping = await this.options.repository.resolveSourceMapping({
        tenantId: input.tenantId,
        externalSystem: 'VIVA',
        entityType: 'booking_history',
        externalId: record.sourceRef.bookingRef,
        externalVersion: sourceRevision,
        syncedAt: fetchedAt.toISOString(),
      });
      const game = viewerGames.get(matchedIds.get(record) ?? '');
      if (
        game &&
        Math.abs(Date.parse(record.startsAt) - Date.parse(game.startsAt)) <= 5 * 60_000 &&
        (game.displayState === 'CANCELLED') === (record.status === 'CANCELLED')
      ) {
        gamesToPersist.set(game.id, game);
        supersededItemIds.add(mapping.internalId);
        continue;
      }
      const subtitle = [record.venue.room, record.venue.address].filter(Boolean).join(' · ');
      const tournamentResult =
        record.kind === 'TOURNAMENT' &&
        record.status === 'COMPLETED' &&
        record.sourceRef.exerciseRef
          ? tournamentResults.get(record.sourceRef.exerciseRef)
          : undefined;
      const tournamentKey =
        record.kind === 'TOURNAMENT' && record.sourceRef.exerciseRef
          ? createHash('sha256').update(record.sourceRef.exerciseRef).digest('hex')
          : undefined;
      items.push({
        id: mapping.internalId,
        kind: record.kind,
        status: record.status,
        occurredAt: record.startsAt,
        startsAt: record.startsAt,
        ...(record.endsAt ? { endsAt: record.endsAt } : {}),
        title: record.title,
        venueName: record.venue.name,
        integrationMappingId: mapping.mappingId,
        ...(tournamentResult
          ? {
              tournamentId: tournamentResult.tournamentId,
              details: {
                ...(subtitle ? { subtitle } : {}),
                ...(tournamentKey ? { tournamentKey } : {}),
                ...(tournamentResult.details ? { tournamentResult: tournamentResult.details } : {}),
                league: tournamentResult.league,
              },
            }
          : {
              details: {
                ...(subtitle ? { subtitle } : {}),
                ...(tournamentKey ? { tournamentKey } : {}),
                ...(tournamentKey && checked.has(record.sourceRef.exerciseRef!)
                  ? { tournamentChecked: true }
                  : {}),
                ...(ambiguous.has(record)
                  ? { archiveBlocked: true }
                  : keys.get(record)?.[0]
                    ? { occurrenceKey: keys.get(record)?.[0] }
                    : {}),
              },
            }),
        sourceRevision,
        syncedAt: fetchedAt.toISOString(),
      });
    }
    for (const game of gamesToPersist.values()) {
      items.push({
        id: game.id,
        kind: 'GAME',
        status: game.displayState === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED',
        occurredAt: game.startsAt,
        startsAt: game.startsAt,
        endsAt: game.endsAt,
        title: game.title,
        venueName: game.station.name,
        route: game.deepLink,
        gameId: game.id,
        details: { game },
        sourceRevision: `game:${game.revision}`,
        syncedAt: fetchedAt.toISOString(),
      });
    }
    const sync = syncInput({
      state,
      page: input.page,
      reason: admin || wasAdmin ? 'UNCOVERED' : input.reason,
      now: fetchedAt,
      freshSeconds: this.options.freshSeconds,
      sourceRevision: admin?.revision ?? sourceRevision,
    });
    await this.options.repository.persistPage({
      tenantId: input.tenantId,
      userId: input.userId,
      items,
      ...(supersededItemIds.size > 0 ? { supersededItemIds: [...supersededItemIds] } : {}),
      expectedRevision: state.sourceRevision,
      ...(admin
        ? {
            adminTarget: admin.target,
            ...(admin.exhaustive ? { completedGeneration: admin.generation } : {}),
          }
        : {}),
      sync: !admin
        ? sync
        : admin.next
          ? { ...sync, coverageStatus: 'PARTIAL', nextProviderCursor: String(admin.next.page) }
          : {
              coverageStatus: 'COMPLETE',
              sourceRevision: admin.revision,
              lastSuccessAt: sync.lastSuccessAt,
              staleAt: sync.staleAt,
              ...(sync.oldestSyncedAt ? { oldestSyncedAt: sync.oldestSyncedAt } : {}),
            },
    });
  }
}
