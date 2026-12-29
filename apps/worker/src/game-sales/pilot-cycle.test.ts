import { randomUUID as uid } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import fixture from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import type {
  FiscalContext,
  FiscalDocument,
} from '../../../../packages/database/src/game-fiscal-repository.js';
import type { FiscalPolicy, GameReceipt } from './fiscal-adapter.js';
import { runGameSalePilotCycle, type PilotCycle, type PilotProgressJob } from './pilot-cycle.js';

const now = '2030-01-15T10:00:00Z',
  later = '2030-01-15T11:00:00Z';
const {
  tenantId,
  stationId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
  serviceId,
  serviceVersion,
} = fixture.profile;
const merchantId = uid(),
  cashboxId = uid(),
  actorId = uid(),
  grantId = uid(),
  payerId = uid();
const { attemptId, orderId } = fixture.attempt;
const { gameId, bookingId, amountMinor } = fixture.paid;
const identity = {
  environment: 'test' as const,
  tenantId,
  stationId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
  merchantId,
};
const scope = {
  ...identity,
  actorId,
  grantId,
  correlationId: uid(),
  day: '2030-01-15',
  expiresAt: later,
  settlementRequired: true,
};
const common = {
  ...identity,
  schemaVersion: 1 as const,
  orderId,
  attemptId,
  orderVersion: 3,
  amountMinor,
  currency: 'RUB' as const,
  eventId: uid(),
  leaseId: uid(),
  leaseUntil: later,
  delivery: 1,
};
const payment: PilotProgressJob = {
  ...common,
  kind: 'payment',
  state: 'registration_unknown',
  refundId: null,
  refundVersion: null,
};
const refund: PilotProgressJob = {
  ...common,
  kind: 'refund',
  state: 'unknown',
  eventId: uid(),
  leaseId: uid(),
  amountMinor: 200000,
  refundId: uid(),
  refundVersion: 5,
};
const booking = {
  environment: 'test',
  schemaVersion: 1,
  tenantId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
  payerId,
  orderId,
  gameId,
  bookingId,
  intervalId: uid(),
  amountMinor,
  currency: 'RUB',
  attemptId,
  orderVersion: 3,
  eventId: uid(),
};
const grant = {
  tenantId,
  stationId,
  sellerId,
  day: scope.day,
  grantId,
  active: true,
  permission: 'game_sales.reconcile',
  environment: 'test',
  expiresAt: later,
};
const report = {
  tenantId,
  sellerId,
  stationId,
  day: scope.day,
  version: 1,
  asOf: now,
  ageSeconds: 0,
  complete: true,
  rows: [{ orderId, stationId, sellerId, orderVersion: 3, reasons: ['UNKNOWN_ATTEMPT'] }],
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});
afterEach(() => vi.useRealTimers());

