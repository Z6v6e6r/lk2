import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  GameOrderRepository,
  type BookingContext,
  type AttemptRow,
  type OrderRow,
  type ProtectionRow,
} from '../../../../../packages/database/src/game-order-repository.js';
import type { AlfaTestPort } from '../local-payments/alfa.js';

import {
  pollGamePayments,
  receiveGamePaymentNotice,
  reconcile,
  startGameSaleAttempt,
  type ReconciliationServices,
} from './attempts.js';
import { createGameOrder, resumeGameOrder, type Actor } from './order.js';

const { create, profile, offer, hold, protection } = fixture;
const { tenantId, stationId } = profile;
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const payerId = uuid(200),
  gameId = uuid(201),
  merchantId = uuid(202),
  bankId = uuid(203);
const actor: Actor = { audience: 'user', tenantId, actorId: payerId, correlationId: uuid(204) };
const worker: Actor = { ...actor, audience: 'internal', actorId: uuid(205) };
const now = new Date(protection.verifiedAt);
const booking: BookingContext = {
  bookingId: uuid(206),
  bookingState: 'held',
  holdExpiresAt: new Date(hold.expiresAt),
  quoteExpiresAt: new Date(offer.expiresAt),
  gameId,
  gameEligible: true,
  contactId: create.receiptContactId,
  contactVersion: 2,
  payerId,
  intervalId: uuid(207),
  stationId,
  courtId: offer.courtId,
  serviceId: offer.serviceId,
  serviceVersion: offer.serviceVersion,
  startsAt: new Date(offer.startsAt),
  endsAt: new Date(offer.endsAt),
  poolVersion: 1,
  mappingVersion: 1,
  enabled: true,
  priceVersion: offer.priceVersion,
  termsVersion: 1,
  amountMinor: offer.amountMinor,
  currency: 'RUB',
  profile,
  revoked: false,
  protectionRevision: 1,
};
const proof: ProtectionRow = {
  revision: 1,
  evidenceId: protection.evidenceId,
  verifiedAt: now,
  validUntil: new Date(protection.validUntil),
  state: 'VERIFIED',
};

