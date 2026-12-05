import type { GameRosterRepository, LegacyGameRosterBridgeRepository } from '@phub/database';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerLegacyGameRosterBridgeRoutes } from './legacy-game-roster-bridge-routes.js';
import type { LegacyLkIdentityVerifier } from './legacy-lk-identity-verifier.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const gameId = '6418f90b-0fa6-4c04-a3da-57707e2f0ae2';
const commandId = 'd39e4287-e65c-4e75-88e4-4447e4c91ddb';
const waitlistEntryId = '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29';
const bridgeToken = 'legacy-bridge-token-at-least-32-characters';
const apps: FastifyInstance[] = [];

const verifyIdentity = vi.fn().mockResolvedValue({
  issuer: 'https://kc.vivacrm.ru/realms/clients',
  subject: 'signed-subject',
  phoneNorm: '79000000001',
  tenantKey: 'local-padel',
  authorizedParty: 'widget',
});
const identityVerifier: LegacyLkIdentityVerifier = {
  verify: verifyIdentity,
};

function contextRepository(
  outcome: Awaited<ReturnType<LegacyGameRosterBridgeRepository['resolve']>> = {
    outcome: 'resolved',
    context: {
      tenantId,
      userId,
      gameId,
      gameRevision: 4,
      player: {
        userId,
        displayName: 'Анна Игрокова',
        phoneE164: '+79000000001',
        levelLabel: 'C+',
        levelValue: 3.63,
      },
    },
  },
): LegacyGameRosterBridgeRepository {
  return { resolve: vi.fn().mockResolvedValue(outcome) };
}

function rosterRepository(
  joinResult: Awaited<ReturnType<GameRosterRepository['joinFromLegacyBridge']>> = {
    outcome: 'applied',
    commandId,
    gameId,
    revision: 5,
    viewerRelation: 'PARTICIPANT',
    participationId: '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29',
    committedAt: '2026-08-16T18:00:00.000Z',
    replayed: false,
  },
): Pick<GameRosterRepository, 'joinFromLegacyBridge' | 'joinWaitlist' | 'confirmPayment'> {
  return {
    joinFromLegacyBridge: vi.fn().mockResolvedValue(joinResult),
    joinWaitlist: vi.fn().mockResolvedValue(joinResult),
    confirmPayment: vi.fn().mockResolvedValue(joinResult),
  };
}

