import { expect, it } from 'vitest';
import { LegacyTournamentResultAdapter } from './index.js';

const params = { status: 'completed', finished: true };
const standings = [1, 2, 3, 4].map((rank, i) => ({
  id: String(rank),
  name: 'Игрок ' + rank,
  rank,
  matchesPlayed: 3,
  pointsFor: [27, 19, 19, 15][i],
  pointsAgainst: 20,
}));
const final = { params, summary: params, tournamentId: 'event', standings };
const paired = {
  ...params,
  tournamentSubtype: 'paired',
  pairAssignments: [
    ['1', '4'],
    ['2', '3'],
  ],
};
function read(values: unknown[]) {
  return new LegacyTournamentResultAdapter({
    fetchImplementation: () => Promise.resolve(Response.json(values)),
  }).read('event');
}
it('collects signed facts and distinct published communities only on the exact protocol', async () => {
  const post = { communityId: 'club', communityName: 'Клуб' };
  const result = await read([
    {
      ...final,
      publishedCommunities: [post, post],
      ratingCommunityId: 'club',
      ratingCommunityStatus: 'RESOLVED',
    },
  ]);
  expect(result?.publications).toEqual([{ externalId: 'club', name: 'Клуб' }]);
  expect(result?.ratingCommunity).toBe('club');
  expect(result?.standings.map((r) => r.pointsDiff)).toEqual([7, -1, -1, -5]);
  expect(result?.standings[0]?.played).toBe(true);
});
it('keeps an ambiguous publication out of points and rejects contradictory or ineligible stats', async () => {
  const result = await read([
    {
      ...final,
      ratingCommunityStatus: 'AMBIGUOUS',
      ratingCommunityId: 'club',
      publishedCommunities: [{ communityId: 'club', communityName: 'Клуб' }],
      ratingExclusions: [{ playerId: '4', scopes: ['community'] }],
      standings: [
        { ...standings[0], pointDiff: 999 },
        { ...standings[1], matchesPlayed: 0 },
        { ...standings[2], disqualified: true },
        standings[3],
      ],
    },
  ]);
  expect(result?.ratingCommunity).toBeUndefined();
  expect(result?.standings[0]?.pointsDiff).toBeUndefined();
  expect(result?.standings[1]?.ineligible).toBe(true);
  expect(result?.standings[2]?.ineligible).toBe(true);
  expect(result?.standings[3]?.played).toBeUndefined();
});
it.each([
  { status: 'reopened' },
  { canceled: true },
  { params: { ...params, state: 'in_progress' } },
  { summary: { ...params, cancelled: true } },
  { testMode: true },
  { params: { ...params, testMode: true } },
])('vetoes stale completion flags %j', async (change) => {
  expect(await read([{ ...final, ...change }])).toBeNull();
});
it('distinguishes no response from an explicitly withdrawn protocol', async () => {
  await expect(read([])).rejects.toThrow('TOURNAMENT_RESULT_MISSING');
  const again = { ...params, manualFinish: true };
  expect(
    await read([{ ...final, params: { ...again, state: 'in_progress' }, summary: again }]),
  ).not.toBeNull();
});
it('uses actual pair assignments and metrics even if individual ranks are not adjacent', async () => {
  const result = await read([{ ...final, params: paired }]);
  expect(result?.paired).toBe(true);
  expect(result?.podium).toBeUndefined();
  expect(result?.standings.find((s) => s.externalParticipantId === '4')?.place).toBe(1);
  const byTotal = await read([
    {
      ...final,
      params: { ...paired, sortMode: 'total_points' },
      standings: standings.map((s) => ({ ...s, tournamentPoints: s.id === '2' ? 70 : 5 })),
    },
  ]);
  expect(byTotal?.standings.find((s) => s.externalParticipantId === '4')?.place).toBe(2);
});
it('does not turn unresolved ties or incomplete pairs into medals', async () => {
  const tied = standings.map((s) => ({ ...s, pointsFor: 20 }));
  for (const p of [
    paired,
    { ...paired, pairAssignments: [] },
    { ...paired, pairedAmericanoCycles: { phase: 'playing' } },
  ]) {
    const result = await read([{ ...final, params: p, standings: tied }]);
    expect(result?.unknownPairRanks).toHaveLength(4);
    expect(result?.standings[0]?.pointsDiff).toBe(0);
    expect(result?.podium).toBeUndefined();
  }
  const explicit = await read([
    {
      ...final,
      params: paired,
      standings: tied.map((s, i) => ({ ...s, rank: i === 0 || i === 3 ? 1 : 2 })),
    },
  ]);
  expect(explicit?.unknownPairRanks).toEqual([]);
});