function setup() {
  const policy: FiscalPolicy = {
    seller: {
      profile: {
        ...fixture.profile,
        environment: 'test',
        state: 'published',
        sellerKind: 'legal_entity',
        channel: 'lk2_web',
        fiscalIssuer: 'direct',
      },
      merchantId,
      cashboxId,
    },
    approvalId: uid(),
    bankIssues: false,
    directIssues: true,
    ofdId: uid(),
    registerId: uid(),
    serviceName: 'Учебный корт',
    online: true,
    settlementAddress: 'https://test.invalid',
    ffd: '1.2',
    taxSystemCode: 1,
    vatCode: 0,
    prepayment: uid(),
    settlement: uid(),
    refundAdvance: uid(),
    refundSettled: uid(),
    protectionSeconds: 60,
  };
  const doc: FiscalDocument = {
    documentId: uid(),
    kind: 'prepayment',
    state: 'pending',
    refundId: null,
    journal: null,
    jobId: null,
    originalId: null,
  };
  const source: FiscalContext = {
    tenantId,
    orderId,
    attemptId,
    payerId,
    contactId: uid(),
    contactVersion: 1,
    amountMinor,
    capturedMinor: amountMinor,
    refundedMinor: 0,
    reservedMinor: 0,
    confirmedRefunds: 0,
    serviceStatus: 'not_provided',
    attendanceRevision: null,
    refund: null,
    settlement: null,
    prepayment: doc,
    document: doc,
    now: new Date(),
    snapshot: {
      order: {
        tenantId,
        stationId,
        orderId,
        serviceId,
        serviceVersion,
        amountMinor,
        currency: 'RUB',
        saleScope: 'NEW_SALE_PREBLOCKED',
        seller: structuredClone(policy.seller),
      },
      priceVersion: 1,
      contactVersion: 1,
    },
  };
  const ids = {
    jobId: uid(),
    originalId: uid(),
    registerId: policy.registerId,
    proofId: uid(),
    shift: 1,
    number: 1,
  };
  let saved: GameReceipt | undefined;
  const submit = vi.fn((receipt: GameReceipt) => {
    saved = receipt;
    return Promise.reject(new Error('simulated lost acknowledgement'));
  });
  const status = vi.fn(() =>
    Promise.resolve({
      jobId: ids.jobId,
      reference: doc.documentId,
      state: 'ready',
      originalId: ids.originalId,
    }),
  );
  const committed = new Set<string>();
  const deferred = new Map<string, { leaseId: string; delivery: number }>();
  const record = vi.fn<PilotCycle['progress']['recordIfCurrent']>((s, job, decision, guard) => {
    guard.assertCurrent();
    const key = s.tenantId + '/' + job.eventId;
    const prior = deferred.get(key);
    if (committed.has(key) || prior?.leaseId === job.leaseId)
      return Promise.resolve('duplicate' as const);
    if (prior && prior.delivery >= job.delivery) return Promise.resolve('stale' as const);
    if (decision.disposition === 'deferred')
      deferred.set(key, { leaseId: job.leaseId, delivery: job.delivery });
    else {
      deferred.delete(key);
      committed.add(key);
    }
    return Promise.resolve('applied' as const);
  });
  const read = vi.fn<PilotCycle['progress']['readOriginal']>((_, job) =>
    Promise.resolve({
      job,
      outcome: job.kind === 'payment' ? 'unknown' : 'verified',
      proofId: job.kind === 'payment' ? null : uid(),
    }),
  );
  const claim = vi.fn<PilotCycle['progress']['claim']>((_, kind) =>
    Promise.resolve(kind === 'payment' ? payment : refund),
  );
  const confirm = vi.fn(() =>
    Promise.resolve({
      tenantId,
      payerId,
      orderId,
      gameId,
      bookingId,
      intervalId: booking.intervalId,
      eventId: booking.eventId,
      attemptId,
      amountMinor,
      paymentStatus: 'captured',
      bookingStatus: 'confirmed',
      orderVersion: 3,
      gameVersion: 2,
      gameState: 'SCHEDULED',
    }),
  );
  const project = vi.fn(() => Promise.resolve(true));
  const finish = vi.fn(() => Promise.resolve(true));
  const put = vi.fn<PilotCycle['review']['putIfCurrent']>().mockResolvedValue('saved');
  const pending = vi
    .fn<PilotCycle['fiscal']['store']['pending']>()
    .mockResolvedValue([{ orderId, kind: 'prepayment', refundId: null }]);
  const options: PilotCycle = {
    config: { APP_ENV: 'ci', VIVA_MODE: 'mock' },
    newSalesEnabled: false,
    scope,
    allows: () => true,
    progress: { claim, readOriginal: read, recordIfCurrent: record },
    recovery: {
      environment: 'test',
      claim: () => Promise.resolve({ ...booking, leaseId: uid(), delivery: 1 }),
      readCapture: () => Promise.resolve({ ...booking, status: 'captured', verified: true }),
      confirmOnce: confirm,
      projectOnce: project,
      finish,
    },
    fiscal: {
      allows: () => true,
      registry: { lookup: () => policy, approved: () => true },
      store: {
        pending,
        transact(_s, _target, fn) {
          const { result, save } = fn(structuredClone({ ...source, now: new Date() }));
          if (save) {
            const { jobId, originalId, ...journal } = save;
            Object.assign(doc, { state: journal.state, jobId, originalId, journal });
          }
          return Promise.resolve(result);
        },
      },
      emulator: {
        submit,
        status,
        original: () => Promise.resolve({ ...ids, receipt: saved }),
        ofd: () =>
          Promise.resolve({
            originalId: ids.originalId,
            proofId: ids.proofId,
            shift: 1,
            number: 1,
            registerId: ids.registerId,
            accepted: true,
            ofdId: policy.ofdId,
          }),
      },
    },
    review: {
      current: () => Promise.resolve(grant),
      read: () => Promise.resolve({ grantId, environment: 'test', report }),
      firstSeen: () => Promise.resolve('2030-01-15T09:00:00Z'),
      putIfCurrent: put,
    },
  };
  return {
    options,
    claim,
    read,
    record,
    committed,
    deferred,
    submit,
    status,
    doc,
    confirm,
    project,
    finish,
    put,
    pending,
    source,
  };
}
describe('L18 explicit local pilot tick', () => {
  it('runs original jobs while admissions are off and recovers a lost fiscal acknowledgement without resubmission', async () => {
    const h = setup();
    const first = await runGameSalePilotCycle(h.options);
    expect(first).toMatchObject({
      state: 'complete',
      newSalesEnabled: false,
      payment: 'deferred',
      refund: 'observed',
      receipts: { unresolved: 1 },
      booking: 'applied',
      reconciliation: 'saved',
    });
    expect(h.submit).toHaveBeenCalledOnce();
    expect(h.doc.state).toBe('unknown');
    expect(h.pending.mock.calls[0]?.[1]).toBe(1);
    expect(h.claim).toHaveBeenCalledTimes(2);
    expect(h.read.mock.calls.map((c) => c[1].kind)).toEqual(['payment', 'refund']);
    expect(h.put.mock.calls[0]?.[2]).toMatchObject([
      { reason: 'UNKNOWN_ATTEMPT', assigneeRole: 'finance', blockNewSale: true },
    ]);
    vi.advanceTimersByTime(20000);
    const second = await runGameSalePilotCycle({ ...h.options, newSalesEnabled: true });
    expect(second).toMatchObject({
      payment: 'duplicate',
      refund: 'duplicate',
      receipts: { issued: 1 },
    });
    expect(h.submit).toHaveBeenCalledOnce();
    expect(h.status).toHaveBeenCalledOnce();
    expect(h.committed.size).toBe(1);
    expect(h.deferred.size).toBe(1);
    expect(h.doc.state).toBe('issued');
    for (const secret of [
      tenantId,
      payerId,
      merchantId,
      orderId,
      attemptId,
      h.doc.documentId,
      'simulated lost',
    ])
      expect(JSON.stringify([first, second])).not.toContain(secret);
  });
  it('never registers or initiates a refund, even with admissions enabled, and caps unknown deliveries', async () => {
    const h = setup();
    h.claim
      .mockResolvedValueOnce({ ...payment, delivery: 8 })
      .mockResolvedValueOnce({ ...refund, state: 'approved' });
    expect(await runGameSalePilotCycle({ ...h.options, newSalesEnabled: true })).toMatchObject({
      payment: 'review',
      refund: 'invalid',
    });
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.record.mock.calls[0]?.[2]).toEqual({ disposition: 'review', proofId: null });
  });
  it.each([
    ['production', 'mock'],
    ['staging', 'mock'],
    ['local', 'sandbox'],
    ['ci', 'live'],
  ])('rejects %s / %s before the first claim', async (APP_ENV, VIVA_MODE) => {
    const h = setup();
    expect(await runGameSalePilotCycle({ ...h.options, config: { APP_ENV, VIVA_MODE } })).toEqual({
      state: 'denied',
    });
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.pending).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });
  it('denies a missing role and rejects invalid or expired grant fields without calling their ports', async () => {
    const h = setup();
    for (const change of [
      { expiresAt: now },
      { expiresAt: '2030-02-31T12:00:00Z' },
      { sellerProfileVersion: 0 },
      { actorId: '' },
    ]) {
      expect(await runGameSalePilotCycle({ ...h.options, scope: { ...scope, ...change } })).toEqual(
        { state: 'denied' },
      );
    }
    expect(await runGameSalePilotCycle({ ...h.options, allows: () => false })).toMatchObject({
      payment: 'denied',
      refund: 'denied',
      receipts: 'denied',
      booking: 'denied',
      reconciliation: 'denied',
    });
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.pending).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });
  it('does not consume another tenant, seller, route, fiscal profile or report', async () => {
    const h = setup();
    h.claim
      .mockResolvedValueOnce({ ...payment, tenantId: uid() })
      .mockResolvedValueOnce({ ...refund, sellerId: uid() });
    h.options.recovery.claim = () =>
      Promise.resolve({ ...booking, acquiringRouteId: uid(), delivery: 1, leaseId: uid() });
    const snapshot = h.source.snapshot as { order: { seller: FiscalPolicy['seller'] } };
    snapshot.order.seller.profile = { ...snapshot.order.seller.profile, sellerId: uid() };
    h.options.review.current = () => Promise.resolve({ ...grant, tenantId: uid() });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      payment: 'denied',
      refund: 'denied',
      booking: 'denied',
      receipts: { errors: 1 },
      reconciliation: 'denied',
    });
    for (const fn of [h.read, h.record, h.confirm, h.finish, h.submit, h.put])
      expect(fn).not.toHaveBeenCalled();
    expect(h.doc.journal).toBeNull();
  });
  it('escalates over-budget jobs without another status read and leaves stale leases to their owner', async () => {
    const h = setup();
    h.claim
      .mockResolvedValueOnce({ ...payment, delivery: 9 })
      .mockResolvedValueOnce({ ...refund, delivery: 9 });
    h.record.mockResolvedValueOnce('stale');
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      payment: 'lost',
      refund: 'review',
    });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.record.mock.calls.map((call) => call[2])).toEqual(
      Array(2).fill({ disposition: 'review', proofId: null }),
    );
  });
  it('lets the trusted owner recheck the grant under lock just before committing', async () => {
    const h = setup();
    h.record.mockImplementationOnce((_scope, _job, _decision, guard) => {
      h.options.allows = (_s, role) => role !== 'payment';
      guard.assertCurrent();
      return Promise.resolve('applied' as const);
    });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      payment: 'denied',
      refund: 'observed',
    });
    expect(Array.from(h.committed)).toEqual([tenantId + '/' + refund.eventId]);
  });
  it('passes the frozen seller and tenant to the booking owner before leasing a job', async () => {
    const h = setup();
    const leased = vi.fn();
    h.options.recovery.claim = (owner, guard) => {
      expect(owner).toEqual(scope);
      expect(Object.isFrozen(owner)).toBe(true);
      h.options.allows = (_s, role) => role !== 'booking';
      guard.assertCurrent();
      leased();
      return Promise.resolve(null);
    };
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      booking: 'denied',
      refund: 'observed',
    });
    expect(leased).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
  });
  it('deduplicates deferral by lease and closes the original event only on a fresh verified observation', async () => {
    const h = setup();
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({ payment: 'deferred' });
    h.read.mockImplementation((_, job) =>
      Promise.resolve({ job, outcome: 'verified', proofId: uid() }),
    );
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({ payment: 'duplicate' });
    h.claim.mockResolvedValueOnce({ ...payment, leaseId: uid(), delivery: 2 });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({ payment: 'observed' });
    h.claim.mockResolvedValueOnce({ ...payment, leaseId: uid(), delivery: 3 });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({ payment: 'duplicate' });
    expect(h.committed.size).toBe(2);
    expect(h.deferred.size).toBe(0);
  });
  it('escalates the same event on its eighth lease and deduplicates all later deliveries', async () => {
    const h = setup();
    h.pending.mockResolvedValue([]);
    for (let delivery = 1; delivery <= 9; delivery++) {
      h.claim.mockResolvedValueOnce({ ...payment, leaseId: uid(), delivery });
      expect(await runGameSalePilotCycle(h.options)).toMatchObject({
        payment: delivery < 8 ? 'deferred' : delivery === 8 ? 'review' : 'duplicate',
      });
    }
    expect(h.committed.size).toBe(2);
    expect(h.deferred.size).toBe(0);
  });
  it('blocks a revoked booking commit after the owner has acquired its lock', async () => {
    const h = setup();
    h.options.recovery.confirmOnce = async (_job, guard) => {
      await Promise.resolve();
      h.options.allows = (_scope, role) => role !== 'booking';
      guard.assertCurrent();
      return h.confirm();
    };
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      booking: 'denied',
      refund: 'observed',
    });
    for (const write of [h.confirm, h.project, h.finish]) expect(write).not.toHaveBeenCalled();
  });
  it('requires exact evidence and a live lease before a compare-and-set', async () => {
    const h = setup();
    h.read.mockImplementationOnce((_, job) =>
      Promise.resolve({ job: { ...job, amountMinor: 1 }, outcome: 'verified', proofId: uid() }),
    );
    h.claim.mockResolvedValueOnce(payment).mockResolvedValueOnce({ ...refund, leaseUntil: now });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      payment: 'invalid',
      refund: 'denied',
    });
    expect(h.record).not.toHaveBeenCalled();
  });
  it('blocks stale writes when the grant expires during a read', async () => {
    const h = setup();
    h.read.mockImplementationOnce((_, job) => {
      vi.setSystemTime(new Date(later));
      return Promise.resolve({ job, outcome: 'unknown', proofId: null });
    });
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      payment: 'denied',
      refund: 'denied',
      booking: 'denied',
      receipts: 'denied',
      reconciliation: 'denied',
    });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.pending).not.toHaveBeenCalled();
  });
  it('times out a stuck payment read, lets independent work progress and ignores late proof', async () => {
    const h = setup();
    let done = () => {};
    h.read.mockImplementationOnce(
      (_, job) =>
        new Promise((resolve) => {
          done = () => resolve({ job, outcome: 'verified', proofId: uid() });
        }),
    );
    const task = runGameSalePilotCycle(h.options);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await task).toMatchObject({
      payment: 'timeout',
      booking: 'applied',
      refund: 'observed',
    });
    done();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.record).toHaveBeenCalledOnce();
    expect(h.record.mock.calls[0]?.[1].kind).toBe('refund');
  });
  it('checks role again at confirmation, fiscal persistence, and report delivery', async () => {
    const h = setup();
    const denied = new Set<string>();
    h.options.allows = (_scope, role) => !denied.has(role);
    h.options.recovery.readCapture = () => {
      denied.add('booking');
      return Promise.resolve({ ...booking, status: 'captured', verified: true });
    };
    h.options.fiscal.store.transact = () => {
      denied.add('fiscal');
      return Promise.reject(Error('private'));
    };
    h.options.review.firstSeen = () => {
      denied.add('review');
      return Promise.resolve('2030-01-15T09:00:00Z');
    };
    expect(await runGameSalePilotCycle(h.options)).toMatchObject({
      booking: 'denied',
      receipts: 'denied',
      reconciliation: 'denied',
    });
    for (const fn of [h.project, h.submit, h.put, h.finish, h.confirm])
      expect(fn).not.toHaveBeenCalled();
  });
  it('isolates a failed queue, propagates no payloads and deduplicates simultaneous observations at the owner', async () => {
    const h = setup();
    h.read.mockRejectedValueOnce(Error('private'));
    h.pending.mockResolvedValue([]);
    const [one, two] = await Promise.all([
      runGameSalePilotCycle(h.options),
      runGameSalePilotCycle(h.options),
    ]);
    expect(one).toMatchObject({ payment: 'retry', refund: 'observed' });
    expect(two).toMatchObject({ payment: 'deferred', refund: 'duplicate' });
    expect(h.committed.size).toBe(1);
    expect(h.deferred.size).toBe(1);
    expect(JSON.stringify([one, two])).not.toContain('private');
  });
});
