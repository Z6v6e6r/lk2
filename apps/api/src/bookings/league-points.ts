import type { AppConfig } from '@phub/config';
import type { LegacyCommunityToken } from '@phub/communities';
import type { ActivityHistoryItem } from '@phub/database';
import { readBoundedResponseText } from '../communities/legacy-community-experience-repository.js';
import type { activityLeague, LeagueActor } from './activity-league.js';

const version = 'community-rating-v2.0.0';
const moscowMonth = (time: number) => new Date(time + 3 * 3600000).toISOString().slice(0, 7);
type Score = { version: string; participation: number; placeBonus: number; total: number };
type Projection = { league?: ReturnType<typeof activityLeague> };
type Group = { communityId: string; month: string; awards?: Map<string, unknown> };
export interface LeaguePointsSource {
  readonly token: LegacyCommunityToken;
  readonly mapping: (
    actor: LeagueActor,
  ) => Promise<{ id: string; external_id: string; external_version: string | null } | undefined>;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
}

// Local communities still use LK1 as the authority for tournament history.
// Keep the directory local and limit delegation to the already enabled history owner.
export function leaguePointsEnabled(
  config: Pick<
    AppConfig,
    | 'VIVA_MODE'
    | 'VIVA_OAUTH_ENABLED'
    | 'COMMUNITIES_READ_MODE'
    | 'COMMUNITY_LEGACY_READ_RATING_ENABLED'
    | 'ACTIVITY_HISTORY_LK1_RESULTS_ENABLED'
    | 'COMMUNITIES_LEGACY_BASE_URL'
    | 'LEGACY_GAMES_PUBLIC_BASE_URL'
  >,
) {
  if (!config.VIVA_OAUTH_ENABLED) return false;
  if (config.COMMUNITIES_READ_MODE === 'legacy') return config.COMMUNITY_LEGACY_READ_RATING_ENABLED;
  return (
    config.COMMUNITIES_READ_MODE === 'local' &&
    config.VIVA_MODE === 'production' &&
    config.ACTIVITY_HISTORY_LK1_RESULTS_ENABLED &&
    config.COMMUNITIES_LEGACY_BASE_URL === 'https://padlhub.su' &&
    config.LEGACY_GAMES_PUBLIC_BASE_URL === config.COMMUNITIES_LEGACY_BASE_URL
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAwards(raw: unknown, group: Group, playerId: string, now: number) {
  if (
    !record(raw) ||
    raw.communityId !== group.communityId ||
    raw.playerId !== playerId ||
    raw.calculationVersion !== version ||
    raw.month !== group.month ||
    typeof raw.updatedAt !== 'string' ||
    !Array.isArray(raw.results) ||
    raw.results.length > 500
  )
    return;
  const updated = Date.parse(raw.updatedAt);
  if (
    !Number.isFinite(updated) ||
    updated > now ||
    (group.month === moscowMonth(now)
      ? moscowMonth(updated) !== group.month || now - updated > 45 * 60000
      : moscowMonth(updated) <= group.month)
  )
    return;
  const awards = new Map<string, unknown>();
  for (const row of raw.results) {
    if (!record(row) || typeof row.tournamentId !== 'string' || awards.has(row.tournamentId))
      return;
    awards.set(row.tournamentId, { ...row, updated });
  }
  return awards;
}

function contribution(
  row: unknown,
  item: ActivityHistoryItem,
  place: number,
  diff: number,
): Score | undefined {
  const league = item.details.league;
  if (
    !record(league) ||
    !record(row) ||
    row.start !== Date.parse(item.startsAt) ||
    row.place !== place ||
    row.diff !== diff ||
    typeof row.updated !== 'number' ||
    row.updated < row.start ||
    typeof league.protocolAt !== 'string' ||
    !(Date.parse(league.protocolAt) <= row.updated) ||
    typeof row.counted !== 'boolean' ||
    row.participation !== 150 ||
    row.placeBonus !== ([0, 300, 200, 100][place] ?? 0) ||
    typeof row.total !== 'number' ||
    !Number.isSafeInteger(row.total) ||
    row.total !== row.participation + diff + row.placeBonus
  )
    return;
  // counted concerns the monthly top six. The per-event value excludes monthly bonuses.
  return {
    version,
    participation: row.participation,
    placeBonus: row.placeBonus,
    total: row.total,
  };
}

async function fetchAwards(
  source: LeaguePointsSource,
  group: Group,
  actor: LeagueActor,
  playerId: string,
  bearer: string,
  signal: AbortSignal,
) {
  const origin = new URL(source.baseUrl);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    !group.communityId ||
    group.communityId.trim() !== group.communityId ||
    group.communityId.length > 200 ||
    ['.', '..'].includes(group.communityId) ||
    /[\\/?#%]/.test(group.communityId)
  )
    return;
  const url = new URL(
    '/lk/communities/' + encodeURIComponent(group.communityId) + '/rating',
    origin,
  );
  url.search = new URLSearchParams({
    period: 'month',
    tab: 'tournaments',
    points: 'month',
    pointsMonth: group.month,
    viewerPoints: '1',
    clientId: playerId,
  }).toString();
  const response = await (source.fetch ?? fetch)(url, {
    signal,
    redirect: 'error',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + bearer,
      'X-Correlation-ID': actor.correlationId,
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  return parseAwards(
    JSON.parse(await readBoundedResponseText(response, 128 * 1024)),
    group,
    playerId,
    Date.now(),
  );
}

// Project only onto the viewer's already confirmed rows. Never cache or persist a personal response.
export async function leaguePoints(
  source: LeaguePointsSource,
  actor: LeagueActor,
  items: readonly Projection[],
  stored: readonly ActivityHistoryItem[],
  externalIds: ReadonlyMap<string, string>,
  unavailable: () => void,
) {
  const scores = new Map<number, Score>();
  if (!actor.sessionId || !externalIds.size) return scores;
  const groups = new Map<string, Group>();
  const targets = items.flatMap(({ league }, index) => {
    const item = stored[index];
    if (
      !item ||
      item.userId !== actor.userId ||
      item.kind !== 'TOURNAMENT' ||
      item.status !== 'COMPLETED' ||
      !league ||
      !('place' in league) ||
      !league.communities?.length ||
      !league.place ||
      league.pointsDiff === undefined ||
      item.tournamentId !== league.tournamentId
    )
      return [];
    const start = Date.parse(item.startsAt);
    if (!(start >= Date.parse('2027-01-01T00:00:00+03:00') && start <= Date.now())) return [];
    const month = moscowMonth(start);
    const publications: Group[] = [];
    for (const { id } of league.communities) {
      const communityId = externalIds.get(id);
      if (!communityId) return [];
      const key = month + '/' + communityId;
      const group = groups.get(key) ?? { communityId, month };
      if (!groups.has(key) && groups.size >= 16) return [];
      groups.set(key, group);
      publications.push(group);
    }
    return [
      {
        index,
        item,
        publications,
        tournamentId: league.tournamentId,
        place: league.place,
        diff: league.pointsDiff,
      },
    ];
  });
  if (!targets.length) return scores;
  const signal = AbortSignal.timeout(Math.min(source.timeoutMs, 3000));
  const run = async () => {
    const mapping = await source.mapping(actor);
    if (
      !mapping ||
      mapping.external_version === 'level-only-v1' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(mapping.external_id) ||
      !actor.sessionId ||
      signal.aborted
    )
      return;
    const bearer = await source.token({ ...actor, sessionId: actor.sessionId });
    if (!bearer || signal.aborted) return;
    const queue = [...groups.values()];
    const worker = async () => {
      while (!signal.aborted) {
        const group = queue.shift();
        if (!group) return;
        const awards = await fetchAwards(
          source,
          group,
          actor,
          mapping.external_id,
          bearer,
          signal,
        ).catch(() => undefined);
        if (awards) group.awards = awards;
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
    if (signal.aborted) return;
    const current = await source.mapping(actor);
    if (
      current?.id !== mapping.id ||
      current.external_id !== mapping.external_id ||
      current.external_version !== mapping.external_version ||
      signal.aborted
    )
      return;
    for (const { index, item, publications, tournamentId, place, diff } of targets) {
      if (publications.some((p) => !p.awards)) continue;
      const found = publications.flatMap((p) =>
        p.awards?.has(tournamentId) ? [p.awards.get(tournamentId)] : [],
      );
      const contributions = found.map((row) => contribution(row, item, place, diff));
      const first = contributions[0];
      if (first && contributions.every((s) => s?.total === first.total)) scores.set(index, first);
    }
    return true;
  };
  const finished = await Promise.race([
    run().catch(() => false),
    new Promise<false>((resolve) =>
      signal.addEventListener('abort', () => resolve(false), { once: true }),
    ),
  ]);
  if (!finished || [...groups.values()].some((p) => !p.awards)) unavailable();
  return scores;
}
