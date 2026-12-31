import { LegacyTournamentSummaryAdapter } from '@phub/legacy-games-adapter';
import { MemoryEventCatalogSnapshotStore } from './event-catalog-snapshot-store.js';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryBookingScreenReadJobStore } from './booking-screen-read-job-store.js';
import {
  registerBookingRecommendationRoutes,
  tournamentStationBindings,
  type EventCatalogItem,
} from './booking-recommendation-routes.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000001';
const path = '/user/api/v1/local-padel/booking-screen-read-jobs';
const apps: FastifyInstance[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
function setup(
  failTournament = false,
  overrides: Partial<Parameters<typeof registerBookingRecommendationRoutes>[1]> = {},
) {
  const viewer: { sid: string; revision: string | undefined } = {
    sid: '30000000-0000-4000-8000-000000000001',
    revision: '125',
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-07-17T12:00:00Z'));
  const app = Fastify();
  apps.push(app);
  const store = new MemoryBookingScreenReadJobStore();
  const snapshots = new MemoryEventCatalogSnapshotStore<EventCatalogItem>();
  const readDate = failTournament
    ? vi.fn().mockRejectedValue(new Error('offline'))
    : vi.fn().mockResolvedValue([
        {
          id: '70000000-0000-4000-8000-000000000001',
          title: 'Test tournament',
          format: 'Американо',
          startsAt: '2026-07-19T09:00:00Z',
          endsAt: '2026-07-19T11:00:00Z',
          venue: 'Test station',
          trainerName: null,
          levelRange: null,
          organizer: null,
          capacity: { total: 16, registered: 2, open: 14, waitlist: 0 },
          status: 'REGISTRATION',
          route: '/tournaments?event=70000000-0000-4000-8000-000000000001',
        },
      ]);
  const authenticate = (request: FastifyRequest): Promise<void> => {
    request.tenantId = tenantId;
    request.padlHubClaims = {
      sub: userId,
      tenants: [tenantId],
      roles: ['client'],
      permissions: ['games.play'],
      sid: viewer.sid,
    };
    return Promise.resolve();
  };
  registerBookingRecommendationRoutes(app, {
    clientAssistedJobStore: store,
    eventCatalogSnapshotStore: snapshots,
    gameRepository: {
      listRecommendationCardProjections: vi.fn().mockResolvedValue({ candidates: [], history: [] }),
    },
    preferencesRepository: {
      getRecommendationProfile: vi.fn().mockResolvedValue({
        playerLevel: null,
        preferences: {
          favoriteStationIds: [],
          preferredTimeWindows: [],
          useHistory: false,
          version: 0,
          updatedAt: null,
        },
      }),
    } as never,
    tournamentSource: { readDate },
    publicTenantHandlers: [authenticate],
    authenticatedTenantHandlers: [authenticate],
    getTrainingRoutingRevision: () => Promise.resolve(viewer.revision),
    ...overrides,
  });
  return { app, store, readDate, snapshots, viewer };
}
describe('weekly Home preview', () => {
  const url = '/user/api/v1/local-padel/recommendations/bookings?limit=6';
  const training = {
    id: '40000000-0000-4000-8000-000000000001',
    kind: 'TRAINING',
    title: 'Training',
    startsAt: '2026-07-17T14:00:00Z',
    endsAt: '2026-07-17T15:00:00Z',
    station: { id: '50000000-0000-4000-8000-000000000001', name: 'Station', shortAddress: null },
    capacity: { total: 4, open: 2 },
    levelRange: null,
    host: null,
    timezone: 'Europe/Moscow',
    route: '/trainings/test',
  } as const;

  it('reads only CUP and local Games for Home, including when CUP fails or another tenant requests the page', async () => {
    const schedule = vi.fn().mockResolvedValue([training]);
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        activities: [training],
        tournaments: [],
        stations: new Map(),
        incomplete: false,
      })
      .mockRejectedValue(new Error('offline'));
    const token = vi.fn();
    const { app, readDate } = setup(false, {
      homeEvents: { read },
      exerciseSource: { readDate: schedule, serverManaged: true },
      getExerciseAccessToken: token,
    });
    const home = url + '&surface=HOME';
    const result = await app.inject({ method: 'GET', url: home });
    expect(result.statusCode).toBe(200);
    expect(result.json<{ items: unknown[] }>().items).toHaveLength(1);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        dates: expect.arrayContaining(['2026-07-17', '2026-07-23']) as unknown,
      }),
    );
    for (const route of [
      home,
      home + '&localDate=2026-07-17',
      home.replace('local-padel', 'other'),
    ]) {
      const res = await app.inject({ method: 'GET', url: route });
      expect(res.json()).toMatchObject({ items: [], incomplete: true });
    }
    expect(read).toHaveBeenCalledTimes(3);
    for (const platform of ['ios', 'android']) {
      const res = await app.inject({ method: 'GET', url, headers: { 'x-app-platform': platform } });
      expect(res.json()).toMatchObject({ items: [], incomplete: true });
    }
    expect(read).toHaveBeenCalledTimes(5);
    expect((await app.inject({ method: 'GET', url: url + '&surface=VIVA' })).statusCode).toBe(400);
    expect(schedule).not.toHaveBeenCalled();
    expect(readDate).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });

  it('does not wait for outstanding reads and reuses only fresh successful server days', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const schedule = vi.fn(async ({ date }: { date: string }) => {
      await slow;
      return date === '2026-07-17' ? [training] : [];
    });
    const { app, readDate } = setup(false, {
      exerciseSource: { serverManaged: true, readDate: schedule },
    });
    const preview = () => app.inject({ url: url + '&preview=true' });
    const cold = await preview();
    expect(cold.statusCode).toBe(200);
    expect(cold.json()).toMatchObject({ items: [], nextCursor: null });
    expect(cold.headers['cache-control']).toContain('no-store');
    expect(schedule).not.toHaveBeenCalled();
    expect(readDate).not.toHaveBeenCalled();
    const first = app.inject({ url }).then((r) => r.statusCode);
    const second = app.inject({ url }).then((r) => r.statusCode);
    await vi.waitFor(() => expect(readDate).toHaveBeenCalledTimes(14));
    expect((await preview()).json<{ items: unknown[] }>().items).toEqual([]);
    release();
    expect(await Promise.all([first, second])).toEqual([200, 200]);
    expect(schedule).toHaveBeenCalledTimes(7);
    expect((await preview()).json<{ items: unknown[] }>().items).toMatchObject([
      { kind: 'TRAINING' },
    ]);
    await app.inject({ url });
    expect(schedule).toHaveBeenCalledTimes(7);
    vi.setSystemTime(new Date('2026-07-17T12:01:01Z'));
    expect((await preview()).json<{ items: unknown[] }>().items).toEqual([]);
    schedule.mockRejectedValueOnce(new Error('offline'));
    await app.inject({ url });
    await app.inject({ url });
    expect(schedule).toHaveBeenCalledTimes(15);
  });

  it('isolates cached schedule days by tenant and rechecks eligibility for each viewer', async () => {
    let tenant = tenantId;
    let level = 'C';
    const schedule = vi
      .fn()
      .mockResolvedValue([{ ...training, levelRange: { from: 'C', to: 'C' } }]);
    const { app } = setup(false, {
      authenticatedTenantHandlers: [
        (request) => {
          request.tenantId = tenant;
          request.padlHubClaims = {
            sub: level === 'C' ? userId : '20000000-0000-4000-8000-000000000002',
            tenants: [tenant],
            sid: '30000000-0000-4000-8000-000000000001',
            permissions: ['games.play'],
            roles: ['client'],
          };
          return Promise.resolve();
        },
      ],
      preferencesRepository: {
        getRecommendationProfile: vi.fn().mockImplementation(() =>
          Promise.resolve({
            playerLevel: level,
            preferences: {
              favoriteStationIds: [],
              preferredTimeWindows: [],
              useHistory: false,
              version: 0,
              updatedAt: null,
            },
          }),
        ),
      } as never,
      exerciseSource: { serverManaged: true, readDate: schedule },
    });
    const preview = () => app.inject({ url: url + '&preview=true' });
    await app.inject({ url: url + '&localDate=2026-07-17' });
    expect((await preview()).json()).toMatchObject({ items: [{ kind: 'TRAINING' }] });
    level = 'A';
    expect((await preview()).json()).toMatchObject({ items: [] });
    level = 'C';
    tenant = '10000000-0000-4000-8000-000000000002';
    expect((await preview()).json()).toMatchObject({ items: [] });
    expect(schedule).toHaveBeenCalledOnce();
  });

  it('uses the public CUP summary cache, excludes full events and never returns a preview cursor', async () => {
    const readDate = vi.fn().mockRejectedValue(new Error('must not fetch'));
    const peekFreshDate = vi.fn().mockReturnValue(
      [0, 1, 2].map((n) => ({
        id: '70000000-0000-4000-8000-00000000000' + n,
        title: 'Cup ' + n,
        startsAt: '2026-07-19T09:00:00Z',
        endsAt: '2026-07-19T11:00:00Z',
        venue: 'Station',
        levelRange: null,
        organizer: null,
        trainerName: null,
        capacity: { total: 4, open: n },
        route: '/tournaments',
      })),
    );
    const { app } = setup(false, { tournamentSource: { readDate, peekFreshDate } });
    const preview = await app.inject({ url: url.replace('limit=6', 'limit=1') + '&preview=true' });
    expect(preview.json()).toMatchObject({
      items: [{ kind: 'TOURNAMENT', activity: { title: 'Cup 1' } }],
      nextCursor: null,
    });
    expect(readDate).not.toHaveBeenCalled();
    expect(peekFreshDate).toHaveBeenCalledTimes(7);
  });

  it('does not reuse delegated schedules or start a delegated read on preview', async () => {
    const schedule = vi.fn().mockResolvedValue([training]);
    const getExerciseAccessToken = vi.fn().mockResolvedValue('test');
    const { app } = setup(false, {
      exerciseSource: { readDate: schedule },
      getExerciseAccessToken,
    });
    await app.inject({ url });
    const response = await app.inject({ url: url + '&preview=true' });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ items: unknown[] }>().items).toEqual([]);
    expect(schedule).toHaveBeenCalledTimes(7);
    expect(getExerciseAccessToken).toHaveBeenCalledOnce();
  });

  it.each([
    'preview=yes',
    'preview=true&localDate=2026-07-18',
    'preview=true&cursor=1234567890123456',
  ])('rejects invalid preview combinations %s', async (query) => {
    const { app, readDate } = setup();
    expect((await app.inject({ url: url + '&' + query })).statusCode).toBe(400);
    expect(readDate).not.toHaveBeenCalled();
  });
});

