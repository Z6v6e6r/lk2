import { createHash, randomUUID } from 'node:crypto';
import { PadlHubApiClient, createGameSalesClient } from '@phub/api-sdk';
import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { vi, it, expect, afterEach, beforeEach } from 'vitest';
import f from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  recoverPilotSale,
  type PilotRecovery,
} from '../../../../worker/src/game-sale-pilot-recovery.js';
import { inspectSaleWindow } from '../../../../worker/src/game-window-protection.js';
import { buildApp } from '../../app.js';
import type { AuthService } from '../../auth/auth-service.js';
import type { SalePilot } from './sale.js';
import { GameFactError } from '../game-service-facts.js';

const {
  tenantId,
  stationId,
  serviceId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
} = f.profile;
const { courtId, startsAt, endsAt, mappingVersion, poolVersion, evidenceId } = f.protection;
const { orderId, bookingId, gameId, amountMinor } = f.paid;
const payerId = randomUUID(),
  intervalId = randomUUID();
const window = {
  tenantId,
  stationId,
  courtId,
  intervalId,
  poolVersion,
  mappingVersion,
  startsAt,
  endsAt,
};
const search = { stationId, serviceId, day: '2030-01-16' };
const rule = {
  ...window,
  serviceId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  channel: 'lk2_web',
  contractVersion: 1,
};
const config = loadConfig({
  APP_ENV: 'ci',
  VIVA_MODE: 'mock',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: randomUUID(),
  JWT_REFRESH_SECRET: randomUUID(),
});
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-01-15T12:01:00+03:00'));
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
const original = {
  receipts: [],
  refunds: [],
  tenantId,
  payerId,
  quoteId: f.offer.quoteId,
  intervalId,
  profile: f.profile,
  gameState: 'DRAFT',
};
const ongoing = { ...f.unknown.order, paymentStatus: 'not_started', version: 1 };
type Cmd = Parameters<SalePilot['replay']>[0];
type Stored = NonNullable<Awaited<ReturnType<SalePilot['replay']>>>;
function fixture() {
  const snap = structuredClone({
    tenantId,
    payerId,
    intervalId,
    profile: f.profile,
    published: { ...f.profile },
    schedule: f.schedule,
    offer: f.offer,
    protection: f.protection,
  });
  const receipts = new Map<string, Stored>();
  let order: typeof ongoing | undefined;
  let held = false;
  const journal = (cmd: Cmd, response: unknown, fields: unknown[]) =>
    receipts.set(cmd.operation + cmd.key, {
      tenantId,
      payerId,
      response,
      stationId,
      courtId,
      gameId,
      payloadDigest: createHash('sha256').update(JSON.stringify(fields)).digest('hex'),
    });
  const port: SalePilot = {
    environment: 'test',
    binding: () => rule,
    snapshot: (_actor, target) =>
      Promise.resolve('orderId' in target ? { ...snap, orderId } : snap),
    readRights: (scope) =>
      Promise.resolve({
        scope,
        complete: true,
        observedAt: f.protection.verifiedAt,
        expiresAt: f.offer.expiresAt,
        rights: [],
      }),
    replay: (cmd) => Promise.resolve(receipts.get(cmd.operation + cmd.key) ?? null),
    hold: (cmd) => {
      held = true;
      journal(cmd, f.hold, [stationId, courtId, { quoteId: f.offer.quoteId }]);
      return Promise.resolve(f.hold);
    },
    draft: (_cmd, _f, input) => {
      if (!held || input.holdId !== f.hold.holdId) throw Error('hold');
      return Promise.resolve({ gameId });
    },
    attach: (cmd, _f, _id, input) => {
      if (input.receiptContactId !== f.create.receiptContactId) throw Error('private data');
      order = ongoing;
      journal(cmd, { orderId }, [
        gameId,
        input.holdId,
        input.quoteId,
        input.termsVersion,
        input.acceptedAmountMinor,
        input.receiptContactId,
      ]);
      return Promise.resolve({ orderId });
    },
    own: () =>
      Promise.resolve({ ...original, order, gameState: order === f.paid ? 'SCHEDULED' : 'DRAFT' }),
    preparePayment: async () => {},
    attempt: (cmd) => {
      order = f.unknown.order;
      const result = { ...f.attempt, nextAction: 'wait' as const };
      journal(cmd, result, [orderId, 1]);
      return Promise.resolve(result);
    },
  };
  return {
    port,
    snap,
    receipts,
    save: () => {
      order = f.paid;
    },
  };
}
async function open(
  port: SalePilot,
  env: typeof config.APP_ENV = 'ci',
  permitted = true,
  active = true,
) {
  const authService = {
    isAccessSessionActive: () => Promise.resolve(active),
    getUserContext: () => Promise.resolve({ tenantId, id: payerId }),
  } as unknown as AuthService;
  const pool = {
    query: (sql: string) => {
      if (!sql.includes('identity.tenants')) throw Error('unexpected query');
      return Promise.resolve({ rows: [{ id: tenantId }] });
    },
  } as unknown as Pool;
  const app = await buildApp({
    config: { ...config, APP_ENV: env },
    logger: createLogger('pilot-test', 'silent'),
    pool,
    authService,
    gameSalePilot: port,
  });
  apps.push(app);
  const token = await new SignJWT({
    tenants: [tenantId],
    roles: ['client'],
    permissions: permitted ? ['games.play'] : [],
    sid: randomUUID(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject(payerId)
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    expect(url.origin).toBe('https://test.invalid');
    expect(url.pathname.startsWith('/user/api/v1/sandbox/game-sales/')).toBe(true);
    const response = await app.inject({
      url: url.pathname + url.search,
      method: req.method === 'GET' ? 'GET' : 'POST',
      headers: Object.fromEntries(req.headers.entries()),
      ...(req.body ? { payload: await req.text() } : {}),
    });
    expect(response.headers['cache-control']).toContain('no-store');
    return new Response(response.body, {
      status: response.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  });
  const sdk = createGameSalesClient(
    new PadlHubApiClient({
      baseUrl: 'https://test.invalid',
      tenantKey: 'sandbox',
      platform: 'web',
      appVersion: 'test',
      initialAccessToken: token,
      fetchImplementation: send,
    }),
  );
  const raw = (path: string, body?: object, key?: string) =>
    app.inject({
      method: body ? 'POST' : 'GET',
      url: '/user/api/v1/sandbox/game-sales' + path,
      headers: { authorization: 'Bearer ' + token, ...(key ? { 'idempotency-key': key } : {}) },
      ...(body ? { payload: body } : {}),
    });
  return { app, sdk, send, raw };
}
const path = '/offers?' + new URLSearchParams(search).toString();
const key = 'sale-001';
const quoted = { quoteId: f.offer.quoteId };
it('does not offer payment after the earlier hold timeout or return a checkout after revocation', async () => {
  const { port } = fixture();
  port.own = () =>
    Promise.resolve({ ...original, order: ongoing, heldUntil: f.protection.verifiedAt });
  const { sdk, raw } = await open(port);
  expect((await sdk.resume(orderId)).nextAction).toBe('contact_support');
  port.own = () => Promise.resolve({ ...original, order: ongoing, heldUntil: f.offer.expiresAt });
  port.assertActive = () => {
    throw new GameFactError('FORBIDDEN');
  };
  const res = await raw('/orders/' + orderId);
  expect(res.statusCode).toBe(403);
  expect(res.body).not.toContain(orderId);
});
it('allows organizer cancellation review after stop without leaking the decision or restarting payment', async () => {
  const { port, save } = fixture();
  save();
  port.binding = () => null;
  const cancel = vi.fn<NonNullable<SalePilot['cancel']>>(() => Promise.resolve('review'));
  port.cancel = cancel;
  const { raw, sdk } = await open(port);
  const body = { expectedVersion: f.paid.version, reason: 'customer_request' as const };
  const route = '/orders/' + orderId + '/cancellations';
  expect((await raw(route, { ...body, actorId: randomUUID() }, key)).statusCode).toBe(400);
  expect((await raw(route, body)).statusCode).toBe(400);
  expect(cancel).not.toHaveBeenCalled();
  const review = await sdk.cancel(orderId, body, key);
  expect(review).toMatchObject({
    nextAction: 'contact_support',
    order: { orderId, bookingStatus: 'review', refundStatus: 'none' },
  });
  expect(cancel.mock.calls[0]?.[0]).toMatchObject({ tenantId, userId: payerId });
  expect(cancel.mock.calls[0]?.[2]).toBe(key);
  expect(JSON.stringify(review)).not.toContain('decisionId');
  cancel.mockRejectedValueOnce(new GameFactError('FORBIDDEN'));
  expect((await raw(route, body, key)).statusCode).toBe(403);
  cancel.mockRejectedValueOnce(new GameFactError('IDEMPOTENCY_KEY_REUSED'));
  expect((await raw(route, body, key)).statusCode).toBe(409);
  port.own = () => Promise.resolve({ ...original, payerId: randomUUID(), order: f.paid });
  expect((await raw(route, body, key)).statusCode).toBe(409);
  expect(cancel).toHaveBeenCalledTimes(3);
});
const job = {
  tenantId,
  payerId,
  orderId,
  bookingId,
  gameId,
  intervalId,
  eventId: f.event.eventId,
  attemptId: f.attempt.attemptId,
  amountMinor,
  currency: 'RUB',
  schemaVersion: 1,
  environment: 'test',
  orderVersion: f.paid.version,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
};
function queue(save: () => void) {
  let delivered = false;
  const entries = new Set<string>();
  const bookings = new Set<string>();
  const worker: PilotRecovery = {
    environment: 'test',
    claim: () => Promise.resolve(delivered ? null : { ...job, delivery: 1, leaseId: randomUUID() }),
    readCapture: () => Promise.resolve({ ...job, status: 'captured', verified: true }),
    confirmOnce: (row) => {
      bookings.add(row.bookingId);
      return Promise.resolve({
        tenantId,
        payerId,
        orderId,
        bookingId,
        gameId,
        intervalId,
        eventId: job.eventId,
        attemptId: job.attemptId,
        amountMinor,
        orderVersion: 3,
        gameState: 'SCHEDULED',
        gameVersion: 2,
        bookingStatus: 'confirmed',
        paymentStatus: 'captured',
      });
    },
    projectOnce: (row) => {
      save();
      entries.add(row.eventId);
      return Promise.resolve(true);
    },
    finish: (_row, outcome) => {
      delivered = outcome === 'applied';
      return Promise.resolve(true);
    },
  };
  return { worker, entries, bookings };
}
it('uses V1 from quote to own booking, reading an unknown attempt after a restart', async () => {
  const { port, save, receipts } = fixture();
  const check = await inspectSaleWindow(
    { window, expectedVersion: 0, evidenceId, protectionMode: 'PREBLOCKED' },
    {
      tenantId,
      stationId,
      actorId: randomUUID(),
      grant: 'game_sales.protection.reconcile',
      expiresAt: f.offer.expiresAt,
      correlationId: randomUUID(),
    },
    { ...window, studioId: randomUUID(), roomId: randomUUID(), proofIds: [randomUUID()] },
    {
      window,
      evidenceId,
      observedAt: f.protection.verifiedAt,
      validUntil: f.protection.validUntil,
      lk1: 'EXCLUDED',
      lunda: 'EXCLUDED',
      desk: 'EXCLUDED',
      other: 'EXCLUDED',
    },
    { observe: () => Promise.resolve('VERIFIED') },
  );
  expect(check.state).toBe('VERIFIED');
  const { sdk, send } = await open(port);
  expect(await sdk.offers(search)).toEqual({ offers: [f.offer] });
  expect(await sdk.hold(quoted, key)).toEqual(f.hold);
  expect(await sdk.hold(quoted, key)).toEqual(f.hold);
  expect((await sdk.create(f.create, key)).nextAction).toBe('request_payment');
  expect(await sdk.attempt(orderId, { expectedVersion: 1 }, key)).toEqual(f.attempt);
  const restarted = await open(port);
  expect(await restarted.sdk.attempt(orderId, { expectedVersion: 1 }, key)).toEqual(f.attempt);
  expect(await restarted.sdk.resume(orderId)).toEqual(f.unknown);
  expect(
    (
      await restarted.raw('/orders/' + orderId + '/attempts', { expectedVersion: 2 }, randomUUID())
    ).json<{ code: string }>().code,
  ).toBe('SALE_PAYMENT_UNRESOLVED');
  expect(receipts.size).toBe(3);
  const { worker, entries, bookings } = queue(save);
  expect(await recoverPilotSale({ ...worker, readCapture: () => Promise.resolve(null) })).toBe(
    'deferred',
  );
  expect(
    await recoverPilotSale({
      ...worker,
      projectOnce: async (...a) => {
        await worker.projectOnce(...a);
        throw Error('response lost');
      },
    }),
  ).toBe('deferred');
  expect(await recoverPilotSale({ ...worker })).toBe('applied');
  expect(await recoverPilotSale(worker)).toBe('empty');
  expect([entries.size, bookings.size]).toEqual([1, 1]);
  expect(await restarted.sdk.resume(orderId)).toMatchObject({
    order: f.paid,
    nextAction: 'view_booking',
  });
  expect(send).toHaveBeenCalledTimes(5);
});
it('does not expose local sales outside test, to a revoked user or to another station', async () => {
  const { port } = fixture();
  const snapshot = vi.spyOn(port, 'snapshot');
  expect((await (await open(port, 'staging')).raw(path)).statusCode).toBe(404);
  expect((await (await open(port, 'production')).raw(path)).statusCode).toBe(404);
  expect((await (await open(port, 'ci', false)).raw(path)).statusCode).toBe(403);
  expect((await (await open(port, 'ci', true, false)).raw(path)).statusCode).toBe(401);
  const { sdk, app } = await open(port);
  expect((await app.inject('/user/api/v1/sandbox/game-sales' + path)).statusCode).toBe(401);
  expect(await sdk.offers({ ...search, stationId: randomUUID() })).toEqual({ offers: [] });
  expect(snapshot).not.toHaveBeenCalled();
});
it('fails closed on seller, contract, availability, proof, rights and repricing drift', async () => {
  const { port, snap } = fixture();
  const { raw } = await open(port);
  const request = () => raw('/holds', quoted, key);
  port.binding = () => ({ ...rule, contractVersion: 2 });
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PROFILE_INACTIVE');
  port.binding = () => rule;
  snap.published.acquiringRouteId = randomUUID();
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PROFILE_INACTIVE');
  snap.published = { ...f.profile };
  snap.schedule.poolVersion++;
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PRICE_CHANGED');
  snap.schedule.poolVersion--;
  snap.schedule.slots.push({ ...snap.schedule.slots[0]! });
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PRICE_CHANGED');
  snap.schedule.slots.pop();
  snap.protection.mappingVersion++;
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PROTECTION_UNVERIFIED');
  snap.protection.mappingVersion--;
  const read = vi.spyOn(port, 'readRights').mockResolvedValueOnce(null);
  expect((await request()).json<{ code: string }>().code).toBe('SALE_RIGHT_UNSUPPORTED');
  read.mockRestore();
  expect(
    (await raw('/orders', { ...f.create, acceptedAmountMinor: 1 }, key)).json<{ code: string }>()
      .code,
  ).toBe('SALE_PRICE_CHANGED');
  vi.setSystemTime(new Date(f.protection.validUntil));
  expect((await request()).json<{ code: string }>().code).toBe('SALE_PROTECTION_UNVERIFIED');
});
it('denies extra fields, missing keys, changed input, foreign orders and unsafe redirects', async () => {
  const { port } = fixture();
  const { raw, sdk } = await open(port);
  expect((await raw('/holds', quoted)).statusCode).toBe(400);
  expect((await raw('/holds', { ...quoted, payerId }, key)).statusCode).toBe(400);
  expect((await raw('/holds?provider=legacy', quoted, key)).statusCode).toBe(400);
  await sdk.hold(quoted, key);
  expect((await raw('/holds', { quoteId: randomUUID() }, key)).json<{ code: string }>().code).toBe(
    'IDEMPOTENCY_KEY_REUSED',
  );
  const hidden = await raw('/orders', { ...f.create, receiptContactId: randomUUID() }, key);
  expect(hidden.statusCode).toBe(503);
  expect(hidden.body).not.toContain('private data');
  await sdk.create(f.create, key);
  expect(
    (await raw('/orders/' + orderId + '/attempts', { expectedVersion: 2 }, key)).json<{
      code: string;
    }>().code,
  ).toBe('SALE_VERSION_CONFLICT');
  vi.spyOn(port, 'attempt').mockResolvedValueOnce({
    ...f.attempt,
    nextAction: 'wait',
    redirectUrl: 'https://test.invalid',
  } as typeof f.attempt & { nextAction: 'wait' });
  expect(
    (await raw('/orders/' + orderId + '/attempts', { expectedVersion: 1 }, key)).statusCode,
  ).toBe(503);
  vi.spyOn(port, 'own').mockResolvedValueOnce({
    ...original,
    payerId: randomUUID(),
    order: f.paid,
  });
  const other = await raw('/orders/' + orderId);
  expect(other.body).not.toContain(f.paid.gameId);
  expect(other.statusCode).toBe(409);
});
it('stops recovery on foreign money, unexpected confirmation and lost leases', async () => {
  const { worker, entries } = queue(() => {});
  const confirm = vi.spyOn(worker, 'confirmOnce');
  for (const change of [
    { attemptId: randomUUID() },
    { amountMinor: 1 },
    { tenantId: randomUUID() },
    { sellerId: randomUUID() },
    { verified: false },
    { acquiringRouteId: randomUUID() },
  ]) {
    expect(
      await recoverPilotSale({
        ...worker,
        readCapture: () =>
          Promise.resolve({ ...job, status: 'captured', verified: true, ...change }),
      }),
    ).toBe('review');
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(await recoverPilotSale({ ...worker, confirmOnce: () => Promise.resolve({}) })).toBe(
    'review',
  );
  expect(
    await recoverPilotSale({
      ...worker,
      claim: () => Promise.resolve({ ...job, delivery: 8, leaseId: randomUUID() }),
      readCapture: () => Promise.resolve(null),
    }),
  ).toBe('review');
  expect(
    await recoverPilotSale({
      ...worker,
      readCapture: () => Promise.resolve(null),
      finish: () => Promise.resolve(false),
    }),
  ).toBe('lost');
  expect(entries.size).toBe(0);
});
it('recovers L06 and L08 receipts after losing the response and disabling new sales', async () => {
  const { port } = fixture();
  const { raw, sdk } = await open(port);
  const originalAttach = port.attach.bind(port);
  const attach = vi.spyOn(port, 'attach').mockImplementationOnce(async (...args) => {
    await originalAttach(...args);
    throw Error('response lost');
  });
  await sdk.hold(quoted, key);
  expect((await raw('/orders', f.create, key)).statusCode).toBe(503);
  const binding = vi.spyOn(port, 'binding').mockReturnValue(null);
  expect((await sdk.create(f.create, key)).order.orderId).toBe(orderId);
  expect(await sdk.hold(quoted, key)).toEqual(f.hold);
  expect(
    (await raw('/orders', { ...f.create, acceptedAmountMinor: 1 }, key)).json<{ code: string }>()
      .code,
  ).toBe('IDEMPOTENCY_KEY_REUSED');
  expect(attach).toHaveBeenCalledTimes(1);
  binding.mockRestore();
  const attempt = vi.spyOn(port, 'attempt');
  await sdk.attempt(orderId, { expectedVersion: 1 }, key);
  port.binding = () => null;
  expect(await sdk.attempt(orderId, { expectedVersion: 1 }, key)).toEqual(f.attempt);
  expect(
    (await raw('/orders/' + orderId + '/attempts', { expectedVersion: 2 }, key)).json<{
      code: string;
    }>().code,
  ).toBe('IDEMPOTENCY_KEY_REUSED');
  expect(attempt).toHaveBeenCalledTimes(1);
});
it('does not confirm a draft on money alone or let an equal-priced quote switch owner', async () => {
  const { port } = fixture();
  const { sdk, raw } = await open(port);
  const prepare = vi.spyOn(port, 'preparePayment');
  const current = vi.spyOn(port, 'own');
  current.mockResolvedValueOnce({ ...original, order: f.paid });
  expect(await sdk.resume(orderId)).toMatchObject({
    nextAction: 'wait',
    order: { bookingStatus: 'pending', paymentStatus: 'captured' },
  });
  current.mockResolvedValueOnce({ ...original, order: f.paid, gameState: 'SCHEDULED' });
  expect(await sdk.resume(orderId)).toMatchObject({ nextAction: 'view_booking', order: f.paid });
  for (const change of [
    { profile: { ...f.profile, sellerProfileVersion: 1 } },
    { quoteId: randomUUID() },
    { intervalId: randomUUID() },
  ]) {
    current.mockResolvedValueOnce({ ...original, order: ongoing, ...change });
    expect(
      (await raw('/orders/' + orderId + '/attempts', { expectedVersion: 1 }, key)).json<{
        code: string;
      }>().code,
    ).toBe('SALE_OWNER_UNKNOWN');
  }
  expect(prepare).not.toHaveBeenCalled();
});
it('requires a separate game revision under the captured order version', async () => {
  const { worker, entries } = queue(() => {});
  for (const change of [
    { gameState: 'DRAFT' },
    { orderVersion: 2 },
    { orderVersion: 4 },
    { gameVersion: 0 },
  ]) {
    const stale = async (row: Parameters<typeof worker.confirmOnce>[0]) => ({
      ...((await worker.confirmOnce(row)) as object),
      ...change,
    });
    expect(await recoverPilotSale({ ...worker, confirmOnce: stale })).toBe('review');
  }
  expect(entries.size).toBe(0);
});
it('disallows a payment for any non-pristine sale, even when the booking still says pending', async () => {
  const { port } = fixture();
  const { raw, sdk } = await open(port);
  const prepare = vi.spyOn(port, 'preparePayment');
  const current = vi.spyOn(port, 'own');
  for (const change of [
    { serviceStatus: 'provided' },
    { serviceStatus: 'cancelled' },
    { refundStatus: 'pending' },
    { refundStatus: 'refunded' },
    { receiptStatus: 'issued' },
  ]) {
    current.mockResolvedValue({ ...original, order: { ...ongoing, ...change } });
    expect((await sdk.resume(orderId)).nextAction).not.toBe('request_payment');
    expect(
      (await raw('/orders/' + orderId + '/attempts', { expectedVersion: 1 }, key)).json<{
        code: string;
      }>().code,
    ).toBe('SALE_PAYMENT_UNRESOLVED');
  }
  expect(prepare).not.toHaveBeenCalled();
  current.mockResolvedValue({ ...original, order: ongoing });
  port.binding = () => null;
  expect((await sdk.resume(orderId)).nextAction).toBe('contact_support');
});
it('returns only documents and refunds belonging to this order', async () => {
  const { port } = fixture();
  const { raw, sdk } = await open(port);
  const doc = {
    documentId: randomUUID(),
    amountMinor,
    currency: 'RUB',
    status: 'issued',
    kind: 'prepayment',
  };
  const receipt = { orderId, ...doc };
  const row = {
    ...original,
    order: { ...f.paid, refundStatus: 'pending' },
    gameState: 'SCHEDULED',
    receipts: [receipt],
    refunds: [f.refund],
  };
  const current = vi.spyOn(port, 'own').mockResolvedValue(row);
  expect(await sdk.resume(orderId)).toMatchObject({
    nextAction: 'contact_support',
    receipts: [doc],
    refunds: [f.refund],
  });
  for (const change of [
    { receipts: [{ ...receipt, orderId: randomUUID() }] },
    { refunds: [{ ...f.refund, orderId: randomUUID() }] },
    { refunds: [f.refund, f.refund] },
  ]) {
    current.mockResolvedValueOnce({ ...row, ...change });
    expect((await raw('/orders/' + orderId)).statusCode).toBe(409);
  }
});
