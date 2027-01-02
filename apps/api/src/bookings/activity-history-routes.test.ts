import type { ActivityHistoryRepository, ActivityHistorySyncState } from '@phub/database';
import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { buildAppWithActiveSession as buildApp } from '../testing/build-test-app.js';
import type { ActivityHistoryProjectionService } from './activity-history-routes.js';
import { MemoryBookingScreenReadJobStore } from './booking-screen-read-job-store.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const participantUserId = 'ac3bf6de-f860-4063-b8a1-ff085faf7ace';
const deliveryId = 'e56e59bc-5dc0-4dd4-b121-9e5e00fc52ea';
const config = loadConfig({
  APP_ENV: 'ci',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
  ACTIVITY_HISTORY_ENABLED: 'true',
});

function fakePool(): Pool {
  return {
    query: (text: string) => {
      if (text.includes('identity.tenants')) return Promise.resolve({ rows: [{ id: tenantId }] });
      if (text.includes('select 1 as ready')) return Promise.resolve({ rows: [{ ready: 1 }] });
      return Promise.reject(new Error(`Unexpected query: ${text}`));
    },
  } as unknown as Pool;
}

async function token() {
  return new SignJWT({
    tenants: [tenantId],
    roles: ['client'],
    permissions: ['profile.read'],
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject(userId)
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
}

function state(overrides: Partial<ActivityHistorySyncState> = {}): ActivityHistorySyncState {
  return {
    userId,
    coverageStatus: 'COMPLETE',
    freshness: 'FRESH',
    lastSuccessAt: '2026-07-21T10:00:00.000Z',
    staleAt: '2026-07-21T11:00:00.000Z',
    oldestSyncedAt: '2025-01-01T00:00:00.000Z',
    nextProviderCursor: null,
    sourceRevision: 'v1',
    lastErrorCode: null,
    updatedAt: '2026-07-21T10:00:00.000Z',
    ...overrides,
  };
}

function repository(syncState: ActivityHistorySyncState): ActivityHistoryRepository {
  return {
    resolveVivaExerciseGameAssociations: () => Promise.resolve([]),
    resolveSourceMapping: () =>
      Promise.resolve({
        mappingId: '22222222-2222-4222-8222-222222222222',
        internalId: '11111111-1111-4111-8111-111111111111',
      }),
    getSyncState: () => Promise.resolve(syncState),
    list: () =>
      Promise.resolve({
        items: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            userId,
            kind: 'TRAINING',
            status: 'COMPLETED',
            occurredAt: '2026-07-20T09:00:00.000Z',
            startsAt: '2026-07-20T09:00:00.000Z',
            endsAt: '2026-07-20T10:00:00.000Z',
            title: 'Групповая тренировка',
            venueName: 'Терехово',
            route: '/bookings/11111111-1111-4111-8111-111111111111',
            gameId: null,
            tournamentId: null,
            details: { trainerName: 'Иван Тренер' },
            sourceRevision: 'v1',
            syncedAt: '2026-07-21T10:00:00.000Z',
          },
        ],
      }),
    persistPage: () => Promise.resolve(syncState),
    recordSyncFailure: () => Promise.resolve(syncState),
  };
}