describe('date-specific recommendation read jobs', () => {
  it('persists the last visible calendar day and issues exactly one schedule read; legacy reads keep seven days', async () => {
    const { app, store } = setup();
    const response = await app.inject({
      method: 'POST',
      url: path,
      payload: { screen: 'FOR_ME', localDate: '2026-07-31' },
    });
    expect(response.statusCode).toBe(200);
    const job = response.json<{
      jobId: string;
      commands: [{ commandId: string; operation: string; date: string }];
    }>();
    expect(job.commands).toHaveLength(1);
    expect(job.commands[0]).toMatchObject({ operation: 'schedule.read', date: '2026-07-31' });
    expect(typeof job.commands[0].commandId).toBe('string');
    expect(await store.get(job.jobId)).toMatchObject({ tenantId, userId, localDate: '2026-07-31' });
    const legacy = await app.inject({ method: 'POST', url: path, payload: { screen: 'FOR_ME' } });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json<{ commands: unknown[] }>().commands).toHaveLength(7);
  });
  it.each([
    { screen: 'FOR_ME', localDate: '2026-02-30' },
    { screen: 'FOR_ME', localDate: '2026-07-16' },
    { screen: 'FOR_ME', localDate: '2026-08-01' },
    { screen: 'FOR_ME', localDate: null },
    { screen: 'FOR_ME', localDate: ['2026-07-19'] },
    { screen: 'GROUP_TRAININGS', localDate: '2026-07-19' },
    { screen: 'MY_BOOKINGS', localDate: '2026-07-19' },
    { screen: 'FOR_ME', localDate: '2026-07-19', providerUrl: 'https://invalid.test' },
  ])('rejects invalid or out-of-scope inputs: %j', async (payload) => {
    const { app, readDate } = setup();
    const response = await app.inject({ method: 'POST', url: path, payload });
    expect(response.statusCode).toBe(400);
    expect(readDate).not.toHaveBeenCalled();
  });
  it.each([
    [false, false],
    [true, true],
    [false, true],
  ])(
    'keeps available tournaments and reports completeness (tournament failure %s, schedule complete %s)',
    async (failTournament, scheduleComplete) => {
      const { app, store, readDate } = setup(failTournament);
      const response = await app.inject({
        method: 'POST',
        url: path,
        payload: { screen: 'FOR_ME', localDate: '2026-07-19' },
      });
      const job = response.json<{
        jobId: string;
        commands: [{ commandId: string; operation: string; date: string }];
      }>();
      if (scheduleComplete)
        await store.putResult(
          job.jobId,
          {
            kind: 'schedule',
            commandId: job.commands[0].commandId,
            activities: [],
            acceptedAt: new Date().toISOString(),
          },
          120,
        );
      const completed = await app.inject({
        method: 'POST',
        url: `${path}/${job.jobId}/complete`,
        payload: { limit: 14, phase: 'FULL' },
      });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toMatchObject({
        state: !failTournament && scheduleComplete ? 'READY' : 'PARTIAL',
        page: { nextCursor: null },
      });
      expect(readDate).toHaveBeenCalledExactlyOnceWith('2026-07-19');
      const items = completed.json<{ page: { items: { kind: string }[] } }>().page.items;
      expect(items.map((item) => item.kind)).toEqual(failTournament ? [] : ['TOURNAMENT']);
    },
  );
});