async function appWith(input: {
  readonly context?: LegacyGameRosterBridgeRepository;
  readonly splitWaitlistOwnerToken?: string;
  readonly verifier?: LegacyLkIdentityVerifier;
  readonly roster?: Pick<
    GameRosterRepository,
    'joinFromLegacyBridge' | 'joinWaitlist' | 'confirmPayment'
  > &
    Partial<
      Pick<GameRosterRepository, 'readLegacyJoinSettlement' | 'prepareLegacySplitWaitlistPayment'>
    >;
}) {
  const app = Fastify();
  registerLegacyGameRosterBridgeRoutes(app, {
    enabled: true,
    integrationToken: bridgeToken,
    ...(input.splitWaitlistOwnerToken
      ? { splitWaitlistOwnerToken: input.splitWaitlistOwnerToken }
      : {}),
    identityVerifier: input.verifier ?? identityVerifier,
    contextRepository: input.context ?? contextRepository(),
    rosterRepository: input.roster ?? rosterRepository(),
    commandHandlers: [
      (request) => {
        request.tenantId = tenantId;
        return Promise.resolve();
      },
    ],
  });
  apps.push(app);
  return app;
}

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('legacy game bridge recovery reads with writes disabled', () => {
  const ownerToken = 'fixture-split-owner-token-at-least-32-characters';
  const clientId = 'client-with-existing-reservation';
  const reservationId = '238df6f5-fec4-44dd-ad8c-39e98ade8366';
  const ownerOperationId = 'server-journal-original';
  const url = '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands';

  function recoveryApp(recoveryReadEnabled: boolean) {
    const app = Fastify();
    const context = contextRepository();
    const readOwnGameAdmission = vi
      .fn<NonNullable<LegacyGameRosterBridgeRepository['readOwnGameAdmission']>>()
      .mockImplementation((_, __, seat, owner) =>
        Promise.resolve(seat === reservationId && owner === ownerOperationId),
      );
    const readOwnPromotion = vi
      .fn<NonNullable<LegacyGameRosterBridgeRepository['readOwnPromotion']>>()
      .mockResolvedValue({ id: commandId, revision: 5, waitlistEntryId });
    const readSplitWaitlistPayment = vi
      .fn<NonNullable<LegacyGameRosterBridgeRepository['readSplitWaitlistPayment']>>()
      .mockImplementation((_, owner) =>
        Promise.resolve(
          owner === ownerOperationId
            ? { reservationId, waitlistEntryId, eligibilityDecisionId: commandId, state: 'ACTIVE' }
            : null,
        ),
      );
    const verify = vi.fn<LegacyLkIdentityVerifier['verify']>().mockResolvedValue({
      issuer: 'https://identity.example.invalid/fixture',
      subject: 'verified-fixture-actor',
      phoneNorm: '79000000001',
      tenantKey: 'local-padel',
      authorizedParty: 'widget',
      clientId,
    });
    const settlementReader = vi
      .fn<GameRosterRepository['readLegacyJoinSettlement']>()
      .mockResolvedValue({ state: 'CONFIRMED', reservationId });
    registerLegacyGameRosterBridgeRoutes(app, {
      enabled: false,
      recoveryReadEnabled,
      settlementReader,
      integrationToken: bridgeToken,
      splitWaitlistOwnerToken: ownerToken,
      identityVerifier: { verify },
      contextRepository: {
        ...context,
        readOwnGameAdmission,
        readOwnPromotion,
        readSplitWaitlistPayment,
      },
      commandHandlers: [
        (request) => {
          request.tenantId = tenantId;
          return Promise.resolve();
        },
      ],
    });
    apps.push(app);
    const request = (payload: Record<string, unknown>, headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url,
        headers: {
          authorization: 'Bearer fixture-signed-legacy-jwt',
          'idempotency-key': 'level-original-read-fixture',
          'x-phub-legacy-roster-token': bridgeToken,
          ...headers,
        },
        payload,
      });
    return {
      request,
      readOwnGameAdmission,
      readOwnPromotion,
      readSplitWaitlistPayment,
      settlementReader,
      verify,
    };
  }

  it('reads just the original waitlist seat using both service credentials and the verified actor', async () => {
    const target = recoveryApp(true);
    const admission = {
      command: 'READ_OWN_GAME_ADMISSION',
      clientId,
      reservationId,
      ownerOperationId,
    };
    expect((await target.request(admission)).statusCode).toBe(403);
    expect(target.verify).not.toHaveBeenCalled();
    const ownerHeaders = { 'x-phub-split-waitlist-owner-token': ownerToken };
    expect(
      (
        await target.request(admission, {
          ...ownerHeaders,
          'x-phub-legacy-roster-token': 'invalid',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await target.request({ ...admission, clientId: 'other-actor' }, ownerHeaders)).statusCode,
    ).toBe(403);
    expect(target.readOwnGameAdmission).not.toHaveBeenCalled();

    expect((await target.request(admission, ownerHeaders)).json()).toMatchObject({ valid: true });
    expect(target.readOwnGameAdmission).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ tenantId, userId, gameId }),
      undefined,
      reservationId,
      ownerOperationId,
    );
    expect(
      (
        await target.request({ ...admission, ownerOperationId: 'other-original' }, ownerHeaders)
      ).json(),
    ).toMatchObject({ valid: false });
    expect(
      (
        await target.request(
          { command: 'READ_SPLIT_WAITLIST_PAYMENT', ownerOperationId },
          ownerHeaders,
        )
      ).json(),
    ).toMatchObject({ recoveryOnly: true, reservationId, waitlistEntryId, ownerOperationId });
  });

  it('reads the scoped original settlement without a write repository', async () => {
    const target = recoveryApp(true);
    const original = {
      command: 'READ_PAID_JOIN_SETTLEMENT',
      clientId,
      exerciseId: 'original-exercise',
      bookingId: 'original-booking',
      transactionId: 'original-transaction',
      amountMinor: 123,
    };
    expect((await target.request(original)).json()).toMatchObject({
      state: 'CONFIRMED',
      reservationId,
    });
    expect(target.settlementReader).toHaveBeenCalledExactlyOnceWith({
      tenantId,
      gameId,
      actorUserId: userId,
      exerciseId: original.exerciseId,
      bookingId: original.bookingId,
      transactionId: original.transactionId,
      amountMinor: original.amountMinor,
    });
  });

  it('keeps expansion and invitation-only checks off while a promotion read remains available', async () => {
    const target = recoveryApp(true);
    for (const body of [
      { command: 'JOIN_GAME' },
      { command: 'JOIN_WAITLIST' },
      { command: 'CONFIRM_LEGACY_PERSONAL_INVITATION', recipientClientId: clientId },
      {
        command: 'CONFIRM_PAYMENT',
        reservationId,
        ownerOperationId,
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'original-transaction',
          bookingId: 'original-booking',
          clientPhoneE164: '+79000000001',
          status: 'CONFIRMED',
          verifiedAt: '2026-12-05T07:00:00.000Z',
        },
      },
      {
        command: 'PREPARE_SPLIT_WAITLIST_PAYMENT',
        waitlistEntryId,
        ownerOperationId,
        amountMinor: 123,
        exerciseId: gameId,
      },
      {
        command: 'ABANDON_SPLIT_WAITLIST_PAYMENT',
        reservationId,
        ownerOperationId,
        outcome: 'NO_PROVIDER_EFFECT',
      },
      { command: 'READ_OWN_GAME_ADMISSION', clientId, invitationId: reservationId },
    ]) {
      const response = await target.request(body);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'LEGACY_GAME_BRIDGE_DISABLED' });
    }
    expect(target.verify).not.toHaveBeenCalled();
    expect((await target.request({ command: 'READ_OWN_PROMOTION' })).json()).toEqual({
      recoveryOnly: true,
      canonicalUserId: userId,
      commandId,
      legacyGameId: 'pay_legacy-game',
      canonicalGameId: gameId,
      aggregateRevision: 5,
      relation: 'PARTICIPANT',
      waitlistEntryId,
    });
    expect(target.readOwnPromotion).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ tenantId, userId, gameId }),
    );

    const fullyDisabled = recoveryApp(false);
    expect((await fullyDisabled.request({ command: 'READ_OWN_PROMOTION' })).statusCode).toBe(503);
    expect(fullyDisabled.verify).not.toHaveBeenCalled();
  });
});

