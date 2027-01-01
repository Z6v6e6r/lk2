import type { ActivityHistoryItem, ActivityHistoryPage } from './auth-gateway.js';

type Match = { item: ActivityHistoryItem; win: boolean };
export type Streak = { win: boolean; items: ActivityHistoryItem[] };

function sideResult<T extends string | number>(
  viewer: T,
  sets: readonly { teamA: number; teamB: number; a: readonly T[]; b: readonly T[] }[],
) {
  let margin = 0;
  for (const { a, b, teamA, teamB } of sets) {
    const ids = [...a, ...b];
    if (
      a.length !== 2 ||
      b.length !== 2 ||
      new Set(ids).size !== 4 ||
      !ids.includes(viewer) ||
      !Number.isInteger(teamA) ||
      !Number.isInteger(teamB) ||
      teamA < 0 ||
      teamB < 0
    )
      return null;
    margin += (a.includes(viewer) ? 1 : -1) * Math.sign(teamA - teamB);
  }
  return margin === 0 ? null : margin > 0;
}

// A set can have a different partner and a different side from the previous set.
export function gameVerdict(item: ActivityHistoryItem, userId: string): boolean | null {
  if (item.kind !== 'GAME' || item.status !== 'COMPLETED' || !userId) return null;
  if (item.game) {
    const summary = item.game.resultSummary;
    if (summary?.state !== 'CONFIRMED' || !summary.sets?.length) return null;
    return sideResult(
      userId,
      summary.sets.map((s) => ({ ...s, a: s.teamAUserIds ?? [], b: s.teamBUserIds ?? [] })),
    );
  }
  const card = item.gameScorecard;
  const slot = card?.viewerSlot;
  if (
    item.gameResultStatus !== 'CONFIRMED' ||
    !card ||
    slot === undefined ||
    !Number.isInteger(slot) ||
    slot < 0 ||
    slot >= 4 ||
    card.players.length !== 4
  )
    return null;
  if (card.sets.some((s) => s.slots.some((i) => !Number.isInteger(i) || i < 0 || i > 3)))
    return null;
  return sideResult(
    slot,
    card.sets.map((s) => ({ ...s, a: s.slots.slice(0, 2), b: s.slots.slice(2) })),
  );
}

function group(matches: Match[]) {
  const runs: Streak[] = [];
  for (const { item, win } of matches) {
    const last = runs.at(-1);
    if (last && last.win === win) last.items.push(item);
    else runs.push({ win, items: [item] });
  }
  return runs;
}

export function gameStats(items: readonly ActivityHistoryItem[], userId: string, limit: number) {
  const matches: Match[] = [];
  const seen = new Set<string>();
  let unknown = 0;
  for (const item of items) {
    if (item.kind !== 'GAME' || item.status !== 'COMPLETED') continue;
    const id = item.game?.id ?? item.id;
    if (seen.has(id)) continue;
    seen.add(id);
    const win = gameVerdict(item, userId);
    if (win !== null && Number.isFinite(Date.parse(item.startsAt))) matches.push({ item, win });
    else if (
      item.game?.resultSummary?.state === 'CONFIRMED' ||
      item.gameResultStatus === 'CONFIRMED' ||
      (!item.game && !item.gameResultStatus && item.result)
    )
      unknown++;
  }
  matches.sort((a, b) => Date.parse(a.item.startsAt) - Date.parse(b.item.startsAt));
  const all = group(matches);
  const recent = matches.slice(-limit);
  const wins = recent.filter((m) => m.win).length;
  return {
    runs: group(recent),
    current: all.at(-1),
    record: all.reduce((max, g) => (g.win ? Math.max(max, g.items.length) : max), 0),
    wins,
    losses: recent.length - wins,
    total: matches.length,
    unknown,
  };
}

export function appendGames(
  previous: ActivityHistoryPage | null,
  next: ActivityHistoryPage,
): ActivityHistoryPage {
  const byId = new Map(previous?.items.map((item) => [item.id, item]));
  for (const item of next.items) byId.set(item.id, item);
  const repeated =
    !!next.nextCursor &&
    next.nextCursor === previous?.nextCursor &&
    byId.size === previous.items.length;
  return {
    ...next,
    items: [...byId.values()],
    freshness: previous?.freshness === 'STALE' ? 'STALE' : next.freshness,
    ...(repeated ? { coverage: 'PARTIAL' as const, nextCursor: null } : {}),
  };
}

const plural = new Intl.PluralRules('ru');
export function resultWord(win: boolean, n: number) {
  switch (plural.select(n)) {
    case 'one':
      return win ? 'победа' : 'поражение';
    case 'few':
      return win ? 'победы' : 'поражения';
    default:
      return win ? 'побед' : 'поражений';
  }
}
export function runLabel(run: Streak) {
  const n = run.items.length;
  return [n, resultWord(run.win, n), n > 1 ? 'подряд' : ''].join(' ').trim();
}
const fmt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  timeZone: 'Europe/Moscow',
});
export function matchDate(item: ActivityHistoryItem) {
  return fmt.format(new Date(item.startsAt));
}
export function runDates(run: Streak) {
  const start = matchDate(run.items[0]!);
  const end = matchDate(run.items.at(-1)!);
  return start === end ? start : start + ' — ' + end;
}