type Receipt = {
  aggregateId: string;
  version: number;
  payloadDigest: string;
  outcome: unknown;
  commandId: string;
};
type State = {
  booking: BookingContext;
  proof: ProtectionRow;
  order?: OrderRow;
  attempts: AttemptRow[];
  ahead: { stationId: string; profileId: string; orderId: string; attemptId: string }[];
  delayed: string[];
  receipts: Record<string, Receipt>;
  events: { type: string }[];
  inbox: string[];
  prepayments: number;
};
const result = (...rows: unknown[]) => ({ rows, rowCount: rows.length });
// A transaction-aware pg double, never a database connection. Exercise actual
// SQL call order, parameter binding, commit/rollback and restart boundaries.
function ledger() {
  let durable: State = {
    booking: structuredClone(booking),
    proof: structuredClone(proof),
    attempts: [],
    ahead: [],
    delayed: [],
    receipts: {},
    events: [],
    inbox: [],
    prepayments: 0,
  };
  const trace: string[] = [];
  let queue = Promise.resolve();
  let failEvent = '';
  let databaseTime = now;
  let afterOutbox: ((event: string, data: State) => void) | undefined;
  const pool = {
    async connect() {
      let unlock = () => {};
      const ready = queue;
      queue = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      await ready;
      let state = structuredClone(durable);
      let savepoint: State | undefined;
      function execute(query: string, p: unknown[] = []) {
        const sql = query.trim().replace(/\s+/g, ' ');
        trace.push(sql);
        if (sql === 'begin' || sql === 'rollback') return result();
        if (sql === 'savepoint sale_confirmation') {
          expect(savepoint).toBeUndefined();
          savepoint = structuredClone(state);
          return result();
        }
        if (sql === 'rollback to savepoint sale_confirmation') {
          if (!savepoint) throw Error('missing savepoint');
          state = structuredClone(savepoint);
          return result();
        }
        if (sql === 'release savepoint sale_confirmation') {
          expect(savepoint).toBeDefined();
          savepoint = undefined;
          return result();
        }
        if (sql === 'commit') {
          durable = structuredClone(state);
          return result();
        }
        if (sql.startsWith('select pg_advisory')) return result();
        expect(p[0]).toBe(tenantId);
        if (sql.includes('set_config')) return result();
        if (sql.startsWith('select u.id')) return result({ id: payerId });
        if (sql.startsWith('select c.aggregate_id')) {
          const receipt = state.receipts[p.slice(1).join('/')];
          return receipt ? result(receipt) : result();
        }
        if (sql.startsWith('select o.id'))
          return state.order?.orderId === p[1] ? result(state.order) : result();
        if (sql.startsWith('select b.id')) {
          expect(sql).toContain('for update of b,i');
          expect(sql).toContain('g.organizer_user_id=b.payer_id');
          const b = state.booking;
          return p[1] === b.gameId &&
            p[2] === b.contactId &&
            (p[3] === b.bookingId ||
              (p[4] === hold.holdId && p[5] === offer.quoteId && p[6] === payerId))
            ? result(structuredClone(b))
            : result();
        }
        if (sql.startsWith('select revision')) return result(state.proof);
        if (sql.startsWith('insert into games.sale_orders')) {
          if (state.order) return result();
          state.order = {
            orderId: String(p[1]),
            gameId: String(p[2]),
            bookingId: String(p[3]),
            payerId: String(p[5]),
            contactId: String(p[6]),
            amountMinor: Number(p[7]),
            capturedMinor: 0,
            version: 1,
            snapshot: null,
          };
          return result(1);
        }
        if (sql.startsWith('select t.id') && sql.includes('max(a.occurred_at)')) {
          expect(sql).toContain('q.station_id=$3 and q.profile_id=$4 and q.profile_version=$5');
          expect(sql).toContain("origin.new_value #>> '{order,seller,merchantId}'=$6");
          expect(p.slice(4)).toEqual([
            profile.sellerProfileVersion,
            merchantId,
            profile.sellerId,
            profile.acquiringRouteId,
          ]);
          const eligible = [
            ...state.ahead,
            ...state.attempts
              .filter((t) => !['declined', 'captured'].includes(t.state))
              .map((t) => ({
                stationId,
                profileId: profile.sellerProfileId,
                orderId: state.order?.orderId,
                attemptId: t.attemptId,
              })),
          ]
            .filter((t) => t.stationId === p[2] && t.profileId === p[3])
            .sort(
              (a, b) =>
                Number(state.delayed.includes(a.attemptId)) -
                Number(state.delayed.includes(b.attemptId)),
            );
          return result(
            ...eligible
              .slice(0, Number(p[1]))
              .map(({ orderId, attemptId }) => ({ orderId, attemptId })),
          );
        }
        if (sql.startsWith('select t.id')) {
          const t = state.attempts.find((a) =>
            p[2] ? a.attemptId === p[2] : a.state !== 'declined',
          );
          return t ? result(t) : result();
        }
        if (sql.startsWith('insert into games.sale_attempts')) {
          if (state.attempts.some((t) => t.state !== 'declined')) return result();
          state.attempts.push({
            attemptId: String(p[1]),
            state: String(p[4]),
            amountMinor: Number(p[3]),
            bankId: null,
            observation: null,
          });
          return result(1);
        }
        if (sql.startsWith('update games.sale_attempts')) {
          const t = state.attempts.find((t) => t.attemptId === p[1]);
          if (!t || ['declined', 'captured'].includes(t.state)) return result();
          t.state = String(p[3]);
          return result(1);
        }
        if (sql.startsWith('insert into integration.external_entity_map')) {
          const t = state.attempts.find((t) => t.attemptId === p[1]);
          if (!t || state.attempts.some((t) => t.bankId === p[2])) return result();
          t.bankId = String(p[2]);
          return result(1);
        }
        if (sql.startsWith('update games.sale_orders')) {
          const o = state.order;
          if (!o || o.capturedMinor || o.version !== p[2]) return result();
          o.version++;
          if (p[3]) o.capturedMinor = o.amountMinor;
          return result(1);
        }
        if (sql.startsWith('insert into games.sale_documents')) {
          state.prepayments++;
          return result(1);
        }
        if (sql.startsWith('update games.sale_bookings')) {
          expect(p[1]).toBe(state.booking.bookingId);
          if (state.booking.bookingState !== p[2]) return result();
          state.booking.bookingState = String(p[3]);
          return result(1);
        }
        if (sql.startsWith('insert into games.sale_commands')) {
          const k = p.slice(2, 5).join('/');
          if (state.receipts[k]) return result();
          state.receipts[k] = {
            aggregateId: String(p[6]),
            version: Number(p[7]),
            payloadDigest: String(p[5]),
            outcome: null,
            commandId: String(p[1]),
          };
          return result(1);
        }
        if (sql.startsWith('insert into audit.audit_log')) {
          if (sql.includes('gameSalePollFailed')) {
            state.delayed.push(String(p[2]));
            return result(1);
          }
          const receipt = Object.values(state.receipts).find((c) => c.commandId === p[1]);
          if (!receipt) return result();
          receipt.outcome = p[7];
          if (p[4] === 'game_sale_order' && state.order) state.order.snapshot = p[7];
          const attempt = state.attempts.find((t) => t.attemptId === p[5]);
          if (attempt) attempt.observation = p[7];
          return result(1);
        }
        if (sql.startsWith('insert into audit.outbox_events')) {
          if (p[2] === failEvent) throw new Error('test outbox failure');
          state.events.push(p[5] as { type: string });
          afterOutbox?.(String(p[2]), state);
          return result(1);
        }
        if (sql.startsWith('insert into audit.inbox_events')) {
          const event = String(p[1]);
          if (state.inbox.includes(event)) return result();
          state.inbox.push(event);
          return result(1);
        }
        if (sql.startsWith('select b.state'))
          return result({
            bookingState: state.booking.bookingState,
            updatedAt: now,
            paymentStatus: state.attempts.at(-1)?.state ?? 'not_started',
            receiptStatus: state.prepayments ? 'pending' : 'not_started',
            serviceStatus: 'not_provided',
            refundStatus: 'none',
          });
        throw new Error(sql);
      }
      return {
        release: unlock,
        query: (sql: string, args: unknown[]) =>
          Promise.resolve(
            sql.includes('clock_timestamp() as now')
              ? result({ now: databaseTime })
              : execute(sql, args),
          ),
      };
    },
  } as unknown as Pool;
  return {
    pool,
    trace,
    get data() {
      return durable;
    },
    afterOutbox: (event: string, at: Date, update?: (data: State) => void) => {
      afterOutbox = (type, data) => {
        if (type !== event) return;
        databaseTime = at;
        update?.(data);
      };
    },
    fail: (event: string) => {
      failEvent = event;
    },
  };
}

