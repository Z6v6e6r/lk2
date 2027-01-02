import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ActivityHistoryItem } from '@phub/database';
import { activityLeague, publicationKey } from './activity-league.js';
import { leaguePoints, leaguePointsEnabled, type LeaguePointsSource } from './league-points.js';

const actor = {
  userId: 'viewer',
  tenantId: 'tenant',
  tenantKey: 'local-padel',
  sessionId: 'current',
  correlationId: 'request',
};
const id = '11111111-1111-4111-8111-111111111111';
const group = { id, name: 'Club' };
const external = new Map([[id, 'club']]);
const startsAt = '2026-12-31T21:00:00.000Z';
const protocolAt = '2027-01-01T01:00:00.000Z';
const item: ActivityHistoryItem = {
  id,
  userId: actor.userId,
  status: 'COMPLETED',
  kind: 'TOURNAMENT',
  startsAt,
  occurredAt: startsAt,
  endsAt: null,
  title: 'Tournament',
  venueName: 'Club',
  route: null,
  gameId: null,
  tournamentId: id,
  sourceRevision: '1',
  syncedAt: protocolAt,
  details: { league: { pointsDiff: 17, publicationKeys: [publicationKey('club')], protocolAt } },
};
const projection = { league: activityLeague(item, 2, new Map([[publicationKey('club'), group]])) };
const mapping = {
  id: 'link',
  external_id: '22222222-2222-4222-8222-222222222222',
  external_version: null,
};
const version = 'community-rating-v2.0.0';
const score = { participation: 150, placeBonus: 200, total: 367 };
const award = {
  ...score,
  start: Date.parse(startsAt),
  place: 2,
  diff: 17,
  tournamentId: id,
  counted: false,
};
const snapshot = {
  communityId: 'club',
  playerId: mapping.external_id,
  month: '2027-01',
  calculationVersion: version,
  updatedAt: protocolAt,
  results: [award],
};
function provider(raw: unknown = snapshot) {
  const read = vi.fn(() => Promise.resolve(Response.json(raw)));
  const token = vi.fn(() => Promise.resolve('delegated'));
  const source: LeaguePointsSource = {
    mapping: () => Promise.resolve(mapping),
    token,
    baseUrl: 'https://example.test',
    timeoutMs: 1000,
    fetch: read,
  };
  return { source, read, token };
}
const run = (source: LeaguePointsSource) =>
  leaguePoints(source, actor, [projection], [item], external, vi.fn());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T01:15:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