it('requires both fixed regions per training date and isolates untrusted results from other screens', async () => {
  const { app, viewer } = setup();
  const headers = { 'x-app-platform': 'web' };
  const date = '2026-07-18';
  const query = {
    surface: 'TRAININGS',
    localDates: [date],
    kinds: ['GROUP_TRAINING'],
    availability: 'INCLUDE_FULL',
    limit: 1,
  };
  const start = (body: object) =>
    app.inject({
      headers,
      method: 'POST',
      url: path,
      payload: { screen: 'EVENT_CATALOG', query, ...body },
    });
  expect((await start({})).json<{ commands: unknown[] }>().commands).toHaveLength(1);
  expect((await start({ trainingDirectoryVersion: 3 })).statusCode).toBe(400);
  expect((await start({ trainingDirectoryVersion: 2, city: 'other' })).statusCode).toBe(400);
  expect(
    (
      await start({
        trainingDirectoryVersion: 2,
        query: { ...query, localDates: Array.from({ length: 8 }, (_, n) => '2026-07-' + (18 + n)) },
      })
    ).statusCode,
  ).toBe(400);
  for (const date of ['2026-07-16', '2027-07-16', '2026-09-31']) {
    const invalid = await start({
      trainingDirectoryVersion: 2,
      query: { ...query, localDates: [date] },
    });
    expect(invalid.statusCode).toBe(400);
  }
  expect(
    (
      await start({
        trainingDirectoryVersion: 2,
        query: { ...query, localDates: ['2026-07-17', '2027-07-15'] },
      })
    ).statusCode,
  ).toBe(200);
  viewer.revision = undefined;
  expect((await start({ trainingDirectoryVersion: 2 })).statusCode).toBe(503);
  viewer.revision = '125';
  headers['x-app-platform'] = 'android';
  expect((await start({ trainingDirectoryVersion: 2 })).statusCode).toBe(503);
  headers['x-app-platform'] = 'web';
  const job = (await start({ trainingDirectoryVersion: 2 })).json<{
    jobId: string;
    commands: { commandId: string; directoryRegion: string }[];
  }>();
  expect(job.commands.map((c) => c.directoryRegion)).toEqual(['default', 'spb']);
  const submit = (index: number, payload: unknown) =>
    app.inject({
      headers,
      method: 'POST',
      url: path + '/' + job.jobId + '/results/' + job.commands[index]!.commandId,
      payload: { payload },
    });
  const complete = () =>
    app.inject({
      headers,
      method: 'POST',
      url: path + '/' + job.jobId + '/complete',
      payload: { limit: 1 },
    });
  const sid = viewer.sid;
  viewer.sid = '30000000-0000-4000-8000-000000000002';
  expect((await submit(0, [])).statusCode).toBe(404);
  expect((await complete()).statusCode).toBe(404);
  viewer.sid = sid;
  viewer.revision = '126';
  expect((await submit(0, [])).statusCode).toBe(404);
  viewer.revision = '125';
  headers['x-app-platform'] = 'ios';
  expect((await submit(0, [])).statusCode).toBe(404);
  headers['x-app-platform'] = 'web';
  const exercise = {
    id: 'private-id',
    type: { id: 605, name: 'Групповая тренировка' },
    direction: { name: 'Академия падел' },
    timeFrom: date + 'T10:00:00+03:00',
    timeTo: date + 'T11:00:00+03:00',
    studio: { id: 'private-studio', name: 'Station' },
    freePlaces: 2,
  };
  expect(
    (await submit(0, [exercise, { ...exercise, id: 'cancel', canceled: true }])).statusCode,
  ).toBe(202);
  expect((await submit(1, [{ ...exercise, status: 'UNEXPECTED' }])).statusCode).toBe(400);
  const partial = await complete();
  expect(partial.json()).toMatchObject({
    catalog: { state: 'PARTIAL', items: [{ kind: 'GROUP_TRAINING' }], totalMatched: null },
  });
  expect(
    (
      await submit(1, [
        exercise,
        { ...exercise, id: 'third' },
        {
          ...exercise,
          id: 'second',
          type: { id: 1755, name: 'Пробная групповая' },
          direction: { id: 4971, name: 'Пробная групповая тренировка' },
        },
      ])
    ).statusCode,
  ).toBe(202);
  const ready = await complete();
  expect(ready.json()).toMatchObject({
    completedCommands: 2,
    catalog: { state: 'READY', totalMatched: 3 },
  });
  expect(ready.body).not.toContain('private-id');
  expect(ready.body).not.toContain('trainingDirectoryVersion');
  const next = (cursor: string) =>
    app.inject({
      headers,
      method: 'GET',
      url: '/user/api/v2/local-padel/event-catalog?limit=1&cursor=' + cursor,
    });
  expect(ready.body).not.toContain('directoryBinding');
  viewer.sid = '30000000-0000-4000-8000-000000000002';
  expect(
    (await next(ready.json<{ catalog: { nextCursor: string } }>().catalog.nextCursor)).statusCode,
  ).toBe(400);
  viewer.sid = sid;
  vi.setSystemTime(Date.now() + 590_000);
  const second = await next(ready.json<{ catalog: { nextCursor: string } }>().catalog.nextCursor);
  expect(second.statusCode).toBe(200);
  vi.setSystemTime(Date.now() + 11_000);
  expect((await next(second.json<{ nextCursor: string }>().nextCursor)).statusCode).toBe(410);
});

