import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  GameRefundRepository,
  type RefundReceipt,
  type RefundRow,
} from '../../../../../packages/database/src/game-refund-repository.js';
import {
  executeGameRefund,
  inspectGameRefunds,
  listGameSaleRefunds,
  type RefundActor,
  type RefundServices,
} from './refunds.js';

const { profile, offer, attempt } = fixture;
const { stationId, tenantId, sellerId, sellerProfileId, sellerProfileVersion, acquiringRouteId } =
  profile;
const { orderId, attemptId } = attempt;
const { bookingId, gameId } = fixture.unknown.order;
const cashboxId = randomUUID(),
  merchantId = randomUUID(),
  bankId = randomUUID();
const actor = (): RefundActor => ({
  tenantId,
  actorId: randomUUID(),
  correlationId: randomUUID(),
  audience: 'admin',
});
const requester = actor(),
  decider = actor(),
  operator = actor(),
  verifier = actor();
const request = (amountMinor = 200000, expectedVersion = 4) => ({
  action: 'request',
  key: randomUUID(),
  orderId,
  body: { amountMinor, currency: 'RUB', expectedVersion, reason: 'service_adjustment' },
});
const step = (
  action: string,
  refundId: string,
  expectedVersion: number,
  add: Record<string, string> = {},
) => ({
  action,
  refundId,
  key: randomUUID(),
  body: { expectedVersion, ...add },
});
function document(refundId: string | null): RefundReceipt {
  return {
    kind: refundId ? 'refund' : 'prepayment',
    documentId: randomUUID(),
    refundId,
    state: 'issued',
    jobId: randomUUID(),
    originalId: randomUUID(),
    journal: {
      state: 'issued',
      reason: 'issued',
      review: false,
      proofId: randomUUID(),
      revision: 2,
      intentDigest: 'a'.repeat(64),
    },
  };
}
type Receipt = { aggregateId: string; version: number; payloadDigest: string; outcome: unknown };
const rows = (...r: unknown[]) => ({ rows: structuredClone(r), rowCount: r.length });