it('reads a single personal snapshot per Moscow month for the session, projects only amounts, accepts outside top six', async () => {
  const { source, read, token } = provider();
  const result = await leaguePoints(
    source,
    actor,
    [projection, projection],
    [item, item],
    external,
    vi.fn(),
  );
  expect([...result.values()]).toEqual([
    { version, ...score },
    { version, ...score },
  ]);
  expect(token).toHaveBeenCalledWith(actor);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(
    new URL(
      'https://example.test/lk/communities/club/rating?period=month&tab=tournaments&points=month&pointsMonth=2027-01&viewerPoints=1&clientId=22222222-2222-4222-8222-222222222222',
    ),
    expect.objectContaining({
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer delegated',
        Accept: 'application/json',
        'X-Correlation-ID': actor.correlationId,
      },
    }),
  );
});
it('does not request unverified, foreign, inaccessible, pre-policy or unlinked results', async () => {
  const { source, read, token } = provider();
  for (const stored of [
    { ...item, userId: 'other' },
    { ...item, status: 'CANCELLED' as const },
    { ...item, startsAt: '2026-12-31T20:59:59Z' },
  ])
    expect(
      (await leaguePoints(source, actor, [projection], [stored], external, vi.fn())).size,
    ).toBe(0);
  for (const league of [
    activityLeague(item, undefined, new Map()),
    activityLeague(item, 2, new Map()),
  ])
    expect((await leaguePoints(source, actor, [{ league }], [item], external, vi.fn())).size).toBe(
      0,
    );
  await leaguePoints(source, { ...actor, sessionId: '' }, [projection], [item], external, vi.fn());
  await run({ ...source, mapping: () => Promise.resolve(undefined) });
  await run({
    ...source,
    mapping: () => Promise.resolve({ ...mapping, external_version: 'level-only-v1' }),
  });
  await run({ ...source, mapping: () => Promise.resolve({ ...mapping, external_id: 'invalid' }) });
  expect(read).not.toHaveBeenCalled();
  expect(token).not.toHaveBeenCalled();
});
it('rejects alias changes, stale and mismatched versions, duplicate keys and monthly bonuses', async () => {
  for (const change of [
    { playerId: 'other' },
    { communityId: 'other' },
    { month: '2026-12' },
    { calculationVersion: 'v1' },
    { updatedAt: '2027-01-01T01:30:00Z' },
    { updatedAt: '2027-01-01T00:59:59Z' },
    { results: [award, award] },
    { results: undefined },
    ...[
      { place: 1 },
      { start: award.start + 1 },
      { diff: 18, total: 368 },
      { placeBonus: 350, total: 517 },
      { total: 517 },
      { tournamentId: 'other' },
      { counted: 'true' },
      { participation: '150' },
    ].map((change) => ({ results: [{ ...award, ...change }] })),
  ])
    expect((await run(provider({ ...snapshot, ...change }).source)).size).toBe(0);
  let attempts = 0;
  expect(
    (
      await run({
        ...provider().source,
        mapping: () => Promise.resolve({ ...mapping, id: String(++attempts) }),
      })
    ).size,
  ).toBe(0);
  vi.setSystemTime(new Date('2027-01-01T02:00:00Z'));
  expect((await run(provider().source)).size).toBe(0);
  vi.setSystemTime(new Date('2027-02-01T10:00:00Z'));
  expect((await run(provider().source)).size).toBe(0);
  expect(
    (await run(provider({ ...snapshot, updatedAt: '2027-01-31T21:00:00Z' }).source)).size,
  ).toBe(1);
});
it('keeps negative contributions and requires agreement across publications', async () => {
  const publications = [group, { id: 'two', name: 'Two' }];
  const projection = {
    league: { tournamentId: id, place: 4, pointsDiff: -200, communities: publications },
  };
  const result = { ...award, diff: -200, place: 4, placeBonus: 0, total: -50 };
  const source = provider().source;
  const check = (total: number) =>
    leaguePoints(
      {
        ...source,
        fetch: (url) => {
          const second = url instanceof URL && url.pathname.includes('/two/');
          return Promise.resolve(
            Response.json({
              ...snapshot,
              communityId: second ? 'two' : 'club',
              results: [{ ...result, total: second ? total : -50 }],
            }),
          );
        },
      },
      actor,
      [projection],
      [item],
      new Map([...external, ['two', 'two']]),
      vi.fn(),
    );
  expect((await check(-50)).get(0)?.total).toBe(-50);
  expect((await check(100)).size).toBe(0);
});
it('encodes the community as one URL segment and skips path aliases', async () => {
  for (const communityId of ['лига №1', '..', 'invalid/club']) {
    const { source, read } = provider({ ...snapshot, communityId });
    const result = await leaguePoints(
      source,
      actor,
      [projection],
      [item],
      new Map([[id, communityId]]),
      vi.fn(),
    );
    expect(result.size).toBe(communityId === 'лига №1' ? 1 : 0);
    expect(read).toHaveBeenCalledTimes(result.size);
  }
});
it('bounds transport and credentials failures and keeps history without stale scores', async () => {
  for (const change of [
    { fetch: () => Promise.resolve(new Response(null, { status: 403 })) },
    { fetch: () => Promise.resolve(new Response('x'.repeat(131073))) },
    {
      fetch: () => Promise.reject(new Error('offline')),
    },
    { timeoutMs: 10, token: () => new Promise<string>(() => {}) },
  ]) {
    const warn = vi.fn();
    const result = await leaguePoints(
      { ...provider().source, ...change },
      actor,
      [projection],
      [item],
      external,
      warn,
    );
    expect(result.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  }
});

it('keeps local memberships and uses only the configured LK1 history owner for personal points', () => {
  const local = {
    COMMUNITIES_READ_MODE: 'local',
    VIVA_MODE: 'production',
    VIVA_OAUTH_ENABLED: true,
    ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: true,
    COMMUNITY_LEGACY_READ_RATING_ENABLED: false,
    LEGACY_GAMES_PUBLIC_BASE_URL: 'https://padlhub.su',
    COMMUNITIES_LEGACY_BASE_URL: 'https://padlhub.su',
  } as const;
  expect(leaguePointsEnabled(local)).toBe(true);
  for (const change of [
    { VIVA_MODE: 'sandbox' as const },
    { VIVA_OAUTH_ENABLED: false },
    { ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: false },
    { COMMUNITIES_READ_MODE: 'mock' as const },
    { COMMUNITIES_LEGACY_BASE_URL: 'https://example.test' },
    { LEGACY_GAMES_PUBLIC_BASE_URL: 'https://example.test' },
    { COMMUNITIES_READ_MODE: 'legacy' as const },
  ])
    expect(leaguePointsEnabled({ ...local, ...change })).toBe(false);
  expect(
    leaguePointsEnabled({
      ...local,
      COMMUNITIES_READ_MODE: 'legacy',
      COMMUNITY_LEGACY_READ_RATING_ENABLED: true,
    }),
  ).toBe(true);
});