describe('legacy game roster bridge routes', () => {
  it('derives actor and canonical game server-side before the final roster command', async () => {
    const context = contextRepository();
    const roster = rosterRepository();
    const resolveContext = vi.fn(context.resolve.bind(context));
    const joinRoster = vi.fn(roster.joinFromLegacyBridge.bind(roster));
    const instrumentedContext: LegacyGameRosterBridgeRepository = { resolve: resolveContext };
    const instrumentedRoster: Pick<
      GameRosterRepository,
      'joinFromLegacyBridge' | 'joinWaitlist' | 'confirmPayment'
    > = {
      joinFromLegacyBridge: joinRoster,
      joinWaitlist: roster.joinWaitlist.bind(roster),
      confirmPayment: roster.confirmPayment.bind(roster),
    };
    const app = await appWith({ context: instrumentedContext, roster: instrumentedRoster });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-join-command-1',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: { command: 'JOIN_GAME' },
    });

    expect(response.statusCode).toBe(200);
    expect(verifyIdentity).toHaveBeenCalledWith('Bearer signed-legacy-jwt');
    expect(resolveContext).toHaveBeenCalledWith({
      tenantId,
      providerTenantKey: 'local-padel',
      issuer: 'https://kc.vivacrm.ru/realms/clients',
      subject: 'signed-subject',
      externalGameId: 'pay_legacy-game',
    });
    expect(joinRoster).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: userId,
        gameId,
        expectedRevision: 4,
        externalGameId: 'pay_legacy-game',
        idempotencyKey: 'legacy-join-command-1',
      }),
    );
    expect(response.json()).toEqual({
      commandId,
      replayed: false,
      projection: {
        legacyGameId: 'pay_legacy-game',
        canonicalGameId: gameId,
        aggregateRevision: 5,
        relation: 'PARTICIPANT',
        player: {
          userId,
          displayName: 'Анна Игрокова',
          phoneE164: '+79000000001',
          levelLabel: 'C+',
          levelValue: 3.63,
        },
      },
    });
  });

  it('returns the reserved seat from the guarded JOIN_GAME route', async () => {
    const reservationId = '238df6f5-fec4-44dd-ad8c-39e98ade8366';
    const roster = rosterRepository({
      outcome: 'applied',
      commandId,
      gameId,
      revision: 5,
      viewerRelation: 'SEAT_RESERVED',
      reservationId,
      committedAt: '2026-08-16T18:00:00.000Z',
      replayed: false,
    });
    const app = await appWith({ roster });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-paid-seat-command',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: { command: 'JOIN_GAME' },
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({
      projection: { relation: 'SEAT_RESERVED', reservationId },
    });
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });

  it('rejects client-owned identity, level and roster fields', async () => {
    const app = await appWith({});
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-join-command-2',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: {
        command: 'JOIN_GAME',
        playerId: userId,
        level: 'A',
        skipLevelCheck: true,
        participants: [],
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'LEGACY_GAME_COMMAND_INVALID' });
    expect(verifyIdentity).not.toHaveBeenCalled();
  });

  it('reads a native promotion for the authenticated actor without a roster mutation', async () => {
    const readOwnPromotion = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: commandId, revision: 5, waitlistEntryId });
    const roster = rosterRepository();
    const app = await appWith({
      context: { ...contextRepository(), readOwnPromotion },
      roster,
      verifier: {
        verify: () =>
          Promise.resolve({
            issuer: 'https://identity.example.invalid',
            subject: 'verified-subject',
            tenantKey: 'local-padel',
            authorizedParty: 'widget',
            clientId: 'viva-client-fixture',
            phoneNorm: '79000000001',
          }),
      },
    });
    const request = {
      method: 'POST' as const,
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-promotion-fixture',
        'x-phub-legacy-roster-token': bridgeToken,
      },
    };
    const forged = await app.inject({
      ...request,
      payload: { command: 'READ_OWN_PROMOTION', userId: 'foreign-user' },
    });
    expect(forged.statusCode).toBe(400);
    expect(readOwnPromotion).not.toHaveBeenCalled();
    const empty = await app.inject({ ...request, payload: { command: 'READ_OWN_PROMOTION' } });
    expect(empty.statusCode).toBe(204);
    expect(empty.body).toBe('');
    const promoted = await app.inject({ ...request, payload: { command: 'READ_OWN_PROMOTION' } });
    expect(promoted.statusCode).toBe(200);
    expect(readOwnPromotion).toHaveBeenLastCalledWith(
      expect.objectContaining({ tenantId, gameId, userId }),
    );
    expect(promoted.json()).toMatchObject({
      commandId,
      projection: {
        relation: 'PARTICIPANT',
        aggregateRevision: 5,
        waitlistEntryId,
        player: { userId, legacyClientId: 'viva-client-fixture' },
      },
    });
    expect(roster.joinFromLegacyBridge).not.toHaveBeenCalled();
    expect(roster.joinWaitlist).not.toHaveBeenCalled();
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });

  it('requires the existing payment owner credential for recovery and returns the original IDs', async () => {
    const ownerOperationId = 'fixture-original-split';
    const ownerToken = 'fixture-separate-split-owner-integration-token';
    const reservationId = '238df6f5-fec4-44dd-ad8c-39e98ade8366';
    const eligibilityDecisionId = 'c82556ad-e38c-4835-832d-bebbd6c23dda';
    const readSplitWaitlistPayment = vi.fn().mockResolvedValue({
      reservationId,
      waitlistEntryId,
      eligibilityDecisionId,
      state: 'ACTIVE',
    });
    const prepareLegacySplitWaitlistPayment = vi.fn();
    const context = { ...contextRepository(), readSplitWaitlistPayment };
    const roster = { ...rosterRepository(), prepareLegacySplitWaitlistPayment };
    const app = await appWith({ context, roster, splitWaitlistOwnerToken: ownerToken });
    const request = {
      method: 'POST' as const,
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'split-waitlist-recovery-fixture',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: { command: 'READ_SPLIT_WAITLIST_PAYMENT', ownerOperationId },
    };
    expect((await app.inject(request)).statusCode).toBe(403);
    expect(readSplitWaitlistPayment).not.toHaveBeenCalled();
    const response = await app.inject({
      ...request,
      headers: { ...request.headers, 'x-phub-split-waitlist-owner-token': ownerToken },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      reservationId,
      waitlistEntryId,
      eligibilityDecisionId,
      ownerOperationId,
      state: 'ACTIVE',
      recoveryOnly: true,
    });
    expect(readSplitWaitlistPayment).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, gameId, userId }),
      ownerOperationId,
    );
    expect(prepareLegacySplitWaitlistPayment).not.toHaveBeenCalled();
  });

  it('uses the same empty promotion response for an unmapped game', async () => {
    const app = await appWith({ context: contextRepository({ outcome: 'game_not_mapped' }) });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/unknown/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-promotion-fixture',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: { command: 'READ_OWN_PROMOTION' },
    });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  });

  it('fails closed for an unlinked actor or a denied level decision', async () => {
    const unlinked = await appWith({ context: contextRepository({ outcome: 'actor_not_linked' }) });
    const headers = {
      authorization: 'Bearer signed-legacy-jwt',
      'idempotency-key': 'legacy-join-command-3',
      'x-phub-legacy-roster-token': bridgeToken,
    };
    const unlinkedResponse = await unlinked.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers,
      payload: { command: 'JOIN_GAME' },
    });
    expect(unlinkedResponse.statusCode).toBe(409);
    expect(unlinkedResponse.json()).toMatchObject({ code: 'LEGACY_ACTOR_NOT_LINKED' });

    const denied = await appWith({
      roster: rosterRepository({
        outcome: 'rejected',
        code: 'LEVEL_NOT_ALLOWED',
        replayed: false,
      }),
    });
    const deniedResponse = await denied.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: { ...headers, 'idempotency-key': 'legacy-join-command-4' },
      payload: { command: 'JOIN_GAME' },
    });
    expect(deniedResponse.statusCode).toBe(409);
    expect(deniedResponse.json()).toMatchObject({ code: 'LEVEL_NOT_ALLOWED' });
  });

  it('accepts payment confirmation only through strict server evidence and verified identity', async () => {
    const roster = rosterRepository({
      outcome: 'applied',
      commandId,
      gameId,
      revision: 6,
      viewerRelation: 'PARTICIPANT',
      participationId: '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29',
      reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
      committedAt: '2026-08-16T18:00:00.000Z',
      replayed: false,
    });
    const confirmPayment = vi.fn(roster.confirmPayment.bind(roster));
    const app = await appWith({ roster: { ...roster, confirmPayment } });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-payment-confirmation-1',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: {
        command: 'CONFIRM_PAYMENT',
        reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-101',
          bookingId: 'viva-booking-101',
          exerciseId: 'viva-exercise-101',
          clientPhoneE164: '+79000000001',
          status: 'CONFIRMED',
          verifiedAt: '2026-08-16T17:59:59.000Z',
          amountMinor: 250000,
          currency: 'RUB',
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      projection: {
        relation: 'PARTICIPANT',
        reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
      },
    });
    const confirmation = confirmPayment.mock.calls[0]?.[0];
    expect(confirmation).toMatchObject({
      tenantId,
      actorUserId: userId,
      gameId,
      reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
      evidence: {
        provider: 'VIVA',
        operationType: 'TRANSACTION',
        operationId: 'viva-transaction-101',
        bookingId: 'viva-booking-101',
        exerciseId: 'viva-exercise-101',
        clientPhoneE164: '+79000000001',
        verifiedBy: 'LEGACY_NODE_RED',
      },
    });
    expect(confirmation?.evidence.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps a payment proof stable across rereads and distinguishes a changed amount', async () => {
    const roster = rosterRepository();
    const confirmPayment = vi.fn(roster.confirmPayment.bind(roster));
    const app = await appWith({ roster: { ...roster, confirmPayment } });
    const confirm = (verifiedAt: string, amountMinor: number) =>
      app.inject({
        method: 'POST',
        url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
        headers: {
          authorization: 'Bearer signed-legacy-jwt',
          'idempotency-key': 'legacy-payment-reread',
          'x-phub-legacy-roster-token': bridgeToken,
        },
        payload: {
          command: 'CONFIRM_PAYMENT',
          reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
          evidence: {
            provider: 'VIVA',
            operationType: 'TRANSACTION',
            operationId: 'viva-transaction-101',
            bookingId: 'viva-booking-101',
            exerciseId: 'viva-exercise-101',
            clientPhoneE164: '+79000000001',
            status: 'CONFIRMED',
            verifiedAt,
            amountMinor,
            currency: 'RUB',
          },
        },
      });
    expect((await confirm('2026-08-16T17:59:59.000Z', 250000)).statusCode).toBe(200);
    expect((await confirm('2026-08-16T18:00:10.000Z', 250000)).statusCode).toBe(200);
    expect((await confirm('2026-08-16T18:00:10.000Z', 250100)).statusCode).toBe(200);

    const [first, reread, changed] = confirmPayment.mock.calls.map(([input]) => input);
    expect(first?.requestHash).toBe(reread?.requestHash);
    expect(first?.evidence.evidenceHash).toBe(reread?.evidence.evidenceHash);
    expect(first?.legacyBridge?.previousRequestHash).not.toBe(
      reread?.legacyBridge?.previousRequestHash,
    );
    expect(first?.requestHash).not.toBe(changed?.requestHash);
  });

  it('rejects browser-owned paid flags without trusted provider evidence', async () => {
    const roster = rosterRepository();
    const app = await appWith({ roster });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-payment-confirmation-2',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: {
        command: 'CONFIRM_PAYMENT',
        reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
        paid: true,
        transactionId: 'forged-browser-transaction',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'LEGACY_GAME_COMMAND_INVALID' });
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });

  it('accepts legacy evidence without exercise binding during the expand phase', async () => {
    const roster = rosterRepository();
    const confirmPayment = vi.fn(roster.confirmPayment.bind(roster));
    const app = await appWith({ roster: { ...roster, confirmPayment } });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-payment-confirmation-missing-exercise',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: {
        command: 'CONFIRM_PAYMENT',
        reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-101',
          bookingId: 'viva-booking-101',
          clientPhoneE164: '+79000000001',
          status: 'CONFIRMED',
          verifiedAt: '2026-08-16T17:59:59.000Z',
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(confirmPayment).toHaveBeenCalledOnce();
    expect(confirmPayment.mock.calls[0]?.[0].evidence.exerciseId).toBeUndefined();
  });

  it('rejects provider evidence for a different profile phone', async () => {
    const roster = rosterRepository();
    const app = await appWith({ roster });
    const response = await app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer signed-legacy-jwt',
        'idempotency-key': 'legacy-payment-confirmation-3',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload: {
        command: 'CONFIRM_PAYMENT',
        reservationId: '238df6f5-fec4-44dd-ad8c-39e98ade8366',
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: 'viva-transaction-102',
          bookingId: 'viva-booking-102',
          exerciseId: 'viva-exercise-102',
          clientPhoneE164: '+79000000099',
          status: 'CONFIRMED',
          verifiedAt: '2026-08-16T17:59:59.000Z',
        },
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'GAME_PAYMENT_ACTOR_MISMATCH' });
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });
});

