import { createHash } from 'node:crypto';
import type { CommunityDirectoryService, CommunityLegacyBridgeRepository } from '@phub/communities';
import type { ActivityHistoryItem } from '@phub/database';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Community = { id: string; name: string };
export type LeagueDirectory = {
  directory: CommunityDirectoryService;
  bridge: CommunityLegacyBridgeRepository;
};
type Actor = {
  tenantId: string;
  userId: string;
  tenantKey: string;
  sessionId?: string;
  correlationId: string;
};
function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function integer(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x);
}
export function publicationKey(id: string) {
  return createHash('sha256')
    .update('community:' + id)
    .digest('hex');
}

// Names come from the viewer's directory at read time. Never use a label
// supplied by a protocol or keep visibility across a change of membership.
export async function visiblePublications(service: LeagueDirectory, actor: Actor) {
  const visible = new Map<string, Community>();
  let cursor: string | undefined;
  if (!service.bridge.getCommunityExternalIds) return visible;
  for (let i = 0; i < 3; i++) {
    const page = await service.directory.listMemberships({
      ...actor,
      limit: 50,
      ...(cursor ? { cursor } : {}),
    });
    if (!page.items.length) break;
    const ids = await service.bridge.getCommunityExternalIds(
      actor.tenantId,
      page.items.map((c) => c.id),
    );
    for (const item of page.items) {
      const external = ids.get(item.id);
      if (external && uuid.test(item.id) && item.title.trim() && item.title.length <= 160)
        visible.set(publicationKey(external), { id: item.id, name: item.title.trim() });
    }
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return visible;
}
function contribution(raw: unknown, place: number | null, diff: unknown, startsAt: string) {
  if (
    !record(raw) ||
    place === null ||
    !integer(diff) ||
    raw.version !== 'community-rating-v2.0.0' ||
    !(Date.parse(startsAt) >= Date.parse('2027-01-01T00:00:00+03:00')) ||
    raw.participation !== 150 ||
    raw.placeBonus !== ([0, 300, 200, 100][place] ?? 0) ||
    !integer(raw.total) ||
    raw.total !== raw.participation + diff + raw.placeBonus
  )
    return;
  return {
    version: raw.version,
    participation: raw.participation,
    placeBonus: raw.placeBonus,
    total: raw.total,
  };
}
export function activityLeague(
  item: ActivityHistoryItem,
  viewerPlace: number | undefined,
  visible: ReadonlyMap<string, Community>,
) {
  if (
    item.kind !== 'TOURNAMENT' ||
    item.status !== 'COMPLETED' ||
    !item.tournamentId ||
    !uuid.test(item.tournamentId)
  )
    return;
  const event = { tournamentId: item.tournamentId };
  const raw = item.details.league;
  if (!record(raw) || viewerPlace === undefined) return event;
  const format =
    typeof raw.format === 'string' &&
    ['AMERICANO', 'MEXICANO', 'PAIRED_AMERICANO', 'PAIRED_MEXICANO'].includes(raw.format)
      ? raw.format
      : undefined;
  const size =
    integer(raw.fieldSize) && raw.fieldSize > 0 && raw.fieldSize <= 200 ? raw.fieldSize : undefined;
  const rank = raw.place === undefined && !format?.startsWith('PAIRED_') ? viewerPlace : raw.place;
  const place = integer(rank) && rank >= 1 && rank <= (size ?? 10000) ? rank : null;
  const keys = Array.isArray(raw.publicationKeys)
    ? new Set<unknown>(raw.publicationKeys)
    : new Set();
  const communities = [...visible].filter(([key]) => keys.has(key)).map(([, value]) => value);
  const score = contribution(raw.score, place, raw.pointsDiff, item.startsAt);
  return {
    ...event,
    place,
    ...(integer(raw.pointsDiff) ? { pointsDiff: raw.pointsDiff } : {}),
    ...(communities.length ? { communities } : {}),
    ...(format ? { format } : {}),
    ...(size ? { fieldSize: size } : {}),
    ...(score ? { score } : {}),
  };
}
