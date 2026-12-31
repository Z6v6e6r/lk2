/* eslint-disable @typescript-eslint/require-await -- Synthetic asynchronous bot and repository fixtures. */
import type { BotLoginMessage } from '@phub/notifications';
import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { describe, expect, it } from 'vitest';

import { buildAppWithActiveSession } from '../testing/build-test-app.js';

import { MemoryAuthChallengeStore } from './challenge-store.js';
import { MemoryBotAuthAttemptStore } from './bot-auth-attempt-store.js';
import {
  AuthService,
  type AuthRepository,
  type AuthUser,
  type TenantAuthBinding,
  type VivaProfilePhoneLink,
  type VivaProfilePhoneLinkLookup,
} from './auth-service.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const binding: TenantAuthBinding = {
  tenantId,
  tenantKey: 'local-padel',
  provider: 'VIVA',
  providerTenantKey: 'iSkq6G',
};
const existingUser: AuthUser = {
  id: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
  tenantId,
  displayName: 'Игрок ПаделхАБ',
  phoneLast4: '0001',
};
const newUser: AuthUser = {
  id: '2f8f7e5a-7f20-4e5f-be1b-3be97377ae11',
  tenantId,
  displayName: 'Новый игрок',
  phoneLast4: '0002',
};
const phone = '+79990000001';
const subject = '777001';

function botConfig() {
  return loadConfig({
    APP_ENV: 'ci',
    DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
    REDIS_URL: 'redis://localhost:6379',
    RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
    JWT_ISSUER: 'phub-identity',
    JWT_AUDIENCE: 'phub-api',
    JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
    JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
    BOT_AUTH_ENABLED: 'true',
    BOT_AUTH_TELEGRAM_BOT_URL: 'https://t.me/synthetic_padelhub_bot',
    BOT_AUTH_MAX_BOT_URL: 'https://max.ru/synthetic_padelhub_bot',
    BOT_AUTH_CUP_INTEGRATION_TOKEN: 'synthetic-bot-auth-cup-token-at-least-32-characters',
  });
}