// Transaction-aware Pool double. Serialize commit boundaries, dispatch the actual
// SQL adapter and discard all staged changes on rollback. No database or provider.
function setup() {
  const {
    startsAt,
    endsAt,
    courtId,
    serviceId,
    serviceVersion,
    amountMinor,
    priceVersion,
    termsVersion,
  } = offer;
  const order = {
    tenantId,
    stationId,
    orderId,
    startsAt,
    endsAt,
    courtId,
    serviceId,
    serviceVersion,
    amountMinor,
    currency: 'RUB',
    poolVersion: 1,
    mappingVersion: 1,
    saleScope: 'NEW_SALE_PREBLOCKED',
    seller: { profile, merchantId, cashboxId },
  };
  const initial = {
    order: {
      orderId,
      gameId,
      bookingId,
      payerId: randomUUID(),
      amountMinor,
      capturedMinor: amountMinor,
      version: 4,
      contactId: fixture.create.receiptContactId,
      snapshot: { order, priceVersion, termsVersion, bookingId, gameId, contactVersion: 1 },
    },
    balance: {
      refundedMinor: 0,
      reservedMinor: 0,
      stationId,
      sellerId,
      serviceId,
      serviceVersion,
      profileId: sellerProfileId,
      profileVersion: sellerProfileVersion,
      routeId: acquiringRouteId,
    },
    attempt: {
      attemptId,
      bankId,
      amountMinor,
      state: 'captured',
      observation: { attemptId, paymentStatus: 'captured', finalDeclineEvidence: null },
    },
    refunds: [] as RefundRow[],
    docs: [document(null)],
    commands: {} as Record<string, Receipt>,
    mappings: [] as string[],
    events: [] as { type: string; aggregateId: string; aggregateVersion: number }[],
    cancellation: null as unknown,
  };
  let durable = structuredClone(initial),
    queue = Promise.resolve(),
    rollback = false,
    locked = false;
  const pool = {
    async connect() {
      let release = () => {};
      const ready = queue;
      queue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await ready;
      const db = structuredClone(durable);
      let commandKey = '';
      return {
        release() {
          locked = false;
          release();
        },
        query(query: string, p: unknown[] = []) {
          const sql = query.trim().replace(/\s+/g, ' ');
          if (
            sql === 'begin' ||
            sql === 'rollback' ||
            sql.startsWith('set local') ||
            sql.startsWith('select pg_advisory')
          )
            return rows();
          if (sql === 'commit') {
            durable = structuredClone(db);
            return rows();
          }
          if (sql.includes('set_config')) return rows();
          if (p[0] !== tenantId) return rows();
          if (sql.startsWith('select c.aggregate_id')) {
            const prior = db.commands[p.slice(1).join('/')];
            return prior ? rows(prior) : rows();
          }
          if (sql.startsWith('select order_id'))
            return db.refunds.some((f) => f.refundId === p[1]) ? rows({ orderId }) : rows();
          if (sql.startsWith('select o.id')) {
            expect(sql).toContain('for update of o');
            locked = true;
            return p[1] === orderId ? rows(db.order) : rows();
          }
          expect(locked).toBe(true);
          if (sql.startsWith('select t.id')) return rows(db.attempt);
          if (sql.startsWith('select o.refunded_minor')) return rows(db.balance);
          if (sql.startsWith('select f.id')) return rows(...db.refunds);
          if (sql.startsWith('select d.id')) return rows(...db.docs);
          if (sql.startsWith('select a.new_value decision'))
            return db.cancellation === null ? rows() : rows({ decision: db.cancellation });
          if (sql.startsWith('select id from games.sale_refunds'))
            return rows(
              ...db.refunds.filter(
                (f) => f.recordedEvidenceId === p[1] || f.verifiedEvidenceId === p[1],
              ),
            );
          if (sql.startsWith('insert into games.sale_refunds')) {
            db.refunds.push({
              refundId: p[1],
              orderId: p[2],
              attemptId: p[3],
              amountMinor: p[4],
              requestedBy: p[5],
              reason: p[6],
              state: 'requested',
              version: 1,
              recordedBy: null,
              verifiedBy: null,
              decidedBy: null,
              recordedEvidenceId: null,
              verifiedEvidenceId: null,
              claimedBy: null,
              claimDigest: null,
              recordDigest: null,
              closed: false,
            } as RefundRow);
          } else if (sql.startsWith('update games.sale_refunds')) {
            const f = db.refunds.find(
              (r) =>
                r.refundId === p[1] &&
                r.version === p[5] &&
                r.state === p[12] &&
                r.orderId === p[2] &&
                r.attemptId === p[3] &&
                r.amountMinor === p[4],
            );
            if (!f) return rows();
            Object.assign(f, {
              state: p[6],
              decidedBy: p[7],
              recordedBy: p[8],
              verifiedBy: p[9],
              recordedEvidenceId: p[10],
              verifiedEvidenceId: p[11],
              version: f.version + 1,
            });
          } else if (sql.startsWith('update games.sale_orders')) {
            if (p[1] !== orderId || p[2] !== db.order.version) return rows();
            db.order.version++;
            db.balance.reservedMinor += Number(p[3]);
            db.balance.refundedMinor += Number(p[4]);
            expect(db.balance.reservedMinor).toBeGreaterThanOrEqual(0);
            expect(db.balance.reservedMinor + db.balance.refundedMinor).toBeLessThanOrEqual(
              db.order.capturedMinor,
            );
          } else if (sql.startsWith('insert into integration.external_entity_map')) {
            if (db.mappings.includes(String(p[2]))) return rows();
            db.mappings.push(String(p[2]));
          } else if (sql.startsWith('insert into games.sale_commands')) {
            commandKey = p.slice(2, 5).join('/');
            db.commands[commandKey] = {
              payloadDigest: String(p[5]),
              aggregateId: String(p[6]),
              version: Number(p[7]),
              outcome: null,
            };
          } else if (sql.startsWith('insert into audit.audit_log')) {
            const receipt = db.commands[commandKey]!;
            receipt.outcome = p[6];
            const f = db.refunds.find((r) => r.refundId === p[4])!;
            const v = p[6] as RefundRow;
            if (p[3] === 'claimGameSaleRefund') {
              f.claimedBy = String(p[2]);
              f.claimDigest = v.claimDigest;
            }
            if (p[3] === 'recordGameSaleRefundEvidence') f.recordDigest = v.recordDigest;
            if (p[3] === 'closeGameSaleRefund') f.closed = true;
          } else if (sql.startsWith('insert into audit.outbox_events')) {
            if (rollback) throw Error('outbox unavailable');
            db.events.push(p[5] as (typeof db.events)[number]);
          } else throw Error('Unhandled query ' + sql);
          return rows({});
        },
      };
    },
  } as unknown as Pool;
  const account = { tenantId, sellerId, environment: 'test' as const, inn: '0'.repeat(10) };
  const recorded = vi.fn<(evidenceId: string) => unknown>();
  const readStatement = vi.fn<(evidenceId: string, signal: AbortSignal) => Promise<unknown>>();
  const allows = vi.fn<RefundServices['allows']>(
    (a, permission, station) =>
      a.tenantId === tenantId &&
      permission.startsWith('game_sales.refund.') &&
      station === stationId,
  );
  const services: RefundServices = {
    store: new GameRefundRepository(pool),
    allows,
    evidence: {
      recorded,
      readStatement,
      route: {
        seller: account,
        matchesPublishedInn: (p, v) =>
          p.sellerProfileId === sellerProfileId &&
          p.sellerProfileVersion === sellerProfileVersion &&
          v === account.inn,
        acquiring: {
          ...account,
          routeId: acquiringRouteId,
          merchantId,
          bank: 'alfa',
          issuesReceipts: false,
        },
        fiscal: {
          ...account,
          routeId: profile.fiscalRouteId,
          cashboxId,
          policyVersion: profile.fiscalPolicyVersion,
          directIssuance: true,
        },
      },
    },
  };
  const run = (a: RefundActor, input: unknown) => executeGameRefund(services, a, input);
  const inspect = () => inspectGameRefunds(services, verifier, orderId);
  const approval = async (req = request()) => {
    const {
      refund: { refundId },
    } = await run(requester, req);
    await run(decider, step('decide', refundId, 1, { decision: 'approve' }));
    return refundId;
  };
  const prepare = async (req = request(), lost = false) => {
    const refundId = await approval(req);
    const claim = step('claim', refundId, 2);
    expect((await run(operator, claim)).manualPermit).toBe(true);
    const recordedEvidenceId = randomUUID(),
      evidenceId = randomUUID(),
      bankRefundId = randomUUID();
    const source = {
      tenantId,
      stationId,
      orderId,
      attemptId,
      bankId,
      refundId,
      sellerId,
      merchantId,
      acquiringRouteId,
      sellerProfileId,
      sellerProfileVersion,
      amountMinor: req.body.amountMinor,
      currency: 'RUB',
      capturedMinor: amountMinor,
      refundedBeforeMinor: durable.balance.refundedMinor,
    };
    const record = {
      kind: 'manual_record',
      source,
      operatorId: operator.actorId,
      evidenceId: recordedEvidenceId,
      bankRefundId: lost ? null : bankRefundId,
      outcome: lost ? 'unknown' : 'submitted',
    };
    const statement = {
      kind: 'independent_bank_statement',
      source,
      evidenceId,
      verifiedBy: verifier.actorId,
      recordedEvidenceId,
      bankRefundId,
      outcome: 'refunded',
      totalRefundedMinor: source.refundedBeforeMinor + source.amountMinor,
      chargeback: false,
    };
    recorded.mockReturnValue(record);
    readStatement.mockImplementation(() => {
      expect(locked).toBe(false);
      return Promise.resolve(statement);
    });
    const recordCommand = step('record', refundId, 3, { evidenceId: recordedEvidenceId });
    await run(operator, recordCommand);
    return {
      refundId,
      claim,
      source,
      record,
      statement,
      recordCommand,
      verify: step('verify', refundId, 4, { evidenceId }),
    };
  };
  return {
    run,
    inspect,
    approval,
    services,
    prepare,
    allows,
    recorded,
    readStatement,
    state: () => durable,
    failOutbox: () => {
      rollback = true;
    },
  };
}
afterEach(() => vi.useRealTimers());

