import type {
  ActivityHistoryRepository,
  ActivityHistorySyncState,
  PersistActivityHistoryItemInput,
} from '@phub/database';
import { VivaClientAdminReadSource, type VivaBookingHistoryPage } from '@phub/viva-adapter';
import { describe, expect, it, vi } from 'vitest';

import {
  ActivityHistoryProjectionCoordinator,
  ActivityHistoryRefreshCoordinator,
} from './activity-history-refresh.js';
import { historyScan } from './history-scan.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';

function unsynced(): ActivityHistorySyncState {
  return {
    userId,
    coverageStatus: 'UNSYNCED',
    freshness: 'UNSYNCED',
    lastSuccessAt: null,
    staleAt: null,
    oldestSyncedAt: null,
    nextProviderCursor: null,
    sourceRevision: null,
    lastErrorCode: null,
    updatedAt: null,
  };
}

function page(records: VivaBookingHistoryPage['records'] = []): VivaBookingHistoryPage {
  return {
    records,
    page: 0,
    size: 20,
    totalElements: records.length,
    isLastPage: true,
    nextPage: null,
  };
}

function repository() {
  let persistedItems: readonly PersistActivityHistoryItemInput[] = [];
  const persistPage = vi.fn((input: Parameters<ActivityHistoryRepository['persistPage']>[0]) => {
    persistedItems = input.items;
    return Promise.resolve({ ...unsynced(), coverageStatus: 'COMPLETE' as const });
  });
  const value: ActivityHistoryRepository = {
    resolveVivaExerciseGameAssociations: () => Promise.resolve([]),
    getSyncState: () => Promise.resolve(unsynced()),
    resolveSourceMapping: () =>
      Promise.resolve({
        mappingId: '22222222-2222-4222-8222-222222222222',
        internalId: '11111111-1111-4111-8111-111111111111',
      }),
    list: () => Promise.resolve({ items: [] }),
    persistPage,
    recordSyncFailure: () => Promise.resolve(unsynced()),
  };
  return { value, persistPage, items: () => persistedItems };
}

