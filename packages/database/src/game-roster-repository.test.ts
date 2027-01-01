import { describe, expect, it, vi } from 'vitest';
import { GAME_TEST_COURT_SCOPE as testScope } from './game-repository.js';

import { createGameRosterRepository } from './game-roster-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const gameId = '6418f90b-0fa6-4c04-a3da-57707e2f0ae2';
const organizerId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const playerId = '47b10c0e-2d9f-4775-96dc-2941adae4968';
const participationId = '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29';
const reservationId = '238df6f5-fec4-44dd-ad8c-39e98ade8366';
const waitlistEntryId = '7527d5e1-da33-464a-94c7-ace34a11e295';

function input(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    tenantId,
    actorUserId: playerId,
    gameId,
    idempotencyKey: 'games-roster-command-0001',
    requestHash: 'a'.repeat(64),
    correlationId: 'corr-games-roster-0001',
    expectedRevision: 1,
    ...overrides,
  };
}

function lockedGame(
  paymentMode: 'NO_PAYMENT' | 'ORGANIZER_PAYS' | 'SPLIT' | 'SUBSCRIPTION' = 'NO_PAYMENT',
) {
  return {
    id: gameId,
    revision: '1',
    lifecycle_state: 'SCHEDULED',
    starts_at: '2026-08-01T18:00:00.000Z',
    join_cutoff_at: '2026-08-01T17:30:00.000Z',
    capacity: 2,
    waitlist_enabled: true,
    payment_mode: paymentMode,
    sport_code: 'PADEL',
    min_level_id: null,
    max_level_id: null,
    level_from: null,
    level_to: null,
    database_now: '2026-08-01T10:00:00.000Z',
  };
}

function rosterFacts(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    active_participant_count: 1,
    active_reservation_count: 0,
    participation_id: null,
    participation_role: null,
    reservation_id: null,
    waitlist_entry_id: null,
    waitlist_position: null,
    ...overrides,
  };
}

function eligibilityFacts(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    mode: 'BLOCK',
    lower_tolerance_steps: 0,
    upper_tolerance_steps: 0,
    missing_activity_constraint_action: 'BLOCK',
    legacy_text_constraint_action: 'WARN',
    policy_version: '3',
    player_level_id: null,
    player_rank: null,
    player_level_source: null,
    player_scale_version: null,
    minimum_level_id: '1dfc1d4a-47cb-4b43-a735-761260a2e986',
    maximum_level_id: '7d7556e6-f30b-48e5-9ff2-c39bdf062ff7',
    minimum_rank: 3,
    maximum_rank: 5,
    constraint_scale_version: 1,
    valid_invitation_id: null,
    ...overrides,
  };
}

function poolWithHandler(
  handler: (
    text: string,
    values: readonly unknown[],
  ) => { rows?: readonly unknown[]; rowCount?: number },
) {
  const query = vi.fn((text: string, values: readonly unknown[] = []) => {
    const result = handler(text, values);
    return Promise.resolve({
      rows: result.rows ?? [],
      rowCount: result.rowCount ?? result.rows?.length ?? 0,
    });
  });
  return {
    pool: {
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    },
    query,
  };
}

function baseHandler(
  text: string,
  options: {
    readonly paymentMode?: 'NO_PAYMENT' | 'ORGANIZER_PAYS' | 'SPLIT' | 'SUBSCRIPTION';
    readonly facts?: Readonly<Record<string, unknown>>;
  } = {},
) {
  if (text.includes('from games.command_idempotency')) return { rows: [] };
  if (
    text.includes('from (values (1)) source(marker)') &&
    text.includes('eligibility.level_policies')
  ) {
    return {
      rows: [
        {
          mode: null,
          lower_tolerance_steps: null,
          upper_tolerance_steps: null,
          missing_activity_constraint_action: null,
          legacy_text_constraint_action: null,
          policy_version: null,
          player_level_id: null,
          player_rank: null,
          player_level_source: null,
          player_scale_version: null,
          minimum_level_id: null,
          maximum_level_id: null,
          minimum_rank: null,
          maximum_rank: null,
          constraint_scale_version: null,
          valid_invitation_id: null,
        },
      ],
    };
  }
  if (text.includes('insert into eligibility.payment_snapshots')) return { rowCount: 1 };
  if (text.includes('from games.games') && text.includes('for update')) {
    return { rows: [lockedGame(options.paymentMode)] };
  }
  if (text.includes('active_participant_count')) {
    return { rows: [rosterFacts(options.facts)] };
  }
  if (text.includes('update games.games set revision')) return { rows: [{ revision: '2' }] };
  return { rows: [] };
}

