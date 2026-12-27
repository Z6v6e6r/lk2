import { describe, expect, it, vi } from 'vitest';

import { createPlayerLevelRepository } from './player-level-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const playerId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const levelId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
const levelRow = {
  id: levelId,
  sport_code: 'PADEL',
  code: 'C+',
  title: 'C+',
  rank: 4,
  sort_order: 4,
  aliases: ['C+'],
  active: true,
  scale_version: 1,
};
const savedRow = {
  player_id: playerId,
  sport_code: 'PADEL',
  level_id: levelId,
  code: 'C+',
  title: 'C+',
  rank: 4,
  source: 'SELF_DECLARED',
  numeric_value: null,
  scale_version: 1,
  updated_at: '2026-08-16T18:00:00.000Z',
};

function pool(query: ReturnType<typeof vi.fn>) {
  return { connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) };
}

function input() {
  return {
    tenantId,
    playerId,
    sportCode: 'TENNIS',
    levelId,
    source: 'SELF_DECLARED' as const,
    idempotencyKey: 'profile-level-command-0001',
    requestHash: 'a'.repeat(64),
    correlationId: 'profile-level-correlation-0001',
  };
}

describe('player level repository', () => {
  it('returns only the current canonical scale and player projection', async () => {
    const query = vi.fn((text: string) => {
      if (text === 'begin' || text === 'commit') return Promise.resolve({ rows: [] });
      if (text.includes("set_config('app.tenant_id'")) return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.canonical_levels')) {
        return Promise.resolve({ rows: [levelRow] });
      }
      if (text.includes('from eligibility.cup_player_level_projections cup')) {
        return Promise.resolve({
          rows: [{ ...savedRow, source: 'MANUAL', numeric_value: '3.63129' }],
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    await expect(
      createPlayerLevelRepository(pool(query) as never).getState(tenantId, playerId, 'PADEL'),
    ).resolves.toMatchObject({
      scaleVersion: 1,
      levels: [{ id: levelId, code: 'C+', rank: 4 }],
      projectionStatus: 'PROJECTED',
      currentLevel: { levelId, source: 'MANUAL', numericValue: 3.63129 },
    });
  });

  it('requires a matching CUP projection for legacy Viva levels even in other sports', async () => {
    const query = vi.fn((text: string) => {
      if (text.includes('from eligibility.player_sport_levels player')) {
        expect(text).toContain("player.source <> 'VIVA' or exists");
        expect(text).toContain(
          'cup.tenant_id = player.tenant_id and cup.player_id = player.player_id',
        );
        expect(text).toContain(
          'cup.sport_code = player.sport_code and cup.level_id = player.level_id',
        );
      }
      return Promise.resolve({ rows: [] });
    });
    const result = await createPlayerLevelRepository(pool(query) as never).getState(
      tenantId,
      playerId,
      'TENNIS',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('from eligibility.player_sport_levels player'),
      [tenantId, playerId, 'TENNIS'],
    );
    expect(result.currentLevel).toBeNull();
  });

  it('updates the other-sport level and compatibility summary atomically with audit and idempotency', async () => {
    const query = vi.fn((text: string) => {
      if (text === 'begin' || text === 'commit') return Promise.resolve({ rows: [] });
      if (text.includes("set_config('app.tenant_id'")) return Promise.resolve({ rows: [] });
      if (text.includes('pg_advisory_xact_lock')) return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.cup_player_level_projections'))
        return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.player_level_commands')) {
        return Promise.resolve({ rows: [] });
      }
      if (text.includes('from eligibility.canonical_levels')) {
        return Promise.resolve({ rows: [levelRow] });
      }
      if (text.includes('from eligibility.player_sport_levels player')) {
        return Promise.resolve({ rows: [] });
      }
      if (text.includes('update profile.user_summaries')) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into eligibility.player_sport_levels')) {
        return Promise.resolve({ rows: [savedRow], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    await expect(
      createPlayerLevelRepository(pool(query) as never).setLevel(input()),
    ).resolves.toMatchObject({
      outcome: 'applied',
      replayed: false,
      level: { code: 'C+', source: 'SELF_DECLARED' },
    });
    expect(query.mock.calls.some(([text]) => text.includes('insert into audit.audit_log'))).toBe(
      true,
    );
    expect(
      query.mock.calls.some(([text]) =>
        text.includes('insert into eligibility.player_level_commands'),
      ),
    ).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('pg_advisory_xact_lock'))).toBe(true);
  });

  it('does not repeat profile writes for an idempotent replay', async () => {
    const stored = {
      playerId,
      sportCode: 'TENNIS',
      levelId,
      code: 'C+',
      title: 'C+',
      rank: 4,
      source: 'SELF_DECLARED',
      numericValue: null,
      scaleVersion: 1,
      updatedAt: '2026-08-16T18:00:00.000Z',
    };
    const query = vi.fn((text: string) => {
      if (text === 'begin' || text === 'commit') return Promise.resolve({ rows: [] });
      if (text.includes("set_config('app.tenant_id'")) return Promise.resolve({ rows: [] });
      if (text.includes('pg_advisory_xact_lock')) return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.cup_player_level_projections'))
        return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.player_level_commands')) {
        return Promise.resolve({
          rows: [{ request_hash: input().requestHash, result_payload: stored }],
        });
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    await expect(
      createPlayerLevelRepository(pool(query) as never).setLevel(input()),
    ).resolves.toEqual({ outcome: 'applied', level: stored, replayed: true });
  });

  it('persists a server-computed onboarding numeric value with its source', async () => {
    const onboardingRow = {
      ...savedRow,
      source: 'ONBOARDING',
      numeric_value: '3.63000',
    };
    const query = vi.fn((text: string) => {
      if (text === 'begin' || text === 'commit') return Promise.resolve({ rows: [] });
      if (text.includes("set_config('app.tenant_id'")) return Promise.resolve({ rows: [] });
      if (text.includes('pg_advisory_xact_lock')) return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.cup_player_level_projections'))
        return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.player_level_commands'))
        return Promise.resolve({ rows: [] });
      if (text.includes('from eligibility.canonical_levels'))
        return Promise.resolve({ rows: [levelRow] });
      if (text.includes('from eligibility.player_sport_levels player'))
        return Promise.resolve({ rows: [] });
      if (text.includes('update profile.user_summaries')) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.includes('insert into eligibility.player_sport_levels')) {
        return Promise.resolve({ rows: [onboardingRow], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });

    await expect(
      createPlayerLevelRepository(pool(query) as never).setLevel({
        ...input(),
        source: 'ONBOARDING',
        numericValue: 3.63,
      }),
    ).resolves.toMatchObject({
      outcome: 'applied',
      level: { source: 'ONBOARDING', numericValue: 3.63 },
    });
    expect(
      query.mock.calls.some(
        ([text]) =>
          text.includes('update profile.user_summaries') &&
          text.includes('else profile.level_value'),
      ),
    ).toBe(true);
  });

  it('rejects self-declared and onboarding PADEL writes before accessing the database', async () => {
    const query = vi.fn();
    const repository = createPlayerLevelRepository(pool(query) as never);
    for (const source of ['SELF_DECLARED', 'ONBOARDING'] as const) {
      await expect(
        repository.setLevel({ ...input(), sportCode: 'PADEL', source }),
      ).resolves.toEqual({
        outcome: 'cup_authoritative',
      });
    }
    expect(query).not.toHaveBeenCalled();
  });
});
