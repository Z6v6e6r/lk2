import { describe, expect, it } from 'vitest';
import { friendMatches, leaders, emptyRecord, type FriendSet } from './friend-matches.js';
const examples = [
  {
    label: 'Трое друзей, смена стороны при сохранении пары',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
    ],
    expected: { total: 1, pair: 'W', vs: null, partial: false },
  },
  {
    label: 'Две копии одной и той же игры',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
    ],
    expected: { total: 1, pair: 'W', vs: null, partial: false },
  },
  {
    label: 'Смена партнёров внутри матча',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['VC', 'AB', 3, 6],
          ['AC', 'BV', 6, 4],
        ],
      },
    ],
    expected: { total: 1, pair: 'W', vs: 'L', partial: false },
  },
  {
    label: 'Смена партнёров, ничья в одной роли',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['VC', 'AB', 3, 6],
          ['AV', 'CB', 4, 6],
        ],
      },
    ],
    expected: { total: 1, pair: null, vs: 'L', partial: false },
  },
  {
    label: 'Только соперники, V проиграл',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VC', 'AB', 3, 6],
          ['AC', 'BV', 6, 4],
        ],
      },
    ],
    expected: { total: 1, pair: null, vs: 'L', partial: false },
  },
  {
    label: 'Поровну сетов',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['AV', 'CB', 4, 6],
        ],
      },
    ],
    expected: { total: 1, pair: null, vs: null, partial: false },
  },
  {
    label: 'Состав известен, подтверждения результата нет',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: false,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
    ],
    expected: { total: 1, pair: null, vs: null, partial: false },
  },
  {
    label: 'Известный состав и повреждённая расстановка',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['VV', 'BC', 6, 2],
        ],
      },
    ],
    expected: { total: 1, pair: null, vs: null, partial: true },
  },
  {
    label: 'У архива нет подтверждённых идентификаторов участников',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: null,
        sets: [],
      },
    ],
    expected: { total: 0, pair: null, vs: null, partial: true },
  },
  {
    label: 'Отмена, тренировка и турнир',
    friends: ['A', 'B', 'C'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'CANCELLED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
      {
        id: 'T2',
        kind: 'TRAINING',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
      {
        id: 'T3',
        kind: 'TOURNAMENT',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
    ],
    expected: { total: 0, pair: null, vs: null, partial: false },
  },
  {
    label: 'Есть игры, но среди участников нет друзей',
    friends: ['D'],
    records: [
      {
        id: 'M1',
        kind: 'GAME',
        status: 'COMPLETED',
        confirmed: true,
        participants: ['V', 'A', 'B', 'C'],
        sets: [
          ['VA', 'BC', 6, 3],
          ['BC', 'AV', 4, 6],
        ],
      },
    ],
    expected: { total: 0, pair: null, vs: null, partial: false },
  },
  {
    label: 'Нет встреч',
    friends: ['A', 'B', 'C'],
    records: [],
    expected: { total: 0, pair: null, vs: null, partial: false },
  },
] as const;
describe('shared matches', () => {
  it('does not certify zero on an owner-only imported roster', () => {
    const stats = friendMatches('V', new Set(['A']));
    stats.add({
      kind: 'GAME',
      status: 'COMPLETED',
      id: 'legacy',
      date: '2026-01-02',
      venue: null,
      confirmed: false,
      participants: ['V'],
      sets: [],
    });
    expect(stats.result.partial).toBe(true);
  });
  it.each(examples)('$label', ({ friends, records, expected }) => {
    const stats = friendMatches('V', new Set(friends), 'A');
    for (const match of records) {
      const sets: FriendSet[] = match.sets.map(([a, b, x, y]) => [[...a], [...b], x, y]);
      stats.add({
        ...match,
        participants: match.participants ? [...match.participants] : null,
        date: '2027-01-02',
        venue: null,
        sets,
      });
    }
    const { history, total, partial } = stats.result;
    const row = friends.some((id) => id === 'A') ? history[0] : undefined;
    expect({ total, partial, pair: row?.pair ?? null, vs: row?.vs ?? null }).toEqual(expected);
    expect(history.length).toBeLessThanOrEqual(1);
  });
  it('ranks by decided games, recency and ID across all pages', () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({
      userId: String(i),
      record: {
        ...emptyRecord(),
        pair: {
          wins: i === 34 ? 13 : 1,
          losses: i === 34 ? 5 : 0,
          last: i === 33 ? '2027' : '2026',
        },
      },
    }));
    expect(leaders(rows, 'pair').map((r) => r.userId)).toEqual(['34', '33', '0', '1', '10']);
    expect(leaders(rows, 'vs')).toEqual([]);
  });
});