describe('private test sale self-leave', () => {
  const scope = {
    environment: 'test' as const,
    database: 'test_' + 'a'.repeat(20),
    tenantId,
    actorUserId: playerId,
    gameId,
    stationId: testScope.stationId,
    orderId: reservationId,
    participationId,
  };
  function setup(
    overrides: Record<string, unknown> = {},
    verified = true,
    affected = 1,
    currentId = participationId,
  ) {
    return poolWithHandler((sql) => {
      if (sql.includes('current_database()')) return { rows: verified ? [{ id: currentId }] : [] };
      if (sql.includes('from games.games') && sql.includes('for update'))
        return {
          rows: [
            {
              ...lockedGame('ORGANIZER_PAYS'),
              visibility: 'PRIVATE',
              station_id: scope.stationId,
              organizer_user_id: organizerId,
              capacity: 4,
              waitlist_enabled: false,
              ...overrides,
            },
          ],
        };
      if (sql.includes('update games.participations')) return { rowCount: affected };
      if (sql.includes('update games.games set revision') && overrides.revision)
        return { rows: [{ revision: String(Number(overrides.revision) + 1) }] };
      return baseHandler(sql, {
        facts: {
          active_participant_count: 4,
          participation_id: currentId,
          participation_role: 'PLAYER',
        },
      });
    });
  }
  it.each([
    undefined,
    { ...scope, database: 'unbound' },
    { ...scope, tenantId: gameId },
    { ...scope, stationId: playerId },
    { ...scope, actorUserId: organizerId },
    { ...scope, gameId: playerId },
    { ...scope, participationId: playerId },
  ])('requires exact server binding %#', async (binding) => {
    const { pool, query } = setup();
    const result = await createGameRosterRepository(
      pool as never,
      binding ? { testPrivateLeave: binding } : {},
    ).leave(input());
    expect(result).toMatchObject({ outcome: 'rejected', code: 'GAME_PAYMENT_REQUIRED' });
    expect(
      query.mock.calls.some(
        ([s]) => s.includes('current_database()') || s.includes('update games.participations'),
      ),
    ).toBe(false);
  });
  it.each([
    { visibility: 'PUBLIC' },
    { organizer_user_id: playerId },
    { payment_mode: 'SUBSCRIPTION' },
    { payment_mode: 'SPLIT' },
    { waitlist_enabled: true },
    { lifecycle_state: 'CANCELLED' },
  ])('preserves exclusions %#', async (game) => {
    const { pool, query } = setup(game);
    expect(
      await createGameRosterRepository(pool as never, { testPrivateLeave: scope }).leave(input()),
    ).toMatchObject({ outcome: 'rejected' });
    expect(query.mock.calls.some(([s]) => s.includes('update games.participations'))).toBe(false);
  });
  it('requires an exact revision and locked owner evidence', async () => {
    for (const body of [input({ expectedRevision: undefined }), input()]) {
      const { pool, query } = setup({}, false);
      expect(
        await createGameRosterRepository(pool as never, { testPrivateLeave: scope }).leave(body),
      ).toMatchObject({ outcome: 'rejected', code: 'GAME_PAYMENT_REQUIRED' });
      expect(query.mock.calls.some(([s]) => s.includes('current_database()'))).toBe(
        body.expectedRevision !== undefined,
      );
      expect(query.mock.calls.some(([s]) => s.includes('update games.participations'))).toBe(false);
    }
  });
  it('cannot leave a fresh participation with the grant for the previous one', async () => {
    const newId = 'c30d46ad-143d-4268-b065-b212df7c0894';
    const { pool, query } = setup({ revision: '7' }, true, 1, newId);
    const previous = createGameRosterRepository(pool as never, { testPrivateLeave: scope });
    expect(await previous.leave(input({ expectedRevision: 7 }))).toMatchObject({
      outcome: 'rejected',
      code: 'GAME_PAYMENT_REQUIRED',
    });
    expect(query.mock.calls.some(([s]) => s.includes('update games.participations'))).toBe(false);
    const current = createGameRosterRepository(pool as never, {
      testPrivateLeave: { ...scope, participationId: newId },
    });
    const result = await current.leave(
      input({ expectedRevision: 7, idempotencyKey: 'games-roster-command-0002' }),
    );
    expect(result).toMatchObject({ outcome: 'applied', participationId: newId, revision: 8 });
    const checks = query.mock.calls.filter(([s]) => s.includes('current_database()'));
    expect(checks).toHaveLength(1);
    const sql = checks[0]?.[0].replace(/\s+/g, ' ');
    expect(sql).toContain("count(*) filter(where prior.state='LEFT')<3");
    expect(sql).toContain("prior.state='LEFT' and prior.role='PLAYER'");
    expect(sql).toContain('prior.user_id<>member.user_id or prior.left_at<=member.joined_at');
    expect(sql).toContain("prior.payment_state='NOT_REQUIRED'");
    expect(sql).toContain('prior.left_at>=prior.joined_at');
    expect(sql).toContain("g.revision=1+count(*)+count(*) filter(where prior.state='LEFT')");
    expect(
      query.mock.calls
        .filter(([s]) => s.includes('update games.participations'))
        .map(([, args]) => args),
    ).toEqual([[tenantId, gameId, newId]]);
  });
  it('records a single player departure and reopens the roster without financial or promotion commands', async () => {
    const { pool, query } = setup();
    const result = await createGameRosterRepository(pool as never, {
      testPrivateLeave: scope,
    }).leave(input());
    expect(result).toMatchObject({
      outcome: 'applied',
      participationId,
      revision: 2,
      viewerRelation: 'NONE',
    });
    const lock = query.mock.calls.find(([sql]) => sql.includes('current_database()'));
    expect(lock?.[1]).toEqual([
      tenantId,
      gameId,
      scope.orderId,
      playerId,
      participationId,
      scope.stationId,
      scope.database,
    ]);
    const writes = query.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => /insert into|^update/i.test(sql.trim()));
    expect(writes.filter((sql) => sql.includes('audit.outbox_events'))).toHaveLength(2);
    expect(
      writes.some((sql) => sql.includes('games.sale_') || sql.includes('games.scheduled_commands')),
    ).toBe(false);
  });
  it('rolls back before publishing when the participation disappears', async () => {
    const { pool, query } = setup({}, true, 0);
    await expect(
      createGameRosterRepository(pool as never, { testPrivateLeave: scope }).leave(input()),
    ).rejects.toThrow('GAME_PARTICIPATION_WRITE_LOST');
    expect(query.mock.calls.some(([s]) => s.includes('audit.outbox_events'))).toBe(false);
    expect(query.mock.calls.some(([s]) => s.trim().toLowerCase() === 'rollback')).toBe(true);
  });
});
describe('game roster repository', () => {
  it.each(['join', 'joinWaitlist'] as const)(
    'denies a known test game through %s without the stored grant',
    async (command) => {
      const { pool, query } = poolWithHandler((sql) => {
        if (sql.includes('from games.games') && sql.includes('for update'))
          return {
            rows: [
              {
                ...lockedGame(),
                station_id: testScope.stationId,
                court_id: testScope.courts[0].id,
              },
            ],
          };
        return baseHandler(sql);
      });
      const result = await createGameRosterRepository(pool as never, { testCourtsEnabled: true })[
        command
      ](input({ tenantId: testScope.tenantId }));
      expect(result).toEqual({ outcome: 'rejected', code: 'GAME_NOT_FOUND', replayed: false });
      expect(
        query.mock.calls.some(
          ([sql]) =>
            /\b(insert|update|delete)\s+(into|games\.|outbox\.|audit\.)/i.test(sql) &&
            !sql.includes('insert into audit.audit_log'),
        ),
      ).toBe(false);
      expect(
        query.mock.calls.filter(([sql]) => sql.includes('insert into audit.audit_log')),
      ).toHaveLength(1);
    },
  );
  it('confirms a no-payment join and emits roster completion under one locked transaction', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      }
      return baseHandler(text);
    });

    await expect(createGameRosterRepository(pool as never).join(input())).resolves.toMatchObject({
      outcome: 'applied',
      gameId,
      revision: 2,
      viewerRelation: 'PARTICIPANT',
      participationId,
      committedAt: '2026-08-01T10:00:00.000Z',
      replayed: false,
    });
    const gameLock = query.mock.calls.find(
      ([text]) => text.includes('from games.games') && text.includes('for update'),
    );
    expect(gameLock).toBeDefined();
    const outboxTypes = query.mock.calls
      .filter(([text]) => text.includes('insert into audit.outbox_events'))
      .map((call) => call[1]?.[2]);
    expect(outboxTypes).toEqual(['game.participation.confirmed.v1', 'game.roster.completed.v1']);
    expect(query.mock.calls.some(([text]) => text.includes('games.command_idempotency'))).toBe(
      true,
    );
    expect(query.mock.calls.some(([text]) => text.includes('audit.audit_log'))).toBe(true);
  });

  it.each(['SPLIT', 'SUBSCRIPTION'] as const)(
    'fails closed a %s join before eligibility, payment, reservation or event writes',
    async (paymentMode) => {
      const { pool, query } = poolWithHandler((text) => baseHandler(text, { paymentMode }));

      await expect(createGameRosterRepository(pool as never).join(input())).resolves.toEqual({
        outcome: 'rejected',
        code: 'GAME_PAYMENT_REQUIRED',
        currentRevision: 1,
        replayed: false,
      });

      const forbiddenWrites = [
        'insert into eligibility.decisions',
        'insert into eligibility.payment_snapshots',
        'insert into games.seat_reservations',
        'insert into games.scheduled_commands',
        'insert into games.participations',
        'insert into audit.outbox_events',
        'update eligibility.personal_invitations',
        'update games.games set revision',
      ];
      expect(
        query.mock.calls.filter(([text]) =>
          forbiddenWrites.some((needle) => text.includes(needle)),
        ),
      ).toEqual([]);
      expect(
        query.mock.calls.some(
          ([text, values]) =>
            text.includes("'FAILED'") && (values?.includes('GAME_PAYMENT_REQUIRED') ?? false),
        ),
      ).toBe(true);
      expect(
        query.mock.calls.some(
          ([text, values]) =>
            text.includes('insert into audit.audit_log') &&
            (values?.includes('GAME_PAYMENT_REQUIRED') ?? false),
        ),
      ).toBe(true);
    },
  );

  it.each(['SPLIT', 'SUBSCRIPTION'] as const)(
    'replays a fail-closed %s join without additional writes',
    async (paymentMode) => {
      let stored = false;
      const { pool, query } = poolWithHandler((text) => {
        if (text.includes('from games.command_idempotency') && stored) {
          return {
            rows: [
              {
                id: 'd39e4287-e65c-4e75-88e4-4447e4c91ddb',
                command_type: 'game.join.v1',
                request_hash: 'a'.repeat(64),
                state: 'FAILED',
                result_payload: null,
                error_code: 'GAME_PAYMENT_REQUIRED',
              },
            ],
          };
        }
        if (text.includes('insert into games.command_idempotency')) stored = true;
        return baseHandler(text, { paymentMode });
      });
      const repository = createGameRosterRepository(pool as never);
      const forbiddenWrites = [
        'insert into eligibility.decisions',
        'insert into eligibility.payment_snapshots',
        'insert into games.seat_reservations',
        'insert into games.scheduled_commands',
        'insert into games.participations',
        'insert into audit.outbox_events',
        'update eligibility.personal_invitations',
        'update games.games set revision',
      ];

      await expect(repository.join(input())).resolves.toMatchObject({
        outcome: 'rejected',
        code: 'GAME_PAYMENT_REQUIRED',
        replayed: false,
      });
      const forbiddenWritesAfterFirstAttempt = query.mock.calls.filter(([text]) =>
        forbiddenWrites.some((needle) => text.includes(needle)),
      ).length;
      await expect(repository.join(input())).resolves.toEqual({
        outcome: 'rejected',
        code: 'GAME_PAYMENT_REQUIRED',
        replayed: true,
      });
      expect(
        query.mock.calls.filter(([text]) =>
          forbiddenWrites.some((needle) => text.includes(needle)),
        ),
      ).toHaveLength(forbiddenWritesAfterFirstAttempt);
    },
  );

  it('keeps organizer-pays joins on the existing direct participation path', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      }
      return baseHandler(text, { paymentMode: 'ORGANIZER_PAYS' });
    });

    await expect(createGameRosterRepository(pool as never).join(input())).resolves.toMatchObject({
      outcome: 'applied',
      viewerRelation: 'PARTICIPANT',
      participationId,
      replayed: false,
    });
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into games.participations')),
    ).toBe(true);
    expect(
      query.mock.calls.some(([text]) =>
        ['insert into games.seat_reservations', 'game.reservation.expire.v1'].some((needle) =>
          text.includes(needle),
        ),
      ),
    ).toBe(false);
  });

  it('atomically confirms a reserved split seat from trusted evidence and reuses its eligibility snapshot', async () => {
    const evidenceId = '253153f0-6810-4f1d-9c3a-58be08fbd28c';
    const eligibilityDecisionId = 'd63ff37f-ed9b-45f7-a135-838ea74925e0';
    const { pool, query } = poolWithHandler((text) => {
      if (
        text.includes('from games.seat_reservations') &&
        text.includes('eligibility_decision_id')
      ) {
        return {
          rows: [
            {
              id: reservationId,
              user_id: playerId,
              state: 'ACTIVE',
              payment_state: 'REQUIRES_ACTION',
              expires_at: '2026-08-01T10:15:00.000Z',
              eligibility_decision_id: eligibilityDecisionId,
              payment_snapshot_exists: true,
            },
          ],
        };
      }
      if (text.includes('from games.payment_confirmation_evidence')) return { rows: [] };
      if (text.includes('insert into games.payment_confirmation_evidence')) {
        return { rows: [{ id: evidenceId }] };
      }
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('update games.seat_reservations')) return { rowCount: 1 };
      if (text.includes('update games.payment_confirmation_evidence')) return { rowCount: 1 };
      return baseHandler(text, { paymentMode: 'SPLIT' });
    });

    await expect(
      createGameRosterRepository(pool as never).confirmPayment({
        ...input({ expectedRevision: undefined }),
        reservationId,
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-101',
          bookingId: 'viva-booking-101',
          exerciseId: 'viva-exercise-101',
          clientPhoneE164: '+79000000001',
          evidenceHash: 'e'.repeat(64),
          verifiedAt: '2026-08-01T10:05:00.000Z',
          verifiedBy: 'LEGACY_NODE_RED',
          amountMinor: 250000,
          currency: 'RUB',
        },
      }),
    ).resolves.toMatchObject({
      outcome: 'applied',
      gameId,
      revision: 2,
      viewerRelation: 'PARTICIPANT',
      participationId,
      reservationId,
      replayed: false,
    });
    expect(query.mock.calls.some(([text]) => text.includes('eligibility.level_policies'))).toBe(
      false,
    );
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes('insert into games.participations') &&
          values?.includes(eligibilityDecisionId),
      ),
    ).toBe(true);
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes("set state = 'CONFIRMED', payment_state = 'PAID'") &&
          values?.includes(reservationId),
      ),
    ).toBe(true);
    expect(
      query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual(['game.participation.confirmed.v1']);
  });

  it('records a late provider confirmation for recovery without creating participation', async () => {
    const eligibilityDecisionId = 'd63ff37f-ed9b-45f7-a135-838ea74925e0';
    const { pool, query } = poolWithHandler((text) => {
      if (
        text.includes('from games.seat_reservations') &&
        text.includes('eligibility_decision_id')
      ) {
        return {
          rows: [
            {
              id: reservationId,
              user_id: playerId,
              state: 'ACTIVE',
              payment_state: 'REQUIRES_ACTION',
              expires_at: '2026-08-01T09:59:00.000Z',
              eligibility_decision_id: eligibilityDecisionId,
              payment_snapshot_exists: true,
            },
          ],
        };
      }
      if (text.includes('from games.payment_confirmation_evidence')) return { rows: [] };
      if (text.includes('insert into games.payment_confirmation_evidence')) {
        return { rows: [{ id: '253153f0-6810-4f1d-9c3a-58be08fbd28c' }] };
      }
      if (text.includes('update games.payment_confirmation_evidence')) return { rowCount: 1 };
      return baseHandler(text, { paymentMode: 'SPLIT' });
    });

    await expect(
      createGameRosterRepository(pool as never).confirmPayment({
        ...input({ expectedRevision: undefined }),
        reservationId,
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-late',
          bookingId: 'viva-booking-late',
          exerciseId: 'viva-exercise-late',
          clientPhoneE164: '+79000000001',
          evidenceHash: 'f'.repeat(64),
          verifiedAt: '2026-08-01T10:05:00.000Z',
          verifiedBy: 'LEGACY_NODE_RED',
        },
      }),
    ).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_RESERVATION_EXPIRED',
      currentRevision: 1,
      replayed: false,
    });
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes("resolution = 'REJECTED'") && values?.includes('GAME_RESERVATION_EXPIRED'),
      ),
    ).toBe(true);
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into games.participations')),
    ).toBe(false);
  });

  it('rejects reuse of provider evidence for another reservation', async () => {
    const eligibilityDecisionId = 'd63ff37f-ed9b-45f7-a135-838ea74925e0';
    const { pool, query } = poolWithHandler((text) => {
      if (
        text.includes('from games.seat_reservations') &&
        text.includes('eligibility_decision_id')
      ) {
        return {
          rows: [
            {
              id: reservationId,
              user_id: playerId,
              state: 'ACTIVE',
              payment_state: 'REQUIRES_ACTION',
              expires_at: '2026-08-01T10:15:00.000Z',
              eligibility_decision_id: eligibilityDecisionId,
              payment_snapshot_exists: true,
            },
          ],
        };
      }
      if (text.includes('from games.payment_confirmation_evidence')) {
        return {
          rows: [
            {
              id: '253153f0-6810-4f1d-9c3a-58be08fbd28c',
              reservation_id: 'b56f61c7-0f40-49f2-bb5d-898f46406412',
              provider: 'VIVA',
              provider_operation_type: 'TRANSACTION',
              provider_operation_id: 'viva-transaction-reused',
              evidence_hash: '1'.repeat(64),
              resolution: 'APPLIED',
              error_code: null,
              participation_id: participationId,
              aggregate_revision: '2',
              resolved_at: '2026-08-01T10:04:00.000Z',
            },
          ],
        };
      }
      return baseHandler(text, { paymentMode: 'SPLIT' });
    });

    await expect(
      createGameRosterRepository(pool as never).confirmPayment({
        ...input({ expectedRevision: undefined }),
        reservationId,
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-reused',
          bookingId: 'viva-booking-reused',
          exerciseId: 'viva-exercise-reused',
          clientPhoneE164: '+79000000001',
          evidenceHash: '1'.repeat(64),
          verifiedAt: '2026-08-01T10:05:00.000Z',
          verifiedBy: 'LEGACY_NODE_RED',
        },
      }),
    ).resolves.toMatchObject({
      outcome: 'rejected',
      code: 'GAME_PAYMENT_EVIDENCE_CONFLICT',
    });
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into games.participations')),
    ).toBe(false);
  });

  it('fails closed a paid join before evaluating a missing canonical player level', async () => {
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('eligibility.level_policies')) {
        return { rows: [eligibilityFacts()] };
      }
      if (text.includes('from games.games') && text.includes('for update')) {
        return {
          rows: [
            {
              ...lockedGame('SPLIT'),
              min_level_id: '1dfc1d4a-47cb-4b43-a735-761260a2e986',
              max_level_id: '7d7556e6-f30b-48e5-9ff2-c39bdf062ff7',
            },
          ],
        };
      }
      return baseHandler(text, { paymentMode: 'SPLIT' });
    });

    await expect(createGameRosterRepository(pool as never).join(input())).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_PAYMENT_REQUIRED',
      currentRevision: 1,
      replayed: false,
    });
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into eligibility.decisions')),
    ).toBe(false);
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into games.seat_reservations')),
    ).toBe(false);
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into eligibility.payment_snapshots')),
    ).toBe(false);
  });

  it('accepts only a repository-validated personal invitation and consumes it after the join', async () => {
    const invitationId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('eligibility.level_policies')) {
        return { rows: [eligibilityFacts({ valid_invitation_id: invitationId })] };
      }
      if (text.includes('from games.games') && text.includes('for update')) {
        return {
          rows: [
            {
              ...lockedGame(),
              min_level_id: '1dfc1d4a-47cb-4b43-a735-761260a2e986',
              max_level_id: '7d7556e6-f30b-48e5-9ff2-c39bdf062ff7',
            },
          ],
        };
      }
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      }
      return baseHandler(text);
    });

    await expect(
      createGameRosterRepository(pool as never).join(input({ invitationId })),
    ).resolves.toMatchObject({ outcome: 'applied', viewerRelation: 'PARTICIPANT' });
    expect(
      query.mock.calls.some(
        ([text, values]) =>
          text.includes('update eligibility.personal_invitations') &&
          values?.includes(invitationId),
      ),
    ).toBe(true);
    const validationSql = query.mock.calls.find(([text]) =>
      text.includes('from eligibility.personal_invitations'),
    )?.[0];
    expect(validationSql).toContain("invitation_type = 'PERSONAL'");
    expect(validationSql).toContain('tenant_id = $1');
    expect(validationSql).toContain("activity_type = 'GAME'");
    expect(validationSql).toContain('activity_id = $9');
    expect(validationSql).toContain('recipient_player_id = $2');
    expect(validationSql).toContain("status = 'ACTIVE'");
    expect(validationSql).toContain('revoked_at is null');
    expect(validationSql).toContain('expires_at > now()');
    expect(validationSql).toContain('use_count < max_uses');
  });

  it('does not treat an unvalidated public or forged invitation id as a level bypass', async () => {
    const invitationId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
    const { pool } = poolWithHandler((text) => {
      if (text.includes('eligibility.level_policies')) {
        return { rows: [eligibilityFacts({ valid_invitation_id: null })] };
      }
      if (text.includes('from games.games') && text.includes('for update')) {
        return {
          rows: [
            {
              ...lockedGame(),
              min_level_id: '1dfc1d4a-47cb-4b43-a735-761260a2e986',
              max_level_id: '7d7556e6-f30b-48e5-9ff2-c39bdf062ff7',
            },
          ],
        };
      }
      return baseHandler(text);
    });

    await expect(
      createGameRosterRepository(pool as never).join(input({ invitationId })),
    ).resolves.toMatchObject({ outcome: 'rejected', code: 'PLAYER_LEVEL_REQUIRED' });
  });

  it('does not consume an invitation when the level rule is OFF and no bypass was used', async () => {
    const invitationId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('eligibility.level_policies')) {
        return {
          rows: [
            eligibilityFacts({
              mode: null,
              policy_version: null,
              valid_invitation_id: invitationId,
            }),
          ],
        };
      }
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      }
      return baseHandler(text);
    });

    await expect(
      createGameRosterRepository(pool as never).join(input({ invitationId })),
    ).resolves.toMatchObject({ outcome: 'applied' });
    expect(
      query.mock.calls.some(([text]) => text.includes('update eligibility.personal_invitations')),
    ).toBe(false);
  });

  it.each(['OFF', 'NO_RANGE'] as const)(
    'retains a validated invitation in the waitlist without consuming it when %s',
    async (scenario) => {
      const invitationId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
      const { pool, query } = poolWithHandler((text) => {
        if (text.includes('eligibility.level_policies')) {
          return {
            rows: [
              eligibilityFacts({
                mode: scenario === 'OFF' ? 'OFF' : 'BLOCK',
                valid_invitation_id: invitationId,
              }),
            ],
          };
        }
        if (text.includes('insert into games.waitlist_entries')) {
          return { rows: [{ id: waitlistEntryId, position: 1 }] };
        }
        return baseHandler(text, { facts: { active_participant_count: 2 } });
      });
      await expect(
        createGameRosterRepository(pool as never).joinWaitlist(input({ invitationId })),
      ).resolves.toMatchObject({ outcome: 'applied' });
      const stored = query.mock.calls.find(([text]) =>
        text.includes('insert into games.waitlist_entries'),
      );
      expect(stored?.[1]?.[4]).toBe(invitationId);
      expect(
        query.mock.calls.some(([text]) => text.includes('update eligibility.personal_invitations')),
      ).toBe(false);
    },
  );

  it('persists a replayable capacity rejection without a roster write or outbox event', async () => {
    const { pool, query } = poolWithHandler((text) =>
      baseHandler(text, {
        facts: { active_participant_count: 2 },
      }),
    );

    await expect(createGameRosterRepository(pool as never).join(input())).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_FULL',
      currentRevision: 1,
      replayed: false,
    });
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into games.participations')),
    ).toBe(false);
    expect(
      query.mock.calls.some(([text]) => text.includes('insert into audit.outbox_events')),
    ).toBe(false);
    expect(
      query.mock.calls.some(
        ([text, values]) => text.includes("'FAILED'") && (values?.includes('GAME_FULL') ?? false),
      ),
    ).toBe(true);
  });

  it('emits explicit waitlist joined and left facts', async () => {
    const joined = poolWithHandler((text) => {
      if (text.includes('insert into games.waitlist_entries')) {
        return { rows: [{ id: waitlistEntryId, position: '1' }] };
      }
      return baseHandler(text, { facts: { active_participant_count: 2 } });
    });
    await expect(
      createGameRosterRepository(joined.pool as never).joinWaitlist(input()),
    ).resolves.toMatchObject({
      outcome: 'applied',
      viewerRelation: 'WAITLISTED',
      waitlistEntryId,
      position: 1,
    });
    expect(
      joined.query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual(['game.waitlist.joined.v1']);

    const left = poolWithHandler((text) =>
      baseHandler(text, {
        facts: {
          active_participant_count: 2,
          waitlist_entry_id: waitlistEntryId,
          waitlist_position: '1',
        },
      }),
    );
    await expect(
      createGameRosterRepository(left.pool as never).leaveWaitlist(
        input({ idempotencyKey: 'games-roster-command-0002', requestHash: 'b'.repeat(64) }),
      ),
    ).resolves.toMatchObject({
      outcome: 'applied',
      viewerRelation: 'NONE',
      waitlistEntryId,
      position: 1,
    });
    expect(
      left.query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual(['game.waitlist.left.v1']);
  });

  it('fails closed before releasing capacity when leaving a paid game', async () => {
    const { pool, query } = poolWithHandler((text) =>
      baseHandler(text, {
        paymentMode: 'SPLIT',
        facts: {
          active_participant_count: 2,
          participation_id: participationId,
          participation_role: 'PLAYER',
        },
      }),
    );

    await expect(
      createGameRosterRepository(pool as never).leave(
        input({ idempotencyKey: 'games-paid-leave-command-0001', requestHash: 'f'.repeat(64) }),
      ),
    ).resolves.toEqual({
      outcome: 'rejected',
      code: 'GAME_PAYMENT_REQUIRED',
      currentRevision: 1,
      replayed: false,
    });

    expect(
      query.mock.calls.some(([text]) =>
        [
          'update games.participations',
          'update games.games set revision',
          'insert into audit.outbox_events',
          'insert into games.scheduled_commands',
        ].some((needle) => text.includes(needle)),
      ),
    ).toBe(false);
  });

  it('replays the original command result and rejects cross-request key reuse', async () => {
    const stored = {
      outcome: 'applied',
      commandId: 'd39e4287-e65c-4e75-88e4-4447e4c91ddb',
      gameId,
      revision: 2,
      viewerRelation: 'PARTICIPANT',
      participationId,
      committedAt: '2026-08-01T10:00:00.000Z',
    };
    const replayPool = poolWithHandler((text) =>
      text.includes('from games.command_idempotency')
        ? {
            rows: [
              {
                id: stored.commandId,
                command_type: 'game.join.v1',
                request_hash: 'a'.repeat(64),
                state: 'COMPLETED',
                result_payload: stored,
                error_code: null,
              },
            ],
          }
        : { rows: [] },
    );
    await expect(
      createGameRosterRepository(replayPool.pool as never).join(input()),
    ).resolves.toEqual({ ...stored, replayed: true });

    const conflictPool = poolWithHandler((text) =>
      text.includes('from games.command_idempotency')
        ? {
            rows: [
              {
                id: stored.commandId,
                command_type: 'game.join.v1',
                request_hash: 'f'.repeat(64),
                state: 'COMPLETED',
                result_payload: stored,
                error_code: null,
              },
            ],
          }
        : { rows: [] },
    );
    await expect(
      createGameRosterRepository(conflictPool.pool as never).join(input()),
    ).resolves.toEqual({ outcome: 'idempotency_conflict' });
  });

  it('expires a due reservation and reopens capacity through service idempotency', async () => {
    const commandId = '312b2311-8f7a-43f0-9c5f-13fef4c73884';
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('from games.seat_reservations') && text.includes('for update')) {
        return {
          rows: [
            {
              id: reservationId,
              user_id: playerId,
              state: 'ACTIVE',
              expires_at: '2026-08-01T09:59:00.000Z',
            },
          ],
        };
      }
      if (text.includes('active_participant_count') && !text.includes('participation_id')) {
        return {
          rows: [{ active_participant_count: 1, active_reservation_count: 0 }],
        };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId] }] };
      }
      return baseHandler(text, { paymentMode: 'SPLIT' });
    });

    await expect(
      createGameRosterRepository(pool as never).expireReservation({
        tenantId,
        gameId,
        commandId,
        idempotencyKey: 'games-expiry-command-0001',
        requestHash: 'c'.repeat(64),
        correlationId: 'corr-games-expiry-0001',
        reservationId,
      }),
    ).resolves.toEqual({
      outcome: 'applied',
      commandId,
      gameId,
      revision: 2,
      replayed: false,
    });
    expect(
      query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual(['game.participation.expired.v1', 'game.roster.reopened.v1']);
    expect(
      query.mock.calls.some(
        ([text, values]) => text.includes("'COMPLETED'") && values?.includes(commandId),
      ),
    ).toBe(true);
  });

  it.each(['revoked', 'disabled', 'mispaired', 'allowed'] as const)(
    'rechecks test-court access under locks before waitlist promotion: %s',
    async (scenario) => {
      const nextEntryId = '8527d5e1-da33-464a-94c7-ace34a11e295';
      const { pool, query } = poolWithHandler((sql) => {
        if (sql.includes('from games.games') && sql.includes('for update')) {
          expect(sql).toContain('station_id, court_id');
          return {
            rows: [
              {
                ...lockedGame(),
                station_id: scenario === 'mispaired' ? gameId : testScope.stationId,
                court_id: testScope.courts[0].id,
              },
            ],
          };
        }
        if (sql.includes('identity.user_access_profiles'))
          return { rows: scenario === 'revoked' ? [] : [{ granted: 1 }] };
        if (sql.includes('from games.waitlist_entries') && sql.includes('min(position)'))
          return {
            rows: [
              {
                id: waitlistEntryId,
                user_id: playerId,
                position: '1',
                state: 'ACTIVE',
                personal_invitation_id: null,
              },
            ],
          };
        if (sql.includes('from games.waitlist_entries') && sql.includes('skip locked'))
          return { rows: [{ id: nextEntryId }] };
        if (sql.includes('insert into games.participations'))
          return { rows: [{ id: participationId }] };
        if (sql.includes('array_agg(user_id'))
          return { rows: [{ user_ids: [organizerId, playerId] }] };
        return baseHandler(sql);
      });
      await expect(
        createGameRosterRepository(pool as never, {
          testCourtsEnabled: scenario !== 'disabled',
        }).promoteWaitlist({
          tenantId: testScope.tenantId,
          gameId,
          commandId: '5c495f29-c3e6-426f-a855-28301b447152',
          idempotencyKey: 'test-court-promote-0001',
          requestHash: 'd'.repeat(64),
          correlationId: 'corr-test-court-promote-0001',
          waitlistEntryId,
        }),
      ).resolves.toMatchObject({ outcome: 'applied', revision: 2 });
      expect(
        query.mock.calls.some(([sql]) => sql.includes('insert into games.participations')),
      ).toBe(scenario === 'allowed');
      expect(query.mock.calls.some(([sql]) => sql.includes("set state = 'EXPIRED'"))).toBe(
        scenario !== 'allowed',
      );
      if (scenario !== 'allowed') {
        expect(
          query.mock.calls.find(([sql]) =>
            sql.includes('insert into games.scheduled_commands'),
          )?.[1],
        ).toEqual([
          testScope.tenantId,
          gameId,
          2,
          JSON.stringify({ waitlistEntryId: nextEntryId }),
        ]);
      }
    },
  );

  it('promotes only the selected first waitlist entry into the available seat', async () => {
    const commandId = '5c495f29-c3e6-426f-a855-28301b447152';
    const { pool, query } = poolWithHandler((text) => {
      if (text.includes('active_participant_count') && !text.includes('participation_id')) {
        return {
          rows: [{ active_participant_count: 1, active_reservation_count: 0 }],
        };
      }
      if (text.includes('from games.waitlist_entries') && text.includes('min(position)')) {
        return {
          rows: [
            {
              id: waitlistEntryId,
              user_id: playerId,
              position: '1',
              state: 'ACTIVE',
              personal_invitation_id: null,
            },
          ],
        };
      }
      if (text.includes('insert into games.participations')) {
        return { rows: [{ id: participationId }] };
      }
      if (text.includes('array_agg(user_id')) {
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      }
      return baseHandler(text);
    });

    await expect(
      createGameRosterRepository(pool as never).promoteWaitlist({
        tenantId,
        gameId,
        commandId,
        idempotencyKey: 'games-promote-command-0001',
        requestHash: 'd'.repeat(64),
        correlationId: 'corr-games-promote-0001',
        waitlistEntryId,
      }),
    ).resolves.toEqual({
      outcome: 'applied',
      commandId,
      gameId,
      revision: 2,
      replayed: false,
    });
    expect(
      query.mock.calls
        .filter(([text]) => text.includes('insert into audit.outbox_events'))
        .map((call) => call[1]?.[2]),
    ).toEqual([
      'game.waitlist.promoted.v1',
      'game.participation.confirmed.v1',
      'game.roster.completed.v1',
    ]);
  });

  it('fails closed without touching the waitlist for a paid promotion command', async () => {
    const commandId = '6c495f29-c3e6-426f-a855-28301b447152';
    const { pool, query } = poolWithHandler((text) => baseHandler(text, { paymentMode: 'SPLIT' }));

    await expect(
      createGameRosterRepository(pool as never).promoteWaitlist({
        tenantId,
        gameId,
        commandId,
        idempotencyKey: 'games-paid-promote-command-0001',
        requestHash: 'e'.repeat(64),
        correlationId: 'corr-games-paid-promote-0001',
        waitlistEntryId,
      }),
    ).resolves.toEqual({
      outcome: 'no_op',
      commandId,
      gameId,
      revision: 1,
      replayed: false,
    });

    expect(
      query.mock.calls.some(([text]) =>
        [
          'update games.waitlist_entries',
          'insert into games.participations',
          'insert into games.seat_reservations',
        ].some((needle) => text.includes(needle)),
      ),
    ).toBe(false);
  });

  it('loads a durable user operation only through tenant and actor ownership', async () => {
    const stored = {
      outcome: 'applied',
      commandId: 'd39e4287-e65c-4e75-88e4-4447e4c91ddb',
      gameId,
      revision: 2,
      viewerRelation: 'PARTICIPANT',
      participationId,
      committedAt: '2026-08-01T10:00:00.000Z',
    };
    const { pool, query } = poolWithHandler((text) =>
      text.includes('from games.command_idempotency')
        ? {
            rows: [
              {
                id: stored.commandId,
                command_type: 'game.join.v1',
                request_hash: 'a'.repeat(64),
                state: 'COMPLETED',
                result_payload: stored,
                error_code: null,
                aggregate_id: gameId,
                completed_at: stored.committedAt,
              },
            ],
          }
        : { rows: [] },
    );

    await expect(
      createGameRosterRepository(pool as never).getOperation({
        tenantId,
        actorUserId: playerId,
        operationId: stored.commandId,
      }),
    ).resolves.toEqual({
      commandId: stored.commandId,
      commandType: 'game.join.v1',
      gameId,
      state: 'COMPLETED',
      committedAt: stored.committedAt,
      result: { ...stored, replayed: true },
    });
    expect(
      query.mock.calls.some(
        ([text, values]) => text.includes('actor_user_id = $3') && values?.includes(playerId),
      ),
    ).toBe(true);
  });
});

