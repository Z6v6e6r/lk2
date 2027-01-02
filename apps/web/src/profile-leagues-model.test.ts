import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import {
  leagueMonth,
  leagueRows,
  leagueSeries,
  leagueSnapshot,
  leagueSummary,
  type LeagueInput,
  type LeaguePage,
  type LeagueProjection,
} from './profile-leagues-model.js';

const user = 'viewer';
const base: LeagueInput = {
  id: 'a',
  title: 'Американо',
  venue: 'Терехово',
  kind: 'TOURNAMENT',
  status: 'COMPLETED',
  startsAt: '2027-01-02T18:00:00+03:00',
};
const event = (id: string, place: number, league: LeagueProjection = {}): LeagueInput => ({
  ...base,
  id,
  league,
  tournamentResult: { status: 'CONFIRMED', viewer: { profileId: user, place } },
});
const first: LeaguePage = { items: [base], coverage: 'COMPLETE', freshness: 'FRESH' };
const v2 = { version: 'community-rating-v2.0.0', participation: 150, placeBonus: 300, total: 505 };
const a = { id: 'a', name: 'Премиум' };
const b = { id: 'b', name: 'Нагатинская' };

test('only completed tournament participations are included', () => {
  const rows = leagueRows(
    [
      base,
      { ...base, id: 'b', kind: 'GAME' },
      { ...base, id: 'c', kind: 'TRAINING' },
      { ...base, id: 'd', status: 'CANCELLED' },
    ],
    user,
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    ['a'],
  );
  assert.equal(leagueSummary(rows).missingPlaces, 1);
  assert.equal(leagueSummary(rows).podium, 0);
});

test('legacy history displays a place but never invents points or a community', () => {
  const [row] = leagueRows([{ ...event('a', 1), startsAt: '2026-12-19T13:00:00Z' }], user);
  assert.equal(row!.place, 1);
  assert.equal(row!.score, null);
  assert.equal(row!.diff, null);
  assert.deepEqual(row!.communities, []);
});

test('one tournament with two posts is a single medal and searchable in both communities', () => {
  const rows = leagueRows(
    [
      event('1', 1, { tournamentId: 't', communities: [a] }),
      event('2', 1, { tournamentId: 't', communities: [b, a] }),
      event('3', 2),
    ],
    user,
  );
  assert.equal(rows.length, 2);
  assert.equal(leagueSummary(rows, b.id).count, 2);
  assert.equal(leagueSummary(rows, a.id).archive.length, 1);
  assert.equal(leagueSummary(rows, b.id).archive[0]!.communities.length, 2);
  assert.deepEqual(
    leagueSummary(rows).medals.map((bucket) => bucket.length),
    [1, 1, 0],
  );
});

test('two distinct starts with the same title and time remain distinct', () => {
  assert.deepEqual(
    leagueRows([event('b', 1), event('a', 4)], user).map((r) => r.key),
    ['a', 'b'],
  );
});

test('the event points come from the supplied breakdown and exclude monthly bonuses', () => {
  const rows = leagueRows(
    [
      event('a', 1, { pointsDiff: 55, score: v2 }),
      event('b', 2, { pointsDiff: 15, score: { ...v2, placeBonus: 200, total: 365 } }),
      event('c', 4, { pointsDiff: -2, score: { ...v2, placeBonus: 0, total: 148 } }),
      event('d', 1, { pointsDiff: 55, score: { ...v2, total: 655 } }),
    ],
    user,
  );
  assert.deepEqual(
    rows.map((r) => r.score?.total ?? null),
    [505, 365, 148, null],
  );
});

test('no viewer match means no personal stats', () => {
  const [row] = leagueRows([event('a', 1, { pointsDiff: 55, score: v2 })], 'other');
  assert.deepEqual([row!.place, row!.diff, row!.score], [null, null, null]);
});

test('known pair rank wins over individual order, unresolved pair rank stays unknown', () => {
  const rows = leagueRows([event('a', 2, { place: 1 }), event('b', 1, { place: null })], user);
  assert.deepEqual(
    rows.map((r) => r.place),
    [1, null],
  );
  assert.equal(leagueSummary(rows).podium, 1);
});