it('retains the sliding lifetime of GAMES cursors and returns 410 after inactivity', async () => {
  const { app, snapshots } = setup();
  const binding = { tenantId, userId, snapshotId: 'games', queryHash: 'games-query' };
  await snapshots.create(
    {
      ...binding,
      version: 'a'.repeat(64),
      generatedAt: new Date().toISOString(),
      staleAt: new Date(Date.now() + 600000).toISOString(),
      state: 'READY',
      items: Array.from({ length: 4 }, () => ({ kind: 'GAME' }) as EventCatalogItem),
      metadata: { totalMatched: 4, facets: null, sourceStatus: [] },
    },
    600,
  );
  const first = await snapshots.firstPage({ ...binding, limit: 1, ttlSeconds: 600 });
  if (first.outcome !== 'PAGE') throw Error('Missing fixture');
  let nextCursor = first.page.nextCursor;
  for (const ms of [590000, 11000, 601000]) {
    vi.setSystemTime(Date.now() + ms);
    expect(nextCursor).toBeTruthy();
    const page = await app.inject({
      method: 'GET',
      url: '/user/api/v2/local-padel/event-catalog?limit=1&cursor=' + nextCursor,
    });
    expect(page.statusCode).toBe(ms === 601000 ? 410 : 200);
    if (page.statusCode === 200) nextCursor = page.json<{ nextCursor: string }>().nextCursor;
  }
});

