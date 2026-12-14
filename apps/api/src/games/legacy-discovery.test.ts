import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLegacyDiscoverySource, projectLegacyDiscovery } from '@phub/legacy-games-adapter';

import { createLegacyDiscoveryRuntime, excludeCanonicalLegacyGames } from './legacy-discovery.js';
import { buildAppWithActiveSession as buildApp } from '../testing/build-test-app.js';

const now = new Date('2026-12-06T12:00:00.000Z');
const sourceTenant = 'lk1-fixture';
const targetTenant = 'lk2-test';
const sourceUri = 'mongodb://127.0.0.1:1';
const station = { stationId: '4b2fe49a-1503-4107-8bee-39420abc0001', timeZone: 'Europe/Moscow' };
const secondStation = {
  stationId: '4b2fe49a-1503-4107-8bee-39420abc0002',
  timeZone: 'Europe/Moscow',
};
const stations = { 'studio-fixture': station, 'other-studio-fixture': secondStation };
const pricingPolicy = {
  id: 'fixture-policy',
  pricingMode: 'PER_PARTICIPANT_HOUR',
  currency: 'RUB',
  fourPlayersHourlyAmount: 1250,
  twoTeamsHourlyAmount: 1850,
};

const past = { timeFromIso: '2026-12-05T12:00:00.000Z', timeToIso: '2026-12-05T13:00:00.000Z' };
const future = { timeFromIso: '2026-12-07T12:00:00.000Z', timeToIso: '2026-12-07T13:00:00.000Z' };

const game = (id: string, time = future) => ({
  id,
  tenantKey: sourceTenant,
  status: 'PAID',
  archived: false,
  organizer: { id: 'organizer-fixture', name: 'Организатор', phone: 'synthetic-private-phone' },
  participants: [
    { id: 'player-fixture', name: 'Игрок', status: 'CONFIRMED' },
    { id: 'inactive-fixture', name: 'Вышедший', status: 'CANCELLED' },
    { id: 'waitlist-fixture', name: 'Очередь', status: 'WAITLIST' },
  ],
  metadata: { gameTitle: id, organizerInMatch: true },
  settings: { isPrivate: false },
  booking: {
    ...time,
    studioId: 'studio-fixture',
    studioName: 'Тестовая станция',
    roomName: 'Корт 1',
  },
});
const finished = {
  ...game('finished-fixture', past),
  resultId: 'result-one',
  resultStatus: 'CONFIRMED',
  resultLifecycleState: 'CONFIRMED',
};
const score = {
  tenantKey: sourceTenant,
  gameId: finished.id,
  id: 'result-one',
  status: 'CONFIRMED',
  lifecycleState: 'CONFIRMED',
  submittedAtTs: 1,
  score: { teamA: 12, teamB: 7 },
  sets: [
    { left: 6, right: 3 },
    { left: 6, right: 4 },
  ],
  submittedBy: { phone: 'synthetic-private-phone' },
};

type Query = Record<string, unknown> & { tenantKey: string; gameId?: { $in: string[] } };
type ReadOptions = { session: unknown; projection: Record<string, unknown>; signal: AbortSignal };

const targetId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const otherId = '86afbe01-0318-4dd2-bc25-303b7bf0d431';
const config = loadConfig({
  APP_ENV: 'ci',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
});
const servers: Awaited<ReturnType<typeof buildApp>>[] = [];