describe('ActivityHistoryRefreshCoordinator', () => {
  it('repairs the same personal game on the next Admin pass without storing the score', async () => {
    const repo = repository();
    const target = { tenantId, userId, providerClientId: userId, providerTenantKey: 'test' };
    const booking = {
      id: 'booking',
      exerciseId: '21111111-1111-4111-8111-111111111111',
      client: { id: userId },
      exerciseDate: '2025-01-01T09:00:00+03:00',
      exerciseType: { id: 1613, name: 'Игра' },
      exerciseDirection: { id: 4588, name: 'Падел' },
      studio: { name: 'Клуб' },
      isCancelled: false,
    };
    const resolveMapping = vi.spyOn(repo.value, 'resolveSourceMapping');
    const responses = [booking, { ...booking, exerciseDuration: 'PT1H' }];
    const source = new VivaClientAdminReadSource({
      mode: 'sandbox',
      apiBaseUrl: 'https://viva.example.test',
      apiKey: 'test',
      timeoutMs: 1000,
      fetchImplementation: () =>
        Promise.resolve(
          Response.json({
            content: [responses.shift()],
            number: 0,
            totalPages: 1,
            totalElements: 1,
            last: true,
          }),
        ),
    });
    const projector = new ActivityHistoryProjectionCoordinator({
      repository: repo.value,
      adminSync: true,
      freshSeconds: 300,
    });
    let state = unsynced();
    repo.value.getSyncState = () => Promise.resolve(state);
    async function sync() {
      const scan = historyScan(target, state);
      const input = { ...target, ...scan.request, correlationId: 'test' };
      const page = await source.listPastActivities(input);
      const admin = scan.advance(page);
      await projector.project({ ...input, page, admin, reason: 'UNCOVERED' });
      state = { ...state, sourceRevision: admin.revision, coverageStatus: 'COMPLETE' };
      return repo.items()[0]!;
    }

    const before = await sync();
    expect(before.endsAt).toBeUndefined();
    const after = await sync();
    expect(resolveMapping).toHaveBeenCalledTimes(2);
    for (const [mapping] of resolveMapping.mock.calls) {
      expect(mapping).toMatchObject({
        tenantId,
        externalSystem: 'VIVA',
        entityType: 'booking_history',
        externalId: booking.id,
      });
    }
    expect(after).toMatchObject({
      id: before.id,
      kind: 'GAME',
      startsAt: booking.exerciseDate,
      endsAt: '2025-01-01T07:00:00.000Z',
      venueName: 'Клуб',
    });
    expect(Object.keys(after.details)).toEqual(['occurrenceKey']);
    expect(after.details.occurrenceKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it('persists a provider-neutral normalized page and complete empty coverage', async () => {
    const repo = repository();
    const sourcePage = page([
      {
        sourceRef: { bookingRef: 'provider-booking-secret' },
        kind: 'TRAINING',
        status: 'COMPLETED',
        title: 'Групповая тренировка',
        startsAt: '2026-07-20T09:00:00.000Z',
        venue: { name: 'Терехово', room: 'Корт 1' },
        routeHint: 'NONE',
      },
    ]);
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: { readPage: () => Promise.resolve(sourcePage) },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
      now: () => new Date('2026-07-21T10:00:00.000Z'),
    });

    await coordinator.refresh({
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED',
    });

    expect(repo.items()).toMatchObject([
      {
        id: '11111111-1111-4111-8111-111111111111',
        kind: 'TRAINING',
        details: { subtitle: 'Корт 1' },
      },
    ]);
    expect(JSON.stringify(repo.items())).not.toContain('provider-booking-secret');
    expect(repo.persistPage.mock.calls[0]?.[0].sync).toMatchObject({
      coverageStatus: 'COMPLETE',
      staleAt: '2026-07-21T10:05:00.000Z',
    });
  });

  it('coalesces concurrent refreshes for one tenant user', async () => {
    const repo = repository();
    const readPage = vi.fn(() => Promise.resolve(page()));
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: { readPage },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
    });
    const input = {
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED' as const,
    };

    await Promise.all([coordinator.refresh(input), coordinator.refresh(input)]);

    expect(readPage).toHaveBeenCalledTimes(1);
  });

  it('projects canonical local Games into the same persisted history page', async () => {
    const repo = repository();
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: { readPage: () => Promise.resolve(page()) },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
      readLocalGames: () =>
        Promise.resolve([
          {
            id: '33333333-3333-4333-8333-333333333333',
            revision: 7,
            displayState: 'COMPLETED',
            title: 'Игра на рейтинг',
            startsAt: '2026-07-19T12:00:00.000Z',
            endsAt: '2026-07-19T13:30:00.000Z',
            station: { name: 'Нагатинская' },
            deepLink: '/games/33333333-3333-4333-8333-333333333333',
          },
        ]),
    });

    await coordinator.refresh({
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED',
    });

    expect(repo.items()).toMatchObject([
      {
        id: '33333333-3333-4333-8333-333333333333',
        gameId: '33333333-3333-4333-8333-333333333333',
        kind: 'GAME',
        details: { game: { revision: 7 } },
      },
    ]);
  });

  it('projects confirmed tournament standings only after exact viewer identity mapping', async () => {
    const repo = repository();
    const exerciseRef = '21111111-1111-4111-8111-111111111111';
    const tournamentPage = page([
      {
        sourceRef: { bookingRef: 'provider-booking-secret', exerciseRef },
        kind: 'TOURNAMENT',
        status: 'COMPLETED',
        title: 'Время на друзей',
        startsAt: '2026-08-04T05:30:00.000Z',
        endsAt: '2026-08-04T07:00:00.000Z',
        venue: { name: 'Терехово' },
        routeHint: 'NONE',
      },
    ]);
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: { readPage: () => Promise.resolve(tournamentPage) },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
      tournamentResultSource: {
        read: () =>
          Promise.resolve({
            id: '33333333-3333-4333-8333-333333333333',
            status: 'CONFIRMED',
            podium: [
              { externalParticipantId: 'viva-player-1', displayName: 'Иван', place: 1 },
              { externalParticipantId: 'viva-player-2', displayName: 'Артём', place: 2 },
              { externalParticipantId: 'viva-player-3', displayName: 'Максим', place: 3 },
            ],
            standings: [
              { externalParticipantId: 'viva-player-1', displayName: 'Иван', place: 1 },
              { externalParticipantId: 'viva-player-2', displayName: 'Артём', place: 2 },
              { externalParticipantId: 'viva-player-3', displayName: 'Максим', place: 3 },
              {
                externalParticipantId: 'viva-viewer',
                displayName: 'Алексей',
                place: 5,
                pointsDiff: 0,
                pairPlace: 2,
              },
            ],
            sourceUpdatedAt: '2026-08-04T07:05:00.000Z',
          }),
      },
      resolveTournamentProfileIds: ({ externalClientIds }) => {
        expect(externalClientIds).toEqual([
          'viva-player-1',
          'viva-player-2',
          'viva-player-3',
          'viva-viewer',
        ]);
        return Promise.resolve(
          new Map([
            ['viva-player-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
            ['viva-player-2', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
            ['viva-viewer', userId],
          ]),
        );
      },
    });

    await coordinator.refresh({
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED',
    });

    expect(repo.items()).toMatchObject([
      {
        kind: 'TOURNAMENT',
        tournamentId: '33333333-3333-4333-8333-333333333333',
        details: {
          league: { pointsDiff: 0, place: 2 },
          tournamentResult: {
            status: 'CONFIRMED',
            podium: [
              { profileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', place: 1 },
              { profileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', place: 2 },
              { profileId: null, place: 3 },
            ],
            viewer: { profileId: userId, displayName: 'Алексей', place: 5 },
          },
        },
      },
    ]);
    expect(JSON.stringify(repo.items())).not.toMatch(
      /provider-booking-secret|viva-player|exerciseRef/,
    );
  });

  it('keeps the compact tournament summary when result identity cannot be proven', async () => {
    const repo = repository();
    const tournamentPage = page([
      {
        sourceRef: {
          bookingRef: 'provider-booking-secret',
          exerciseRef: '21111111-1111-4111-8111-111111111111',
        },
        kind: 'TOURNAMENT',
        status: 'COMPLETED',
        title: 'Время на друзей',
        startsAt: '2026-08-04T05:30:00.000Z',
        venue: { name: 'Терехово' },
        routeHint: 'NONE',
      },
    ]);
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: { readPage: () => Promise.resolve(tournamentPage) },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
      tournamentResultSource: { read: () => Promise.reject(new Error('source down')) },
      resolveTournamentProfileIds: () => Promise.resolve(new Map()),
    });

    await coordinator.refresh({
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED',
    });

    expect(repo.items()).toMatchObject([
      { kind: 'TOURNAMENT', title: 'Время на друзей', details: {} },
    ]);
  });

  it('replaces the Viva row by its exact opaque exercise association', async () => {
    const repo = repository();
    const gameId = '33333333-3333-4333-8333-333333333333';
    let backfillCompleted = false;
    const backfillGames = vi.fn(() => {
      backfillCompleted = true;
      return Promise.resolve();
    });
    repo.value.resolveVivaExerciseGameAssociations = ({ associationIds }) =>
      Promise.resolve([{ associationId: associationIds[0] as string, gameId }]);
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: {
        readPage: () =>
          Promise.resolve(
            page([
              {
                sourceRef: {
                  bookingRef: 'provider-booking-secret',
                  exerciseRef: '21111111-1111-4111-8111-111111111111',
                },
                kind: 'GAME',
                status: 'COMPLETED',
                title: 'Открытая игра',
                startsAt: '2026-07-20T09:00:00.000Z',
                endsAt: '2026-07-20T10:00:00.000Z',
                venue: { name: 'Название Viva не совпадает' },
                routeHint: 'GAME_DETAILS',
              },
            ]),
          ),
      },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
      backfillGames,
      readLocalGames: () => {
        expect(backfillCompleted).toBe(true);
        return Promise.resolve([
          {
            id: gameId,
            revision: 7,
            displayState: 'RESULT_REQUIRED',
            title: 'Открытая игра',
            startsAt: '2026-07-20T09:00:00.000Z',
            endsAt: '2026-07-20T10:00:00.000Z',
            station: { name: 'ПаделхАБ Терехово' },
            deepLink: `/games/${gameId}`,
          },
        ]);
      },
    });

    await coordinator.refresh({
      tenantId,
      userId,
      correlationId: 'correlation-1',
      reason: 'UNCOVERED',
    });

    expect(repo.items()).toHaveLength(1);
    expect(backfillGames).toHaveBeenCalledWith(
      expect.objectContaining({
        exerciseOccurrences: [
          {
            exerciseExternalId: '21111111-1111-4111-8111-111111111111',
            startsAt: '2026-07-20T09:00:00.000Z',
          },
        ],
      }),
    );
    expect(repo.items()[0]).toMatchObject({
      id: gameId,
      gameId,
      details: { game: { displayState: 'RESULT_REQUIRED' } },
    });
    expect(repo.persistPage.mock.calls[0]?.[0].supersededItemIds).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
    expect(JSON.stringify(repo.items())).not.toContain('provider-booking-secret');
  });

  it.each([
    ['UNCOVERED', 'raw', true],
    ['NEXT_PAGE', 'hashed', true],
    ['NEXT_PAGE', 'raw', true],
    ['NEXT_PAGE', 'ambiguous', false],
    ['NEXT_PAGE', 'wrong-time', false],
    ['NEXT_PAGE', 'not-visible', false],
    ['NEXT_PAGE', 'cancelled', false],
  ] as const)('projects only an exact viewer game on %s (%s)', async (reason, mode, matched) => {
    const repo = repository();
    const exerciseRef = '21111111-1111-4111-8111-111111111111';
    const gameId = '33333333-3333-4333-8333-333333333333';
    const startsAt = '2026-12-10T06:00:00.000Z';
    const game = {
      id: gameId,
      revision: 8,
      displayState: mode === 'cancelled' ? 'CANCELLED' : 'COMPLETED',
      title: 'Открытая игра',
      startsAt: mode === 'wrong-time' ? '2026-12-11T06:00:00.000Z' : startsAt,
      endsAt: '2026-12-10T07:00:00.000Z',
      station: { name: 'Нагатинская' },
      deepLink: `/games/${gameId}`,
      resultSummary: { state: 'CONFIRMED', sets: [{ teamA: 6, teamB: 3 }] },
    };
    const readLocalGames = vi.fn(() => Promise.resolve(mode === 'not-visible' ? [] : [game]));
    repo.value.getSyncState = () =>
      Promise.resolve({
        ...unsynced(),
        coverageStatus: 'PARTIAL',
        nextProviderCursor: '1',
      });
    repo.value.resolveVivaExerciseGameAssociations = ({ associationIds }) =>
      Promise.resolve(
        associationIds.flatMap((associationId) => {
          if (associationId === exerciseRef)
            return mode === 'hashed' ? [] : [{ associationId, gameId }];
          if (mode === 'ambiguous')
            return [{ associationId, gameId: '44444444-4444-4444-8444-444444444444' }];
          return mode === 'hashed' ? [{ associationId, gameId }] : [];
        }),
      );
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: {
        readPage: ({ page: index }) =>
          Promise.resolve({
            ...page([
              {
                sourceRef: { bookingRef: 'provider-booking', exerciseRef },
                kind: 'GAME',
                status: 'COMPLETED',
                title: game.title,
                startsAt,
                endsAt: game.endsAt,
                venue: game.station,
                routeHint: 'GAME_DETAILS',
              },
            ]),
            page: index ?? 0,
          }),
      },
      getAccessToken: () => Promise.resolve('mock'),
      pageSize: 20,
      freshSeconds: 300,
      readLocalGames,
    });
    await coordinator.refresh({ tenantId, userId, correlationId: 'history', reason });
    const persisted = repo.persistPage.mock.calls[0]![0];
    if (matched) {
      expect(persisted.items).toMatchObject([
        { id: gameId, gameId, route: game.deepLink, details: { game } },
      ]);
      expect(persisted.supersededItemIds).toEqual(['11111111-1111-4111-8111-111111111111']);
      if (reason === 'NEXT_PAGE')
        expect(readLocalGames).toHaveBeenCalledWith({ tenantId, userId, gameIds: [gameId] });
    } else {
      expect(persisted.items).toMatchObject([
        { id: '11111111-1111-4111-8111-111111111111', details: {} },
      ]);
      expect(persisted.items[0]).not.toHaveProperty('gameId');
      expect(persisted.supersededItemIds).toBeUndefined();
    }
    expect(JSON.stringify(persisted)).not.toContain(exerciseRef);
  });

  it('records a stable failure without turning it into empty complete coverage', async () => {
    const repo = repository();
    const recordSyncFailure = vi.fn(() => Promise.resolve(unsynced()));
    repo.value.recordSyncFailure = recordSyncFailure;
    const coordinator = new ActivityHistoryRefreshCoordinator({
      repository: repo.value,
      source: {
        readPage: () =>
          Promise.reject(Object.assign(new Error('down'), { code: 'EXTERNAL_SOURCE_UNAVAILABLE' })),
      },
      getAccessToken: () => Promise.resolve('server-only-viva-token'),
      pageSize: 20,
      freshSeconds: 300,
    });

    await expect(
      coordinator.refresh({
        tenantId,
        userId,
        correlationId: 'correlation-1',
        reason: 'UNCOVERED',
      }),
    ).rejects.toThrow('down');
    expect(recordSyncFailure).toHaveBeenCalledWith({
      tenantId,
      userId,
      errorCode: 'EXTERNAL_SOURCE_UNAVAILABLE',
    });
    expect(repo.persistPage).not.toHaveBeenCalled();
  });
});