function createHarness(
  input: {
    readonly phoneOwner?: AuthUser;
    readonly linked?: boolean;
    readonly bindingChanged?: boolean;
    readonly newUser?: AuthUser;
    readonly lookup?: VivaProfilePhoneLinkLookup;
    readonly withVivaLink?: boolean;
    readonly failFirstWrite?: boolean;
  } = {},
) {
  let nowMs = new Date('2026-12-23T10:00:00.000Z').getTime();
  const context = new Map<string, AuthUser>();
  const phoneOwners = new Map<string, AuthUser>();
  if (input.phoneOwner) {
    phoneOwners.set(phone, input.phoneOwner);
    context.set(input.phoneOwner.id, input.phoneOwner);
  }
  const resolved = input.newUser ?? newUser;
  context.set(resolved.id, resolved);
  const sessions = new Map<
    string,
    {
      sessionId: string;
      familyId: string;
      tenantId: string;
      tenantKey: string;
      user: AuthUser;
    }
  >();
  const resolutions: unknown[] = [];
  const lookupCalls: unknown[] = [];
  const linkCalls: unknown[] = [];
  const outcomes: string[] = [];
  let createRefreshCalls = 0;
  const lookupResult = input.lookup ?? { kind: 'NOT_FOUND' as const };
  const viva: VivaProfilePhoneLink = {
    enabled: input.withVivaLink !== false,
    hasMapping: async () => false,
    lookup: async (lookupInput) => {
      lookupCalls.push(lookupInput);
      return lookupResult;
    },
    link: async (linkInput) => {
      linkCalls.push(linkInput);
      return 'linked' as const;
    },
    onOutcome: (outcome) => outcomes.push(outcome),
    lookupDeadlineMs: 50,
  };
  const messages: BotLoginMessage[] = [];
  const repository = {
    getBotLoginBinding: async (tenant: string, value: string, phoneTag: string) =>
      input.linked && tenant === tenantId && value === phone
        ? { userId: existingUser.id, phoneTag, fingerprint: 'a'.repeat(64) }
        : undefined,
    resolveTenantAuthBinding: async (tenantKey: string) =>
      tenantKey === binding.tenantKey ? binding : undefined,
    getUserByPhone: async (_tenantId: string, phoneE164: string) => phoneOwners.get(phoneE164),
    upsertExternalIdentity: async () => {
      throw new Error('UNEXPECTED_LEGACY_UPSERT_PATH');
    },
    resolveBotAuthUser: async (inputValue: { readonly phoneE164: string }) => {
      resolutions.push(inputValue);
      return phoneOwners.get(inputValue.phoneE164) ?? resolved;
    },
    getUserContext: async (_tenantId: string, userId: string) => context.get(userId),
    findRefreshSessionById: async (_tenantKey: string, sessionId: string) =>
      sessions.get(sessionId),
    createRefreshSession: async (inputValue: {
      readonly sessionId: string;
      readonly tenantId: string;
      readonly userId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    }) => {
      createRefreshCalls += 1;
      if (input.bindingChanged && 'botLogin' in inputValue)
        throw new Error('AUTH_BOT_BINDING_CHANGED');
      if (input.failFirstWrite && createRefreshCalls === 1) throw new Error('test-write-error');
      const owner = context.get(inputValue.userId);
      if (!owner) throw new Error('AUTH_USER_NOT_ACTIVE');
      sessions.set(inputValue.sessionId, {
        sessionId: inputValue.sessionId,
        familyId: inputValue.sessionId,
        tenantId: inputValue.tenantId,
        tenantKey: binding.tenantKey,
        user: owner,
      });
    },
    rotateRefreshSession: async () => ({ outcome: 'invalid' as const }),
    revokeRefreshSession: async () => false,
    revokeSessionAndVivaDelegation: async () => false,
    saveVivaDelegation: async () => undefined,
    getVivaDelegation: async () => undefined,
    recordLegalAcceptances: async () => undefined,
    recordPhoneLegalAcceptances: async () => undefined,
    recordLegalAcceptanceIntent: async () => undefined,
    hasCurrentLegalAcceptances: async () => true,
  } as unknown as AuthRepository;
  const service = new AuthService({
    config: botConfig(),
    repository,
    challengeStore: new MemoryAuthChallengeStore(),
    botAuthAttemptStore: new MemoryBotAuthAttemptStore(),
    dispatchBotLogin: (message) => messages.push(message),
    providers: new Map(),
    vivaProfilePhoneLink: viva,
    now: () => new Date(nowMs),
  });
  return {
    service,
    messages,
    context,
    sessions,
    resolutions,
    lookupCalls,
    linkCalls,
    outcomes,
    get createRefreshCalls() {
      return createRefreshCalls;
    },
    advance(ms: number) {
      nowMs += ms;
    },
    get nowMs() {
      return nowMs;
    },
  };
}

async function start(
  service: AuthService,
  overrides: Partial<{
    provider: 'MAX' | 'TELEGRAM';
    phoneE164: string;
    idempotencyKey: string;
  }> = {},
) {
  return service.startBotAuthAttempt({
    tenantKey: binding.tenantKey,
    provider: overrides.provider ?? 'TELEGRAM',
    ...(overrides.phoneE164 ? { phoneE164: overrides.phoneE164 } : {}),
    publicOfferAccepted: true,
    personalDataPolicyAccepted: true,
    idempotencyKey: overrides.idempotencyKey ?? 'bot-start-key-1',
    correlationId: 'bot-auth-test-correlation',
  });
}