function setup() {
  const db = ledger();
  const account = {
    tenantId,
    sellerId: profile.sellerId,
    environment: 'test',
    inn: '0'.repeat(10),
  } as const;
  const { amountMinor: amount } = offer;
  const captured = {
    merchantId,
    orderId: bankId,
    errorCode: 0,
    amount,
    currency: 643,
    orderStatus: 2,
    actionCode: 0,
    paymentAmountInfo: {
      paymentState: 'DEPOSITED',
      totalAmount: amount,
      approvedAmount: amount,
      depositedAmount: amount,
      refundedAmount: 0,
    },
  };
  const request = vi.fn<AlfaTestPort['request']>((method) => {
    if (method === 'register.do') return Promise.reject(new Error('response lost'));
    return Promise.resolve({
      ...captured,
      orderNumber: db.data.attempts.at(-1)?.attemptId.replaceAll('-', ''),
    });
  });
  const services: ReconciliationServices = {
    pollScope: {
      stationId,
      sellerProfileId: profile.sellerProfileId,
      sellerProfileVersion: profile.sellerProfileVersion,
    },
    store: new GameOrderRepository(db.pool),
    port: {
      request,
      route: {
        seller: account,
        matchesPublishedInn: (p, value) =>
          p.sellerProfileId === profile.sellerProfileId &&
          p.sellerProfileVersion === 3 &&
          value === '0'.repeat(10),
        acquiring: {
          ...account,
          routeId: profile.acquiringRouteId,
          merchantId,
          bank: 'alfa',
          issuesReceipts: false,
        },
        fiscal: {
          ...account,
          routeId: profile.fiscalRouteId,
          cashboxId: uuid(208),
          policyVersion: profile.fiscalPolicyVersion,
          directIssuance: true,
        },
      },
    },
    verifiedContact: (_client, c) =>
      Promise.resolve(
        c.contactId === booking.contactId &&
          c.tenantId === tenantId &&
          c.version === 2 &&
          c.payerId === payerId
          ? { ...c }
          : null,
      ),
    allows: (a, scope, station) =>
      station === stationId && a.actorId === (scope === 'pay' ? payerId : worker.actorId),
    finalDeclineEvidence: () => null,
    authenticateNotice: () => null,
  };
  const make = (input: unknown = create) =>
    createGameOrder(services, actor, gameId, 'order-key', input);
  const start = (orderId: string, expectedVersion = 1, key = 'attempt-key') =>
    startGameSaleAttempt(services, actor, orderId, key, { expectedVersion });
  const running = async () => {
    const order = await make();
    const { attemptId } = await start(order.orderId);
    return { tenantId, attemptId, orderId: order.orderId };
  };
  return { db, services, make, start, running, request, captured };
}

