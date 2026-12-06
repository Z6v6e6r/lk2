import { gameCardProjectionInputSchema, projectGameCard, projectPublicGameCard } from '@phub/games';
import { describe, expect, it, vi } from 'vitest';

import { createGameRepository } from './game-repository.js';
import {
  GAME_TEST_COURT_SCOPE as testScope,
  GAME_TEST_COURT_PUBLIC_FILTER,
} from './game-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const actorUserId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const gameId = '6418f90b-0fa6-4c04-a3da-57707e2f0ae2';
const operationId = 'd724f040-f5ec-4432-8c59-d016f68348fe';
const eventId = '7d04d95e-cfb9-40a1-a0a7-f8d03c5d385c';
const levelCId = 'af1dd32c-fb29-4b8f-9de5-eae140157a91';
const levelBId = '22228914-c9c2-49c8-8214-ffb2f42d240c';

const gameRow = {
  id: gameId,
  tenant_id: tenantId,
  revision: '1',
  organizer_user_id: actorUserId,
  title: 'Игра в Сколково',
  kind: 'FRIENDLY',
  visibility: 'PUBLIC',
  lifecycle_state: 'PROVISIONING',
  station_id: 'bd35543d-c565-443a-bd3d-eea68eb2fbe6',
  court_id: null,
  booking_id: null,
  starts_at: '2026-07-20T16:00:00.000Z',
  ends_at: '2026-07-20T17:30:00.000Z',
  timezone: 'Europe/Moscow',
  capacity: 4,
  waitlist_enabled: true,
  join_cutoff_at: '2026-07-20T15:30:00.000Z',
  payment_mode: 'SPLIT',
  level_from: 'C',
  level_to: 'B',
  result_state: 'NOT_AVAILABLE',
  card_projection_revision: null,
  created_at: '2026-07-17T12:00:00.000Z',
  updated_at: '2026-07-17T12:00:00.000Z',
} as const;

function createInput(includeLevels = true) {
  return {
    tenantId,
    actorUserId,
    idempotencyKey: 'create-game-key-0001',
    requestHash: 'a'.repeat(64),
    correlationId: 'corr-games-create-0001',
    title: 'Игра в Сколково',
    kind: 'FRIENDLY' as const,
    visibility: 'PUBLIC' as const,
    stationId: gameRow.station_id,
    startsAt: gameRow.starts_at,
    endsAt: gameRow.ends_at,
    timezone: gameRow.timezone,
    capacity: 4,
    waitlistEnabled: true,
    joinCutoffAt: gameRow.join_cutoff_at,
    paymentMode: 'SPLIT' as const,
    ...(includeLevels ? { levelFrom: 'C' as const, levelTo: 'B' as const } : {}),
  };
}

function poolWithHandler(
  handler: (
    text: string,
    values: readonly unknown[],
  ) => { rows?: readonly unknown[]; rowCount?: number },
  createAdmissible = true,
  stationAdmissible = true,
  courtAdmissible = true,
) {
  const query = vi.fn((text: string, values: readonly unknown[] = []) => {
    if (text.includes('from locations.profiles')) {
      return Promise.resolve({
        rows: stationAdmissible ? [{ id: values[1] }] : [],
        rowCount: stationAdmissible ? 1 : 0,
      });
    }
    if (text.includes('from integration.external_entity_map') && !text.includes('from unnest')) {
      return Promise.resolve({
        rows: courtAdmissible ? [{ internal_id: values[1] }] : [],
        rowCount: courtAdmissible ? 1 : 0,
      });
    }
    if (text.includes('$1::timestamptz > clock_timestamp() as admissible')) {
      return Promise.resolve({ rows: [{ admissible: createAdmissible }], rowCount: 1 });
    }
    const result = handler(text, values);
    return Promise.resolve({
      rows: result.rows ?? [],
      rowCount: result.rowCount ?? result.rows?.length ?? 0,
    });
  });
  const release = vi.fn();
  return {
    pool: { connect: vi.fn().mockResolvedValue({ query, release }) },
    query,
    release,
  };
}

