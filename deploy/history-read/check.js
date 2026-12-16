import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { read } from './read.js';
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
    startTs: Date.parse('2026-12-10T06:00:00Z'),
    endTs: Date.parse('2026-12-10T07:00:00Z'),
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
  effectiveState: 'EFFECTIVE',
  resultRosterSnapshot: { members: [{ id: viewerId }] },
  submittedAtTs: 1,
  score: { teamA: 12, teamB: 7 },
  sets: [
    { left: 6, right: 3 },
    { left: 6, right: 4 },
  ],
};

const slot = {
  start: game.booking.startTs,
  end: game.booking.endTs,
  key: null,
  venue: createHash('sha256').update('нагатинская').digest('hex'),
};
async function run(games, results, slots = [slot], format) {
  const session = { endSession: async () => {} };
  const client = {
    startSession: (opts) => {
      assert.deepEqual(opts, { snapshot: true });
      return session;
    },
    db: (name) => {
      assert.equal(name, 'games');
      return {
        collection: (c) => ({
          find: (_, opts) => {
            assert.equal(opts.session, session);
            assert.ok(['lk_games', 'lk_game_results'].includes(c));
            return {
              limit: (n) => ({
                toArray: async () => (c === 'lk_games' ? games : results).slice(0, n),
              }),
            };
          },
        }),
      };
    },
  };
  return read(client, { viewerId, slots, format });
}
test('confirmed participant, unique occurrence and current result', async () => {
  assert.deepEqual(await run([game], [score]), [{ status: 'CONFIRMED', result: '6:3, 6:4' }]);
  assert.deepEqual(await run([game], [score], [slot, slot]), [null, null]);
  assert.deepEqual(await run([game], [score], [{ ...slot, key: 'a'.repeat(64) }]), [null]);
  assert.deepEqual(await run([game], [score], [{ ...slot, venue: 'a'.repeat(64) }]), [null]);
});
test('pending requires effective open review and displays all sets', async () => {
  const status = 'PENDING_REVIEW';
  const pending = { ...game, resultStatus: status, resultLifecycleState: status };
  const row = {
    ...score,
    status,
    lifecycleState: status,
    review: { state: 'OPEN' },
    sets: [
      { left: 1, right: 6 },
      { left: 6, right: 3 },
      { left: 2, right: 5 },
    ],
  };
  assert.deepEqual(await run([pending], [row]), [{ status, result: '1:6, 6:3, 2:5' }]);
  assert.deepEqual(await run([pending], [{ ...row, review: { state: 'CLOSED' } }]), [null]);
});
test('playing organizer requires a canonical roster without conflicting withdrawal', async () => {
  const organizer = { ...game, organizer: { id: viewerId }, participants: [] };
  const row = {
    ...score,
    resultRosterSnapshot: { ...score.resultRosterSnapshot, organizerInMatch: true },
  };
  assert.deepEqual(await run([organizer], [row]), [{ status: 'CONFIRMED', result: '6:3, 6:4' }]);
  assert.deepEqual(await run([organizer], [score]), [null]);
  assert.deepEqual(
    await run([{ ...organizer, participants: [{ id: viewerId, status: 'CANCELLED' }] }], [row]),
    [null],
  );
});
for (const [label, games, results] of [
  ['missing snapshot', [game], [{ ...score, resultRosterSnapshot: null }]],
  ['foreign member', [game], [{ ...score, resultRosterSnapshot: { members: [] } }]],
  ['superseded', [game], [{ ...score, effectiveState: 'SUPERSEDED' }]],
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
])
  test('rejects ' + label, async () => assert.deepEqual(await run(games, results), [null]));