it.each([
  'mapped',
  'off',
  'otherTenant',
  'slug',
  'timezone',
  'unpublished',
  'conflict',
  'unknown',
  'name',
] as const)(
  'uses verified published stations for GAMES tournaments without importing legacy mappings (%s)',
  async (mode) => {
    const studioId = '00000000-0000-4000-8000-000000000004';
    const stationId = '00000000-0000-4000-8000-000000000005';
    const slug = 'station',
      studioName = 'Test station',
      timeZone = 'Europe/Moscow';
    const source = new LegacyTournamentSummaryAdapter({
      fetchImplementation: () =>
        Promise.resolve(
          Response.json(
            ['current', 'started', 'private', 'cancelled'].map((id) => ({
              id,
              studioId: mode === 'unknown' ? stationId : studioId,
              studioName: mode === 'name' ? 'Other' : studioName,
              name: 'Test ' + id,
              maxPlayers: 10,
              participantsCount: 3,
              rawStatus: id === 'cancelled' ? 'CANCELLED' : 'REGISTRATION',
              isPublic: id !== 'private',
              startsAt: id === 'started' ? '2026-07-17T11:00:00Z' : '2026-07-17T13:00:00Z',
              endsAt: '2026-07-17T14:00:00Z',
            })),
          ),
        ),
    });
    const { app } = setup(false, {
      tournamentSource: source,
      tournamentStations: tournamentStationBindings({
        LK1_DISCOVERY_ENABLED: mode !== 'off',
        LK1_DISCOVERY_TARGET_TENANT: 'local-padel',
        LK1_DISCOVERY_NODE_RED_APPROVALS: {
          mode: 'MAPPED_PUBLIC',
          studios: [{ studioId, studioName, slug }],
        },
        LK1_DISCOVERY_STATIONS: { [studioId]: { stationId, timeZone } },
      }),
      bookingScreenMappingRepository: {
        resolve: ({ stationExternalIds }) =>
          Promise.resolve({
            bookings: [],
            games: [],
            stations:
              mode === 'conflict'
                ? [{ stationId: 'different', externalId: stationExternalIds![0]! }]
                : [],
          }),
      },
      locationRepository: {
        getPublished: vi.fn().mockResolvedValue(
          mode === 'unpublished'
            ? undefined
            : {
                id: stationId,
                title: studioName,
                slug: mode === 'slug' ? 'other' : slug,
                timezone: mode === 'timezone' ? 'Asia/Tokyo' : timeZone,
                publicationStatus: 'PUBLISHED',
                address: null,
              },
        ),
      },
    });
    const url = mode === 'otherTenant' ? path.replace('local-padel', 'another') : path;
    const start = await app.inject({
      method: 'POST',
      url,
      payload: {
        screen: 'EVENT_CATALOG',
        query: {
          surface: 'GAMES',
          localDates: ['2026-07-17'],
          kinds: ['TOURNAMENT'],
          availability: 'INCLUDE_FULL',
          limit: 20,
        },
      },
    });
    expect(start.statusCode).toBe(200);
    const completed = await app.inject({
      method: 'POST',
      url: url + '/' + start.json<{ jobId: string }>().jobId + '/complete',
      payload: { limit: 20 },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.body).not.toContain(studioId);
    expect(completed.json()).toMatchObject({
      catalog:
        mode === 'mapped'
          ? {
              state: 'READY',
              totalMatched: 1,
              items: [
                {
                  kind: 'TOURNAMENT',
                  station: { id: stationId },
                  tournament: { title: 'Test current', capacity: { open: 7 } },
                },
              ],
            }
          : { state: 'PARTIAL', items: [] },
    });
  },
);

describe('server-managed recommendation reads', () => {
  it('reads exactly localDate from the server-managed source without requesting a user Viva token', async () => {
    const readDate = vi.fn().mockResolvedValue([]);
    const getExerciseAccessToken = vi.fn();
    const { app } = setup(false, {
      exerciseSource: { readDate, serverManaged: true },
      getExerciseAccessToken,
    });

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/recommendations/bookings?limit=6&localDate=2026-07-31',
    });

    expect(response.statusCode).toBe(200);
    expect(readDate).toHaveBeenCalledTimes(1);
    expect(readDate.mock.calls[0]?.[0]).toMatchObject({ date: '2026-07-31' });
    expect(getExerciseAccessToken).not.toHaveBeenCalled();
  });

  it('rejects a localDate outside the seven-day recommendation window', async () => {
    const { app } = setup(false, {
      exerciseSource: { readDate: vi.fn(), serverManaged: true },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/recommendations/bookings?limit=6&localDate=2026-08-01',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'BOOKING_RECOMMENDATIONS_QUERY_INVALID' });
  });
});

describe('server-managed GAMES event catalog', () => {
  it('fills missing schedule results from the server-managed admin source on completion', async () => {
    const readDate = vi.fn().mockResolvedValue([
      {
        id: 'activity-1',
        kind: 'TRAINING',
        title: 'Игра + Тренер. Уровень D',
        startsAt: '2026-07-19T10:00:00.000Z',
        endsAt: '2026-07-19T11:30:00.000Z',
        timezone: 'Europe/Moscow',
        station: { id: 'station-1', name: 'Терехово', shortAddress: null },
        category: { id: 'category-1', name: 'Игра + Тренер. Уровень D' },
        levelRange: null,
        capacity: { total: 4, open: 2 },
        host: null,
        route: '/trainings?event=activity-1',
      },
    ]);
    const readExerciseExternalId = vi.fn().mockReturnValue('exercise-ext-1');
    const resolve = vi.fn().mockResolvedValue({ games: [], stations: [], bookings: [] });
    const { app } = setup(false, {
      exerciseSource: { readDate, readExerciseExternalId, serverManaged: true },
      bookingScreenMappingRepository: { resolve },
    });
    const started = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/booking-screen-read-jobs',
      payload: {
        screen: 'EVENT_CATALOG',
        query: {
          surface: 'GAMES',
          localDates: ['2026-07-19'],
          kinds: ['GAME', 'COACH_GAME', 'TOURNAMENT'],
          availability: 'INCLUDE_FULL',
          limit: 20,
        },
      },
    });
    expect(started.statusCode).toBe(200);
    const job = started.json<{ readonly jobId: string; readonly commands: unknown[] }>();
    expect(job.commands.length).toBeGreaterThan(0);

    const completed = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/booking-screen-read-jobs/${job.jobId}/complete`,
      payload: { limit: 20 },
    });

    expect(completed.statusCode).toBe(200);
    expect(readDate).toHaveBeenCalledTimes(job.commands.length);
    expect(resolve).toHaveBeenCalledTimes(1);
    const mappingArg = resolve.mock.calls[0]?.[0] as
      { exerciseAssociationIds?: string[] } | undefined;
    expect(mappingArg?.exerciseAssociationIds).toContain('exercise-ext-1');
    const body = completed.json<{
      readonly completedCommands: number;
      readonly totalCommands: number;
      readonly catalog: { readonly items: readonly { readonly kind: string }[] };
    }>();
    expect(body).toMatchObject({
      completedCommands: job.commands.length,
      totalCommands: job.commands.length,
    });
    expect(body.catalog.items).toHaveLength(1);
    expect(body.catalog.items[0]?.kind).toBe('COACH_GAME');
  });
});
