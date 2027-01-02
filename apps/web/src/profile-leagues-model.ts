import type { ActivityHistoryItem } from './auth-gateway.js';

export type LeagueProjection = NonNullable<ActivityHistoryItem['league']>;
type Community = NonNullable<LeagueProjection['communities']>[number];
type Score = NonNullable<LeagueProjection['score']>;
type Viewer = { readonly profileId: string | null; readonly place: number };
export type LeagueInput = Pick<
  ActivityHistoryItem,
  'id' | 'kind' | 'status' | 'startsAt' | 'title' | 'venue'
> & {
  readonly tournamentResult?: { readonly status: 'CONFIRMED'; readonly viewer: Viewer };
  readonly league?: LeagueProjection;
};

export type LeaguePage = {
  readonly items: readonly LeagueInput[];
  readonly nextCursor?: string | null;
  readonly freshness: 'FRESH' | 'STALE';
  readonly coverage: 'COMPLETE' | 'PARTIAL';
};

export type LeagueRow = {
  readonly key: string;
  readonly startsAt: string;
  readonly format: LeagueProjection['format'];
  readonly fieldSize: number | null;
  readonly instant: number | null;
  readonly title: string;
  readonly venue: string;
  readonly communities: readonly Community[];
  readonly place: number | null;
  readonly diff: number | null;
  readonly score: Score | null;
};

const monthFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: 'long',
});

export function leagueMonth(row: LeagueRow) {
  if (row.instant === null) return 'Дата уточняется';
  const date = monthFormatter.formatToParts(row.instant);
  const month = date.find((p) => p.type === 'month')!.value;
  return (
    month.charAt(0).toUpperCase() +
    month.slice(1) +
    ' ' +
    date.find((p) => p.type === 'year')!.value
  );
}

function integer(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n);
}

// Never infer a score from the place or apply a new policy to a past event.
function verifiedScore(value: Score | undefined, diff: number | null): Score | null {
  if (
    !value?.version.trim() ||
    !integer(value.participation) ||
    !integer(value.placeBonus) ||
    !integer(value.total) ||
    value.participation < 0 ||
    value.placeBonus < 0
  )
    return null;
  if (diff !== null && value.participation + value.placeBonus + diff !== value.total) return null;
  return value;
}

function normalize(item: LeagueInput, key: string, userId: string): LeagueRow {
  const projection = item.league;
  const result = item.tournamentResult;
  const mine = !!userId && result?.status === 'CONFIRMED' && result.viewer.profileId === userId;
  // An explicit null suppresses an unverified individual rank in a paired event.
  const rank = projection?.place === undefined ? result?.viewer.place : projection.place;
  const place = mine && integer(rank) && rank >= 1 && rank <= 10000 ? rank : null;
  const diff = mine && integer(projection?.pointsDiff) ? projection.pointsDiff : null;
  const start = Date.parse(item.startsAt);
  return {
    key,
    startsAt: item.startsAt,
    format: projection?.format,
    fieldSize: projection?.fieldSize ?? null,
    instant: Number.isFinite(start) ? start : null,
    title: item.title,
    venue: item.venue,
    communities: [
      ...new Map(
        (projection?.communities ?? []).filter((c) => c.id && c.name.trim()).map((c) => [c.id, c]),
      ).values(),
    ],
    place,
    diff,
    score: place === null ? null : verifiedScore(projection?.score, diff),
  };
}

function oneValue<T>(values: readonly (T | null)[], key: (v: T) => string) {
  const known = new Map<string, T>();
  for (const v of values) if (v !== null) known.set(key(v), v);
  return known.size === 1 ? [...known.values()][0]! : null;
}

function collapse(rows: LeagueRow[]): LeagueRow {
  const first = rows[0]!;
  if (rows.length === 1) return first;
  const place = oneValue(
    rows.map((r) => r.place),
    String,
  );
  const diff = oneValue(
    rows.map((r) => r.diff),
    String,
  );
  const conflict = diff === null && rows.some((r) => r.diff !== null);
  const score = oneValue(
    rows.map((r) => r.score),
    (s) => JSON.stringify([s.version, s.participation, s.placeBonus, s.total]),
  );
  return {
    ...first,
    communities: [
      ...new Map(rows.flatMap((r) => r.communities.map((c) => [c.id, c] as const))).values(),
    ],
    place,
    diff,
    score: conflict || place === null || !score ? null : verifiedScore(score, diff),
  };
}

