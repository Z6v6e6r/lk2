import type { ActivityHistoryItem } from '@phub/database';
import type {
  LegacyTournamentResult,
  LegacyTournamentResultStanding,
} from '@phub/legacy-games-adapter';

export const leaguePointsStart = Date.parse('2027-01-01T00:00:00+03:00');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function projectLeague(
  result: LegacyTournamentResult,
  viewer: LegacyTournamentResultStanding,
  userId: string,
  ids: ReadonlyMap<string, string>,
) {
  const communities = (result.publications ?? []).flatMap((p) => {
    const id = ids.get(p.externalId);
    return id && uuid.test(id) ? [{ id, name: p.name }] : [];
  });
  const rank = result.unknownPairRanks?.includes(viewer.externalParticipantId)
    ? null
    : viewer.place;
  const ratingId = result.ratingCommunity ? ids.get(result.ratingCommunity) : undefined;
  const fieldSize = result.standings.length / (result.paired ? 2 : 1);
  return {
    viewerId: userId,
    place: rank,
    paired: !!result.paired,
    ...(rank !== null && fieldSize >= rank ? { fieldSize } : {}),
    ...(viewer.pointsDiff !== undefined ? { pointsDiff: viewer.pointsDiff } : {}),
    // A computed per-event contribution, never a monthly credit or a mutation.
    ...(viewer.played === true && ratingId && rank !== null && rank <= fieldSize
      ? { ratingId }
      : {}),
    communities,
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function integer(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n);
}

// Build the response from allowed scalar fields, including for previously stored pages.
export function readLeague(
  item: ActivityHistoryItem,
  userId: string,
  individualPlace?: number,
  memberships?: ReadonlySet<string>,
) {
  if (
    item.userId !== userId ||
    item.kind !== 'TOURNAMENT' ||
    item.status !== 'COMPLETED' ||
    !item.tournamentId ||
    !uuid.test(item.tournamentId)
  )
    return undefined;
  const eventId = item.tournamentId;
  const raw = item.details.league;
  const fallback = individualPlace === undefined ? undefined : { eventId };
  if (!object(raw) || raw.viewerId !== userId || typeof raw.paired !== 'boolean') return fallback;
  const { place, fieldSize, paired } = raw;
  if (
    (!(paired && place === null) && (!integer(place) || place < 1 || place > 10000)) ||
    (!paired && individualPlace !== place) ||
    (paired && individualPlace !== undefined)
  )
    return fallback;
  const diff = integer(raw.pointsDiff) ? raw.pointsDiff : undefined;
  const communities =
    Array.isArray(raw.communities) && raw.communities.length <= 100
      ? raw.communities.flatMap((c) =>
          object(c) &&
          typeof c.id === 'string' &&
          uuid.test(c.id) &&
          typeof c.name === 'string' &&
          !!c.name.trim() &&
          c.name.length <= 160 &&
          !/[\p{Cc}]/u.test(c.name)
            ? [{ id: c.id, name: c.name.trim() }]
            : [],
        )
      : [];
  const placeBonus = [0, 300, 200, 100][place ?? 0] ?? 0;
  const total = diff === undefined ? undefined : 150 + diff + placeBonus;
  const score =
    place !== null &&
    integer(fieldSize) &&
    fieldSize >= place &&
    fieldSize <= 200 &&
    typeof raw.ratingId === 'string' &&
    memberships?.has(raw.ratingId) &&
    communities.some((c) => c.id === raw.ratingId) &&
    Date.parse(item.startsAt) >= leaguePointsStart &&
    total !== undefined &&
    Number.isSafeInteger(total)
      ? { version: 'community-rating-v2.0.0', participation: 150, placeBonus, total }
      : undefined;
  return {
    eventId,
    place,
    paired,
    communities,
    ...(place !== null && integer(fieldSize) && fieldSize >= place && fieldSize <= 200
      ? { fieldSize }
      : {}),
    ...(diff !== undefined ? { pointsDiff: diff } : {}),
    ...(score ? { score } : {}),
  };
}