test('scorecards require four verified players, a public roster and complete ordered pairs; old clients only get sets', async () => {
  const roster = ['Лена', 'Женя', 'Анна', 'Глеб'].map((name, i) => ({
    id: viewerId.replace(/^3/, String(i + 3)),
    memberKey: ['rm_1gfqaau', 'rm_1469nht', 'rm_1z0mjqk', 'rm_1y90k2n'][i],
    name: name + ' Фамилия',
    ratingNumeric: 3.1,
  }));
  const full = {
    ...game,
    settings: { ratingGame: true },
    participants: roster.map(({ id }) => ({ id, status: 'PAID' })),
  };
  const slots = [
    [0, 3, 2, 1],
    [0, 2, 1, 3],
  ];
  const pairings = slots.map((indices, setIndex) => ({
    setIndex,
    teamSlots: indices.map((i) => ({ memberKey: roster[i].memberKey })),
  }));
  const row = {
    ...score,
    resultRosterSnapshot: { members: roster.map((m) => ({ ...m, memberKey: 'id:' + m.id })) },
    rosterSnapshot: { members: [...roster].reverse() },
    effectiveSetPairings: pairings,
  };
  const basic = { status: 'CONFIRMED', result: '6:3, 6:4' };
  assert.deepEqual(await run([full], [row]), [basic]);
  const lookup = (r, g = full) => run([g], [r], [slot], 'SCORECARD_V1');
  const [value] = await lookup(row);
  assert.deepEqual(value.card.slots, slots);
  const [large] = await lookup({
    ...row,
    sets: Array(10).fill({ left: 999, right: 999 }),
    rosterSnapshot: {
      members: roster.map((m) => ({
        ...m,
        name: '中'.repeat(32),
        ratingNumeric: 1.2345678901234567e-100,
      })),
    },
    effectiveSetPairings: Array.from({ length: 10 }, (_, setIndex) => ({
      ...pairings[0],
      setIndex,
    })),
  });
  assert.equal(large.card.players.length, 4);
  assert.ok(
    Buffer.byteLength(JSON.stringify(Array(50).fill({ ...large, status: 'PENDING_REVIEW' }))) <=
      65536,
  );

  assert.deepEqual(
    value.card.players.map((p) => p.displayName),
    ['Лена', 'Женя', 'Анна', 'Глеб'],
  );
  assert.equal(value.card.kind, 'RATING');
  assert.doesNotMatch(JSON.stringify(value), /Фамилия|rm_|11111111-|memberKey/);
  for (const invalid of [
    { ...row, effectiveSetPairings: [pairings[0]] },
    { ...row, effectiveSetPairings: [pairings[0], pairings[0]] },
    {
      ...row,
      effectiveSetPairings: [
        { setIndex: 0, teamSlots: Array(4).fill(pairings[0].teamSlots[0]) },
        pairings[1],
      ],
    },
    { ...row, rosterSnapshot: { members: roster.map((m) => ({ ...m, name: '123456789' })) } },
    { ...row, resultRosterSnapshot: { members: [roster[0], roster[1], roster[1], roster[3]] } },
  ])
    assert.deepEqual(await lookup(invalid), [basic]);
  assert.deepEqual(await lookup(row, { ...full, participants: full.participants.slice(0, 3) }), [
    basic,
  ]);
  assert.deepEqual(await lookup(row, { ...full, participants: full.participants.slice(1) }), [
    null,
  ]);
});

test('level requests cannot choose a collection, inject operators or request more rows', async () => {
  const base = { format: 'LEVEL_CHANGES_V1', viewerId, after: null };
  const after = { at: '2026-10-11T00:00:00.000Z', id: 'rating_evt:123', binding: 'a'.repeat(32) };
  for (const mutation of [
    { viewerId: { $in: [viewerId] } },
    { collection: 'members' },
    { limit: 100 },
    { slots: [] },
    { after: { ...after, id: { $ne: '' } } },
    { after: { ...after, at: 'invalid' } },
    { after: { ...after, binding: 'bad' } },
  ]) {
    await assert.rejects(read({}, { ...base, ...mutation }));
  }
});