async function authorization(permissions: readonly string[], tenants: readonly string[]) {
  const token = await new SignJWT({
    permissions,
    tenants,
    roles: ['client'],
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject('49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
  return { authorization: `Bearer ${token}` };
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((app) => app.close()));
});

describe('LK1 discovery on an isolated HTTP stand', () => {
  it('imports, refreshes and withdraws only read-only cards through the tenant-gated GET', async () => {
    let sourceBroken = false;
    let games = [game('first-fixture'), finished];
    let results = [score];
    const endSession = vi.fn(async () => {});
    const startSession = vi.fn(() => ({ endSession }));
    const close = vi.fn(async () => {});
    const findGames = vi.fn((filter: Query, options: ReadOptions) => ({
      limit: (cap: number) => ({
        toArray: () =>
          !options.session || sourceBroken
            ? Promise.reject(new Error('test-only transport or session fault'))
            : Promise.resolve(
                games.filter((row) => row.tenantKey === filter.tenantKey).slice(0, cap),
              ),
      }),
    }));
    const findResults = vi.fn((filter: Query, options: ReadOptions) => ({
      limit: (cap: number) => ({
        toArray: () =>
          !options.session
            ? Promise.reject(new Error('missing test snapshot session'))
            : Promise.resolve(
                results
                  .filter(
                    (row) =>
                      row.tenantKey === filter.tenantKey && filter.gameId?.$in.includes(row.gameId),
                  )
                  .slice(0, cap),
              ),
      }),
    }));
    const collection = vi.fn((name: string) => {
      if (name === 'lk_games') return { find: findGames };
      if (name === 'lk_game_results') return { find: findResults };
      throw new Error('unexpected collection');
    });
    const db = vi.fn(() => ({ collection }));
    const client = { db, close, startSession } as unknown as NonNullable<
      Parameters<typeof createLegacyDiscoverySource>[3]
    >;
    const excluded = new Set<string>();
    const excludeCanonical = vi.fn<
      Parameters<typeof createLegacyDiscoveryRuntime>[0]['excludeCanonical']
    >((tenantId, items) => {
      expect(tenantId).toBe(targetId);
      return Promise.resolve({
        items: items.filter((item) => !item.gameKeys.some((key) => excluded.has(key))),
        canonicalProjectionGaps: excluded.size,
      });
    });
    const onRefreshFailure = vi.fn();
    const runtime = createLegacyDiscoveryRuntime({
      targetTenantKey: targetTenant,
      source: createLegacyDiscoverySource(sourceUri, sourceTenant, stations, client),
      excludeCanonical,
      onRefreshFailure,
      intervalMs: 25,
      now: () => now,
    });
    const pool = {
      query: (statement: string, values: readonly string[]) => {
        if (!statement.includes('identity.tenants'))
          return Promise.reject(new Error('unexpected database query'));
        return Promise.resolve({ rows: [{ id: values[0] === targetTenant ? targetId : otherId }] });
      },
    } as unknown as Pool;
    const app = await buildApp({
      config,
      pool,
      legacyDiscovery: runtime,
      logger: createLogger('discovery-test', 'silent'),
    });
    servers.push(app);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const path = (tenant: string) => address + `/user/api/v1/${tenant}/games/legacy-discovery`;
    const headers = await authorization(['games.play'], [targetId, otherId]);
    const get = async () => {
      const response = await fetch(path(targetTenant), { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return (await response.json()) as {
        state: string;
        lastSuccessfulAt: string | null;
        items: { id: string; title: string; result: unknown }[];
      };
    };
    expect((await fetch(path(targetTenant))).status).toBe(401);
    expect(
      (
        await fetch(path(targetTenant), {
          headers: await authorization(['profile.read'], [targetId]),
        })
      ).status,
    ).toBe(403);
    expect(await (await fetch(path('different'), { headers })).json()).toEqual({
      state: 'DISABLED',
      observedAt: null,
      lastSuccessfulAt: null,
      errorCode: null,
      canonicalProjectionGaps: 0,
      items: [],
    });
    const initial = await get();
    expect(initial.state).toBe('READY');
    expect(initial.lastSuccessfulAt).toBe(now.toISOString());
    expect((await get()).items).toEqual(initial.items);
    expect(initial.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'first-fixture',
          participants: ['Организатор', 'Игрок'],
          result: null,
        }),
        expect.objectContaining({
          title: 'finished-fixture',
          status: 'FINISHED',
          result: { ...score.score, sets: score.sets },
        }),
      ]),
    );
    expect(JSON.stringify(initial)).not.toMatch(
      /synthetic-private-phone|gameKeys|exerciseKeys|inactive-fixture|Очередь/,
    );
    const firstId = initial.items.find(({ title }) => title === 'first-fixture')?.id;
    const updated = {
      ...game('first-fixture'),
      metadata: {
        ...game('first-fixture').metadata,
        splitPayment: { shareCount: 4, pricingPolicy, payments: [] },
      },
      booking: {
        ...game('first-fixture').booking,
        studioId: 'other-studio-fixture',
        timeFromIso: '2027-01-21T19:00:00+03:00',
        timeToIso: '2027-01-21T20:30:00+03:00',
      },
      participants: [{ id: 'replacement', name: 'Новый игрок', status: 'PAID' }],
    };
    games = [updated, finished, game('new-fixture')];
    results = [
      score,
      {
        ...score,
        id: 'result-two',
        status: 'CORRECTION_PENDING',
        lifecycleState: 'CORRECTION_PENDING',
        submittedAtTs: 2,
      },
    ];
    await vi.waitFor(async () => {
      const next = await get();
      expect(next.items).toHaveLength(3);
      expect(next.items.find(({ title }) => title === 'first-fixture')).toMatchObject({
        id: firstId,
        participants: ['Организатор', 'Новый игрок'],
        startsAt: '2027-01-21T16:00:00.000Z',
        stationId: secondStation.stationId,
        price: { amountMinor: 187500, currency: 'RUB', unit: 'PER_PARTICIPANT' },
        freePlaces: 2,
      });
      expect(next.items.find(({ title }) => title === 'finished-fixture')?.result).toBeNull();
    });
    excluded.add('new-fixture');
    expect(await get()).toMatchObject({
      state: 'PARTIAL',
      errorCode: 'CANONICAL_PROJECTION_LAG',
      canonicalProjectionGaps: 1,
    });
    expect((await get()).items).toHaveLength(2);
    games = [{ ...updated, status: 'CANCELLED', archived: true }, finished, game('new-fixture')];
    await vi.waitFor(async () =>
      expect((await get()).items.map(({ title }) => title)).toEqual(['finished-fixture']),
    );
    excluded.clear();
    sourceBroken = true;
    await vi.waitFor(async () =>
      expect(await get()).toMatchObject({
        state: 'UNAVAILABLE',
        errorCode: 'SOURCE_UNAVAILABLE',
        lastSuccessfulAt: initial.lastSuccessfulAt,
        items: [],
      }),
    );
    sourceBroken = false;
    await vi.waitFor(async () => expect((await get()).state).toBe('READY'));
    const recovered = await get();
    expect(recovered.items.map(({ title }) => title)).toEqual(['finished-fixture', 'new-fixture']);
    games = Array.from({ length: 501 }, (_, index) => game(`overflow-${index}`));
    await vi.waitFor(async () =>
      expect(await get()).toMatchObject({
        state: 'UNAVAILABLE',
        errorCode: 'SOURCE_LIMIT',
        lastSuccessfulAt: initial.lastSuccessfulAt,
        items: [],
      }),
    );

    expect(startSession).toHaveBeenCalledWith({ snapshot: true });
    expect(findGames.mock.calls[0]?.[0]).toMatchObject({
      tenantKey: sourceTenant,
      'settings.isPrivate': { $ne: true },
      'payment.paid': { $ne: false },
      archived: { $ne: true },
      $or: [
        { 'booking.endTs': { $gte: Date.parse('2026-12-03T12:00:00Z') } },
        { $expr: { $let: { vars: { end: { $convert: { input: '$booking.timeToIso' } } } } } },
      ],
    });
    expect(JSON.stringify(findGames.mock.calls[0]?.[0])).not.toContain('$lt');
    expect(findGames.mock.calls[0]?.[1]).toHaveProperty('batchSize', 100);
    expect(findResults.mock.calls[0]?.[0]).toMatchObject({
      tenantKey: sourceTenant,
      gameId: { $in: [finished.id] },
      deleted: { $ne: true },
    });
    expect(findGames.mock.calls[0]?.[1].session).toBe(findResults.mock.calls[0]?.[1].session);
    expect(findGames.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
    expect(findGames.mock.calls[0]?.[1].signal).toBe(findResults.mock.calls[0]?.[1].signal);
    expect(JSON.stringify(findGames.mock.calls[0]?.[1].projection)).not.toMatch(
      /paymentUrl|photo|transactionId|secret/iu,
    );
    expect(JSON.stringify(findResults.mock.calls[0]?.[1].projection)).not.toMatch(
      /phone|submittedBy|payment/iu,
    );
    expect(collection.mock.calls.flat()).toEqual(
      expect.arrayContaining(['lk_games', 'lk_game_results']),
    );
    expect(onRefreshFailure).toHaveBeenCalled();
    await app.close();
    servers.pop();
    expect(close).toHaveBeenCalledOnce();
    expect(endSession).toHaveBeenCalled();
  });

  it('normalizes offset timestamps at both edges of the polling window', () => {
    const afterLowerBound = game('lower-edge', {
      timeFromIso: '2026-12-03T15:00:00+03:00',
      timeToIso: '2026-12-03T16:00:00+03:00',
    });
    const beforeUpperBound = game('upper-edge', {
      timeFromIso: '2026-12-20T14:59:59+03:00',
      timeToIso: '2026-12-20T16:00:00+03:00',
    });
    expect(
      projectLegacyDiscovery(
        [afterLowerBound, beforeUpperBound],
        [],
        sourceTenant,
        now,
        stations,
      ).map(({ card }) => card.startsAt),
    ).toEqual(['2026-12-03T12:00:00.000Z', '2026-12-20T11:59:59.000Z']);
  });

  it('scrubs accidental contact text and rejects ambiguous source exercise keys', () => {
    const exercise = '70000000-0000-4000-8000-000000000001';
    const privateText = {
      ...game('label-fixture'),
      metadata: {
        organizerInMatch: true,
        gameTitle: 'Игра +7 (999) 000-00-01',
        vivaExerciseId: exercise,
      },
      participants: [{ id: 'pii', name: 'phone:contact-fixture', status: 'CONFIRMED' }],
    };
    const [item] = projectLegacyDiscovery([privateText], [], sourceTenant, now, stations);
    expect(item?.card.title).toBe('Игра …');
    expect(item?.card.participants).toEqual(['Организатор']);
    const conflictingTimestamp = {
      ...privateText,
      booking: { ...privateText.booking, endTs: Date.parse('2026-11-15T12:00:00Z') },
    };
    expect(() =>
      projectLegacyDiscovery([conflictingTimestamp], [], sourceTenant, now, stations),
    ).toThrow('SOURCE_INVALID');
    expect(() =>
      projectLegacyDiscovery(
        [privateText, { ...privateText, id: 'duplicated' }],
        [],
        sourceTenant,
        now,
        stations,
      ),
    ).toThrow('SOURCE_INVALID');
  });

  it('uses the owner reservation and cash fields without exposing hold identities', () => {
    const row = game('price-and-holds');
    const [item] = projectLegacyDiscovery(
      [
        {
          ...row,
          organizer: { ...row.organizer, phoneNorm: '79990000001' },
          invite: { maxPlayers: 4 },
          participants: [
            {
              id: 'player-fixture',
              name: 'phone:private-player',
              status: 'CONFIRMED',
              phone: '79990000002',
            },
            { id: 'waitlist-fixture', name: 'Очередь', status: 'WAITLIST' },
          ],
          metadata: {
            ...row.metadata,
            splitPayment: {
              shareCount: 4,
              pricingPolicy: { ...pricingPolicy, fourPlayersHourlyAmount: 0 },
              selectedPaymentMode: 'subscription',
              payments: [
                { phone: '+7 (999) 000-00-02', status: 'PAID' },
                {
                  clientId: 'held-private',
                  status: 'PAYMENT_PENDING',
                  createdAt: '2026-12-06T11:58:00Z',
                  bookingId: 'duplicate',
                },
                {
                  clientId: 'held-alias',
                  status: 'PAYMENT_PENDING',
                  createdAt: '2026-12-06T11:58:00Z',
                  bookingId: 'duplicate',
                },
                {
                  clientId: 'expired',
                  status: 'PAYMENT_PENDING',
                  createdAt: '2026-12-06T11:49:00Z',
                },
                { clientId: 'waitlist-hold', status: 'WAITLIST' },
              ],
            },
          },
        },
      ],
      [],
      sourceTenant,
      now,
      stations,
    );
    expect(item?.card).toMatchObject({
      price: { amountMinor: 0, currency: 'RUB', unit: 'PER_PARTICIPANT' },
      participants: ['Организатор'],
      freePlaces: 1,
    });
    expect(JSON.stringify(item)).not.toMatch(/7999000000|held-private|expired|bookingId/u);

    const unrelated = {
      ...row,
      metadata: {
        ...row.metadata,
        organizerInMatch: false,
        splitPayment: {
          shareCount: 4,
          selectedPaymentMode: 'subscription',
          shareAmountMinor: 0,
          payments: [],
        },
      },
    };
    const [noPrice] = projectLegacyDiscovery([unrelated], [], sourceTenant, now, stations);
    expect(noPrice?.card).toMatchObject({ price: null, freePlaces: 3, participants: ['Игрок'] });
    const unmatched = {
      ...unrelated,
      participants: [{ id: 'unmatched-hold', name: 'Ожидание', status: 'PAYMENT_PENDING' }],
    };
    expect(
      projectLegacyDiscovery([unmatched], [], sourceTenant, now, stations)[0]?.card.freePlaces,
    ).toBeNull();
    const expired = {
      ...unmatched,
      metadata: {
        ...unmatched.metadata,
        splitPayment: {
          ...unmatched.metadata.splitPayment,
          payments: [
            {
              clientId: 'unmatched-hold',
              status: 'PAYMENT_PENDING',
              createdAt: '2026-12-06T11:49:00Z',
            },
          ],
        },
      },
    };
    expect(
      projectLegacyDiscovery([expired], [], sourceTenant, now, stations)[0]?.card.freePlaces,
    ).toBe(4);
    expect(() =>
      projectLegacyDiscovery(
        [
          { ...row, dedupeKey: 'same-booking' },
          { ...row, id: 'different-id', dedupeKey: 'same-booking' },
        ],
        [],
        sourceTenant,
        now,
        stations,
      ),
    ).toThrow('SOURCE_INVALID');

    expect(() =>
      projectLegacyDiscovery(
        [{ ...row, booking: { ...row.booking, studioId: 'unmapped' } }],
        [],
        sourceTenant,
        now,
        stations,
      ),
    ).toThrow('STATION_UNMAPPED');
  });

  it.each([
    [{}, null],
    [{ deadlineAt: 'unparseable', createdAt: 'unparseable' }, null],
    [{ deadlineAt: '2026-12-10', createdAt: '2026-12-06T11:58:00' }, null],
    [{ deadlineAt: '2026-02-31T12:00:00Z' }, null],
    [{ createdAt: '2026-12-06T11:49:00Z' }, 1],
    [{ createdAt: '2026-12-06T11:58:00Z' }, 0],
  ] as const)(
    'preserves a published game and reports only verified hold occupancy %j',
    (timestamps, freePlaces) => {
      const row = game('hold-freshness');
      const [item] = projectLegacyDiscovery(
        [
          {
            ...row,
            invite: { maxPlayers: 4, waitlistEnabled: false },
            participants: [
              { id: 'a', name: 'Участник 1', status: 'CONFIRMED' },
              { id: 'b', name: 'Участник 2', status: 'CONFIRMED' },
            ],
            metadata: {
              ...row.metadata,
              splitPayment: {
                shareCount: 4,
                payments: [{ clientId: 'pending', status: 'PAYMENT_PENDING', ...timestamps }],
              },
            },
          },
        ],
        [],
        sourceTenant,
        now,
        stations,
      );
      expect(item?.card).toMatchObject({ title: 'hold-freshness', freePlaces });
    },
  );

  it('requires the approved slug and zone on a current profile in the same tenant', async () => {
    const query = vi.fn((sql: string) =>
      Promise.resolve({
        rows: sql.includes('locations.profiles')
          ? [{ id: station.stationId, slug: 'club', timezone: station.timeZone }]
          : [],
      }),
    );
    const pool = { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool;
    const [candidate] = projectLegacyDiscovery([game('match')], [], sourceTenant, now, stations);
    if (!candidate) throw new Error('test data');
    const match = { ...candidate, expectedStationSlug: 'club' };
    const mismatch = { ...match, expectedStationSlug: 'other' };
    const wrongZone = { ...match, card: { ...match.card, timeZone: 'Asia/Novosibirsk' } };
    expect(
      (await excludeCanonicalLegacyGames(pool, targetId, [match, mismatch, wrongZone])).items,
    ).toEqual([match]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("publication_status in ('DRAFT','PUBLISHED')"),
      [targetId, [station.stationId]],
    );
  });

  it('looks up only tenant-scoped canonical associations without mutating their rows', async () => {
    const query = vi.fn((sql: string) =>
      Promise.resolve({
        rows: sql.includes('external_entity_map')
          ? [
              {
                external_system: 'VIVA',
                external_id: 'canonical-exercise',
                game_id: 'active',
                projection_missing: true,
              },
              {
                external_system: 'LK_LEGACY_SNAPSHOT',
                external_id: 'legacy-key',
                game_id: 'active',
                projection_missing: true,
              },
            ]
          : [],
      }),
    );
    const release = vi.fn();
    const pool = { connect: () => Promise.resolve({ query, release }) } as unknown as Parameters<
      typeof excludeCanonicalLegacyGames
    >[0];
    const first = { gameKeys: ['legacy-key'], exerciseKeys: ['canonical-exercise'] };
    const second = { gameKeys: ['another-legacy-key'], exerciseKeys: [] };
    const candidates = [first, second] as unknown as Parameters<
      typeof excludeCanonicalLegacyGames
    >[2];
    expect(await excludeCanonicalLegacyGames(pool, 'target', candidates)).toEqual({
      items: [second],
      canonicalProjectionGaps: 1,
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('mapping.tenant_id = $1'), [
      'target',
      ['legacy-key', 'another-legacy-key'],
      ['canonical-exercise'],
    ]);
    expect(query.mock.calls.every(([sql]) => !/\b(insert|update|delete)\b/iu.test(sql))).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });
});
