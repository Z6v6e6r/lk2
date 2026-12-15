import { describe, expect, it, vi } from 'vitest';
import { readArchivedGames } from './discovery.js';

const exercise = '21111111-1111-4111-8111-111111111111';
const viewerId = '31111111-1111-4111-8111-111111111111';
const game = {
  id: 'fixture',
  source: 'padlhub_lk',
  createdByFlow: true,
  tenantKey: null,
  status: 'PAID',
  archived: false,
  booking: {
    vivaExerciseId: exercise,
    timeFromIso: '2026-12-10T06:00:00Z',
    timeToIso: '2026-12-10T07:00:00Z',
    studioName: 'Нагатинская',
    roomName: 'Корт 2',
  },
  metadata: { vivaExerciseId: exercise, gameTitle: 'Открытая игра' },
  participants: [{ id: viewerId, status: 'CONFIRMED' }],
  resultStatus: 'CONFIRMED',
  resultLifecycleState: 'CONFIRMED',
  resultId: 'result-one',
};
const score = {
  id: game.resultId,
  gameId: game.id,
  tenantKey: null,
  status: 'CONFIRMED',
  lifecycleState: 'CONFIRMED',
  submittedAtTs: 1,
  score: { teamA: 12, teamB: 7 },
  sets: [
    { left: 6, right: 3 },
    { left: 6, right: 4 },
  ],
};
const input = {
  uri: 'mongodb://localhost',
  viewerId,
  exerciseIds: [exercise],
  now: new Date('2026-12-15T00:00:00Z'),
};

function harness(games: unknown[], scores: unknown[]) {
  const session = { endSession: vi.fn().mockResolvedValue(undefined) };
  const find = vi.fn((rows: unknown[], options: { session: unknown }) => {
    expect(options.session).toBe(session);
    return { limit: (n: number) => ({ toArray: () => Promise.resolve(rows.slice(0, n)) }) };
  });
  const client = {
    startSession: vi.fn(() => session),
    close: vi.fn().mockResolvedValue(undefined),
    db: () => ({
      collection: (name: string) => ({
        find: (_: unknown, options: { session: unknown }) =>
          find(name === 'lk_games' ? games : scores, options),
      }),
    }),
  };
  return {
    client: client as unknown as NonNullable<Parameters<typeof readArchivedGames>[1]>,
    session,
    find,
  };
}
describe('LK1 confirmed archive', () => {
  it('uses a single game/result snapshot, retaining only event details and set scores', async () => {
    const { client, session, find } = harness([game], [score]);
    const rows = await readArchivedGames(input, client);
    expect(rows.get(exercise)).toEqual({
      title: 'Открытая игра',
      venueName: 'Нагатинская',
      subtitle: 'Корт 2',
      startsAt: '2026-12-10T06:00:00.000Z',
      endsAt: '2026-12-10T07:00:00.000Z',
      result: '6:3, 6:4',
    });
    expect(client.startSession).toHaveBeenCalledWith({ snapshot: true });
    expect(find).toHaveBeenCalledTimes(2);
    expect(session.endSession).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
  });
  it.each([
    ['unrelated viewer', [{ ...game, participants: [] }], [score]],
    [
      'withdrawn viewer',
      [{ ...game, participants: [{ id: viewerId, status: 'CANCELLED' }] }],
      [score],
    ],
    ['foreign tenant', [{ ...game, tenantKey: 'other' }], [score]],
    ['foreign result', [game], [{ ...score, tenantKey: 'other' }]],
    ['conflicting exercises', [game, game], [score]],
    ['newer review', [game], [score, { ...score, submittedAtTs: 2, status: 'PENDING_REVIEW' }]],
    ['duplicate latest', [game], [score, score]],
    ['wrong game', [game], [{ ...score, gameId: 'another' }]],
    ['wrong result', [game], [{ ...score, id: 'another' }]],
    ['invalid set', [game], [{ ...score, sets: [{ left: -1, right: 4 }] }]],
    ['LK2 mirror', [game], [{ ...score, source: 'LK2' }]],
  ] as const)('does not publish %s', async (_, games, results) => {
    const { client } = harness([...games], [...results]);
    expect((await readArchivedGames(input, client)).size).toBe(0);
  });
});