export function leagueRows(items: readonly LeagueInput[], userId: string): LeagueRow[] {
  const unique = new Map(items.map((item) => [item.id, item]));
  const groups = new Map<string, LeagueRow[]>();
  for (const item of unique.values()) {
    if (item.kind !== 'TOURNAMENT' || item.status !== 'COMPLETED') continue;
    const key = item.league?.tournamentId || item.id;
    const group = groups.get(key) ?? [];
    group.push(normalize(item, key, userId));
    groups.set(key, group);
  }
  const ordered = [...groups.values()]
    .map(collapse)
    .sort(
      (a, b) => (b.instant ?? -Infinity) - (a.instant ?? -Infinity) || a.key.localeCompare(b.key),
    );
  // Give identically named communities the same distinguishing label in
  // the filter, chart and rows, in the order they appear in the archive.
  const byName = new Map<string, Set<string>>();
  for (const row of ordered)
    for (const { id, name } of row.communities) {
      const members = byName.get(name) ?? new Set<string>();
      members.add(id);
      byName.set(name, members);
    }
  return ordered.map((row) => ({
    ...row,
    communities: row.communities.map((c) => {
      const ids = byName.get(c.name)!;
      return ids.size === 1 ? c : { ...c, name: c.name + ' №' + ([...ids].indexOf(c.id) + 1) };
    }),
  }));
}

export function leagueSummary(rows: readonly LeagueRow[], communityId?: string) {
  const medals = [1, 2, 3].map((p) => rows.filter((r) => r.place === p));
  return {
    count: rows.length,
    medals,
    podium: medals.reduce((n, bucket) => n + bucket.length, 0),
    missingPlaces: rows.filter((r) => r.place === null).length,
    archive: communityId
      ? rows.filter((r) => r.communities.some((c) => c.id === communityId))
      : rows,
  };
}

// Chart order is the reverse of archive order. Nulls retain their own horizontal slot.
export function leagueSeries(rows: readonly LeagueRow[], limit: 5 | 10 | 'all') {
  const dated = rows.filter((r) => r.instant !== null);
  const events = dated.slice(0, limit === 'all' ? dated.length : limit).reverse();
  const maxPlace = events.reduce((n, e) => Math.max(n, e.place ?? 0), 4);
  const hi = events.reduce((n, e) => Math.max(n, e.diff ?? 0), 15);
  const lo = events.reduce((n, e) => Math.min(n, e.diff ?? 0), -10);
  let move = true;
  let path = '';
  const columns = events.map((row, i) => {
    const x = (100 * (i + 0.5)) / events.length;
    const y = row.place === null ? null : 15 + (70 * (row.place - 1)) / (maxPlace - 1);
    if (y !== null) path += (move ? 'M' : 'L') + x + ' ' + y + ' ';
    move = y === null;
    const height =
      row.diff === null
        ? null
        : row.diff === 0
          ? 0
          : Math.max(2, (64 * Math.abs(row.diff)) / (hi - lo));
    return { row, x, y, height };
  });
  return { columns, path: path.trim(), base: 18 + (64 * hi) / (hi - lo) };
}

// Pass only pages from one tenant, viewer and query, each loaded once using the preceding cursor.
export function leagueSnapshot(pages: readonly LeaguePage[], userId: string) {
  const last = pages.at(-1);
  const cursor = last?.nextCursor ?? null;
  const stalled = !!cursor && pages.slice(0, -1).some((page) => page.nextCursor === cursor);
  const stale = pages.some((page) => page.freshness === 'STALE');
  const rows = leagueRows(
    pages.flatMap((page) => page.items),
    userId,
  );
  return {
    rows,
    complete:
      !!last && pages.every((p) => p.freshness === 'FRESH' && p.coverage === 'COMPLETE') && !cursor,
    stale,
    stalled,
    nextCursor: stalled ? null : cursor,
  };
}

export const medalNames = ['Золото', 'Серебро', 'Бронза'];
const plural = new Intl.PluralRules('ru');
export function word(n: number, one: string, few: string, many: string) {
  const rule = plural.select(n);
  return rule === 'one' ? one : rule === 'few' ? few : many;
}
export function eventWord(n: number) {
  return word(n, 'турнир', 'турнира', 'турниров');
}