test('a later snapshot of the same participation enriches rather than doubles it', () => {
  const s = leagueSnapshot(
    [
      { ...first, nextCursor: 'A' },
      { ...first, items: [event('a', 3)] },
    ],
    user,
  );
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0]!.place, 3);
  assert.equal(s.complete, true);
});

test('no, partial, paged and stale data do not imply exact lifetime totals', () => {
  assert.equal(leagueSnapshot([], user).complete, false);
  assert.equal(leagueSnapshot([{ ...first, coverage: 'PARTIAL' }], user).complete, false);
  assert.equal(leagueSnapshot([{ ...first, nextCursor: 'A' }], user).complete, false);
  const stale = leagueSnapshot([{ ...first, freshness: 'STALE', nextCursor: 'A' }, first], user);
  assert.equal(stale.complete, false);
  assert.equal(stale.stale, true);
  assert.equal(leagueSnapshot([{ ...first, items: [] }], user).complete, true);
});

test('repeating A-B-A cursor stops automatic paging without losing loaded rows', () => {
  const s = leagueSnapshot(
    ['A', 'B', 'A'].map((nextCursor) => ({ ...first, nextCursor })),
    user,
  );
  assert.equal(s.stalled, true);
  assert.equal(s.complete, false);
  assert.equal(s.nextCursor, null);
  assert.equal(s.rows.length, 1);
});

test('archive is newest first, graph reverses the latest N and months use Moscow time', () => {
  const inputs = Array.from({ length: 11 }, (_, i) => ({
    ...event(String(i), 4),
    startsAt: new Date(Date.UTC(2026, 11, 31, 21, i)).toISOString(),
  }));
  const rows = leagueRows(inputs, user);
  assert.equal(leagueMonth(rows[0]!), 'Январь 2027');
  assert.equal(rows[0]!.key, '10');
  assert.deepEqual(
    leagueSeries(rows, 5).columns.map((c) => c.row.key),
    ['6', '7', '8', '9', '10'],
  );
  assert.equal(leagueSeries(rows, 10).columns.length, 10);
  assert.equal(leagueSeries(rows, 'all').columns.length, 11);
  assert.equal(leagueSummary(rows).archive.length, 11);
});

test('unknowns preserve spacing and break the line, while a genuine zero is kept', () => {
  const rows = leagueRows(
    [event('a', 1, { pointsDiff: 0 }), { ...base, id: 'b' }, event('c', 3, { pointsDiff: -15 })],
    user,
  );
  const chart = leagueSeries(rows, 5);
  assert.equal(chart.columns[1]!.y, null);
  assert.equal(chart.columns[1]!.height, null);
  assert.equal(chart.columns[2]!.height, 0);
  assert.ok(chart.columns[2]!.y! < chart.columns[0]!.y!);
  assert.equal(chart.path.match(/M/g)?.length, 2);
  assert.equal(leagueSeries([], 10).path, '');
});

test('conflicting duplicate facts do not generate unreliable medals or totals', () => {
  const rows = leagueRows(
    [
      event('one', 1, { tournamentId: 't', pointsDiff: 55, score: v2 }),
      event('two', 2, { tournamentId: 't', pointsDiff: -6 }),
    ],
    user,
  );
  assert.deepEqual([rows[0]!.place, rows[0]!.diff, rows[0]!.score], [null, null, null]);
});

test('all eight results remain visible, including the seventh and the unclamped negative total', () => {
  const items = Array.from({ length: 8 }, (_, i) =>
    event(String(i), 4, { pointsDiff: -200, score: { ...v2, placeBonus: 0, total: -50 } }),
  );
  const archive = leagueSummary(leagueRows(items, user)).archive;
  assert.equal(archive.length, 8);
  assert.deepEqual(
    archive.map((r) => r.score?.total),
    Array(8).fill(-50),
  );
});
test('a revised protocol replaces the entire previous snapshot and partial pages stay partial', () => {
  const s = leagueSnapshot(
    [
      {
        ...first,
        items: [event('a', 1, { pointsDiff: 55, score: v2 })],
        coverage: 'PARTIAL',
        nextCursor: 'a',
      },
      { ...first, items: [event('a', 4, { pointsDiff: -2 })] },
    ],
    user,
  );
  assert.equal(s.complete, false);
  assert.deepEqual([s.rows[0]?.place, s.rows[0]?.diff, s.rows[0]?.score], [4, -2, null]);
});
