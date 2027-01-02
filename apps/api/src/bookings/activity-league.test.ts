import { expect, it, vi } from 'vitest';
import { activityLeague, publicationKey, visiblePublications } from './activity-league.js';
import type { ActivityHistoryItem } from '@phub/database';
const id = '11111111-1111-4111-8111-111111111111';
const actor = { userId: 'viewer', tenantId: 'tenant', tenantKey: 'local', correlationId: 'sync' };
const item: ActivityHistoryItem = {
  id,
  userId: actor.userId,
  kind: 'TOURNAMENT',
  status: 'COMPLETED',
  occurredAt: '2027-01-01T10:00:00Z',
  startsAt: '2027-01-01T10:00:00Z',
  endsAt: null,
  title: 'Турнир',
  venueName: 'Клуб',
  route: null,
  gameId: null,
  tournamentId: id,
  sourceRevision: '1',
  syncedAt: '2027-01-01T12:00:00Z',
  details: {},
};
it('intersects publication keys with authorized tenant directory, never protocol labels or IDs', async () => {
  const listMemberships = vi.fn().mockResolvedValue({ items: [{ id, title: 'Кубок' }] });
  const getCommunityExternalIds = vi.fn().mockResolvedValue(new Map([[id, 'public-event-group']]));
  const visible = await visiblePublications(
    { directory: { listMemberships }, bridge: { getCommunityExternalIds } as never },
    actor,
  );
  expect(listMemberships).toHaveBeenCalledWith({ ...actor, limit: 50 });
  expect(getCommunityExternalIds).toHaveBeenCalledWith('tenant', [id]);
  const withGroup = {
    ...item,
    details: {
      league: {
        publicationKeys: [publicationKey('public-event-group'), publicationKey('private')],
        place: null,
        pointsDiff: 0,
        providerId: 'hidden',
        name: 'private',
      },
    },
  };
  expect(activityLeague(withGroup, 2, visible)).toEqual({
    tournamentId: id,
    place: null,
    pointsDiff: 0,
    communities: [{ id, name: 'Кубок' }],
  });
  expect(activityLeague(withGroup, undefined, visible)).toEqual({ tournamentId: id });
  expect(activityLeague(withGroup, 2, new Map())).not.toHaveProperty('communities');
  expect(activityLeague({ ...withGroup, tournamentId: 'invalid' }, 1, visible)).toBeUndefined();
});
it('does not invent credits, apply a new season retroactively, or add an attendance bonus', () => {
  const score = {
    version: 'community-rating-v2.0.0',
    participation: 150,
    placeBonus: 0,
    total: -50,
  };
  const withScore = { ...item, details: { league: { pointsDiff: -200, score } } };
  expect(activityLeague(withScore, 4, new Map())).not.toHaveProperty('score');
  expect(
    activityLeague({ ...withScore, startsAt: '2026-12-31T20:59:59Z' }, 4, new Map()),
  ).not.toHaveProperty('score');
  for (const league of [
    { pointsDiff: -200 },
    { pointsDiff: -200, score: { ...score, total: 100 } },
    { pointsDiff: '-200', score },
    { place: null, pointsDiff: -200, score },
  ])
    expect(activityLeague({ ...item, details: { league } }, 4, new Map())).not.toHaveProperty(
      'score',
    );
});