describe('game repository', () => {
  it.each(['disabled', 'ungranted', 'wrong-station', 'public', 'paid', 'rating'] as const)(
    'rejects test-court creation without any business write: %s',
    async (scenario) => {
      const { pool, query } = poolWithHandler((sql) => ({
        rows:
          sql.includes('identity.user_access_profiles') && scenario !== 'ungranted'
            ? [{ granted: 1 }]
            : [],
      }));
      const result = await createGameRepository(pool as never, {
        testCourtsEnabled: scenario !== 'disabled',
      }).create({
        ...createInput(),
        tenantId: testScope.tenantId,
        stationId: scenario === 'wrong-station' ? gameRow.station_id : testScope.stationId,
        courtId: testScope.courts[0].id,
        visibility: scenario === 'public' ? 'PUBLIC' : 'PRIVATE',
        paymentMode: scenario === 'paid' ? 'SUBSCRIPTION' : 'NO_PAYMENT',
        kind: scenario === 'rating' ? 'RATING' : 'FRIENDLY',
      });
      expect(result).toEqual({ outcome: 'rejected', code: 'GAME_LOCATION_INVALID' });
      expect(
        query.mock.calls.some(
          ([sql]) =>
            /\b(insert|update|delete)\b/i.test(sql) && !sql.includes('insert into audit.audit_log'),
        ),
      ).toBe(false);
      expect(
        query.mock.calls.filter(([sql]) => sql.includes('insert into audit.audit_log')),
      ).toHaveLength(1);
    },
  );

  it('creates the exact granted private test-court pair without provider provisioning', async () => {
    const { pool, query } = poolWithHandler((sql) => {
      if (sql.includes('identity.user_access_profiles')) return { rows: [{ granted: 1 }] };
      if (sql.includes('insert into games.games'))
        return {
          rows: [
            {
              ...gameRow,
              tenant_id: testScope.tenantId,
              station_id: testScope.stationId,
              court_id: testScope.courts[0].id,
              visibility: 'PRIVATE',
              lifecycle_state: 'SCHEDULED',
              payment_mode: 'NO_PAYMENT',
              level_from: null,
              level_to: null,
            },
          ],
        };
      return { rows: [] };
    });
    const request = createInput(false);
    expect(
      await createGameRepository(pool as never, { testCourtsEnabled: true }).create({
        ...request,
        tenantId: testScope.tenantId,
        stationId: testScope.stationId,
        courtId: testScope.courts[0].id,
        visibility: 'PRIVATE',
        paymentMode: 'NO_PAYMENT',
      }),
    ).toMatchObject({ outcome: 'applied' });
    expect(query.mock.calls.some(([sql]) => sql.includes("'game.provisioning.advance.v1'"))).toBe(
      false,
    );
  });

  it('excludes test courts before public and recommendation limits even with the pilot disabled', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }));
    const repo = createGameRepository(pool as never);
    await repo.listPublicCardProjections({ tenantId: testScope.tenantId, limit: 10 });
    await repo.listRecommendationCardProjections({
      tenantId: testScope.tenantId,
      viewerUserId: actorUserId,
      candidateLimit: 10,
      historyLimit: 10,
    });
    const reads = query.mock.calls.filter(([sql]) => sql.includes("visibility = 'PUBLIC'"));
    expect(reads).toHaveLength(2);
    for (const [sql] of reads) {
      expect(sql).toContain(GAME_TEST_COURT_PUBLIC_FILTER);
      expect(sql.indexOf(GAME_TEST_COURT_PUBLIC_FILTER)).toBeLessThan(sql.indexOf('limit'));
    }
  });
  it.each([undefined, '2026-07-31'])(
    'bounds recommendation candidates by Moscow date before LIMIT: %s',
    async (localDate) => {
      const { pool, query } = poolWithHandler(() => ({ rows: [] }));
      await createGameRepository(pool as never).listRecommendationCardProjections({
        tenantId,
        viewerUserId: actorUserId,
        candidateLimit: 100,
        historyLimit: 50,
        ...(localDate ? { localDate } : {}),
      });
      const read = query.mock.calls.find(([text]) => text.includes('with candidates as'));
      expect(read?.[1]).toEqual([tenantId, actorUserId, 100, 50, localDate ?? null]);
      expect(read?.[0]).toMatch(/starts_at >= .*Europe\/Moscow/s);
      expect(read?.[0].indexOf('$5::date')).toBeLessThan(read?.[0].indexOf('limit $3') ?? 0);
      expect(query).toHaveBeenCalledWith("select set_config('app.tenant_id', $1, true)", [
        tenantId,
      ]);
    },
  );

  it('bounds and deduplicates tenant-scoped roster batch reads', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }));
    const ids = Array.from(
      { length: 60 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const result = await createGameRepository(pool as never).getCardProjections!(tenantId, [
      ...ids,
      ...ids,
    ]);
    expect(result.size).toBe(0);
    expect(query).toHaveBeenCalledWith("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const read = query.mock.calls.find(([text]) => text.includes('from unnest'));
    expect(read?.[1]).toEqual([tenantId, ids.slice(0, 50)]);
    expect(read?.[0]).toContain('r.tenant_id = $1');
    expect(read?.[0]).toContain('p.tenant_id = $1');
    expect(read?.[0]).toContain('coalesce(r.target_game_id, requested.id)');
  });

  it('creates canonical state, command result, audit and two outbox facts atomically', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from eligibility.canonical_levels')) {
        return {
          rows: [
            { id: levelCId, code: 'C', rank: 3, scale_version: 1 },
            { id: levelBId, code: 'B', rank: 5, scale_version: 1 },
          ],
        };
      }
      if (text.includes('insert into games.games')) return { rows: [gameRow] };
      return { rows: [] };
    });

    const result = await createGameRepository(pool as never).create(createInput());

    expect(result).toMatchObject({
      outcome: 'applied',
      gameId,
      revision: 1,
      replayed: false,
    });
    expect(query).toHaveBeenCalledWith('begin');
    expect(query).toHaveBeenCalledWith("select set_config('app.tenant_id', $1, true)", [tenantId]);
    expect(query.mock.calls.some(([text]) => text.includes('for update'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('clock_timestamp()'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('games.participations'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('games.operations'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('games.scheduled_commands'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('games.command_idempotency'))).toBe(
      true,
    );
    expect(query.mock.calls.some(([text]) => text.includes('audit.audit_log'))).toBe(true);
    expect(query.mock.calls.some(([text]) => text.includes('player_sport_levels'))).toBe(false);

    const gameInsert = query.mock.calls.find(([text]) => text.includes('insert into games.games'));
    expect(gameInsert?.[0]).toContain('min_level_id, max_level_id');
    expect(gameInsert?.[0]).toContain('coalesce($20::uuid, gen_random_uuid())');
    expect(gameInsert?.[1]?.slice(-6)).toEqual([
      'C',
      'B',
      levelCId,
      levelBId,
      'PROVISIONING',
      null,
    ]);
    const auditInsert = query.mock.calls.find(([text]) => text.includes('audit.audit_log'));
    expect(JSON.parse(String(auditInsert?.[1]?.[4]))).toMatchObject({
      participationEligibility: {
        ruleCode: 'LEVEL_RANGE',
        outcome: 'BYPASS',
        reasonCode: 'ORGANIZER_CREATION_BYPASS',
      },
    });

    const outboxCalls = query.mock.calls.filter(([text]) =>
      text.includes('insert into audit.outbox_events'),
    );
    expect(outboxCalls).toHaveLength(2);
    expect(outboxCalls.map((call) => call[1]?.[2])).toEqual([
      'game.created.v1',
      'game.provisioning.requested.v1',
    ]);
    expect(query).toHaveBeenCalledWith('commit');
  });

  it('rejects a new past-start command after replay lookup with zero durable side effects', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }), false);

    await expect(createGameRepository(pool as never).create(createInput())).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_START_TIME_PASSED',
    });

    const sql = query.mock.calls.map(([text]) => String(text));
    const lockIndex = sql.findIndex((text) => text.includes('pg_advisory_xact_lock'));
    const lookupIndex = sql.findIndex((text) => text.includes('from games.command_idempotency'));
    const admissionIndex = sql.findIndex((text) => text.includes('clock_timestamp()'));
    expect(lockIndex).toBeGreaterThan(-1);
    expect(lookupIndex).toBeGreaterThan(lockIndex);
    expect(admissionIndex).toBeGreaterThan(lookupIndex);
    expect(
      sql.some((text) =>
        [
          'insert into games.games',
          'insert into games.participations',
          'insert into games.operations',
          'insert into games.scheduled_commands',
          'insert into games.command_idempotency',
          'insert into audit.audit_log',
          'insert into audit.outbox_events',
        ].some((needle) => text.includes(needle)),
      ),
    ).toBe(false);
    expect(query).toHaveBeenCalledWith('commit');
  });

  it('rejects a missing or foreign station before admission with zero durable side effects', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }), true, false);

    await expect(createGameRepository(pool as never).create(createInput())).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_LOCATION_INVALID',
    });

    const sql = query.mock.calls.map(([text]) => String(text));
    const replayIndex = sql.findIndex((text) => text.includes('from games.command_idempotency'));
    const stationIndex = sql.findIndex((text) => text.includes('from locations.profiles'));
    expect(stationIndex).toBeGreaterThan(replayIndex);
    expect(sql.some((text) => text.includes('clock_timestamp()'))).toBe(false);
    expect(
      sql.some((text) =>
        [
          'insert into games.games',
          'insert into games.participations',
          'insert into games.operations',
          'insert into games.scheduled_commands',
          'insert into games.command_idempotency',
          'insert into audit.audit_log',
          'insert into audit.outbox_events',
        ].some((needle) => text.includes(needle)),
      ),
    ).toBe(false);
    expect(query).toHaveBeenCalledWith('commit');
  });

  it('rejects an unknown or foreign court after station validation with zero durable writes', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }), true, true, false);

    await expect(
      createGameRepository(pool as never).create({
        ...createInput(),
        courtId: 'b74faf92-2f6e-49eb-b61e-2a049e594a3a',
      }),
    ).resolves.toEqual({ outcome: 'rejected', code: 'GAME_LOCATION_INVALID' });

    const sql = query.mock.calls.map(([text]) => String(text));
    const stationIndex = sql.findIndex((text) => text.includes('from locations.profiles'));
    const courtIndex = sql.findIndex((text) =>
      text.includes('from integration.external_entity_map'),
    );
    expect(courtIndex).toBeGreaterThan(stationIndex);
    expect(sql.some((text) => text.includes('insert into games.games'))).toBe(false);
    expect(sql.some((text) => text.includes('clock_timestamp()'))).toBe(false);
    expect(query).toHaveBeenCalledWith('commit');
  });

  it('accepts a tenant-owned mapped court after validating a published station', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from eligibility.canonical_levels')) {
        return {
          rows: [
            { id: levelCId, code: 'C', rank: 3, scale_version: 1 },
            { id: levelBId, code: 'B', rank: 5, scale_version: 1 },
          ],
        };
      }
      if (text.includes('insert into games.games')) {
        return {
          rows: [{ ...gameRow, court_id: 'b74faf92-2f6e-49eb-b61e-2a049e594a3a' }],
        };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).create({
        ...createInput(),
        courtId: 'b74faf92-2f6e-49eb-b61e-2a049e594a3a',
      }),
    ).resolves.toMatchObject({ outcome: 'applied', gameId });
    expect(query.mock.calls.some(([text]) => text.includes('from locations.profiles'))).toBe(true);
    expect(
      query.mock.calls.some(([text]) => text.includes('from integration.external_entity_map')),
    ).toBe(true);
  });

  it('schedules a no-payment game without a provider provisioning command', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from eligibility.canonical_levels')) {
        return {
          rows: [
            { id: levelCId, code: 'C', rank: 3, scale_version: 1 },
            { id: levelBId, code: 'B', rank: 5, scale_version: 1 },
          ],
        };
      }
      if (text.includes('insert into games.games')) {
        return {
          rows: [{ ...gameRow, lifecycle_state: 'SCHEDULED', payment_mode: 'NO_PAYMENT' }],
        };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).create({ ...createInput(), paymentMode: 'NO_PAYMENT' }),
    ).resolves.toMatchObject({ outcome: 'applied', gameId, revision: 1 });

    const scheduled = query.mock.calls.find(([text]) => text.includes("'game.lifecycle.start.v1'"));
    expect(scheduled?.[0]).toContain("'game.lifecycle.finish.v1'");
    expect(query.mock.calls.some(([text]) => text.includes("'game.provisioning.advance.v1'"))).toBe(
      false,
    );
    const operation = query.mock.calls.find(([text]) =>
      text.includes('insert into games.operations'),
    );
    expect(operation?.[1]).toContain('SUCCEEDED');
    const idempotency = query.mock.calls.find(([text]) =>
      text.includes('insert into games.command_idempotency'),
    );
    expect(idempotency?.[1]?.[1]).toBe(operation?.[1]?.[1]);
    expect(
      query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual(['game.created.v1', 'game.scheduled.v1', 'game.published.v1']);
  });

  it('cancels only the organizer-owned no-payment game and emits one durable event', async () => {
    const scheduledGame = {
      ...gameRow,
      lifecycle_state: 'SCHEDULED',
      payment_mode: 'NO_PAYMENT',
      starts_at: '2099-07-20T16:00:00.000Z',
    } as const;
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from games.games') && text.includes('for update')) {
        return { rows: [scheduledGame] };
      }
      if (text.includes('update games.games') && text.includes("lifecycle_state = 'CANCELLED'")) {
        return { rows: [{ revision: '2', committed_at: '2026-07-19T12:00:00.000Z' }] };
      }
      if (text.includes('select user_id from games.participations')) {
        return { rows: [{ user_id: actorUserId }] };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).cancel({
        tenantId,
        actorUserId,
        gameId,
        idempotencyKey: 'cancel-game-key-0001',
        requestHash: 'c'.repeat(64),
        correlationId: 'cancel-game-correlation-0001',
        reasonCode: 'ORGANIZER_REQUEST',
      }),
    ).resolves.toMatchObject({ outcome: 'applied', gameId, revision: 2, replayed: false });

    const outbox = query.mock.calls.find(([text]) =>
      text.includes('insert into audit.outbox_events'),
    );
    expect(outbox?.[1]?.[2]).toBe('game.cancelled.v1');
    expect(JSON.parse(String(outbox?.[1]?.[5]))).toMatchObject({
      participantUserIds: [actorUserId],
      reasonCode: 'ORGANIZER_REQUEST',
    });
  });

  it('rejects cancellation once the scheduled start time has passed', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from games.games') && text.includes('for update')) {
        return {
          rows: [
            {
              ...gameRow,
              lifecycle_state: 'SCHEDULED',
              payment_mode: 'NO_PAYMENT',
              starts_at: '2020-07-20T16:00:00.000Z',
            },
          ],
        };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).cancel({
        tenantId,
        actorUserId,
        gameId,
        idempotencyKey: 'cancel-game-key-after-start-0001',
        requestHash: 'e'.repeat(64),
        correlationId: 'cancel-game-after-start-correlation-0001',
        reasonCode: 'ORGANIZER_REQUEST',
      }),
    ).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_NOT_CANCELLABLE',
      currentRevision: 1,
      replayed: false,
    });
    const guardedUpdate = query.mock.calls.find(([text]) => text.includes('update games.games'));
    expect(guardedUpdate?.[0]).toContain('clock_timestamp()');
    expect(guardedUpdate?.[0]).toContain('starts_at > decision.committed_at');
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes("'GAME_CANCEL_REJECTED'") &&
          values?.includes('GAME_NOT_CANCELLABLE') === true,
      ),
    ).toBe(true);
    expect(query.mock.calls.some(([text]) => text === 'commit')).toBe(true);
  });

  it('rejects cancellation by a non-organizer before changing the aggregate', async () => {
    const { pool, query } = poolWithHandler((text) =>
      text.includes('from games.games') && text.includes('for update')
        ? {
            rows: [
              {
                ...gameRow,
                lifecycle_state: 'SCHEDULED',
                payment_mode: 'NO_PAYMENT',
                organizer_user_id: '11111111-1111-4111-8111-111111111111',
              },
            ],
          }
        : { rows: [] },
    );

    await expect(
      createGameRepository(pool as never).cancel({
        tenantId,
        actorUserId,
        gameId,
        idempotencyKey: 'cancel-game-key-0002',
        requestHash: 'd'.repeat(64),
        correlationId: 'cancel-game-correlation-0002',
        reasonCode: 'ORGANIZER_REQUEST',
      }),
    ).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_NOT_CANCELLABLE',
      currentRevision: 1,
      replayed: false,
    });
    expect(query.mock.calls.some(([text]) => text.includes('update games.games'))).toBe(false);
    expect(
      query.mock.calls.some(([text]) =>
        text.includes('update integration.legacy_game_roster_sync_state'),
      ),
    ).toBe(false);
    const rejectionAudit = query.mock.calls.find(([text]) =>
      text.includes("'GAME_CANCEL_REJECTED'"),
    );
    expect(rejectionAudit?.[1]).toContain('GAME_NOT_CANCELLABLE');
  });

  it('rejects an unmapped or reversed canonical range before creating aggregate state', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from eligibility.canonical_levels')) {
        return {
          rows: [
            { id: levelCId, code: 'C', rank: 3, scale_version: 1 },
            { id: levelBId, code: 'B', rank: 5, scale_version: 1 },
          ],
        };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).create({
        ...createInput(),
        levelFrom: 'B',
        levelTo: 'C',
      }),
    ).rejects.toThrow('GAME_CREATE_LEVEL_RANGE_INVALID');
    expect(query.mock.calls.some(([text]) => text.includes('insert into games.games'))).toBe(false);
    expect(query).toHaveBeenCalledWith('rollback');
  });

  it('replays a completed create after its start has passed without temporal admission', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from games.command_idempotency')) {
        return {
          rows: [
            {
              command_type: 'game.create.v1',
              request_hash: 'a'.repeat(64),
              state: 'COMPLETED',
              completed_at: '2026-07-17T12:00:00.000Z',
              result_payload: {
                outcome: 'applied',
                gameId,
                operationId,
                revision: 1,
              },
            },
          ],
        };
      }
      return { rows: [] };
    });

    await expect(createGameRepository(pool as never).create(createInput())).resolves.toEqual({
      outcome: 'applied',
      gameId,
      operationId,
      revision: 1,
      committedAt: '2026-07-17T12:00:00.000Z',
      replayed: true,
    });
    expect(query.mock.calls.some(([text]) => text.includes('insert into games.games'))).toBe(false);
    expect(query.mock.calls.some(([text]) => text.includes('clock_timestamp()'))).toBe(false);
    expect(query.mock.calls.some(([text]) => text.includes('from locations.profiles'))).toBe(false);
    expect(
      query.mock.calls.some(([text]) => text.includes('from integration.external_entity_map')),
    ).toBe(false);
  });

  it('reads an actor-owned create operation by the returned durable operation id', async () => {
    const { pool } = poolWithHandler((text, values) => {
      if (text.includes("command_type in ('game.create.v1', 'game.cancel.v1')")) {
        expect(values).toEqual([tenantId, operationId, actorUserId]);
        return {
          rows: [
            {
              command_type: 'game.create.v1',
              request_hash: 'a'.repeat(64),
              state: 'COMPLETED',
              completed_at: '2026-07-17T12:00:00.000Z',
              result_payload: {
                outcome: 'applied',
                gameId,
                operationId,
                revision: 1,
              },
            },
          ],
        };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).getManagementOperation({
        tenantId,
        actorUserId,
        operationId,
      }),
    ).resolves.toEqual({
      commandType: 'game.create.v1',
      result: {
        outcome: 'applied',
        gameId,
        operationId,
        revision: 1,
        committedAt: '2026-07-17T12:00:00.000Z',
        replayed: true,
      },
    });
  });

  it.each(['PENDING', 'RUNNING'])(
    'reports a still-provisioning managed create (%s) instead of a completed create',
    async (operationState) => {
      const { pool } = poolWithHandler((text) => {
        if (text.includes("command_type in ('game.create.v1', 'game.cancel.v1')")) {
          return {
            rows: [
              {
                command_type: 'game.create.v1',
                request_hash: 'a'.repeat(64),
                state: 'COMPLETED',
                completed_at: '2026-07-17T12:00:00.000Z',
                result_payload: {
                  outcome: 'applied',
                  gameId,
                  operationId,
                  revision: 1,
                },
              },
            ],
          };
        }
        if (text.includes('from games.operations')) {
          return {
            rows: [
              {
                id: operationId,
                game_id: gameId,
                kind: 'CREATE_GAME',
                state: operationState,
                created_at: '2026-07-17T12:10:00.000Z',
                updated_at: '2026-07-17T12:11:00.000Z',
              },
            ],
          };
        }
        return { rows: [] };
      });

      await expect(
        createGameRepository(pool as never).getManagementOperation({
          tenantId,
          actorUserId,
          operationId,
        }),
      ).resolves.toEqual({
        commandType: 'game.create.v1',
        state: 'PENDING',
        pending: {
          gameId,
          operationId,
          revision: 1,
          createdAt: '2026-07-17T12:10:00.000Z',
          updatedAt: '2026-07-17T12:11:00.000Z',
        },
      });
    },
  );

  it('rejects idempotency key reuse with another request hash before temporal admission', async () => {
    const { pool, query } = poolWithHandler((text) =>
      text.includes('from games.command_idempotency')
        ? {
            rows: [
              {
                command_type: 'game.create.v1',
                request_hash: 'b'.repeat(64),
                state: 'COMPLETED',
                result_payload: {},
              },
            ],
          }
        : { rows: [] },
    );

    await expect(createGameRepository(pool as never).create(createInput())).resolves.toEqual({
      outcome: 'idempotency_conflict',
    });
    expect(query.mock.calls.some(([text]) => text.includes('clock_timestamp()'))).toBe(false);
  });

  it('uses monotonic keyset order for public projections', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }));
    const repository = createGameRepository(pool as never);

    await repository.listPublicCardProjections({
      tenantId,
      limit: 20,
      after: { startsAt: '2026-07-20T16:00:00.000Z', gameId },
    });

    const listCall = query.mock.calls.find(([text]) =>
      text.includes('from games.card_projections'),
    );
    expect(listCall?.[0]).toContain('(starts_at, game_id) >');
    expect(listCall?.[0]).toContain("visibility = 'PUBLIC'");
    expect(listCall?.[0]).toContain('starts_at > now()');
    expect(listCall?.[1]).toEqual([tenantId, '2026-07-20T16:00:00.000Z', gameId, 21]);
  });

  it('selects viewer cards from the same projection snapshot with direction-aware keysets', async () => {
    const { pool, query } = poolWithHandler(() => ({ rows: [] }));
    await createGameRepository(pool as never).listViewerCardProjections({
      tenantId,
      viewerUserId: actorUserId,
      scope: 'HISTORY',
      limit: 20,
      after: { startsAt: gameRow.starts_at, gameId },
    });

    const call = query.mock.calls.find(([text]) =>
      text.includes("base_payload ->> 'organizerUserId'"),
    );
    expect(call?.[0]).toContain("lifecycle_state in ('FINISHED', 'CANCELLED')");
    expect(call?.[0]).toContain('and not exists (select 1 from games.games canonical');
    expect(call?.[0]).toContain("canonical.ends_at + interval '12 hours' > now()");
    expect(call?.[0]).toContain("reservation ->> 'expiresAt'");
    expect(call?.[0]).toContain("reservation -> 'ownerSettlementPending' = 'true'::jsonb");
    expect(call?.[0]).toContain('::timestamptz > now()');
    expect(call?.[0]).toContain('(starts_at, game_id) <');
    expect(call?.[0]).toContain('order by starts_at desc, game_id desc');
    expect(call?.[1]).toEqual([tenantId, actorUserId, gameRow.starts_at, gameId, 21, false]);
  });

  it('reports projection lag through a bounded tenant-scoped read-only scan', async () => {
    const { pool, query } = poolWithHandler((text) =>
      text.includes('coalesce(projection.projection_revision, 0) < g.revision')
        ? {
            rows: [
              {
                game_id: gameId,
                aggregate_revision: '7',
                projection_revision: '5',
                lifecycle_state: 'SCHEDULED',
              },
            ],
          }
        : { rows: [] },
    );

    await expect(
      createGameRepository(pool as never).listCardProjectionLag({ tenantId, limit: 5_000 }),
    ).resolves.toEqual([
      {
        gameId,
        aggregateRevision: 7,
        projectionRevision: 5,
        lifecycleState: 'SCHEDULED',
      },
    ]);
    const scan = query.mock.calls.find(([text]) =>
      text.includes('coalesce(projection.projection_revision, 0) < g.revision'),
    );
    expect(scan?.[0]).toContain('g.tenant_id = $1');
    expect(scan?.[0]).toContain('legacy_game_merge_redirects');
    expect(scan?.[1]).toEqual([tenantId, 500]);
    expect(query.mock.calls.some(([text]) => /\b(insert|update|delete)\b/i.test(text))).toBe(false);
  });

  it('atomically projects the current locked aggregate and marks the event inbox', async () => {
    const scheduled = {
      ...gameRow,
      revision: '2',
      lifecycle_state: 'SCHEDULED',
      station_name: 'Падел Сколково',
      station_short_address: 'Новая, 1',
    };
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('insert into audit.inbox_events')) return { rows: [{ event_id: eventId }] };
      if (text.includes('from games.games g')) return { rows: [scheduled] };
      if (text.includes('from games.participations p')) {
        return {
          rows: [
            {
              user_id: actorUserId,
              display_name: 'Алексей',
              photo_url: null,
              level_label: 'C+',
              level_value: '3.43844',
              role: 'ORGANIZER',
              payment_state: 'NOT_REQUIRED',
            },
          ],
        };
      }
      if (text.includes('insert into games.card_projections')) return { rowCount: 1 };
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).projectCardEvent({ tenantId, eventId, gameId }),
    ).resolves.toBe('applied');
    const projectionCall = query.mock.calls.find(([text]) =>
      text.includes('insert into games.card_projections'),
    );
    const aggregateLock = query.mock.calls.find(([text]) => text.includes('from games.games g'));
    expect(aggregateLock?.[0]).toContain('for update of g');
    expect(JSON.parse(String(projectionCall?.[1]?.[7]))).toMatchObject({
      participants: [{ userId: actorUserId, level: 'C+', levelValue: 3.43844 }],
    });
    const projectionWrite = query.mock.calls.find(([text]) =>
      text.includes('insert into games.card_projections'),
    );
    const snapshot = JSON.parse(String(projectionWrite?.[1]?.[7])) as Record<string, unknown>;
    expect(snapshot).toMatchObject({
      id: gameId,
      revision: 2,
      lifecycleState: 'SCHEDULED',
      station: { name: 'Падел Сколково' },
      participants: [{ userId: actorUserId, displayName: 'Алексей' }],
    });
    expect(
      query.mock.calls.some(([text]) =>
        text.includes('update audit.inbox_events set processed_at'),
      ),
    ).toBe(true);
    expect(query).toHaveBeenCalledWith('commit');
  });

  it.each(['owner bound', 'unrelated duplicate'] as const)(
    'projects a single effective reservation only for the exact SPLIT handoff: %s',
    async (scenario) => {
      const { pool, query } = poolWithHandler((sql) => {
        if (sql.includes('insert into audit.inbox_events'))
          return { rows: [{ event_id: eventId }] };
        if (sql.includes('from games.games g'))
          return {
            rows: [
              { ...gameRow, capacity: 2, lifecycle_state: 'SCHEDULED', station_name: 'Падел' },
            ],
          };
        if (sql.includes('from games.participations p'))
          return {
            rows: [
              {
                user_id: actorUserId,
                display_name: 'Организатор',
                role: 'ORGANIZER',
                photo_url: null,
                level_label: null,
                level_value: null,
                payment_state: 'NOT_REQUIRED',
              },
            ],
          };
        if (sql.includes('from games.seat_reservations seat'))
          return {
            rows: [
              {
                id: eventId,
                user_id: levelCId,
                expires_at: '2026-07-20T14:30:00.000Z',
                payment_state: 'REQUIRES_ACTION',
                owner_waitlist_entry_id: scenario === 'owner bound' ? operationId : null,
              },
            ],
          };
        if (sql.includes('from games.waitlist_entries'))
          return {
            rows: [
              { id: operationId, user_id: levelCId, position: 1 },
              { id: gameId, user_id: levelBId, position: 2 },
            ],
          };
        if (sql.includes('insert into games.card_projections')) return { rowCount: 1 };
        return { rows: [] };
      });
      const project = createGameRepository(pool as never).projectCardEvent({
        tenantId,
        eventId,
        gameId,
      });
      if (scenario === 'unrelated duplicate') {
        await expect(project).rejects.toThrow('A user cannot occupy multiple roster states');
        expect(query).toHaveBeenCalledWith('rollback');
        return;
      }

      await expect(project).resolves.toBe('applied');
      const reservationQuery = query.mock.calls.find(([sql]) =>
        sql.includes('from games.seat_reservations seat'),
      );
      expect(reservationQuery?.[0]).toContain(
        "snapshot.snapshot->>'reservationId' = seat.id::text",
      );
      expect(reservationQuery?.[0]).toContain(
        "entry.id::text = snapshot.snapshot->>'waitlistEntryId'",
      );
      expect(reservationQuery?.[0]).toContain("snapshot.snapshot->>'legacyOwnerOperationId'");
      expect(reservationQuery?.[0]).toContain(
        'entry.eligibility_decision_id = seat.eligibility_decision_id',
      );
      const write = query.mock.calls.find(([sql]) =>
        sql.includes('insert into games.card_projections'),
      );
      const snapshot = gameCardProjectionInputSchema.parse(JSON.parse(String(write?.[1]?.[7])));
      expect(snapshot.seatReservations).toEqual([
        {
          id: eventId,
          userId: levelCId,
          expiresAt: '2026-07-20T14:30:00.000Z',
          paymentState: 'REQUIRES_ACTION',
          ownerSettlementPending: true,
        },
      ]);
      expect(snapshot.waitlist).toEqual([{ userId: levelBId, position: 2 }]);
      const context = { surface: 'DISCOVER', now: '2026-07-20T15:00:00.000Z' } as const;
      const viewer = projectGameCard(snapshot, { ...context, viewerUserId: levelCId });
      expect(viewer).toMatchObject({
        viewerRelation: 'SEAT_RESERVED',
        viewerPaymentState: 'PROCESSING',
        capacity: { reserved: 1, open: 0 },
        allowedActions: ['OPEN_DETAILS'],
      });
      const publicCard = projectPublicGameCard(snapshot, context);
      expect(publicCard.capacity).toMatchObject({ reserved: 1, open: 0 });
      expect(publicCard).not.toHaveProperty('seatReservations');
      expect(JSON.stringify(publicCard)).not.toContain(eventId);
    },
  );

  it('deduplicates a repeated projector event before loading aggregate state', async () => {
    const { pool, query } = poolWithHandler((text) =>
      text.includes('insert into audit.inbox_events') ? { rowCount: 0 } : { rows: [] },
    );
    await expect(
      createGameRepository(pool as never).projectCardEvent({ tenantId, eventId, gameId }),
    ).resolves.toBe('duplicate');
    expect(query.mock.calls.some(([text]) => text.includes('from games.games g'))).toBe(false);
  });

  it('redelivers the same event after a result dependency becomes visible', async () => {
    const awaitingResult = {
      ...gameRow,
      revision: '4',
      lifecycle_state: 'FINISHED',
      result_state: 'CONFIRMED',
      station_name: 'Падел Сколково',
      station_short_address: 'Новая, 1',
    };
    let dependencyVisible = false;
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('insert into audit.inbox_events')) return { rows: [{ event_id: eventId }] };
      if (text.includes('from games.games g')) return { rows: [awaitingResult] };
      if (text.includes('from games.participations p')) {
        return {
          rows: [actorUserId, levelCId, levelBId, gameId].map((userId, index) => ({
            user_id: userId,
            display_name: `Player ${index + 1}`,
            photo_url: null,
            level_label: null,
            level_value: null,
            role: index === 0 ? 'ORGANIZER' : 'PLAYER',
            payment_state: 'NOT_REQUIRED',
          })),
        };
      }
      if (text.includes('from games.result_submission_reviews')) {
        return {
          rows: [levelCId, levelBId, gameId].map((userId) => ({
            reviewer_user_id: userId,
            decision: 'CONFIRMED',
          })),
        };
      }
      if (text.includes('from games.result_submissions') && text.includes('limit 1')) {
        return dependencyVisible
          ? {
              rows: [
                {
                  id: operationId,
                  submitted_by_user_id: actorUserId,
                  submitted_at: '2026-07-20T18:00:00.000Z',
                  confirmation_quorum: 3,
                  score_payload: {
                    sets: [
                      {
                        setNumber: 1,
                        teamAUserIds: [actorUserId, levelCId],
                        teamBUserIds: [levelBId, gameId],
                        teamA: 6,
                        teamB: 4,
                      },
                    ],
                  },
                  roster_snapshot: {
                    participantUserIds: [actorUserId, levelCId, levelBId, gameId],
                  },
                },
              ],
            }
          : { rows: [] };
      }
      if (text.includes('insert into games.card_projections')) return { rowCount: 1 };
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).projectCardEvent({ tenantId, eventId, gameId }),
    ).resolves.toBe('dependency_missing');

    dependencyVisible = true;
    await expect(
      createGameRepository(pool as never).projectCardEvent({ tenantId, eventId, gameId }),
    ).resolves.toBe('applied');

    expect(
      query.mock.calls.filter(([text]) => text.includes('delete from audit.inbox_events')),
    ).toHaveLength(1);
    expect(
      query.mock.calls.filter(([text]) =>
        text.includes('update audit.inbox_events set processed_at'),
      ),
    ).toHaveLength(1);
    expect(
      query.mock.calls.filter(([text]) => text.includes('insert into games.card_projections')),
    ).toHaveLength(1);
    expect(query.mock.calls.filter(([text]) => text === 'commit')).toHaveLength(2);
  });

  it('claims due commands with row locking and bounded attempts', async () => {
    const commandId = '0ef0247c-cae5-4e38-b4bf-1caf19e66746';
    const { pool, query } = poolWithHandler((text) =>
      text.includes('with due as')
        ? {
            rows: [
              {
                id: commandId,
                game_id: gameId,
                command_type: 'game.lifecycle.start.v1',
                expected_revision: '2',
                payload: {},
                attempts: 1,
              },
            ],
          }
        : { rows: [] },
    );

    await expect(
      createGameRepository(pool as never).claimScheduledCommands({
        tenantId,
        workerId: 'worker-games-1',
        limit: 10,
        commandTypes: ['game.lifecycle.start.v1', 'game.lifecycle.finish.v1'],
      }),
    ).resolves.toEqual([
      {
        id: commandId,
        gameId,
        commandType: 'game.lifecycle.start.v1',
        expectedRevision: 2,
        payload: {},
        attempts: 1,
      },
    ]);
    const claimCall = query.mock.calls.find(([text]) => text.includes('with due as'));
    expect(claimCall?.[0]).toContain('for update skip locked');
    expect(claimCall?.[0]).toContain('attempts < 20');
    expect(claimCall?.[0]).toContain('command_type = any($4::text[])');
    expect(claimCall?.[1]?.[3]).toEqual(['game.lifecycle.start.v1', 'game.lifecycle.finish.v1']);
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes("last_error_code = 'GAME_COMMAND_CLAIM_EXPIRED'") &&
          text.includes("interval '60 seconds'") &&
          values?.[1] instanceof Array &&
          values[1].includes('game.lifecycle.start.v1'),
      ),
    ).toBe(true);
  });

  it.each(['start', 'finish'] as const)(
    'applies %s and carries only the clean mirror revision in the same transaction',
    async (kind) => {
      const commandId = '0ef0247c-cae5-4e38-b4bf-1caf19e66746';
      const occurredAt = new Date(
        kind === 'start' ? '2026-07-20T16:00:01.000Z' : '2026-07-20T17:30:01.000Z',
      );
      const scheduled = {
        id: gameId,
        revision: '5',
        lifecycle_state: kind === 'start' ? 'SCHEDULED' : 'IN_PROGRESS',
        starts_at: '2026-07-20T16:00:00.000Z',
        ends_at: '2026-07-20T17:30:00.000Z',
      };
      const { pool, query } = poolWithHandler((text) => {
        if (
          text.includes('from games.scheduled_commands') &&
          text.includes("state = 'PROCESSING'")
        ) {
          return {
            rows: [
              {
                id: commandId,
                game_id: gameId,
                command_type:
                  kind === 'start' ? 'game.lifecycle.start.v1' : 'game.lifecycle.finish.v1',
                due_at: kind === 'start' ? scheduled.starts_at : scheduled.ends_at,
                expected_revision: scheduled.revision,
              },
            ],
          };
        }
        if (text.includes('from games.games') && text.includes('for update')) {
          return { rows: [scheduled] };
        }
        if (text.includes('update games.games') && text.includes('returning revision')) {
          return { rows: [{ revision: '6' }] };
        }
        if (text.includes('from games.participations')) {
          return { rows: [{ user_id: actorUserId }] };
        }
        if (
          text.includes('update games.scheduled_commands') &&
          text.includes("state = 'COMPLETED'")
        ) {
          return { rowCount: 1 };
        }
        return { rows: [] };
      });

      await expect(
        createGameRepository(pool as never).executeLifecycleCommand({
          tenantId,
          workerId: 'games-process-manager-test',
          commandId,
          correlationId: `games-process-manager-${commandId}`,
          occurredAt,
        }),
      ).resolves.toMatchObject({
        outcome: 'applied',
        gameId,
        lifecycleState: kind === 'start' ? 'IN_PROGRESS' : 'FINISHED',
        revision: 6,
      });

      const aggregateUpdate = query.mock.calls.find(
        ([text]) => text.includes('update games.games') && text.includes('returning revision'),
      );
      expect(aggregateUpdate?.[0]).toContain("when $4 = 'FINISHED'");
      expect(aggregateUpdate?.[1]?.[3]).toBe(kind === 'start' ? 'IN_PROGRESS' : 'FINISHED');
      const outbox = query.mock.calls.find(([text]) =>
        text.includes('insert into audit.outbox_events'),
      );
      expect(outbox?.[1]?.[2]).toBe(kind === 'start' ? 'game.started.v1' : 'game.finished.v1');
      expect(outbox?.[1]?.[5]).toContain(`"causationId":"${commandId}"`);
      const audit = query.mock.calls.find(([text]) => text.includes('insert into audit.audit_log'));
      expect(audit?.[1]?.[1]).toBe(
        kind === 'start' ? 'GAME_LIFECYCLE_STARTED' : 'GAME_LIFECYCLE_FINISHED',
      );
      const mirror = query.mock.calls.find(([sql]) =>
        sql.includes('update integration.legacy_game_roster_sync_state'),
      );
      expect(mirror?.[1]).toEqual([tenantId, gameId, 5, 6]);
      expect(mirror?.[0]).toContain("mode = 'MIRROR' and conflict_code is null");
      expect(mirror?.[0]).toContain('last_synced_game_revision = $3');
      expect(mirror?.[0]).not.toMatch(/source_external_version|last_synced_at|updated_at/);
      expect(query).toHaveBeenCalledWith('commit');
    },
  );

  it('refreshes a stale lifecycle command from canonical revision and schedule', async () => {
    const commandId = '0ef0247c-cae5-4e38-b4bf-1caf19e66746';
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from games.scheduled_commands') && text.includes("state = 'PROCESSING'")) {
        return {
          rows: [
            {
              id: commandId,
              game_id: gameId,
              command_type: 'game.lifecycle.start.v1',
              due_at: '2026-07-20T15:00:00.000Z',
              expected_revision: '4',
            },
          ],
        };
      }
      if (text.includes('from games.games') && text.includes('for update')) {
        return {
          rows: [
            {
              id: gameId,
              revision: '5',
              lifecycle_state: 'SCHEDULED',
              starts_at: '2026-07-20T16:00:00.000Z',
              ends_at: '2026-07-20T17:30:00.000Z',
            },
          ],
        };
      }
      if (
        text.includes('update games.scheduled_commands') &&
        text.includes("last_error_code = 'GAME_COMMAND_RESCHEDULED'")
      ) {
        return { rowCount: 1 };
      }
      return { rows: [] };
    });

    await expect(
      createGameRepository(pool as never).executeLifecycleCommand({
        tenantId,
        workerId: 'games-process-manager-test',
        commandId,
        correlationId: `games-process-manager-${commandId}`,
        occurredAt: new Date('2026-07-20T15:30:00.000Z'),
      }),
    ).resolves.toEqual({
      outcome: 'rescheduled',
      gameId,
      dueAt: '2026-07-20T16:00:00.000Z',
      expectedRevision: 5,
    });
    expect(query.mock.calls.some(([text]) => text.includes('update games.games'))).toBe(false);
    expect(
      query.mock.calls.some(([text]) =>
        text.includes('update integration.legacy_game_roster_sync_state'),
      ),
    ).toBe(false);
    const reschedule = query.mock.calls.find(
      ([text]) =>
        text.includes('update games.scheduled_commands') &&
        text.includes("last_error_code = 'GAME_COMMAND_RESCHEDULED'"),
    );
    expect(reschedule?.[0]).toContain('expected_revision = $6::bigint');
    expect(reschedule?.[0]).toContain("'expectedRevision', $6::bigint::text");
    expect(query).toHaveBeenCalledWith('commit');
  });
});

it('keeps canonical cancellation proof inside every existing projection statement without filtering rows', async () => {
  const { pool, query } = poolWithHandler(() => ({ rows: [] }));
  const repo = createGameRepository(pool as never);
  await repo.getCardProjection(tenantId, gameId);
  await repo.getCardProjections!(tenantId, [gameId]);
  await repo.listViewerCardProjections({
    tenantId,
    viewerUserId: actorUserId,
    scope: 'UPCOMING',
    limit: 20,
  });
  const reads = query.mock.calls.filter(([sql]) =>
    sql.includes('as local_cancellation_organizer_user_id'),
  );
  expect(reads).toHaveLength(3);
  for (const [sql] of reads) {
    expect(sql).toMatch(/g.tenant_id = (?:games.card_projections|p).tenant_id/);
    expect(sql).toMatch(/g.revision = (?:games.card_projections|p).aggregate_revision/);
    expect(sql).toContain("g.payment_mode = 'NO_PAYMENT'");
    expect(sql).toContain('g.starts_at > statement_timestamp()');
    expect(sql).not.toMatch(/inner join games.games/i);
  }
});