describe('activity history routes', () => {
  it('requires authentication before reporting history infrastructure availability', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/activity-history-read-jobs',
      payload: {},
    });
    await app.close();

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('refreshes a stale projection through a browser-relayed history page', async () => {
    const stale = state({ freshness: 'STALE', coverageStatus: 'PARTIAL', nextProviderCursor: '1' });
    const project = vi.fn<ActivityHistoryProjectionService['project']>().mockResolvedValue();
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: repository(stale),
      activityHistoryProjector: { project },
      bookingScreenReadJobStore: new MemoryBookingScreenReadJobStore(),
    });
    const authorization = `Bearer ${await token()}`;
    const started = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/activity-history-read-jobs',
      headers: { authorization },
      payload: {},
    });
    const job = started.json<{
      jobId: string;
      commands: readonly { commandId: string; operation: string; page: number; size: number }[];
    }>();
    expect(started.statusCode).toBe(200);
    expect(job.commands).toEqual([
      expect.objectContaining({ operation: 'bookings.history.read', page: 0, size: 50 }),
    ]);
    const command = job.commands[0];
    if (!command) throw new Error('Expected history command');
    const submitted = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/activity-history-read-jobs/${job.jobId}/results/${command.commandId}`,
      headers: { authorization },
      payload: {
        payload: {
          content: [
            {
              id: 'private-booking-ref',
              isCancelled: false,
              exercise: {
                id: 'private-exercise-ref',
                direction: { id: 4588, name: 'Открытая игра' },
                type: { id: 1613, name: 'Открытая игра' },
                timeFrom: '2026-07-20T09:00:00.000Z',
                timeTo: '2026-07-20T10:00:00.000Z',
                studio: { name: 'Терехово' },
              },
            },
          ],
          totalPages: 1,
          totalElements: 1,
          last: true,
          numberOfElements: 1,
          size: 50,
          number: 0,
          empty: false,
        },
      },
    });
    expect(submitted.statusCode).toBe(202);
    const completed = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/activity-history-read-jobs/${job.jobId}/complete`,
      headers: { authorization },
      payload: {},
    });
    await app.close();

    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      screen: 'ACTIVITY_HISTORY',
      state: 'READY',
      completedCommands: 1,
      totalCommands: 1,
    });
    expect(project).toHaveBeenCalledTimes(1);
    const projectionInput = project.mock.calls[0]?.[0];
    expect(projectionInput).toMatchObject({
      tenantId,
      userId,
      reason: 'STALE',
      page: { page: 0 },
    });
    expect(projectionInput?.page.records).toHaveLength(1);
  });

  it('relays the projection count alongside the coverage that qualifies it', async () => {
    const base = repository(state({ coverageStatus: 'PARTIAL' }));
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        list: async (input) => ({ ...(await base.list(input)), completedGameCount: 57 }),
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?status=COMPLETED',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();
    expect(response.json()).toMatchObject({
      completedGameCount: 57,
      coverage: 'PARTIAL',
      freshness: 'FRESH',
    });
  });

  it('returns one provider-neutral local projection page', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: repository(state()),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=TRAINING&status=COMPLETED&limit=20',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json()).toMatchObject({
      freshness: 'FRESH',
      coverage: 'COMPLETE',
      items: [
        {
          kind: 'TRAINING',
          status: 'COMPLETED',
          trainerName: 'Иван Тренер',
        },
      ],
    });
    expect(response.body).not.toMatch(/viva|provider|external/i);
  });

  it('returns a strictly normalized confirmed tournament result', async () => {
    const base = repository(state());
    const podiumProfileId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const getPhotoDeliveryIds = vi.fn(() =>
      Promise.resolve(new Map([[podiumProfileId, deliveryId]])),
    );
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        list: () =>
          Promise.resolve({
            items: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                userId,
                kind: 'TOURNAMENT' as const,
                status: 'COMPLETED' as const,
                occurredAt: '2026-08-04T07:00:00.000Z',
                startsAt: '2026-08-04T05:30:00.000Z',
                endsAt: '2026-08-04T07:00:00.000Z',
                title: 'Время на друзей',
                venueName: 'Терехово',
                route: null,
                gameId: null,
                tournamentId: '33333333-3333-4333-8333-333333333333',
                details: {
                  tournamentResult: {
                    status: 'CONFIRMED',
                    podium: [
                      {
                        profileId: podiumProfileId,
                        displayName: 'Иван Петров',
                        avatarUrl: '/public/api/v1/media/profile-photos/a/1',
                        place: 1,
                      },
                      {
                        profileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                        displayName: 'Артём Сидоров',
                        avatarUrl: null,
                        place: 2,
                      },
                      {
                        profileId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                        displayName: 'Максим Орлов',
                        avatarUrl: null,
                        place: 3,
                      },
                    ],
                    viewer: {
                      profileId: userId,
                      displayName: 'Алексей Иванов',
                      avatarUrl: null,
                      place: 5,
                    },
                  },
                },
                sourceRevision: 'tournament:1',
                syncedAt: '2026-08-04T07:05:00.000Z',
              },
            ],
          }),
      },
      profilePhotoMediaRepository: {
        getPhotoObjectKey: () => Promise.resolve(undefined),
        getPhotoDeliveryIds,
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=TOURNAMENT',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      items: [
        {
          tournamentResult: {
            status: 'CONFIRMED',
            podium: [
              { displayName: 'Иван Петров', place: 1 },
              { displayName: 'Артём Сидоров', place: 2 },
              { displayName: 'Максим Орлов', place: 3 },
            ],
            viewer: { profileId: userId, displayName: 'Алексей Иванов', place: 5 },
          },
        },
      ],
    });
    expect(response.body).not.toMatch(/tournamentId|external|provider|viva/i);
    expect(response.body).toContain(
      `/public/api/v1/media/profile-photos/${tenantId}/${deliveryId}`,
    );
    expect(getPhotoDeliveryIds).toHaveBeenCalledWith(tenantId, [
      podiumProfileId,
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      userId,
    ]);
  });

  it('replaces expired participant photos in persisted game history', async () => {
    const getPhotoDeliveryIds = vi.fn(() =>
      Promise.resolve(new Map([[participantUserId, deliveryId]])),
    );
    const base = repository(state());
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        list: () =>
          Promise.resolve({
            items: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                userId,
                kind: 'GAME' as const,
                status: 'COMPLETED' as const,
                occurredAt: '2026-07-20T09:00:00.000Z',
                startsAt: '2026-07-20T09:00:00.000Z',
                endsAt: '2026-07-20T10:00:00.000Z',
                title: 'Игра',
                venueName: 'Терехово',
                route: '/games/11111111-1111-4111-8111-111111111111',
                gameId: '11111111-1111-4111-8111-111111111111',
                tournamentId: null,
                details: {
                  game: {
                    participants: [
                      {
                        userId: participantUserId,
                        displayName: 'Dmitriy Krikunov',
                        avatarUrl: 'http://127.0.0.1:9000/expired.webp?X-Amz-Date=old',
                      },
                    ],
                  },
                },
                sourceRevision: 'game:1',
                syncedAt: '2026-07-21T10:00:00.000Z',
              },
            ],
          }),
      },
      profilePhotoMediaRepository: {
        getPhotoObjectKey: () => Promise.resolve(undefined),
        getPhotoDeliveryIds,
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=GAME',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(
      `/public/api/v1/media/profile-photos/${tenantId}/${deliveryId}`,
    );
    expect(response.body).not.toContain('X-Amz-');
    expect(getPhotoDeliveryIds).toHaveBeenCalledWith(tenantId, [participantUserId]);
  });

  it('shows a result submitted after the history sync by rendering the current viewer card', async () => {
    const gameId = '11111111-1111-4111-8111-111111111111';
    const base = repository(state());
    const activityHistoryGameCards = vi.fn(() =>
      Promise.resolve(
        new Map<string, unknown>([
          [
            gameId,
            {
              id: gameId,
              displayState: 'RESULT_PENDING',
              participants: [
                { userId, displayName: 'Алексей Иванов', role: 'ORGANIZER' },
                { userId: participantUserId, displayName: 'Dmitriy Krikunov', role: 'PLAYER' },
              ],
              resultSummary: {
                state: 'PENDING_CONFIRMATION',
                submittedByUserId: participantUserId,
                sets: [
                  {
                    setNumber: 1,
                    teamA: 6,
                    teamB: 4,
                    teamAUserIds: [userId],
                    teamBUserIds: [participantUserId],
                  },
                ],
              },
            },
          ],
        ]),
      ),
    );
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryGameCards,
      activityHistoryRepository: {
        ...base,
        list: () =>
          Promise.resolve({
            items: [
              {
                id: gameId,
                userId,
                kind: 'GAME' as const,
                status: 'COMPLETED' as const,
                occurredAt: '2026-07-20T09:00:00.000Z',
                startsAt: '2026-07-20T09:00:00.000Z',
                endsAt: '2026-07-20T10:00:00.000Z',
                title: 'Игра',
                venueName: 'Терехово',
                route: `/games/${gameId}`,
                gameId,
                tournamentId: null,
                // The row was synced before the result existed, so its own copy has no score.
                details: {
                  game: { id: gameId, displayState: 'RESULT_REQUIRED', resultSummary: null },
                },
                sourceRevision: 'game:1',
                syncedAt: '2026-07-21T10:00:00.000Z',
              },
            ],
          }),
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=GAME',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(activityHistoryGameCards).toHaveBeenCalledWith({
      tenantId,
      userId,
      gameIds: [gameId],
    });
    const body = response.json<{ items: { game?: unknown }[] }>();
    expect(body.items[0]?.game).toMatchObject({
      displayState: 'RESULT_PENDING',
      resultSummary: { state: 'PENDING_CONFIRMATION', sets: [{ teamA: 6, teamB: 4 }] },
    });
  });

  it.each(['AWAITING_SUBMISSION', 'CONFIRMED', 'DISPUTED'])(
    'selects one game result when a linked archive meets %s',
    async (resultState) => {
      const base = repository(state());
      const gameId = '33333333-3333-4333-8333-333333333333';
      const current = {
        id: gameId,
        displayState: resultState === 'DISPUTED' ? 'RESULT_DISPUTED' : 'COMPLETED',
        resultSummary: { state: resultState },
      };
      const app = await buildApp({
        config,
        logger: createLogger('activity-history-test', 'silent'),
        pool: fakePool(),
        activityHistoryArchive: ({ items }) =>
          Promise.resolve(
            new Map(
              items.map((item) => [
                item.id,
                {
                  result: '6:3, 6:4',
                  status: 'PENDING_REVIEW' as const,
                  card: {
                    kind: 'RATING' as const,
                    players: ['Анна', 'Мария', 'Ирина', 'Вера'].map((displayName) => ({
                      displayName,
                      level: null,
                      levelValue: null,
                      avatarUrl: null,
                    })),
                    sets: [
                      { teamA: 6, teamB: 3, slots: [0, 1, 2, 3] },
                      { teamA: 6, teamB: 4, slots: [0, 1, 2, 3] },
                    ],
                  },
                },
              ]),
            ),
          ),
        activityHistoryGameCards: () => Promise.resolve(new Map([[gameId, current]])),
        activityHistoryRepository: {
          ...base,
          list: async (input) => {
            const stored = (await base.list(input)).items[0]!;
            return {
              items: [
                {
                  ...stored,
                  id: gameId,
                  gameId,
                  kind: 'GAME',
                  title: 'Открытая игра',
                  route: `/games/${gameId}`,
                  details: { occurrenceKey: 'private' },
                },
              ],
            };
          },
        },
      });
      const response = await app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/bookings/history?kind=GAME',
        headers: { authorization: `Bearer ${await token()}` },
      });
      await app.close();
      expect(response.statusCode).toBe(200);
      const item = response.json<{ items: { game?: unknown; result: string | null }[] }>()
        .items[0]!;
      if (resultState === 'AWAITING_SUBMISSION') {
        expect(item.result).toBe('6:3, 6:4');
        expect(item.game).toBeUndefined();
        expect(item).toMatchObject({
          gameResultStatus: 'PENDING_REVIEW',
          gameScorecard: {
            kind: 'RATING',
            players: [
              { displayName: 'Анна' },
              { displayName: 'Мария' },
              { displayName: 'Ирина' },
              { displayName: 'Вера' },
            ],
          },
        });
      } else {
        expect(item.result).toBeNull();
        expect(item.game).toMatchObject(current);
        expect(item).not.toHaveProperty('gameScorecard');
      }
      expect(response.body).not.toContain('private');
    },
  );

  it('keeps the stored game card when the current card read is unavailable', async () => {
    const gameId = '11111111-1111-4111-8111-111111111111';
    const base = repository(state());
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryGameCards: () => Promise.reject(new Error('games read unavailable')),
      activityHistoryRepository: {
        ...base,
        list: () =>
          Promise.resolve({
            items: [
              {
                id: gameId,
                userId,
                kind: 'GAME' as const,
                status: 'COMPLETED' as const,
                occurredAt: '2026-07-20T09:00:00.000Z',
                startsAt: '2026-07-20T09:00:00.000Z',
                endsAt: '2026-07-20T10:00:00.000Z',
                title: 'Игра',
                venueName: 'Терехово',
                route: `/games/${gameId}`,
                gameId,
                tournamentId: null,
                details: { game: { id: gameId, displayState: 'COMPLETED', resultSummary: null } },
                sourceRevision: 'game:1',
                syncedAt: '2026-07-21T10:00:00.000Z',
              },
            ],
          }),
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=GAME',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    const body = response.json<{ items: { game?: unknown }[] }>();
    expect(body.items[0]?.game).toMatchObject({ displayState: 'COMPLETED' });
  });

  it('refreshes an uncovered range once before returning persisted history', async () => {
    let current = state({
      coverageStatus: 'UNSYNCED',
      freshness: 'UNSYNCED',
      lastSuccessAt: null,
      staleAt: null,
      oldestSyncedAt: null,
      sourceRevision: null,
      updatedAt: null,
    });
    const base = repository(current);
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        getSyncState: () => Promise.resolve(current),
      },
      activityHistoryRefresher: {
        refresh: () => {
          current = state();
          return Promise.resolve();
        },
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ coverage: 'COMPLETE' });
  });

  it('does not turn an unsynchronized provider failure into an empty history', async () => {
    const unsynced = state({
      coverageStatus: 'UNSYNCED',
      freshness: 'UNSYNCED',
      lastSuccessAt: null,
      staleAt: null,
      oldestSyncedAt: null,
      sourceRevision: null,
      updatedAt: null,
    });
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: repository(unsynced),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'BOOKING_HISTORY_UNAVAILABLE' });
  });

  it('serves persisted local game history as partial when provider coverage is unsynchronized', async () => {
    const unsynced = state({
      coverageStatus: 'UNSYNCED',
      freshness: 'UNSYNCED',
      lastSuccessAt: null,
      staleAt: null,
      oldestSyncedAt: null,
      sourceRevision: null,
      updatedAt: null,
    });
    const base = repository(unsynced);
    const list = vi.fn(() =>
      Promise.resolve({
        items: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            userId,
            kind: 'GAME' as const,
            status: 'COMPLETED' as const,
            occurredAt: '2026-07-20T10:00:00.000Z',
            startsAt: '2026-07-20T09:00:00.000Z',
            endsAt: '2026-07-20T10:00:00.000Z',
            title: 'Локальная игра',
            venueName: 'ПадлхАБ',
            route: '/games/11111111-1111-4111-8111-111111111111',
            gameId: '11111111-1111-4111-8111-111111111111',
            tournamentId: null,
            details: {
              resultId: '22222222-2222-4222-8222-222222222222',
              resultRevision: 1,
              sets: [{ setNumber: 1, teamAUserIds: [], teamBUserIds: [], teamA: 6, teamB: 4 }],
            },
            sourceRevision: 'game-result:v1',
            syncedAt: '2026-07-21T10:00:00.000Z',
          },
        ],
      }),
    );
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        list,
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?status=COMPLETED&limit=20',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(list).toHaveBeenCalledWith({
      tenantId,
      userId,
      kind: 'GAME',
      status: 'COMPLETED',
      limit: 20,
    });
    expect(response.json()).toMatchObject({
      coverage: 'PARTIAL',
      freshness: 'STALE',
      generatedAt: '2026-07-21T10:00:00.000Z',
      items: [{ kind: 'GAME', title: 'Локальная игра', result: '6:4' }],
    });
  });

  it('does not send the browser around a coverage loop while the server is paging', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      historyAdminSync: true,
      activityHistoryRepository: {
        ...repository(
          state({
            coverageStatus: 'PARTIAL',
            sourceRevision: 'admin1:{}',
            nextProviderCursor: '3',
          }),
        ),
        list: () => Promise.resolve({ items: [] }),
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=TRAINING',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();
    expect(response.json()).toMatchObject({ items: [], coverage: 'PARTIAL', nextCursor: null });
  });

  it('keeps a continuation cursor when the requested filter is empty but coverage is partial', async () => {
    const partial = state({
      coverageStatus: 'PARTIAL',
      nextProviderCursor: '3',
    });
    const base = repository(partial);
    const app = await buildApp({
      config,
      logger: createLogger('activity-history-test', 'silent'),
      pool: fakePool(),
      activityHistoryRepository: {
        ...base,
        list: () => Promise.resolve({ items: [] }),
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/history?kind=TRAINING',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await app.close();
    const payload = response.json<{
      items: unknown[];
      coverage: string;
      nextCursor?: string;
    }>();

    expect(response.statusCode).toBe(200);
    expect(payload).toMatchObject({ items: [], coverage: 'PARTIAL' });
    expect(payload.nextCursor).toEqual(expect.any(String));
  });
});

it.each(['member', 'unavailable', 'other', 'old', 'ambiguous', 'foreign'] as const)(
  'returns only verified per-event facts in the player history (%s)',
  async (mode) => {
    const base = repository(state());
    const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const eventId = '33333333-3333-4333-8333-333333333333';
    const startsAt = mode === 'old' ? '2026-12-31T20:59:59Z' : '2026-12-31T21:00:00Z';
    const app = await buildApp({
      config,
      logger: createLogger('history', 'silent'),
      pool: fakePool(),
      communityDirectory: {
        listMemberships: ({ userId: viewer }) => {
          expect(viewer).toBe(userId);
          if (mode === 'unavailable') return Promise.reject(new Error('unavailable'));
          return Promise.resolve({
            items:
              mode === 'other'
                ? []
                : [
                    {
                      id,
                      title: 'Клуб',
                      route: '/club',
                      logoUrl: null,
                      isVerified: true,
                      unreadChatCount: 0,
                    },
                  ],
          });
        },
      },
      activityHistoryRepository: {
        ...base,
        list: () =>
          Promise.resolve({
            items: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                userId,
                kind: 'TOURNAMENT',
                status: 'COMPLETED',
                startsAt,
                occurredAt: startsAt,
                endsAt: null,
                title: 'Турнир',
                venueName: 'Клуб',
                gameId: null,
                route: null,
                tournamentId: eventId,
                syncedAt: startsAt,
                sourceRevision: '1',
                details: {
                  league: {
                    viewerId: mode === 'foreign' ? id : userId,
                    place: mode === 'ambiguous' ? null : 2,
                    paired: true,
                    fieldSize: 4,
                    pointsDiff: 0,
                    communities: [{ id, name: 'Клуб', privateValue: 'internal' }],
                    ratingId: id,
                  },
                },
              },
            ],
          }),
      },
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/bookings/history?kind=TOURNAMENT&status=COMPLETED',
        headers: { authorization: `Bearer ${await token()}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toMatch(
        /tournamentId|tournamentResult|viewerId|ratingId|privateValue|internal/,
      );
      const item = res.json<{ items: { league?: { score?: unknown } }[] }>().items[0]!;
      if (mode === 'foreign') expect(item.league).toBeUndefined();
      else
        expect(item.league).toMatchObject({
          eventId,
          place: mode === 'ambiguous' ? null : 2,
          paired: true,
          pointsDiff: 0,
          communities: [{ id, name: 'Клуб' }],
        });
      if (mode === 'member')
        expect(item.league?.score).toMatchObject({
          participation: 150,
          placeBonus: 200,
          total: 350,
        });
      else expect(item.league?.score).toBeUndefined();
    } finally {
      await app.close();
    }
  },
);