async function reachApproved(h: ReturnType<typeof createHarness>) {
  const attempt = await start(h.service);
  const verified = await h.service.verifyBotAuthPresence({
    tenantKey: binding.tenantKey,
    attemptId: attempt.attemptId,
    provider: 'TELEGRAM',
    providerSubject: subject,
    providerDisplayName: 'Игрок из Telegram',
    presenceCode: attempt.presenceCode,
    correlationId: 'presence-correlation',
  });
  expect(verified.state).toBe('PRESENCE_VERIFIED');
  const approved = await h.service.confirmBotAuthPhone({
    tenantKey: binding.tenantKey,
    attemptId: attempt.attemptId,
    provider: 'TELEGRAM',
    providerSubject: subject,
    phoneE164: phone,
    correlationId: 'phone-correlation',
  });
  expect(approved.state).toBe('APPROVED');
  expect(approved.completionCode).toMatch(/^\d{6}$/);
  if (!approved.returnToken || !approved.completionCode) throw new Error('Missing private proofs');
  return {
    attempt,
    approved: {
      ...approved,
      returnToken: approved.returnToken,
      completionCode: approved.completionCode,
    },
  };
}

describe('phone-first private bot login', () => {
  const request = { phoneE164: phone };
  const browser = (a: Awaited<ReturnType<typeof start>>) => ({
    tenantKey: binding.tenantKey,
    attemptId: a.attemptId,
    browserSecret: a.browserSecret,
    idempotencyKey: 'private-complete',
    correlationId: 'phone-test',
  });
  it('sends one proof under parallel starts and requires the browser and the correct code', async () => {
    const h = createHarness({ phoneOwner: existingUser, linked: true });
    const [a, b] = await Promise.all([start(h.service, request), start(h.service, request)]);
    expect(a).toEqual(b);
    expect(h.messages).toHaveLength(1);
    expect(h.messages[0]).toMatchObject({
      attemptId: a.attemptId,
      tenantId,
      phone,
      userId: existingUser.id,
    });
    expect(h.sessions.size).toBe(0);
    expect(h.resolutions).toHaveLength(0);
    expect(h.lookupCalls).toHaveLength(0);
    await expect(start(h.service, { phoneE164: '+79990000002' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    });
    const code = h.messages[0]!.code;
    const complete = { ...browser(a), completionCode: code };
    await expect(
      h.service.completeBotAuthAttempt({ ...complete, browserSecret: 'wrong' }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_EXPIRED' });
    await expect(
      h.service.completeBotAuthAttempt({ ...browser(a), returnToken: 'r'.repeat(43) }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_EXPIRED' });
    await expect(
      h.service.completeBotAuthAttempt({
        ...complete,
        completionCode: code === '000000' ? '111111' : '000000',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    const session = await h.service.completeBotAuthAttempt(complete);
    expect(session.user.id).toBe(existingUser.id);
    await expect(
      h.service.completeBotAuthAttempt({ ...complete, idempotencyKey: 'replay' }),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    expect(h.createRefreshCalls).toBe(1);
  });

  it('does not disclose linked, unlinked or missing profiles and caps guesses equally', async () => {
    for (const input of [
      {},
      { phoneOwner: existingUser },
      { phoneOwner: existingUser, linked: true },
    ]) {
      const h = createHarness(input);
      const a = await start(h.service, request);
      expect(Object.keys(a).sort()).toEqual([
        'attemptId',
        'botUrl',
        'browserSecret',
        'expiresAt',
        'maxBotUrl',
        'presenceCode',
      ]);
      expect(a.botUrl).not.toContain(phone.slice(1));
      expect(await h.service.getBotAuthAttemptStatus(browser(a))).toEqual({
        state: 'CREATED',
        expiresAt: a.expiresAt,
      });
      const wrong = h.messages[0]?.code === '000000' ? '111111' : '000000';
      for (let n = 1; n <= 5; n++) {
        await expect(
          h.service.completeBotAuthAttempt({ ...browser(a), completionCode: wrong }),
        ).rejects.toMatchObject({
          code: n === 5 ? 'AUTH_RATE_LIMITED' : 'AUTH_CODE_INVALID',
        });
      }
      expect(h.sessions.size).toBe(0);
    }
  });

  it('requires an exact own contact before resolving an unknown phone and returning to LK', async () => {
    const h = createHarness();
    const a = await start(h.service, request);
    expect(h.messages).toHaveLength(0);
    const linked = {
      attemptId: a.attemptId,
      tenantKey: binding.tenantKey,
      provider: 'TELEGRAM' as const,
      providerSubject: subject,
      correlationId: 'contact-test',
    };
    await h.service.verifyBotAuthPresence({ ...linked, presenceCode: a.presenceCode });
    await expect(
      h.service.confirmBotAuthPhone({ ...linked, phoneE164: '+79990000002' }),
    ).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CONFLICT' });
    expect(h.resolutions).toHaveLength(0);
    expect(h.lookupCalls).toHaveLength(0);
    const proof = await h.service.confirmBotAuthPhone({ ...linked, phoneE164: phone });
    expect(proof.completionCode).toMatch(/^\d{6}$/);
    const session = await h.service.completeBotAuthAttempt({
      ...browser(a),
      returnToken: proof.returnToken!,
    });
    expect(session.user.id).toBe(newUser.id);
  });

  it('pins the first contact provider even if the second deep link is used', async () => {
    const h = createHarness();
    const a = await start(h.service, request);
    expect(a.maxBotUrl).toContain('https://max.ru/');
    const params = {
      attemptId: a.attemptId,
      tenantKey: binding.tenantKey,
      providerSubject: subject,
      correlationId: 'max-test',
      presenceCode: a.presenceCode,
    };
    await h.service.verifyBotAuthPresence({ ...params, provider: 'MAX' });
    await expect(
      h.service.verifyBotAuthPresence({ ...params, provider: 'TELEGRAM' }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    await h.service.confirmBotAuthPhone({ ...params, provider: 'MAX', phoneE164: phone });
    expect(h.resolutions[0]).toHaveProperty('provider', 'MAX');
    expect(h.resolutions[0]).toHaveProperty('phoneTag', expect.stringMatching(/^[\w-]{43}$/));
  });

  it.each(['changed', 'expired', 'cancelled'])('rejects a %s direct proof', async (mode) => {
    const h = createHarness({
      phoneOwner: existingUser,
      linked: true,
      bindingChanged: mode === 'changed',
    });
    const a = await start(h.service, request);
    if (mode === 'expired') h.advance(1000000);
    if (mode === 'cancelled') await h.service.cancelBotAuthAttempt(browser(a));
    await expect(
      h.service.completeBotAuthAttempt({ ...browser(a), completionCode: h.messages[0]!.code }),
    ).rejects.toMatchObject({
      code:
        mode === 'changed'
          ? 'AUTH_SESSION_REVOKED'
          : mode === 'expired'
            ? 'AUTH_CODE_EXPIRED'
            : 'AUTH_CODE_INVALID',
    });
    expect(h.sessions.size).toBe(0);
  });
});

describe('bot-auth attempts in AuthService', () => {
  it('logs in the unambiguous phone owner and safely replays one created session', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    const { attempt, approved } = await reachApproved(h);
    expect(h.lookupCalls).toHaveLength(1);
    expect(h.resolutions).toHaveLength(1);
    expect(h.resolutions[0]).toMatchObject({
      provider: 'TELEGRAM',
      phoneE164: phone,
      legalSource: 'TELEGRAM_BOT',
    });
    expect(h.resolutions[0]).toHaveProperty('publicOfferVersion');
    expect(h.resolutions[0]).toHaveProperty('personalDataPolicyVersion');
    expect(approved.completionCode).toEqual(expect.any(String));
    const completed = await h.service.completeBotAuthAttempt({
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      returnToken: approved.returnToken,
      idempotencyKey: 'bot-complete-key-1',
      correlationId: 'complete-correlation',
    });
    expect(completed.user.id).toBe(existingUser.id);
    expect(h.createRefreshCalls).toBe(1);
    const replay = await h.service.completeBotAuthAttempt({
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      returnToken: approved.returnToken,
      idempotencyKey: 'bot-complete-key-1',
      correlationId: 'complete-replay-correlation',
    });
    expect(replay.user.id).toBe(existingUser.id);
    expect(replay.refreshToken).toBe(completed.refreshToken);
    expect(h.createRefreshCalls).toBe(1);
    await expect(
      h.service.completeBotAuthAttempt({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        browserSecret: attempt.browserSecret,
        returnToken: approved.returnToken,
        idempotencyKey: 'another-complete-key',
        correlationId: 'conflicting-complete-correlation',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
  });

  it('links an existing phone owner to its Viva profile through the admin lookup', async () => {
    const clientId = '22222222-2222-4222-8222-222222222222';
    const h = createHarness({
      phoneOwner: existingUser,
      lookup: { kind: 'MATCHED', providerClientId: clientId },
    });
    await reachApproved(h);
    expect(h.lookupCalls).toHaveLength(1);
    expect(h.linkCalls).toEqual([
      expect.objectContaining({
        tenantId: binding.tenantId,
        userId: existingUser.id,
        providerClientId: clientId,
        correlationId: 'phone-correlation',
      }),
    ]);
    expect(h.outcomes).toEqual(['linked']);
  });

  it('keeps the phone-owner login when no Viva profile is found', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    await reachApproved(h);
    expect(h.lookupCalls).toHaveLength(1);
    expect(h.linkCalls).toHaveLength(0);
    expect(h.outcomes).toEqual(['not_found']);
  });

  it('does the Viva lookup only after the phone proof and creates a new user when NOT_FOUND', async () => {
    const h = createHarness();
    expect(h.lookupCalls).toHaveLength(0);
    const { attempt } = await reachApproved(h);
    expect(h.lookupCalls).toHaveLength(1);
    expect(h.resolutions).toEqual([
      expect.objectContaining({
        provider: 'TELEGRAM',
        phoneE164: phone,
        subject,
        displayName: 'Игрок из Telegram',
      }),
    ]);
    expect(h.resolutions[0]).not.toHaveProperty('vivaProfileClientId');
    expect(h.service).toBeDefined();
    expect(attempt.attemptId).toEqual(expect.any(String));
  });

  it('passes a unique matched Viva client into the atomic resolution and fails on ambiguity', async () => {
    const clientId = '11111111-1111-4111-8111-111111111111';
    const matched = createHarness({
      lookup: { kind: 'MATCHED', providerClientId: clientId },
    });
    await reachApproved(matched);
    expect(matched.resolutions[0]).toMatchObject({ vivaProfileClientId: clientId });

    const ambiguous = createHarness({ lookup: { kind: 'AMBIGUOUS' } });
    const attempt = await start(ambiguous.service);
    await expect(
      ambiguous.service.verifyBotAuthPresence({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        provider: 'TELEGRAM',
        providerSubject: subject,
        presenceCode: attempt.presenceCode,
        correlationId: 'ambiguous-presence',
      }),
    ).resolves.toMatchObject({ state: 'PRESENCE_VERIFIED' });
    await expect(
      ambiguous.service.confirmBotAuthPhone({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        provider: 'TELEGRAM',
        providerSubject: subject,
        phoneE164: phone,
        correlationId: 'ambiguous-phone',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CONFLICT' });
    expect(ambiguous.resolutions).toHaveLength(0);
  });

  it('counts a wrong presence code and fails the attempt at the configured limit', async () => {
    const h = createHarness();
    const attempt = await start(h.service);
    for (let i = 0; i < 4; i += 1) {
      await expect(
        h.service.verifyBotAuthPresence({
          tenantKey: binding.tenantKey,
          attemptId: attempt.attemptId,
          provider: 'TELEGRAM',
          providerSubject: subject,
          presenceCode: '000000',
          correlationId: 'wrong-code',
        }),
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    }
    await expect(
      h.service.verifyBotAuthPresence({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        provider: 'TELEGRAM',
        providerSubject: subject,
        presenceCode: '000000',
        correlationId: 'wrong-code-last',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_RATE_LIMITED' });
    const status = await h.service.getBotAuthAttemptStatus({
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
    });
    expect(status.state).toBe('FAILED');
  });

  it('binds completion to the browser secret and locks out the manual path after five failures', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    const { attempt, approved } = await reachApproved(h);
    const wrong = approved.completionCode === '000000' ? '111111' : '000000';
    await expect(
      h.service.completeBotAuthAttempt({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        browserSecret: 'not-the-browser-secret',
        returnToken: approved.returnToken,
        idempotencyKey: 'wrong-secret',
        correlationId: 'wrong-secret',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_EXPIRED' });
    for (let i = 0; i < 4; i += 1) {
      await expect(
        h.service.completeBotAuthAttempt({
          tenantKey: binding.tenantKey,
          attemptId: attempt.attemptId,
          browserSecret: attempt.browserSecret,
          idempotencyKey: 'wrong-code',
          correlationId: 'wrong-code',
          completionCode: wrong,
        }),
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    }
    await expect(
      h.service.completeBotAuthAttempt({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        browserSecret: attempt.browserSecret,
        idempotencyKey: 'wrong-code',
        correlationId: 'wrong-code-final',
        completionCode: wrong,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_RATE_LIMITED' });
    await expect(
      h.service.completeBotAuthAttempt({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        browserSecret: attempt.browserSecret,
        completionCode: approved.completionCode,
        idempotencyKey: 'real-code',
        correlationId: 'locked',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_RATE_LIMITED' });
    const auto = await h.service.completeBotAuthAttempt({
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      returnToken: approved.returnToken,
      idempotencyKey: 'auto-after-code-limit',
      correlationId: 'auto-after-code-limit',
    });
    expect(auto.user.id).toBe(existingUser.id);
  });

  it('requires a separate proof, keeps both out of polling and expires only the link after two minutes', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    const { attempt, approved } = await reachApproved(h);
    const browser = {
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      correlationId: 'proof-test',
      idempotencyKey: 'completion-proof-test',
    };
    expect(await h.service.getBotAuthAttemptStatus(browser)).toEqual({
      state: 'APPROVED',
      expiresAt: attempt.expiresAt,
    });
    expect(approved.returnToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    for (const input of [
      {},
      { returnToken: 'x'.repeat(43) },
      { returnToken: approved.returnToken, completionCode: approved.completionCode },
    ]) {
      await expect(
        h.service.completeBotAuthAttempt({ ...browser, ...input }),
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    }
    const redeliver = () =>
      h.service.confirmBotAuthPhone({
        tenantKey: binding.tenantKey,
        attemptId: attempt.attemptId,
        provider: 'TELEGRAM',
        providerSubject: subject,
        phoneE164: phone,
        correlationId: 'redelivery',
      });
    h.advance(60_000);
    expect(await redeliver()).toEqual(approved);
    h.advance(60_000);
    expect(await redeliver()).toEqual({
      state: 'APPROVED',
      completionCode: approved.completionCode,
    });
    await expect(
      h.service.completeBotAuthAttempt({ ...browser, returnToken: approved.returnToken }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_EXPIRED' });
    expect(h.createRefreshCalls).toBe(0);
    await h.service.completeBotAuthAttempt({ ...browser, completionCode: approved.completionCode });
    expect(h.createRefreshCalls).toBe(1);
  });

  it('recovers a failed session write only for the original proof and command', async () => {
    const h = createHarness({ phoneOwner: existingUser, failFirstWrite: true });
    const { attempt, approved } = await reachApproved(h);
    const input = {
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      returnToken: approved.returnToken,
      idempotencyKey: 'recover',
      correlationId: 'recovery',
    };
    await expect(h.service.completeBotAuthAttempt(input)).rejects.toThrow('test-write-error');
    expect(h.sessions.size).toBe(0);
    await expect(
      h.service.completeBotAuthAttempt({ ...input, idempotencyKey: 'other' }),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    await h.service.completeBotAuthAttempt(input);
    expect(h.sessions.size).toBe(1);
  });

  it('permits one winner when manual confirmation races a return link', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    const { attempt, approved } = await reachApproved(h);
    const browser = {
      tenantKey: binding.tenantKey,
      attemptId: attempt.attemptId,
      browserSecret: attempt.browserSecret,
      correlationId: 'race-test',
      idempotencyKey: 'shared-key',
    };
    const results = await Promise.allSettled([
      h.service.completeBotAuthAttempt({ ...browser, returnToken: approved.returnToken }),
      h.service.completeBotAuthAttempt({ ...browser, completionCode: approved.completionCode }),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(h.createRefreshCalls).toBe(1);
  });

  it('is idempotent for start, cancels, and expires the attempt without extending TTL', async () => {
    const h = createHarness();
    const first = await start(h.service);
    const second = await start(h.service);
    expect(second.attemptId).toBe(first.attemptId);
    expect(second.presenceCode).toBe(first.presenceCode);
    expect(new URL(second.botUrl).searchParams.get('start')).toBe(
      `auth_${first.attemptId}_${first.presenceCode}`,
    );
    await expect(start(h.service, { provider: 'MAX' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    });
    expect(first.botUrl).toContain('https://t.me/synthetic_padelhub_bot?start=auth_');
    const cancelled = await h.service.cancelBotAuthAttempt({
      tenantKey: binding.tenantKey,
      attemptId: first.attemptId,
      browserSecret: first.browserSecret,
    });
    expect(cancelled.state).toBe('CANCELLED');
    await expect(
      h.service.verifyBotAuthPresence({
        tenantKey: binding.tenantKey,
        attemptId: first.attemptId,
        provider: 'TELEGRAM',
        providerSubject: subject,
        presenceCode: first.presenceCode,
        correlationId: 'cancelled',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    const expiring = await start(h.service, { idempotencyKey: 'expires-key' });
    h.advance(601_000);
    const status = await h.service.getBotAuthAttemptStatus({
      tenantKey: binding.tenantKey,
      attemptId: expiring.attemptId,
      browserSecret: expiring.browserSecret,
    });
    expect(status.state).toBe('EXPIRED');
  });
});

describe('bot-auth browser and CUP integration routes', () => {
  it('validates the phone contract and keeps delivery and user data out of the browser response', async () => {
    const h = createHarness({ phoneOwner: existingUser, linked: true });
    const app = await buildAppWithActiveSession({
      config: botConfig(),
      logger: createLogger('bot-route', 'silent'),
      authService: h.service,
    });
    const post = (phoneE164: string) =>
      app.inject({
        method: 'POST',
        url: '/user/api/v1/local-padel/auth/bot/attempts',
        headers: { 'idempotency-key': 'phone-first-test-start-key-01' },
        payload: {
          provider: 'TELEGRAM',
          phoneE164,
          acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
        },
      });
    expect((await post('invalid')).statusCode).toBe(400);
    const response = await post(phone);
    expect(response.statusCode).toBe(200);
    expect(h.messages).toHaveLength(1);
    expect(Object.keys(response.json<object>()).sort()).toEqual([
      'attemptId',
      'botUrl',
      'expiresAt',
      'maxBotUrl',
      'presenceCode',
    ]);
    expect(response.body).not.toContain(phone);
    expect(response.body).not.toContain(existingUser.id);
    await app.close();
  });

  it('requires the CUP token and never exposes a session to the internal bot call', async () => {
    const h = createHarness({ phoneOwner: existingUser });
    const app = await buildAppWithActiveSession({
      config: botConfig(),
      logger: createLogger('bot-auth-route-test', 'silent'),
      authService: h.service,
    });
    const started = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/auth/bot/attempts',
      headers: { 'idempotency-key': 'route-start-key-at-least-24-chars' },
      payload: {
        provider: 'TELEGRAM',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      },
    });
    expect(started.statusCode, started.body).toBe(200);
    const body = started.json<{
      attemptId: string;
      botUrl: string;
      presenceCode: string;
      expiresAt: string;
    }>();
    expect(body).not.toHaveProperty('browserSecret');
    expect(body.botUrl).toContain('https://t.me/synthetic_padelhub_bot?start=auth_');
    expect(new URL(body.botUrl).searchParams.get('start')).toBe(
      `auth_${body.attemptId}_${body.presenceCode}`,
    );
    const attemptCookie = started.cookies.find((cookie) => cookie.name === 'phub_bot_auth');
    expect(attemptCookie).toBeDefined();
    expect(attemptCookie?.httpOnly).toBe(true);
    expect(attemptCookie?.path).toBe('/user/api/v1/local-padel/auth/bot');

    const forbidden = await app.inject({
      method: 'POST',
      url: `/lk/integrations/v1/auth/bot-attempts/${body.attemptId}/presence`,
      payload: {
        tenantKey: 'local-padel',
        provider: 'TELEGRAM',
        providerSubject: subject,
        presenceCode: body.presenceCode,
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const tokenHeaders = {
      'x-cup-bot-auth-token': 'synthetic-bot-auth-cup-token-at-least-32-characters',
    };
    const presence = await app.inject({
      method: 'POST',
      url: `/lk/integrations/v1/auth/bot-attempts/${body.attemptId}/presence`,
      headers: tokenHeaders,
      payload: {
        tenantKey: 'local-padel',
        provider: 'TELEGRAM',
        providerSubject: subject,
        providerDisplayName: 'Игрок из Telegram',
        presenceCode: body.presenceCode,
      },
    });
    expect(presence.statusCode, presence.body).toBe(200);
    const phoneResponse = await app.inject({
      method: 'POST',
      url: `/lk/integrations/v1/auth/bot-attempts/${body.attemptId}/phone`,
      headers: tokenHeaders,
      payload: {
        tenantKey: 'local-padel',
        provider: 'TELEGRAM',
        providerSubject: subject,
        phoneE164: phone,
      },
    });
    expect(phoneResponse.statusCode, phoneResponse.body).toBe(200);
    expect(phoneResponse.json()).toMatchObject({ state: 'APPROVED' });
    expect(phoneResponse.body).not.toContain(existingUser.id);

    const cookie = `${attemptCookie!.name}=${attemptCookie!.value}`;
    const { returnToken, completionCode } = phoneResponse.json<{
      returnToken: string;
      completionCode: string;
    }>();
    for (const payload of [{}, { returnToken, completionCode }, { returnToken: 'bad' }]) {
      const bad = await app.inject({
        method: 'POST',
        url: `/user/api/v1/local-padel/auth/bot/attempts/${body.attemptId}/complete`,
        headers: { 'idempotency-key': 'reject-empty-complete-12345', cookie },
        payload,
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.cookies).toHaveLength(0);
    }
    expect(h.createRefreshCalls).toBe(0);
    const completed = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/auth/bot/attempts/${body.attemptId}/complete`,
      headers: { 'idempotency-key': 'route-complete-key-at-least-24-chars', cookie },
      payload: { returnToken },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.headers['cache-control']).toContain('no-store');
    expect(completed.cookies.some((value) => value.name === 'phub_refresh')).toBe(true);
    expect(completed.json<{ user: { id: string } }>().user.id).toBe(existingUser.id);
    expect(h.createRefreshCalls).toBe(1);
    await app.close();
  });

  it('rejects status and completion without the browser cookie', async () => {
    const h = createHarness();
    const app = await buildAppWithActiveSession({
      config: botConfig(),
      logger: createLogger('bot-auth-route-test', 'silent'),
      authService: h.service,
    });
    const started = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/auth/bot/attempts',
      headers: { 'idempotency-key': 'route-start-key-2-at-least-24-chars' },
      payload: {
        provider: 'MAX',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      },
    });
    const body = started.json<{ attemptId: string }>();
    const status = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/auth/bot/attempts/${body.attemptId}`,
    });
    expect(status.statusCode).toBe(410);
    const completed = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/auth/bot/attempts/${body.attemptId}/complete`,
      headers: { 'idempotency-key': 'no-cookie-complete-key-at-least-24-chars' },
      payload: {},
    });
    expect(completed.statusCode).toBe(410);
    await app.close();
  });
});