describe('L15 manual refunds', () => {
  it('tracks two partial bank returns independently and rejects a reused fiscal original or proof', async () => {
    const h = setup(),
      first = await h.prepare();
    await h.run(verifier, first.verify);
    const receipt = document(first.refundId);
    h.state().docs.push(receipt);
    await h.run(verifier, step('close', first.refundId, 5));
    expect((await h.inspect()).orderVersion).toBe(9);
    const second = await h.prepare(request(600000, 9));
    expect(second.source.refundedBeforeMinor).toBe(200000);
    expect(second.statement.totalRefundedMinor).toBe(800000);
    await h.run(verifier, second.verify);
    const close = step('close', second.refundId, 5);
    await expect(h.run(verifier, close)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    const next = document(second.refundId);
    for (const changed of [
      { originalId: receipt.originalId },
      { jobId: receipt.jobId },
      { journal: receipt.journal },
    ]) {
      h.state().docs[2] = { ...next, ...changed };
      await expect(h.run(verifier, close)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    }
    h.state().docs[2] = next;
    await h.run(verifier, close);
    const result = await listGameSaleRefunds(h.services, requester, orderId);
    expect(result.refunds.map((r) => r.status)).toEqual(['confirmed', 'confirmed']);
    expect(result.nextCursor).toBeNull();
    expect(result.refunds[1]).not.toHaveProperty('bankStatus');
    await expect(listGameSaleRefunds(h.services, requester, orderId, randomUUID())).rejects.toThrow(
      'SALE_VERSION_CONFLICT',
    );
    expect(h.state().mappings).toHaveLength(2);
    expect((await h.inspect()).availableMinor).toBe(0);
  });
  it('serializes competing requests and enforces the exact grant for every command', async () => {
    const h = setup(),
      req = request();
    const submissions = await Promise.allSettled([
      h.run(requester, req),
      h.run(decider, request()),
    ]);
    expect(submissions.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
    expect(h.state().balance.reservedMinor).toBe(200000);
    h.allows.mockImplementation(
      (_actor, grant, station) => grant === 'game_sales.refund.read' && station === stationId,
    );
    const [item] = (await h.inspect()).refunds;
    await expect(
      h.run(decider, step('decide', item!.refund.refundId, 1, { decision: 'approve' })),
    ).rejects.toThrow('FORBIDDEN');
    expect(h.state().refunds[0]?.state).toBe('requested');
  });
  it('reserves 2000 of 8000, refuses 7000, posts exactly once, then waits for the L13 original', async () => {
    const h = setup(),
      p = await h.prepare();
    expect(await h.inspect()).toMatchObject({
      availableMinor: 600000,
      reservedMinor: 200000,
      refundedMinor: 0,
      refunds: [{ bankOpen: true, receiptOpen: false }],
    });
    await expect(h.run(requester, request(700000, 8))).rejects.toThrow('SALE_REFUND_LIMIT');
    const bank = await h.run(verifier, p.verify);
    expect(bank.refund).toMatchObject({ status: 'pending', version: 5 });
    expect(await h.run(verifier, p.verify)).toEqual(bank);
    expect(h.readStatement).toHaveBeenCalledTimes(1);
    expect(await h.inspect()).toMatchObject({
      availableMinor: 600000,
      refundedMinor: 200000,
      reservedMinor: 0,
      refunds: [
        { bankStatus: 'confirmed', bankOpen: false, receiptOpen: true, receiptStatus: 'pending' },
      ],
    });
    await expect(h.run(requester, request(700000, 9))).rejects.toThrow('SALE_REFUND_LIMIT');
    const close = step('close', p.refundId, 5);
    await expect(h.run(verifier, close)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    const doc = document(p.refundId);
    h.state().docs.push({ ...doc, journal: null });
    await expect(h.run(verifier, close)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    h.state().docs[1] = doc;
    expect((await h.run(verifier, close)).refund).toMatchObject({
      status: 'confirmed',
      version: 6,
    });
    expect(await h.inspect()).toMatchObject({
      refunds: [{ bankOpen: false, receiptOpen: false, receiptStatus: 'issued' }],
    });
    const events = h.state().events.filter((e) => e.type === 'refund.updated');
    expect(events.map((e) => e.aggregateVersion)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.every((e) => e.aggregateId === p.refundId)).toBe(true);
    const audit = JSON.stringify([h.state().events, h.state().commands, await h.inspect()]);
    for (const secret of [
      bankId,
      p.statement.bankRefundId,
      p.statement.evidenceId,
      p.record.evidenceId,
      merchantId,
    ])
      expect(audit).not.toContain(secret);
  });
  it('requires the matching durable L14 cancellation for the full balance', async () => {
    const h = setup(),
      req = request(800000);
    req.body.reason = 'cancellation';
    const decision = {
      decisionId: req.key,
      orderId,
      bookingId,
      gameId,
      version: 4,
      outcome: 'cancelled',
      release: 'released',
      reason: 'customer_request',
      source: {
        tenantId,
        stationId,
        serviceId: offer.serviceId,
        serviceVersion: offer.serviceVersion,
        sellerId,
        sellerProfileId,
        sellerProfileVersion,
        priceVersion: offer.priceVersion,
        termsVersion: offer.termsVersion,
      },
      refund: req.body,
    };
    for (const invalid of [
      null,
      { ...decision, outcome: 'review' },
      { ...decision, release: 'retained' },
      { ...decision, source: { ...decision.source, sellerProfileVersion: 99 } },
      { ...decision, bookingId: randomUUID() },
      { ...decision, refund: { ...req.body, amountMinor: 700000 } },
    ]) {
      h.state().cancellation = invalid;
      await expect(h.run(requester, req)).rejects.toThrow('SALE_VERSION_CONFLICT');
    }
    h.state().cancellation = decision;
    for (const reason of ['service_adjustment', 'overpayment']) {
      const competing = request(1);
      competing.body.reason = reason;
      await expect(h.run(decider, competing)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    }
    expect(h.state().refunds).toEqual([]);
    expect((await h.inspect()).orderVersion).toBe(4);
    await expect(h.run(requester, { ...req, key: randomUUID() })).rejects.toThrow(
      'SALE_VERSION_CONFLICT',
    );
    const p = await h.prepare(req);
    await h.run(verifier, p.verify);
    h.state().docs.push(document(p.refundId));
    await h.run(verifier, step('close', p.refundId, 5));
    expect(await h.inspect()).toMatchObject({
      availableMinor: 0,
      refundedMinor: 800000,
      reservedMinor: 0,
    });
  });
  it('issues a single cabinet permit to competing operators and never reissues on replay', async () => {
    const h = setup(),
      refundId = await h.approval(),
      claim = step('claim', refundId, 2);
    const [a, b] = await Promise.allSettled([
      h.run(operator, claim),
      h.run(verifier, { ...claim, key: randomUUID() }),
    ]);
    expect(a).toMatchObject({ status: 'fulfilled', value: { manualPermit: true } });
    expect(b.status).toBe('rejected');
    expect((await h.run(operator, claim)).manualPermit).toBe(false);
    await expect(
      h.run(verifier, step('record', refundId, 3, { evidenceId: randomUUID() })),
    ).rejects.toThrow('FORBIDDEN');
    await expect(h.run(requester, request(200000, 7))).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    expect(h.state().refunds).toHaveLength(1);
  });
  it('recovers a lost cabinet response by statement only and keeps the reservation across timeout', async () => {
    vi.useFakeTimers();
    const h = setup(),
      p = await h.prepare(request(), true);
    h.readStatement.mockImplementationOnce(() => new Promise(() => {}));
    const pending = h.run(verifier, p.verify);
    await vi.advanceTimersByTimeAsync(3001);
    expect((await pending).refund.status).toBe('unknown');
    expect((await h.run(verifier, p.verify)).refund.status).toBe('unknown');
    expect((await h.run(operator, p.claim)).manualPermit).toBe(false);
    expect(await h.inspect()).toMatchObject({
      reservedMinor: 200000,
      refundedMinor: 0,
      refunds: [{ bankOpen: true }],
    });
    await h.run(verifier, step('verify', p.refundId, 5, { evidenceId: p.statement.evidenceId }));
    expect(h.state().mappings).toEqual([p.statement.bankRefundId]);
    expect(h.readStatement).toHaveBeenCalledTimes(2);
  });
  it('does not release unknown funds or approve and attest one’s own action', async () => {
    const h = setup(),
      req = request();
    const { refund } = await h.run(requester, req);
    expect((await h.run(requester, req)).refund).toEqual(refund);
    await expect(
      h.run(requester, { ...req, body: { ...req.body, amountMinor: 1 } }),
    ).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
    await expect(
      h.run(requester, step('decide', refund.refundId, 1, { decision: 'approve' })),
    ).rejects.toThrow('SALE_SEPARATION_REQUIRED');
    await h.run(decider, step('decide', refund.refundId, 1, { decision: 'reject' }));
    expect((await h.inspect()).availableMinor).toBe(800000);
    const p = await h.prepare(request(200000, 6));
    await expect(h.run(operator, p.verify)).rejects.toThrow('SALE_SEPARATION_REQUIRED');
    await expect(
      h.run(verifier, step('verify', p.refundId, 4, { evidenceId: p.record.evidenceId })),
    ).rejects.toThrow('SALE_SEPARATION_REQUIRED');
    await expect(
      h.run(decider, step('decide', p.refundId, 4, { decision: 'reject' })),
    ).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(h.readStatement).not.toHaveBeenCalled();
  });
  it.each([
    'merchantId',
    'attemptId',
    'bankId',
    'orderId',
    'refundId',
    'sellerId',
    'sellerProfileVersion',
    'amountMinor',
    'currency',
    'chargeback',
    'totalRefundedMinor',
    'bankRefundId',
    'recordedEvidenceId',
    'verifiedBy',
    'extra',
  ])('does not trust mismatched %s in a statement', async (field) => {
    const h = setup(),
      p = await h.prepare();
    const wrong =
      field === 'amountMinor'
        ? 199999
        : field === 'sellerProfileVersion'
          ? 4
          : field === 'currency'
            ? 'USD'
            : randomUUID();
    h.readStatement.mockResolvedValue(
      field in p.source
        ? { ...p.statement, source: { ...p.source, [field]: wrong } }
        : {
            ...p.statement,
            [field]:
              field === 'chargeback' ? true : field === 'totalRefundedMinor' ? 200001 : wrong,
          },
    );
    expect((await h.run(verifier, p.verify)).refund.status).toBe('unknown');
    expect(h.state().mappings).toEqual([]);
    expect(h.state().balance.reservedMinor).toBe(200000);
  });
  it('rechecks authority, route and stored evidence after an independent read', async () => {
    const h = setup(),
      p = await h.prepare();
    h.readStatement.mockImplementationOnce(() => {
      h.allows.mockReturnValue(false);
      return Promise.resolve(p.statement);
    });
    await expect(h.run(verifier, p.verify)).rejects.toThrow('FORBIDDEN');
    h.allows.mockReturnValue(true);
    h.readStatement.mockImplementationOnce(() => {
      h.recorded.mockReturnValue({ ...p.record, bankRefundId: randomUUID() });
      return Promise.resolve(p.statement);
    });
    await expect(h.run(verifier, p.verify)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    h.recorded.mockReturnValue(p.record);
    h.services.evidence.route.acquiring.merchantId = randomUUID();
    await expect(h.run(verifier, p.verify)).rejects.toThrow('SALE_PROFILE_INACTIVE');
    expect(h.state().balance.refundedMinor).toBe(0);
  });
  it('rejects invalid bodies, unavailable captures, other tenants, unauthorized replays and profile drift', async () => {
    const h = setup(),
      req = request();
    for (const wrong of [
      { amountMinor: 0 },
      { amountMinor: 0.1 },
      { currency: 'USD' },
      { merchantId: randomUUID() },
      { expectedVersion: 5 },
    ])
      await expect(h.run(requester, { ...req, body: { ...req.body, ...wrong } })).rejects.toThrow();
    await expect(h.run({ ...requester, tenantId: randomUUID() }, req)).rejects.toThrow('FORBIDDEN');
    h.state().attempt.state = 'unknown';
    await expect(h.run(requester, req)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
    h.state().attempt.state = 'captured';
    h.state().balance.profileVersion++;
    await expect(h.run(requester, req)).rejects.toThrow('SALE_PROFILE_INACTIVE');
    h.state().balance.profileVersion--;
    await h.run(requester, req);
    h.allows.mockReturnValue(false);
    await expect(h.run(requester, req)).rejects.toThrow('FORBIDDEN');
    await expect(h.inspect()).rejects.toThrow('FORBIDDEN');
  });
  it('rolls back on outbox failure or duplicate bank operation and never double counts two verifiers', async () => {
    const h = setup(),
      p = await h.prepare();
    h.state().mappings.push(p.statement.bankRefundId);
    await expect(h.run(verifier, p.verify)).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(h.state().balance.refundedMinor).toBe(0);
    h.state().mappings = [];
    h.failOutbox();
    await expect(h.run(verifier, p.verify)).rejects.toThrow('outbox unavailable');
    expect(h.state().mappings).toEqual([]);
    expect(h.state().balance.reservedMinor).toBe(200000);
    const k = setup(),
      q = await k.prepare();
    await Promise.all([k.run(verifier, q.verify), k.run(verifier, q.verify)]);
    expect(k.state().balance.refundedMinor).toBe(200000);
    expect(k.state().mappings).toHaveLength(1);
  });
});