describe('LK1 D+ quarters 2–3', () => {
  function fixture(
    mode: 'ORGANIZER_PAYS' | 'SPLIT' | 'SUBSCRIPTION' | 'NO_PAYMENT',
    rating: number | null,
    wait = false,
  ) {
    return poolWithHandler((text) => {
      if (text.includes('from games.games') && text.includes('for update')) {
        expect(text).toContain('lk1_rating_from');
        return {
          rows: [
            {
              ...lockedGame(mode),
              level_from: 'D+',
              level_to: 'D+',
              lk1_rating_from: 225000,
              lk1_rating_until: 275000,
            },
          ],
        };
      }
      if (text.includes('eligibility.level_policies')) {
        expect(text).toContain('profile.level_value');
        expect(text).toContain('eligibility.cup_player_level_projections');
        expect(text).toContain(
          "(player.sport_code <> 'PADEL' and player.source <> 'VIVA') or exists",
        );
        return {
          rows: [
            eligibilityFacts({
              player_rank: 2,
              minimum_rank: 2,
              maximum_rank: 2,
              player_level_id: playerId,
              player_level_source: 'CALCULATED',
              player_scale_version: 1,
              cup_rating: rating,
            }),
          ],
        };
      }
      if (text.includes('insert into games.participations'))
        return { rows: [{ id: participationId }] };
      if (text.includes('insert into games.waitlist_entries'))
        return { rows: [{ id: waitlistEntryId, position: 1 }] };
      if (text.includes('array_agg(user_id'))
        return { rows: [{ user_ids: [organizerId, playerId] }] };
      if (text.includes('from games.waitlist_entries') && text.includes('min(position)'))
        return {
          rows: [
            {
              id: waitlistEntryId,
              user_id: playerId,
              position: 1,
              state: 'ACTIVE',
              personal_invitation_id: null,
            },
          ],
        };
      if (text.includes('insert into games.seat_reservations'))
        return {
          rows: [
            {
              id: waitlistEntryId,
              state: 'ACTIVE',
              payment_state: 'PROCESSING',
              expires_at: '2026-08-01T10:15:00Z',
            },
          ],
        };
      return baseHandler(text, {
        paymentMode: mode,
        facts: { active_participant_count: wait ? 2 : 1 },
      });
    });
  }
  for (const rating of [2.24999, 2.25, 2.74999, 2.75, null]) {
    const inside = rating !== null && rating >= 2.25 && rating < 2.75;
    const refusal = {
      outcome: 'rejected',
      code: rating === null ? 'PLAYER_LEVEL_REQUIRED' : 'LEVEL_NOT_ALLOWED',
    };
    it.each(['ORGANIZER_PAYS', 'SPLIT', 'SUBSCRIPTION'] as const)(
      'checks %s before the seat/payment at ' + rating,
      async (mode) => {
        const { pool, query } = fixture(mode, rating);
        const repo = createGameRosterRepository(pool as never);
        const value =
          mode === 'ORGANIZER_PAYS'
            ? await repo.join(input())
            : await repo.beginPaidJoin({
                ...input(),
                operationId: participationId,
                subscriptionInstanceId: playerId,
                reservationTtlSeconds: 900,
                price: {
                  amountMinor: 10000,
                  basePriceMinor: 10000,
                  currency: 'RUB',
                  paidMinutes: 60,
                  freeMinutes: 0,
                  evaluatedAt: '2026-08-01T10:00:00Z',
                  expiresAt: '2026-08-01T10:15:00Z',
                },
              });
        expect(value).toMatchObject(
          inside ? { outcome: mode === 'ORGANIZER_PAYS' ? 'applied' : 'reserved' } : refusal,
        );
        expect(
          query.mock.calls.some(([sql]) =>
            /insert into games\.(seat_reservations|participations)/.test(sql),
          ),
        ).toBe(inside);
        if (!inside)
          expect(
            query.mock.calls.some(([sql]) =>
              sql.includes('insert into eligibility.payment_snapshots'),
            ),
          ).toBe(false);
      },
    );
    it.each(['ORGANIZER_PAYS', 'SPLIT'] as const)(
      'checks %s waitlist at ' + rating,
      async (mode) => {
        const { pool, query } = fixture(mode, rating, true);
        const value = await createGameRosterRepository(pool as never).joinWaitlist(input());
        expect(value).toMatchObject(
          inside ? { outcome: 'applied', viewerRelation: 'WAITLISTED' } : refusal,
        );
        expect(
          query.mock.calls.some(([sql]) => sql.includes('insert into games.waitlist_entries')),
        ).toBe(inside);
      },
    );
  }
  it.each([2.1, 2.5])(
    'checks the current quarter again on eligible promotion at %s',
    async (rating) => {
      const { pool, query } = fixture('NO_PAYMENT', rating);
      await createGameRosterRepository(pool as never).promoteWaitlist({
        ...input(),
        commandId: participationId,
        waitlistEntryId,
      });
      expect(
        query.mock.calls.some(([sql]) => sql.includes('insert into games.participations')),
      ).toBe(rating === 2.5);
      expect(
        query.mock.calls.some(
          ([sql, args]) =>
            sql.includes('eligibility.decisions') && args?.includes('PROMOTE_WAITLIST'),
        ),
      ).toBe(true);
    },
  );
});