describe('canonical paid JOIN settlement read on the guarded bridge', () => {
  const settlementInput = {
    command: 'READ_PAID_JOIN_SETTLEMENT',
    clientId: 'fixture-client',
    exerciseId: 'fixture-exercise',
    bookingId: 'fixture-booking',
    transactionId: 'fixture-transaction',
    amountMinor: 125000,
  } as const;
  const verifier = {
    verify: vi.fn().mockResolvedValue({
      issuer: 'https://identity.example.invalid/fixture',
      subject: 'signed-subject',
      clientId: settlementInput.clientId,
      phoneNorm: '79990000001',
      tenantKey: 'fixture-viva-tenant',
      authorizedParty: 'widget',
    }),
  };
  const submit = (
    app: FastifyInstance,
    payload: typeof settlementInput | Record<string, unknown> = settlementInput,
  ) =>
    app.inject({
      method: 'POST',
      url: '/internal/api/v1/local-padel/legacy-games/pay_legacy-game/roster-commands',
      headers: {
        authorization: 'Bearer fixture-signed-legacy-jwt',
        'idempotency-key': 'fixture-settlement-command',
        'x-phub-legacy-roster-token': bridgeToken,
      },
      payload,
    });
  const reservationId = '238df6f5-fec4-44dd-ad8c-39e98ade8366';

  it.each([
    { state: 'PENDING' } as const,
    { state: 'CONFIRMED', reservationId } as const,
    { state: 'CONFLICT' } as const,
  ])(
    'binds provider tenant and actor and returns $state without calling write paths',
    async (settlement) => {
      const readLegacyJoinSettlement = vi.fn().mockResolvedValue(settlement);
      const roster = { ...rosterRepository(), readLegacyJoinSettlement };
      const context = contextRepository();
      const resolve = vi.fn(context.resolve.bind(context));
      const app = await appWith({ roster, context: { resolve }, verifier });
      const reply = await submit(app);
      expect(resolve).toHaveBeenCalledWith({
        tenantId,
        providerTenantKey: 'fixture-viva-tenant',
        issuer: 'https://identity.example.invalid/fixture',
        subject: 'signed-subject',
        externalGameId: 'pay_legacy-game',
      });
      const { clientId, exerciseId, bookingId, transactionId, amountMinor } = settlementInput;
      const evidence = { exerciseId, bookingId, transactionId, amountMinor };
      expect(readLegacyJoinSettlement).toHaveBeenCalledExactlyOnceWith({
        tenantId,
        gameId,
        actorUserId: userId,
        ...evidence,
      });
      expect(roster.joinFromLegacyBridge).not.toHaveBeenCalled();
      expect(roster.confirmPayment).not.toHaveBeenCalled();
      if (settlement.state === 'CONFLICT') {
        expect(reply.statusCode).toBe(409);
        expect(reply.json()).toMatchObject({ code: 'GAME_PAYMENT_EVIDENCE_CONFLICT' });
      } else {
        expect(reply.statusCode).toBe(200);
        expect(reply.json()).toEqual({
          ...settlement,
          legacyGameId: 'pay_legacy-game',
          clientId,
          ...evidence,
        });
      }
    },
  );

  it('rejects foreign tenant, wrong client or reused locator before the canonical read', async () => {
    const roster = { ...rosterRepository(), readLegacyJoinSettlement: vi.fn() };
    const wrongTenant = await appWith({
      roster,
      verifier,
      context: contextRepository({ outcome: 'provider_tenant_mismatch' }),
    });
    const target = await appWith({ roster, verifier });
    expect((await submit(wrongTenant)).statusCode).toBe(403);
    expect(
      (await submit(target, { ...settlementInput, clientId: 'foreign-client' })).statusCode,
    ).toBe(409);
    expect(
      (await submit(target, { ...settlementInput, transactionId: settlementInput.bookingId }))
        .statusCode,
    ).toBe(409);
    expect(roster.readLegacyJoinSettlement).not.toHaveBeenCalled();
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });

  it('fails closed without a source of canonical settlement evidence', async () => {
    const roster = rosterRepository();
    const app = await appWith({ roster, verifier });
    expect((await submit(app)).statusCode).toBe(503);
    expect(roster.joinFromLegacyBridge).not.toHaveBeenCalled();
    expect(roster.confirmPayment).not.toHaveBeenCalled();
  });
});