it('rotates a bounded budget across 9+ tournaments even when the first eight have no result', async () => {
  const repo = repository();
  const read = vi.fn().mockResolvedValue(null);
  const attempts = new Map<string, string>();
  const projector = new ActivityHistoryProjectionCoordinator({
    repository: { ...repo.value, tournamentAttempts: () => Promise.resolve(attempts) },
    freshSeconds: 60,
    tournamentResultSource: { read },
    resolveTournamentProfileIds: () => Promise.resolve(new Map()),
  });
  const batch = page(
    Array.from({ length: 10 }, (_, i) => ({
      sourceRef: { bookingRef: 'booking-' + i, exerciseRef: 'event-' + i },
      kind: 'TOURNAMENT' as const,
      status: 'COMPLETED' as const,
      title: 'Cup',
      startsAt: '2027-01-02T03:00:00Z',
      venue: { name: 'Club' },
      routeHint: 'NONE' as const,
    })),
  );
  const sync = () =>
    projector.project({ tenantId, userId, correlationId: 'run', reason: 'UNCOVERED', page: batch });
  await sync();
  expect(read).toHaveBeenCalledTimes(8);
  for (const row of repo.items())
    if (
      typeof row.details.leagueAttempt === 'string' &&
      typeof row.details.tournamentKey === 'string'
    )
      attempts.set(row.details.tournamentKey, row.details.leagueAttempt);
  expect(attempts.size).toBe(8);
  await sync();
  expect(read.mock.calls.slice(8, 10)).toEqual([['event-8'], ['event-9']]);
  expect(read).toHaveBeenCalledTimes(16);
});
it.each(['unique', 'ambiguous', 'unavailable'])(
  'maps all standings beyond the 100-profile query cap (%s)',
  async (mode) => {
    const repo = repository();
    const standings = Array.from({ length: 101 }, (_, i) => ({
      externalParticipantId: 'player-' + i,
      displayName: 'Игрок',
      place: i + 1,
      pointsDiff: 10 - i,
    }));
    const projector = new ActivityHistoryProjectionCoordinator({
      repository: repo.value,
      freshSeconds: 60,
      tournamentResultSource: {
        read: () =>
          Promise.resolve({
            id: '33333333-3333-4333-8333-333333333333',
            status: 'CONFIRMED',
            podium: [standings[0]!, standings[1]!, standings[2]!],
            standings,
            sourceUpdatedAt: null,
          }),
      },
      resolveTournamentProfileIds: ({ externalClientIds }) => {
        if (externalClientIds.length === 100)
          return Promise.resolve(
            mode === 'ambiguous' ? new Map([['player-0', userId]]) : new Map(),
          );
        if (mode === 'unavailable') return Promise.reject(new Error('unavailable'));
        return Promise.resolve(new Map([['player-100', userId]]));
      },
    });
    await projector.project({
      tenantId,
      userId,
      correlationId: 'run',
      reason: 'UNCOVERED',
      page: page([
        {
          sourceRef: { bookingRef: 'booking', exerciseRef: 'event' },
          kind: 'TOURNAMENT',
          status: 'COMPLETED',
          title: 'Cup',
          startsAt: '2027-01-02T03:00:00Z',
          venue: { name: 'Club' },
          routeHint: 'NONE',
        },
      ]),
    });
    const details = repo.items()[0]!.details;
    if (mode === 'unique') expect(details.league).toMatchObject({ pointsDiff: -90 });
    else expect(details.tournamentResult).toBeUndefined();
    expect(details.leagueInvalidated).toBe(mode === 'ambiguous' ? true : undefined);
  },
);
