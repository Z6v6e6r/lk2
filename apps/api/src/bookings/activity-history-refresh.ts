import { createHash } from 'node:crypto';

import type {
  ActivityHistoryRepository,
  ActivityHistorySyncState,
  PersistActivityHistoryItemInput,
  PersistActivityHistorySyncInput,
} from '@phub/database';
import {
  localVivaExerciseAssociationId,
  type ArchivedGame,
  type LegacyTournamentResult,
  type LegacyTournamentResultSource,
} from '@phub/legacy-games-adapter';
import type { VivaBookingHistoryPage, VivaBookingHistorySourcePort } from '@phub/viva-adapter';

import type { ActivityHistoryRefreshService } from './activity-history-routes.js';

export type ActivityHistoryRefreshReason = 'UNCOVERED' | 'STALE' | 'NEXT_PAGE';

export interface ActivityHistoryProjectionCoordinatorOptions {
  readonly repository: ActivityHistoryRepository;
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
  readonly readArchive?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly exerciseIds: readonly string[];
    readonly now: Date;
  }) => Promise<ReadonlyMap<string, ArchivedGame>>;
  readonly readLocalGames?: (input: {
    readonly gameIds?: readonly string[];
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<
    readonly {
      readonly id: string;
      readonly revision: number;
      readonly resultSummary?: { readonly state: string } | null;
      readonly displayState: string;
      readonly title: string;
      readonly startsAt: string;
      readonly endsAt: string;
      readonly station: { readonly name: string };
      readonly deepLink: string;
    }[]
  >;
  readonly tournamentResultSource?: LegacyTournamentResultSource;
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
  readonly details: {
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
): ProjectedTournamentResult | undefined {
  const viewerRows = result.standings.filter(
    (standing) => profileIds.get(standing.externalParticipantId) === viewerUserId,
  );
  if (viewerRows.length !== 1) return undefined;
  const viewer = viewerRows[0];
  if (!viewer) return undefined;
  return {
    tournamentId: result.id,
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

  private async readTournamentResults(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly page: VivaBookingHistoryPage;
  }): Promise<ReadonlyMap<string, ProjectedTournamentResult>> {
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
    ].slice(0, 8);
    const results = new Map<string, LegacyTournamentResult>();
    for (let index = 0; index < exerciseRefs.length; index += 4) {
      const batch = exerciseRefs.slice(index, index + 4);
      const settled = await Promise.allSettled(
        batch.map((exerciseRef) => this.options.tournamentResultSource!.read(exerciseRef)),
      );
      settled.forEach((outcome, resultIndex) => {
        const exerciseRef = batch[resultIndex];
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
    let profileIds: ReadonlyMap<string, string>;
    try {
      profileIds = await this.options.resolveTournamentProfileIds({
        tenantId: input.tenantId,
        externalClientIds,
      });
    } catch {
      return new Map();
    }
    return new Map(
      [...results].flatMap(([exerciseRef, result]) => {
        const projected = projectedTournamentResult(result, profileIds, input.userId);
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
  }): Promise<void> {
    const state = await this.options.repository.getSyncState({
      tenantId: input.tenantId,
      userId: input.userId,
    });
    const expectedPage = providerPage(state, input.reason);
    if (input.page.page !== expectedPage) throw new Error('ACTIVITY_HISTORY_PAGE_MISMATCH');
    const fetchedAt = this.now();
    const sourceRevision = revision(input.page);
    const tournamentResults = await this.readTournamentResults(input);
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
    if (this.options.backfillGames && exerciseOccurrences.length > 0) {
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
    const archiveIds = [
      ...new Set(
        gameRecords.flatMap((record) =>
          record.status === 'COMPLETED' && keys.get(record)?.length && record.sourceRef.exerciseRef
            ? [record.sourceRef.exerciseRef]
            : [],
        ),
      ),
    ];
    const archive =
      this.options.readArchive && archiveIds.length
        ? await this.options.readArchive({
            tenantId: input.tenantId,
            userId: input.userId,
            exerciseIds: archiveIds,
            now: fetchedAt,
          })
        : new Map<string, ArchivedGame>();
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
    const archiveItems = new Map<string, PersistActivityHistoryItemInput>();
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
      const archived =
        record.kind === 'GAME' &&
        record.status === 'COMPLETED' &&
        !ambiguous.has(record) &&
        record.sourceRef.exerciseRef
          ? archive.get(record.sourceRef.exerciseRef)
          : undefined;
      // Preserve a whole LK1 snapshot. A local result or an open review always wins.
      const showArchive =
        archived &&
        Date.parse(archived.startsAt) === Date.parse(record.startsAt) &&
        (!record.endsAt || Date.parse(archived.endsAt) === Date.parse(record.endsAt)) &&
        (!game ||
          (game.displayState === 'COMPLETED' &&
            (!game.resultSummary || game.resultSummary.state === 'AWAITING_SUBMISSION') &&
            Date.parse(game.startsAt) === Date.parse(archived.startsAt) &&
            Date.parse(game.endsAt) === Date.parse(archived.endsAt)));
      if (showArchive && archived) {
        if (game) {
          supersededItemIds.add(mapping.internalId);
        }
        archiveItems.set(game?.id ?? mapping.internalId, {
          id: game?.id ?? mapping.internalId,
          kind: 'GAME',
          status: 'COMPLETED',
          title: archived.title,
          startsAt: archived.startsAt,
          endsAt: archived.endsAt,
          occurredAt: archived.startsAt,
          venueName: archived.venueName,
          ...(game
            ? { gameId: game.id, route: game.deepLink }
            : { integrationMappingId: mapping.mappingId }),
          details: { lk1Archive: true, subtitle: archived.subtitle, result: archived.result },
          sourceRevision,
          syncedAt: fetchedAt.toISOString(),
        });
        continue;
      }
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
      const tournamentResult = record.sourceRef.exerciseRef
        ? tournamentResults.get(record.sourceRef.exerciseRef)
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
                tournamentResult: tournamentResult.details,
              },
            }
          : { details: subtitle ? { subtitle } : {} }),
        sourceRevision,
        syncedAt: fetchedAt.toISOString(),
      });
    }
    items.push(...archiveItems.values());
    for (const game of gamesToPersist.values()) {
      if (archiveItems.has(game.id)) continue;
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
    await this.options.repository.persistPage({
      tenantId: input.tenantId,
      userId: input.userId,
      items,
      ...(supersededItemIds.size > 0 ? { supersededItemIds: [...supersededItemIds] } : {}),
      sync: syncInput({
        state,
        page: input.page,
        reason: input.reason,
        now: fetchedAt,
        freshSeconds: this.options.freshSeconds,
        sourceRevision,
      }),
    });
  }
}
