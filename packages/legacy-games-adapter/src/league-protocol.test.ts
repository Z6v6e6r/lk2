import { describe, expect, it } from 'vitest';
import { confirmedDifference, leagueProtocol } from './league-protocol.js';

describe('final tournament protocol', () => {
  const rows = [3, 9, 3, 9].map((pointsFor, i) => ({
    id: String(i),
    rank: i + 1,
    pointsFor,
    pointsAgainst: 3,
    wins: 1,
  }));
  const paired = { tournamentType: 'paired_americano', rounds: [] };
  const params = {
    pairAssignments: [
      ['0', '2'],
      ['1', '3'],
    ],
  };
  it('uses the entire assigned pair, including the second partner', () => {
    const result = leagueProtocol(paired, params, rows);
    expect(result.pairRanks).toEqual(
      new Map([
        ['0', 2],
        ['2', 2],
        ['1', 1],
        ['3', 1],
      ]),
    );
    expect(result.fieldSize).toBe(2);
    expect(leagueProtocol({ tournamentType: 'americano_classic' }, params, rows).paired).toBe(
      false,
    );
  });
  it('breaks pair ties by the confirmed direct encounter, not by player order', () => {
    const result = leagueProtocol(
      {
        ...paired,
        rounds: [{ matches: [{ pair1: ['0', '2'], pair2: ['1', '3'], score1: 10, score2: 12 }] }],
      },
      params,
      rows.map((r) => ({ ...r, pointsFor: 5 })),
    );
    expect(result.pairRanks?.get('3')).toBe(1);
  });
  it('suppresses an unresolved pair rank or unfinished cycle', () => {
    expect(
      leagueProtocol(
        paired,
        {
          pairAssignments: [
            ['0', '1'],
            ['1', '3'],
          ],
        },
        rows,
      ).pairRanks,
    ).toBeUndefined();
    expect(
      leagueProtocol(paired, { ...params, pairedAmericanoCycles: { phase: 'playing' } }, rows)
        .pairRanks,
    ).toBeUndefined();
  });
  it('keeps zero, rejects mismatches, missing values, negative scores and no-shows', () => {
    expect(confirmedDifference(rows[0]!)).toBe(0);
    for (const change of [
      { pointDiff: 1 },
      { pointsAgainst: -2 },
      { pointsFor: '3' },
      { pointsFor: undefined },
      { matchesPlayed: 0 },
      { noShow: true },
    ])
      expect(confirmedDifference({ ...rows[0], ...change })).toBeUndefined();
  });
});