describe('L08 transactional game payment journal', () => {
  it.each(['verifiedAt', 'validUntil'] as const)(
    'refuses PostgreSQL infinity in %s without losing a late capture',
    async (field) => {
      // The PostgreSQL driver decodes non-finite timestamptz as numbers.
      const value = field === 'verifiedAt' ? -Infinity : Infinity;
      const fresh = setup();
      Object.assign(fresh.db.data.proof, { [field]: value });
      await expect(fresh.make()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
      expect(fresh.db.data.order).toBeUndefined();
      expect(fresh.request).not.toHaveBeenCalled();

      const { db, services, running } = setup();
      const key = await running();
      Object.assign(db.data.proof, { [field]: value });
      await reconcile(services, worker, key);
      expect(await resumeGameOrder(services, actor, key.orderId)).toMatchObject({
        bookingStatus: 'review',
        paymentStatus: 'captured',
        receiptStatus: 'pending',
      });
    },
  );
  it('checks the complete isolation lifetime again at order and payment admission', async () => {
    const { db, request, make, start } = setup();
    const expiry = (ms: number) => new Date(now.getTime() + ms);
    db.data.proof.validUntil = expiry(300_001);
    await expect(make()).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    expect(db.data.order).toBeUndefined();
    expect(db.data.events).toEqual([]);

    db.data.proof.validUntil = expiry(300_000);
    const order = await make();
    const before = structuredClone(db.data.events);
    db.data.proof.validUntil = expiry(900_000);
    await expect(start(order.orderId)).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    expect(db.data.events).toEqual(before);
    expect(request).not.toHaveBeenCalled();
    db.data.proof.validUntil = expiry(60_000);
    await start(order.orderId);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('filters foreign station and seller before limit=1, rotates a broken row and reaches the next attempt after restart', async () => {
    const { services, db, running, request } = setup();
    await running();
    const broken = {
      stationId,
      profileId: profile.sellerProfileId,
      orderId: uuid(700),
      attemptId: uuid(701),
    };
    db.data.ahead = [
      { ...broken, stationId: uuid(702), attemptId: uuid(703) },
      { ...broken, profileId: uuid(704), attemptId: uuid(705) },
      broken,
    ];
    expect(await pollGamePayments(services, worker, 1)).toEqual({ processed: 0, failed: 1 });
    expect(db.data.delayed).toEqual([broken.attemptId]);
    expect(request).toHaveBeenCalledTimes(1);
    services.store = new GameOrderRepository(db.pool);
    expect(await pollGamePayments(services, worker, 1)).toEqual({ processed: 1, failed: 0 });
    expect(db.data.prepayments).toBe(1);
    expect(db.data.events.filter((e) => e.type === 'payment.captured')).toHaveLength(1);
    services.pollScope = { ...services.pollScope, stationId: uuid(702) };
    await expect(pollGamePayments(services, worker, 1)).rejects.toThrow('FORBIDDEN');
  });
  it('requires the exact L07 attestation on the transaction client even when the contact belongs to the payer', async () => {
    const { services, make, db } = setup();
    let seen = false;
    services.verifiedContact = (client, binding) => {
      seen = typeof client.query === 'function';
      return Promise.resolve({ ...binding, version: binding.version + 1 });
    };
    await expect(make()).rejects.toThrow('FORBIDDEN');
    expect(seen).toBe(true);
    expect(db.data.order).toBeUndefined();
  });
  it('keeps a completed registration pending until an independent amount-matched bank status', async () => {
    const { db, running, services, request } = setup();
    request.mockResolvedValueOnce({
      merchantId,
      orderId: bankId,
      formUrl: 'https://alfa.rbsuat.com/payment/merchants/ecom2/payment_ru.html?mdOrder=' + bankId,
    });
    const key = await running();
    expect(db.data.booking.bookingState).toBe('payment_pending');
    expect(db.data.prepayments).toBe(0);
    await reconcile(services, worker, key);
    expect(request).toHaveBeenLastCalledWith(
      'getOrderStatusExtended.do',
      { orderId: bankId },
      expect.any(AbortSignal),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(db.data.prepayments).toBe(1);
  });
  it('pins server price and seller once, rejects mismatched replays and stale versions', async () => {
    const { make, start, request, db } = setup();
    const first = await make();
    expect(await make()).toEqual(first);
    await expect(make({ ...create, termsVersion: 2 })).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
    await expect(start(first.orderId, 2)).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(db.data.order?.snapshot).toMatchObject({
      priceVersion: 2,
      termsVersion: 1,
      order: { amountMinor: offer.amountMinor, seller: { merchantId, profile } },
    });
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    { contactVersion: 3 },
    { revoked: true },
    { gameEligible: false },
    { enabled: false },
    { holdExpiresAt: now },
    { quoteExpiresAt: now },
    { bookingState: 'released' },
    { amountMinor: 1 },
    { profile: { ...profile, environment: 'production' } },
  ])('refuses invalid admission %j before writing any order', async (patch) => {
    const { db, make } = setup();
    Object.assign(db.data.booking, patch);
    await expect(make()).rejects.toThrow();
    expect(db.data.events).toEqual([]);
    expect(db.data.order).toBeUndefined();
  });
  it('rejects unverified and foreign contacts, untrusted body fields and wrong actors', async () => {
    const { services, make, db } = setup();
    await expect(make({ ...create, receiptContactId: uuid(999) })).rejects.toThrow('FORBIDDEN');
    await expect(make({ ...create, sellerId: profile.sellerId })).rejects.toThrow();
    const order = await make();
    await expect(
      resumeGameOrder(services, { ...actor, actorId: uuid(999) }, order.orderId),
    ).rejects.toThrow('FORBIDDEN');
    await expect(
      startGameSaleAttempt(services, worker, order.orderId, 'attempt-key', { expectedVersion: 1 }),
    ).rejects.toThrow('FORBIDDEN');
    await expect(pollGamePayments(services, actor)).rejects.toThrow('FORBIDDEN');
    expect(db.data.attempts).toEqual([]);
  });
  it.each([
    { revoked: true },
    { priceVersion: 3 },
    { contactVersion: 3 },
    { mappingVersion: 9 },
    { profile: { ...profile, fiscalIssuer: 'bank' } },
  ])('rechecks pinned facts before registration %j', async (patch) => {
    const { make, start, request, db } = setup();
    const { orderId } = await make();
    Object.assign(db.data.booking, patch);
    await expect(start(orderId)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('commits before dispatch, replays a lost reply after restart and captures once under competing reads', async () => {
    const { db, make, services, start, request } = setup();
    const { orderId } = await make();
    let beforeDispatch: unknown;
    request.mockImplementationOnce(() => {
      beforeDispatch = [db.trace.at(-1), db.data.attempts[0]?.state, db.data.booking.bookingState];
      return Promise.reject(new Error('timeout'));
    });
    const [one, two] = await Promise.all([start(orderId), start(orderId)]);
    expect(beforeDispatch).toEqual(['commit', 'registration_unknown', 'unknown']);
    expect(one).toEqual(two);
    expect(one.nextAction).toBe('wait');
    await expect(start(orderId, 1, 'different-key')).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    await expect(start(orderId, 2)).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
    services.store = new GameOrderRepository(db.pool);
    db.data.booking.revoked = true;
    expect(await start(orderId)).toEqual(one);
    expect(request).toHaveBeenCalledTimes(1);
    const key = { tenantId, orderId, attemptId: one.attemptId };
    await Promise.all([reconcile(services, worker, key), reconcile(services, worker, key)]);
    expect(db.data.events.filter((e) => e.type === 'payment.captured')).toHaveLength(1);
    expect(db.data.prepayments).toBe(1);
    expect(db.data.order?.capturedMinor).toBe(offer.amountMinor);
    const status = await resumeGameOrder(services, actor, orderId);
    expect(status).toMatchObject({
      paymentStatus: 'captured',
      bookingStatus: 'confirmed',
      receiptStatus: 'pending',
      serviceStatus: 'not_provided',
      refundStatus: 'none',
    });
    const redacted = JSON.stringify([status, db.data.events, db.data.receipts]);
    expect(redacted).not.toContain(bankId);
    expect(redacted).not.toContain('attempt-key');
    expect(redacted).not.toContain('"inn"');
    expect(await pollGamePayments(services, worker)).toEqual({ processed: 0, failed: 0 });
  });
  it('denies an unauthenticated callback and a foreign merchant, deduplicates verified notices and trusts bank reads only', async () => {
    const { db, running, services, request, captured } = setup();
    const key = await running();
    const notice = { ...key, merchantId, eventId: uuid(300) };
    await expect(receiveGamePaymentNotice(services, worker, notice)).rejects.toThrow('FORBIDDEN');
    services.authenticateNotice = () => ({ ...notice, merchantId: uuid(999) });
    await expect(receiveGamePaymentNotice(services, worker, notice)).rejects.toThrow('FORBIDDEN');
    services.authenticateNotice = () => notice;
    request.mockResolvedValueOnce({
      ...captured,
      orderNumber: key.attemptId.replaceAll('-', ''),
      amount: 1,
    });
    expect(await receiveGamePaymentNotice(services, worker, notice)).toEqual({ duplicate: false });
    expect(await receiveGamePaymentNotice(services, worker, notice)).toEqual({ duplicate: true });
    expect(db.data.order?.capturedMinor).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(await pollGamePayments(services, worker)).toEqual({ processed: 1, failed: 0 });
    expect(db.data.prepayments).toBe(1);
  });
  it.each(['released', 'expired', 'lost', 'extended proof'])(
    'accounts for late capture without taking capacity back (%s)',
    async (mode) => {
      const { db, services, running } = setup();
      const key = await running();
      if (mode === 'released') db.data.booking.bookingState = 'released';
      if (mode === 'expired') db.data.booking.holdExpiresAt = now;
      if (mode === 'lost') db.data.proof.state = 'LOST';
      if (mode === 'extended proof') db.data.proof.validUntil = new Date(now.getTime() + 300_001);
      await reconcile(services, worker, key);
      expect(db.data.booking.bookingState).toBe(mode === 'released' ? 'released' : 'review');
      expect(db.data.events.slice(-2).map((e) => e.type)).toEqual([
        'payment.captured',
        'reconciliation.required',
      ]);
      expect(await resumeGameOrder(services, actor, key.orderId)).toMatchObject({
        bookingStatus: 'review',
        paymentStatus: 'captured',
        receiptStatus: 'pending',
      });
    },
  );
  it('requires independent terminal evidence before a fresh attempt and keeps the old command bound to its own attempt', async () => {
    const { running, request, db, services, start, captured } = setup();
    const key = await running();
    request.mockResolvedValue({
      ...captured,
      orderNumber: key.attemptId.replaceAll('-', ''),
      orderStatus: 6,
      actionCode: 1,
      paymentAmountInfo: {
        ...captured.paymentAmountInfo,
        paymentState: 'DECLINED',
        approvedAmount: 0,
        depositedAmount: 0,
      },
    });
    expect(await reconcile(services, worker, key)).toMatchObject({
      paymentStatus: 'unknown',
      requiresReconciliation: true,
    });
    await expect(start(key.orderId, 4, 'second-key')).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    services.finalDeclineEvidence = (fact) =>
      fact.bankId === bankId && fact.attemptId === key.attemptId ? uuid(333) : null;
    expect(await reconcile(services, worker, key)).toMatchObject({
      paymentStatus: 'declined',
      requiresReconciliation: false,
    });
    const next = await start(key.orderId, Number(db.data.order?.version), 'second-key');
    expect(next.attemptId).not.toBe(key.attemptId);
    expect((await start(key.orderId)).attemptId).toBe(key.attemptId);
    expect(db.data.attempts).toHaveLength(2);
  });
  it.each(['hold', 'quote', 'coverage', 'replacement'])(
    'blocks registration when %s changes while recording the claim',
    async (mode) => {
      const { db, make, start, request } = setup();
      const { orderId } = await make();
      const end = new Date(now.getTime() + 100);
      if (mode === 'hold') db.data.booking.holdExpiresAt = end;
      if (mode === 'quote') db.data.booking.quoteExpiresAt = end;
      if (mode === 'coverage') db.data.proof.validUntil = end;
      const before = structuredClone(db.data);
      db.afterOutbox('attempt.unknown', end, (data) => {
        if (mode === 'replacement')
          data.proof = { ...data.proof, revision: 2, evidenceId: uuid(405) };
      });
      await expect(start(orderId)).rejects.toThrow(
        mode === 'hold'
          ? 'SALE_HOLD_EXPIRED'
          : mode === 'quote'
            ? 'SALE_QUOTE_EXPIRED'
            : 'SALE_PROTECTION_UNVERIFIED',
      );
      expect(request).not.toHaveBeenCalled();
      expect(db.data).toEqual(before);
    },
  );

  it.each([-1, 0, 1])(
    'keeps one capture when booking confirmation is recorded %i ms from expiry',
    async (offset) => {
      const { db, services, running, start, request } = setup();
      const key = await running();
      db.data.booking.holdExpiresAt = new Date(now.getTime() + 100);
      db.afterOutbox('booking.confirmed', new Date(now.getTime() + 100 + offset));
      await expect(reconcile(services, worker, key)).resolves.toMatchObject({
        paymentStatus: 'captured',
      });
      await reconcile(services, worker, key);
      expect((await start(key.orderId)).attemptId).toBe(key.attemptId);
      expect(db.data.booking.bookingState).toBe(offset < 0 ? 'confirmed' : 'review');
      expect(db.data.order?.capturedMinor).toBe(offer.amountMinor);
      expect(db.data.prepayments).toBe(1);
      expect(db.data.events.filter((e) => e.type === 'payment.captured')).toHaveLength(1);
      expect(db.data.events.slice(-2).map((e) => e.type)).toEqual([
        'payment.captured',
        offset < 0 ? 'booking.confirmed' : 'reconciliation.required',
      ]);
      expect(request.mock.calls.map(([method]) => method)).toEqual([
        'register.do',
        'getOrderStatusExtended.do',
        'getOrderStatusExtended.do',
      ]);
    },
  );

  it('keeps the order locked when a weaker poll arrives at the confirmation deadline', async () => {
    const { db, services, running, request } = setup();
    const key = await running();
    const end = new Date(now.getTime() + 10);
    db.data.booking.holdExpiresAt = end;
    let competing: ReturnType<typeof reconcile> | undefined;
    db.afterOutbox('booking.confirmed', end, () => {
      request.mockResolvedValue(null);
      competing = reconcile(services, worker, key);
    });
    await reconcile(services, worker, key);
    expect(competing).toBeDefined();
    await expect(competing).resolves.toMatchObject({ paymentStatus: 'captured' });
    const checkpoint = db.trace.indexOf('savepoint sale_confirmation');
    const release = db.trace.indexOf('release savepoint sale_confirmation');
    expect(checkpoint).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(checkpoint);
    const interval = db.trace.slice(checkpoint, release);
    expect(interval).toContain('rollback to savepoint sale_confirmation');
    expect(interval).not.toContain('commit');
    expect(interval).not.toContain('rollback');
    expect(interval).not.toContain('begin');
    expect(db.data.prepayments).toBe(1);
    expect(db.data.booking.bookingState).toBe('review');
    expect(db.data.events.filter((e) => e.type === 'booking.confirmed')).toHaveLength(0);
    expect(db.data.events.filter((e) => e.type === 'payment.captured')).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('rolls back both the claim and capture on outbox failure and permits only reconciliation of ambiguous payments', async () => {
    const { db, services, make, start, request } = setup();
    const { orderId } = await make();
    db.fail('attempt.unknown');
    await expect(start(orderId)).rejects.toThrow('test outbox failure');
    expect(request).not.toHaveBeenCalled();
    expect(db.data.attempts).toEqual([]);
    db.fail('booking.confirmed');
    const { attemptId } = await start(orderId);
    await expect(reconcile(services, worker, { tenantId, orderId, attemptId })).rejects.toThrow();
    expect(db.data.prepayments).toBe(0);
    expect(db.data.order?.capturedMinor).toBe(0);
    expect(db.data.attempts[0]?.bankId).toBeNull();
    expect(db.trace.filter((q) => q === 'rollback')).toHaveLength(2);
    db.fail('');
    await pollGamePayments(services, worker);
    expect(db.data.prepayments).toBe(1);
  });
});
