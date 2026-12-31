import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import fixture from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  GameFiscalRepository,
  type CorrectionBinding,
  type FiscalContext,
  type FiscalDocument,
  type FiscalScope,
  type FiscalTarget,
  type GameFiscalStore,
} from '../../../../packages/database/src/game-fiscal-repository.js';

import {
  checkPolicy,
  prepareReceipt,
  type FiscalPolicy,
  type FiscalTestPort,
  type GameReceipt,
} from './fiscal-adapter.js';
import type { CorrectionRecords } from './fiscal-correction.js';
import {
  processGameReceipt,
  runGameReceiptBatch,
  reconcileGameCorrection,
  type FiscalServices,
} from './fiscal-worker.js';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const { tenantId, stationId, sellerProfileId, sellerProfileVersion } = fixture.profile;
const merchantId = id(201),
  cashboxId = id(202),
  orderId = id(203),
  attemptId = id(204);
const scope: FiscalScope = {
  tenantId,
  stationId,
  actorId: id(205),
  sellerProfileId,
  sellerProfileVersion,
  merchantId,
  settlementRequired: true,
  correlationId: id(206),
};
const pre: FiscalTarget = { orderId, kind: 'prepayment', refundId: null };
const settlement: FiscalTarget = { ...pre, kind: 'settlement' };
const refund: FiscalTarget = { ...pre, kind: 'refund', refundId: id(207) };
const amountMinor = fixture.offer.amountMinor;
const proofId = id(208);
const document = (t: FiscalTarget): FiscalDocument => ({
  kind: t.kind,
  refundId: t.refundId,
  documentId: id(t.kind === 'prepayment' ? 301 : t.kind === 'settlement' ? 302 : 303),
  state: 'pending',
  journal: null,
  jobId: null,
  originalId: null,
});

function setup(bank = false) {
  const policy: FiscalPolicy = {
    seller: {
      profile: {
        ...fixture.profile,
        state: 'published',
        environment: 'test',
        sellerKind: 'legal_entity',
        channel: 'lk2_web',
        fiscalIssuer: bank ? 'bank' : 'direct',
      },
      merchantId,
      cashboxId,
    },
    approvalId: id(210),
    bankIssues: bank,
    directIssues: !bank,
    ofdId: id(211),
    registerId: id(212),
    serviceName: 'Тестовая аренда корта',
    online: true,
    settlementAddress: 'https://games.invalid',
    ffd: '1.2',
    taxSystemCode: 1,
    vatCode: 0,
    prepayment: id(213),
    settlement: id(214),
    refundAdvance: id(215),
    refundSettled: id(216),
    protectionSeconds: 60,
  };
  const source = {
    tenantId,
    orderId,
    attemptId,
    payerId: id(217),
    contactId: id(218),
    contactVersion: 2,
    amountMinor,
    capturedMinor: amountMinor,
    refundedMinor: 0,
    reservedMinor: 0,
    snapshot: {
      order: {
        orderId,
        tenantId,
        stationId,
        serviceId: fixture.profile.serviceId,
        serviceVersion: fixture.profile.serviceVersion,
        amountMinor,
        saleScope: 'NEW_SALE_PREBLOCKED',
        currency: 'RUB',
        seller: structuredClone(policy.seller),
      },
      priceVersion: 2,
      contactVersion: 2,
    },
    serviceStatus: 'not_provided' as FiscalContext['serviceStatus'],
    attendanceRevision: null as number | null,
    correction: null as Exclude<FiscalContext['correction'], undefined>,
    confirmedRefunds: 0,
    refund: null as FiscalContext['refund'],
  };
  const docs = new Map([[pre.kind, document(pre)]]);
  const clock = { now: new Date('2030-01-15T10:00:00Z') };
  const advance = (seconds = 20) => {
    clock.now = new Date(clock.now.getTime() + seconds * 1000);
  };
  const context = (t: FiscalTarget): FiscalContext => ({
    ...source,
    prepayment: docs.get(pre.kind) ?? null,
    settlement: docs.get(settlement.kind) ?? null,
    document: docs.get(t.kind) ?? document(t),
    now: clock.now,
  });
  const log: unknown[] = [];
  const store: GameFiscalStore = {
    pending: () => Promise.resolve([pre]),
    transact(_s, t, decide) {
      const ctx = structuredClone(context(t));
      const { save, result, correction } = decide(ctx);
      if (correction) {
        if (!source.correction || save) throw Error('invalid correction');
        source.correction = { ...source.correction, journal: structuredClone(correction) };
        log.push(correction);
      }
      if (save) {
        const { jobId, originalId, ...journal } = save;
        if (journal.review && !ctx.document.journal?.review) log.push('review');
        docs.set(t.kind, { ...ctx.document, jobId, originalId, journal, state: journal.state });
        log.push(journal);
      }
      return Promise.resolve(structuredClone(result));
    },
  };
  const references = new Map<string, GameReceipt>();
  const submit = vi.fn<FiscalTestPort['submit']>((receipt) => {
    references.set(receipt.reference, receipt);
    return Promise.resolve({ reference: receipt.reference, jobId: receipt.reference });
  });
  const status = vi.fn<FiscalTestPort['status']>(({ reference }) =>
    Promise.resolve({
      reference,
      jobId: reference,
      state: 'ready',
      originalId: reference,
    }),
  );
  const original = vi.fn<FiscalTestPort['original']>((originalId) =>
    Promise.resolve({
      originalId,
      jobId: originalId,
      registerId: policy.registerId,
      proofId,
      receipt: references.get(originalId),
      shift: 1,
      number: 1,
    }),
  );
  const ofd = vi.fn<FiscalTestPort['ofd']>((originalId) =>
    Promise.resolve({
      originalId,
      registerId: policy.registerId,
      proofId,
      ofdId: policy.ofdId,
      accepted: true,
      shift: 1,
      number: 1,
    }),
  );
  const services: FiscalServices = {
    store,
    allows: (s) =>
      s.actorId === scope.actorId && s.tenantId === tenantId && s.stationId === stationId,
    registry: { lookup: () => policy, approved: (candidate) => candidate.approvalId === id(210) },
    emulator: { submit, status, original, ofd },
  };
  const process = (t = pre) => processGameReceipt(services, scope, t);
  const issue = async (t = pre) => {
    await process(t);
    advance();
    expect(await process(t)).toEqual({ state: 'issued', review: false });
  };
  const confirmRefund = (n: number) => {
    source.refundedMinor = n;
    source.confirmedRefunds = n;
    source.refund = { refundId: id(207), attemptId, amountMinor: n, proofId: id(219) };
  };
  return {
    policy,
    source,
    clock,
    context,
    docs,
    log,
    services,
    submit,
    status,
    original,
    ofd,
    references,
    process,
    issue,
    advance,
    confirmRefund,
  };
}
afterEach(() => vi.useRealTimers());

async function corrected() {
  const s = setup();
  await s.issue();
  s.source.serviceStatus = 'provided';
  s.source.attendanceRevision = 1;
  const info = { shift: 1, number: 2, proofId: id(601), registerId: s.policy.registerId };
  s.original.mockImplementationOnce((originalId) =>
    Promise.resolve({
      ...info,
      jobId: originalId,
      originalId,
      receipt: s.references.get(originalId),
    }),
  );
  s.ofd.mockImplementationOnce((originalId) =>
    Promise.resolve({
      ...info,
      originalId,
      ofdId: s.policy.ofdId,
      accepted: true,
    }),
  );
  await s.issue(settlement);
  const before = structuredClone(s.docs);
  s.source.attendanceRevision = 2;
  s.source.serviceStatus = 'not_provided';
  s.source.correction = { evidenceId: id(602), recordedBy: id(603), journal: null };
  const invoice = { shift: 1, number: 3, accepted: true, correctionId: id(604) };
  const kktProofId = id(605),
    ofdProofId = id(606);
  const records = {
    environment: 'test',
    allows: vi.fn(() => true),
    kkt: vi.fn((b: CorrectionBinding) => ({ ...b, ...invoice, proofId: kktProofId })),
    ofd: vi.fn((b: CorrectionBinding) => ({ ...b, ...invoice, proofId: ofdProofId })),
    finance: vi.fn((b: CorrectionBinding) => ({
      ...b,
      correctionId: invoice.correctionId,
      kktProofId,
      ofdProofId,
      approvalId: id(607),
      approvedBy: id(608),
      approved: true,
    })),
  } satisfies CorrectionRecords;
  s.services.corrections = records;
  const reconcile = () => reconcileGameCorrection(s.services, scope, orderId);
  return { ...s, records, reconcile, before };
}
describe('SC-21 issued settlement corrections', () => {
  it('opens once in the receipt batch, closes independently, replays without another submit', async () => {
    const s = await corrected();
    s.services.store.pending = () => Promise.resolve([settlement]);
    const expected = { issued: 0, unresolved: 0, errors: 0, review: 1 };
    expect(await runGameReceiptBatch(s.services, scope, 1)).toEqual(expected);
    const started = s.source.correction?.journal;
    expect(started?.state).toBe('open');
    expect(await runGameReceiptBatch(s.services, scope, 1)).toEqual(expected);
    expect(s.records.kkt).not.toHaveBeenCalled();
    const [first, again] = await Promise.all([s.reconcile(), s.reconcile()]);
    expect(first).toEqual({ caseId: started?.binding.caseId, state: 'closed', changed: true });
    expect(again).toEqual({ ...first, changed: false });
    expect(s.records.kkt).toHaveBeenCalledTimes(1);
    expect(s.records.ofd).toHaveBeenCalledTimes(1);
    expect(s.records.finance).toHaveBeenCalledTimes(1);
    expect(await s.process(settlement)).toEqual({ state: 'issued', review: false });
    expect(s.docs).toEqual(s.before);
    expect(s.submit).toHaveBeenCalledTimes(2);
    expect(s.log.filter((row) => row && typeof row === 'object' && 'binding' in row)).toHaveLength(
      2,
    );
  });
  it('requires an L14 fact, a separate grant and prior opening before any proof lookup', async () => {
    const s = await corrected();
    s.source.correction = null;
    expect(await s.process(settlement)).toEqual({ state: 'issued', review: true });
    await expect(s.reconcile()).rejects.toThrow('FISCAL_CORRECTION_INVALID');
    delete s.services.corrections;
    await expect(s.reconcile()).rejects.toThrow('FISCAL_CORRECTION_FORBIDDEN');
    expect(s.records.kkt).not.toHaveBeenCalled();
  });
  it('does not close when authority is lost during evidence validation', async () => {
    const s = await corrected();
    expect(await s.reconcile()).toMatchObject({ state: 'open', changed: true });
    s.records.finance.mockImplementationOnce((b) => {
      s.records.allows.mockReturnValue(false);
      return s.records.finance(b);
    });
    await expect(s.reconcile()).rejects.toThrow('FISCAL_CORRECTION_FORBIDDEN');
    expect(s.source.correction?.journal?.state).toBe('open');
  });
  it.each([
    ['tenantId', id(999)],
    ['stationId', id(999)],
    ['orderId', id(999)],
    ['amountMinor', amountMinor - 1],
    ['attemptId', id(999)],
    ['sellerProfileVersion', sellerProfileVersion + 1],
    ['cashboxId', id(999)],
    ['settlementProofId', id(999)],
    ['prepaymentOriginalId', id(999)],
    ['serviceRevision', 3],
    ['evidenceId', id(999)],
    ['registerId', id(999)],
    ['ofdId', id(999)],
    ['number', 4],
    ['shift', 2],
    ['proofId', id(605)],
    ['accepted', false],
    ['correctionId', id(999)],
    ['extra', 'untrusted'],
  ] as const)('leaves mismatched OFD %s open', async (key, value) => {
    const s = await corrected();
    await s.process(settlement);
    const prior = s.source.correction?.journal;
    s.records.ofd.mockImplementationOnce((b) => ({ ...s.records.ofd(b), [key]: value }));
    expect(await s.reconcile()).toMatchObject({ state: 'open', changed: false });
    expect(s.source.correction?.journal).toEqual(prior);
    expect(s.submit).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['approvedBy', scope.actorId],
    ['approvedBy', id(603)],
    ['approvalId', id(601)],
    ['approved', false],
    ['ofdProofId', id(777)],
    ['caseId', id(777)],
  ] as const)('requires independent finance approval %s = %s', async (key, value) => {
    const s = await corrected();
    await s.reconcile();
    s.records.finance.mockImplementationOnce((b) => ({ ...s.records.finance(b), [key]: value }));
    expect(await s.reconcile()).toMatchObject({ state: 'open', changed: false });
  });
  it('preserves the case after an unavailable original and rejects stale revisions', async () => {
    const s = await corrected();
    await s.process(settlement);
    s.records.kkt.mockImplementationOnce(() => {
      throw Error('timeout');
    });
    expect(await s.reconcile()).toMatchObject({ state: 'open', changed: false });
    s.source.attendanceRevision = 4;
    await expect(s.reconcile()).rejects.toThrow('FISCAL_CORRECTION_INVALID');
    expect(s.source.correction?.journal?.state).toBe('open');
  });
  it.each([false, true])(
    'signals a second reversal once without reopening or submitting, closed=%s',
    async (closed) => {
      const s = await corrected();
      await s.process(settlement);
      const opened = s.source.correction?.journal;
      if (closed) await s.reconcile();
      const previous = s.source.correction?.journal;
      const writes: unknown[][] = [];
      let revision = 4;
      const seen = new Set<number>();
      const pool = {
        connect: () =>
          Promise.resolve({
            release: () => undefined,
            query: (query: string, values: unknown[] = []) => {
              const sql = query.trim().replace(/\s+/g, ' ');
              const result = (...rows: unknown[]) =>
                Promise.resolve({ rows, rowCount: rows.length });
              if (sql.includes('cross join lateral')) {
                expect(sql).toContain(
                  "a.new_value #>> '{binding,serviceRevision}'=v.revision::text",
                );
                expect(sql).toContain(
                  "k.operation='gameFiscalRevisionAlert' and k.aggregate_version=v.revision",
                );
                return seen.has(revision) ? result() : result(settlement);
              }
              if (sql.includes('for update of o')) return result(s.source);
              if (sql.includes('for update of d')) return result(...s.docs.values());
              if (sql.startsWith('select service_status'))
                return result({ serviceStatus: 'not_provided', attendanceRevision: revision });
              if (sql.includes('clock_timestamp() as now')) return result({ now: s.clock.now });
              if (sql.startsWith('select c.aggregate_version')) {
                const first = { revision: 1, journal: opened };
                return closed ? result(first, { revision: 2, journal: previous }) : result(first);
              }
              if (sql.startsWith('select v.correction_evidence_id'))
                return result({ recordedBy: id(609), evidenceId: id(610 + revision) });
              if (sql.startsWith('select id from games.sale_commands')) {
                expect(values).toEqual([tenantId, opened?.binding.settlementDocumentId, revision]);
                return seen.has(revision) ? result({ id: id(701) }) : result();
              }
              if (sql.startsWith('insert into games.sale_commands')) {
                expect(values[8]).toBe('gameFiscalRevisionAlert');
                seen.add(values[6] as number);
              }
              if (sql.startsWith('insert') || sql.startsWith('update')) writes.push(values);
              return result();
            },
          }),
      } as unknown as Pool;
      s.services.store = new GameFiscalRepository(pool);
      expect(await runGameReceiptBatch(s.services, scope, 1)).toMatchObject({
        review: 1,
        errors: 0,
      });
      const other = { ...scope, actorId: id(777) };
      await expect(processGameReceipt(s.services, other, settlement)).rejects.toThrow(
        'FISCAL_FORBIDDEN',
      );
      const authorized = { ...s.services, allows: (candidate: FiscalScope) => candidate === other };
      expect(await processGameReceipt(authorized, other, settlement)).toEqual({
        state: 'issued',
        review: true,
      });
      expect(await runGameReceiptBatch(s.services, scope, 1)).toMatchObject({
        review: 0,
        errors: 0,
      });
      expect(writes).toHaveLength(3);
      expect(writes[1]?.[6]).toEqual({
        state: 'review',
        caseId: opened?.binding.caseId,
        previousRevision: 2,
        serviceRevision: 4,
        evidenceId: id(614),
        recordedBy: id(609),
      });
      expect(writes[2]?.[5]).toMatchObject({
        aggregateId: opened?.binding.caseId,
        aggregateVersion: 4,
        type: 'reconciliation.required',
      });
      await expect(s.reconcile()).rejects.toThrow('FISCAL_CORRECTION_INVALID');
      revision = 6;
      expect(await runGameReceiptBatch(s.services, scope, 1)).toMatchObject({
        review: 1,
        errors: 0,
      });
      expect(writes).toHaveLength(6);
      expect(s.submit).toHaveBeenCalledTimes(2);
      expect(s.records.kkt).toHaveBeenCalledTimes(closed ? 1 : 0);
      expect(s.docs).toEqual(s.before);
    },
  );
  it('rolls back a reused correction reference under the order lock before updating any document', async () => {
    const s = await corrected();
    await s.process(settlement);
    const trace: string[] = [];
    const pool = {
      connect: () =>
        Promise.resolve({
          release: () => trace.push('release'),
          query: (query: string, values: unknown[] = []) => {
            const sql = query.trim().replace(/\s+/g, ' ');
            trace.push(sql);
            const result = (...rows: unknown[]) => Promise.resolve({ rows, rowCount: rows.length });
            if (sql.includes('for update of o')) return result(s.source);
            if (sql.includes('for update of d')) return result(...s.docs.values());
            if (sql.startsWith('select service_status'))
              return result({ serviceStatus: s.source.serviceStatus, attendanceRevision: 2 });
            if (sql.includes('clock_timestamp() as now')) return result({ now: s.clock.now });
            if (sql.startsWith('select c.aggregate_version'))
              return result({ revision: 1, journal: s.source.correction?.journal });
            if (sql.startsWith('select v.correction_evidence_id')) {
              expect(values).toEqual([tenantId, orderId, 2]);
              expect(sql).toContain("a.new_value->>'axis'='service'");
              return result({ recordedBy: id(603), evidenceId: id(602) });
            }
            if (sql.startsWith('insert into integration.external_entity_map'))
              expect(values[1]).toBe('receipt_original');
            return result();
          },
        }),
    } as unknown as Pool;
    s.services.store = new GameFiscalRepository(pool);
    await expect(s.reconcile()).rejects.toThrow('GAME_FISCAL_CONFLICT');
    expect(trace.some((q) => q.startsWith('insert into integration.external_entity_map'))).toBe(
      true,
    );
    expect(trace.some((q) => q.startsWith('update games.sale_documents'))).toBe(false);
    expect(trace.slice(-2)).toEqual(['rollback', 'release']);
  });
});

describe('L13 issuer and pinned game service', () => {
  it('accepts the same PostgreSQL instants without changing the approved policy or digest', async () => {
    const s = setup();
    const ctx = s.context(pre);
    const before = prepareReceipt(scope, ctx, s.services.registry);
    const stored = s.source.snapshot.order.seller.profile;
    stored.validFrom = '2030-01-01T00:00:00+00:00';
    stored.validUntil = '2030-02-01T03:00:00.000+03:00';
    expect(prepareReceipt(scope, s.context(pre), s.services.registry)).toEqual(before);
    expect(s.policy.seller.profile.validFrom).toBe('2030-01-01T00:00:00Z');
    await s.issue();
    expect(s.submit).toHaveBeenCalledTimes(1);
  });
  it.each([
    { validFrom: '2030-01-01T00:00:00.000001+00:00' },
    { validFrom: '2030-01-01T00:00:00.001+00:00' },
    { validUntil: '2030-02-01T00:00:00.000+03:00' },
    { validUntil: '2030-02-01T00:00:00' },
  ])('blocks changed or ambiguous seller validity %j', async (patch) => {
    const s = setup();
    Object.assign(s.source.snapshot.order.seller.profile, patch);
    expect(await s.process()).toEqual({ state: 'failed', review: true });
    expect(s.submit).not.toHaveBeenCalled();
  });
  it.each([
    [true, true],
    [false, false],
    [true, false],
  ])(
    'PH-08 blocks issuer mismatch bank=%s direct=%s before any submission',
    async (bank, direct) => {
      const s = setup();
      s.policy.bankIssues = bank;
      s.policy.directIssues = direct;
      expect(() => checkPolicy(s.services.registry, s.policy.seller)).toThrow(
        'FISCAL_TEMPLATE_BLOCKED',
      );
      expect(await s.process()).toEqual({ state: 'failed', review: true });
      expect(s.submit).not.toHaveBeenCalled();
      expect(s.status).not.toHaveBeenCalled();
    },
  );
  it.each([
    { approvalId: id(999) },
    { online: false },
    { vatCode: -1 },
    { serviceName: '' },
    { settlementAddress: 'invalid' },
  ])('blocks unapproved templates %j', async (patch) => {
    const s = setup();
    Object.assign(s.policy, patch);
    expect((await s.process()).review).toBe(true);
    expect(s.submit).not.toHaveBeenCalled();
  });
  it.each([{ merchantId: id(909) }, { cashboxId: id(910) }])(
    'rejects a changed merchant or cashbox %j',
    async (patch) => {
      const s = setup();
      Object.assign(s.policy.seller, patch);
      expect((await s.process()).state).toBe('failed');
      expect(s.submit).not.toHaveBeenCalled();
    },
  );
  it.each([{ contactVersion: 3 }, { capturedMinor: amountMinor - 1 }, { amountMinor: 1 }])(
    'requires the exact captured amount and receipt binding %j',
    async (patch) => {
      const s = setup();
      Object.assign(s.source, patch);
      expect((await s.process()).state).toBe('failed');
      expect(s.submit).not.toHaveBeenCalled();
    },
  );
  it('rejects a foreign worker and a malformed target before any lookup', async () => {
    const s = setup();
    await expect(runGameReceiptBatch(s.services, { ...scope, stationId: id(555) })).rejects.toThrow(
      'FISCAL_FORBIDDEN',
    );
    await expect(s.process({ ...pre, refundId: id(555) })).rejects.toThrow();
    expect(s.log).toHaveLength(0);
  });
  it('can only inspect a bank-issued document', async () => {
    const s = setup(true);
    const { receipt } = prepareReceipt(scope, s.context(pre), s.services.registry);
    s.references.set(receipt.reference, receipt);
    expect(await s.process()).toEqual({ state: 'issued', review: false });
    expect(s.status.mock.calls[0]?.[0]).toMatchObject({
      attemptId,
      kind: 'prepayment',
      merchantId,
      cashboxId,
    });
    expect(s.submit).not.toHaveBeenCalled();
    expect(s.status).toHaveBeenCalledTimes(1);
  });
});
describe('L13 durable reconciliation', () => {
  it('PH-09 commits one intent before enqueue, joins concurrent claims and requires a separate OFD match', async () => {
    const s = setup();
    let before = '';
    s.submit.mockImplementationOnce((receipt) => {
      before = s.docs.get('prepayment')?.journal?.reason ?? '';
      s.references.set(receipt.reference, receipt);
      return Promise.resolve({ reference: receipt.reference, jobId: receipt.reference });
    });
    await Promise.all([s.process(), s.process()]);
    expect(before).toBe('checking');
    expect(s.submit).toHaveBeenCalledTimes(1);
    expect(s.docs.get('prepayment')?.state).toBe('pending');
    s.advance();
    s.ofd.mockResolvedValueOnce(null);
    expect(await s.process()).toEqual({ state: 'unknown', review: false });
    expect(s.docs.get('prepayment')?.originalId).toBe(id(301));
    s.advance();
    expect(await s.process()).toEqual({ state: 'issued', review: false });
    s.advance();
    expect(await s.process()).toEqual({ state: 'issued', review: false });
    expect(s.original).toHaveBeenCalledTimes(2);
    expect(s.submit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(s.log)).not.toContain('games.invalid');
    expect(JSON.stringify(s.log)).not.toContain(s.source.contactId);
  });
  it('PH-10 after a timeout and expiry, unknown ID creates a single dispute, never a new POST', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.submit.mockImplementationOnce(() => new Promise(() => {}));
    const running = s.process();
    await vi.advanceTimersByTimeAsync(5001);
    expect((await running).state).toBe('unknown');
    s.advance(61);
    s.status.mockResolvedValue({ state: 'missing' });
    expect(await runGameReceiptBatch({ ...s.services }, scope, 1)).toEqual({
      issued: 0,
      unresolved: 0,
      review: 1,
      errors: 0,
    });
    s.advance(301);
    expect((await s.process()).review).toBe(true);
    expect(s.log.filter((v) => v === 'review')).toHaveLength(1);
    expect(s.submit).toHaveBeenCalledTimes(1);
    expect(s.docs.get('prepayment')?.journal).toMatchObject({
      reason: 'overdue',
      owner: 'finance',
    });
  });
  it('a delayed queue acknowledgement cannot replace a faster verified result', async () => {
    const s = setup();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    s.submit.mockImplementationOnce(async (receipt) => {
      s.references.set(receipt.reference, receipt);
      await paused;
      return { reference: receipt.reference, jobId: id(999) };
    });
    const first = s.process();
    await Promise.resolve();
    s.advance(31);
    expect((await s.process()).state).toBe('issued');
    release();
    expect((await first).state).toBe('issued');
    expect(s.docs.get('prepayment')?.jobId).toBe(id(301));
  });
  it('keeps a failed job for review and does not enqueue it on a later pass', async () => {
    const s = setup();
    await s.process();
    s.advance();
    s.status.mockResolvedValueOnce({ reference: id(301), jobId: id(301), state: 'failed' });
    expect(await s.process()).toEqual({ state: 'failed', review: true });
    s.advance(305);
    expect((await s.process()).state).toBe('issued');
    expect(s.submit).toHaveBeenCalledTimes(1);
  });
  it.each([
    { amountMinor: 1 },
    { sellerId: id(777) },
    { kind: 'settlement' },
    { originalId: id(999) },
    { line: { quantity: 2 } },
  ])('keeps an inconsistent original unresolved %j', async (patch) => {
    const s = setup();
    await s.process();
    s.advance();
    const record = s.references.get(id(301));
    s.original.mockResolvedValueOnce({
      originalId: id(301),
      jobId: id(301),
      registerId: s.policy.registerId,
      proofId,
      receipt: { ...record, ...patch },
      shift: 1,
      number: 1,
    });
    expect((await s.process()).state).toBe('unknown');
    expect(s.ofd).not.toHaveBeenCalled();
  });
  it('rejects the wrong job ID and altered template after restart', async () => {
    const s = setup();
    await s.process();
    s.advance();
    s.status.mockResolvedValueOnce({
      reference: id(301),
      jobId: id(222),
      state: 'ready',
      originalId: id(301),
    });
    expect((await s.process()).state).toBe('unknown');
    s.advance();
    s.policy.vatCode++;
    expect(await s.process()).toEqual({ state: 'failed', review: true });
    expect(s.submit).toHaveBeenCalledTimes(1);
    expect(s.original).not.toHaveBeenCalled();
  });
});
describe('L13 independent money and service facts', () => {
  it('reconciles an already submitted settlement after attendance correction and keeps the discrepancy for finance', async () => {
    const s = setup();
    await s.issue();
    s.source.attendanceRevision = 1;
    s.source.serviceStatus = 'provided';
    await s.process(settlement);
    s.source.attendanceRevision = 2;
    s.source.serviceStatus = 'not_provided';
    s.advance();
    expect(await s.process(settlement)).toEqual({ state: 'issued', review: true });
    expect(s.docs.get('settlement')?.journal).toMatchObject({ reason: 'source_changed', proofId });
    expect(s.submit).toHaveBeenCalledTimes(2);
  });
  it('excludes settlement when the approved profile requires only prepayment', async () => {
    const s = setup();
    s.policy.settlement = null;
    const exempt = { ...scope, settlementRequired: false };
    expect((await processGameReceipt(s.services, exempt, pre)).state).toBe('pending');
    await expect(processGameReceipt(s.services, exempt, settlement)).rejects.toThrow(
      'FISCAL_TEMPLATE_BLOCKED',
    );
    expect(s.submit).toHaveBeenCalledTimes(1);
  });
  it('SC-21 issues exactly one prepayment, offsets it without charging again and binds a partial refund to the settled original', async () => {
    const s = setup();
    await s.issue();
    s.source.attendanceRevision = 1;
    s.source.serviceStatus = 'provided';
    await s.issue(settlement);
    await s.process(settlement);
    s.confirmRefund(12_345);
    await s.issue(refund);
    await s.process(refund);
    expect(s.submit).toHaveBeenCalledTimes(3);
    expect(s.references.get(id(301))).toMatchObject({
      operation: 'income',
      amountMinor: 800000,
      electronicMinor: 800000,
      advanceOffsetMinor: 0,
      line: {
        quantity: 1,
        serviceId: fixture.offer.serviceId,
        unitMinor: 800000,
        method: 'full_prepayment',
      },
    });
    expect(s.references.get(id(302))).toMatchObject({
      originalId: id(301),
      electronicMinor: 0,
      advanceOffsetMinor: 800000,
      line: { quantity: 1, unitMinor: 800000, method: 'full_settlement' },
    });
    expect(s.references.get(id(303))).toMatchObject({
      originalId: id(302),
      operation: 'income_return',
      amountMinor: 12345,
      electronicMinor: 12345,
      template: s.policy.refundSettled,
      line: { totalMinor: 12345 },
    });
  });
  it('a cancelled prepayment uses the advance return template only', async () => {
    const s = setup();
    await s.issue();
    s.confirmRefund(amountMinor);
    await s.issue(refund);
    expect(s.references.get(id(303))).toMatchObject({
      template: s.policy.refundAdvance,
      originalId: id(301),
      amountMinor,
    });
  });
  it.each(['settlement-first', 'refund-first'])(
    'a blocked settlement with no intent cannot orphan an advance refund (%s)',
    async (order) => {
      const s = setup();
      await s.issue();
      s.source.serviceStatus = 'provided';
      s.source.attendanceRevision = 1;
      s.confirmRefund(amountMinor);
      if (order === 'refund-first') expect((await s.process(refund)).state).toBe('pending');
      expect(await s.process(settlement)).toEqual({ state: 'failed', review: true });
      expect(s.docs.get('settlement')?.journal).toMatchObject({
        reason: 'template_blocked',
        intentDigest: null,
      });
      if (order === 'settlement-first') expect((await s.process(refund)).state).toBe('pending');
      s.advance();
      expect(await s.process(refund)).toEqual({ state: 'issued', review: false });
      expect((await s.process(refund)).state).toBe('issued');
      expect(s.submit.mock.calls.filter(([r]) => r.kind === 'refund')).toHaveLength(1);
      expect(s.submit.mock.calls.filter(([r]) => r.kind === 'settlement')).toHaveLength(0);
      expect(s.references.get(id(303))).toMatchObject({
        originalId: id(301),
        template: s.policy.refundAdvance,
        line: { method: 'full_prepayment', totalMinor: amountMinor },
      });
      expect(s.original).toHaveBeenLastCalledWith(id(303), expect.any(AbortSignal));
    },
  );
  it('does not downgrade an actually submitted settlement to an advance refund after timeout', async () => {
    const s = setup();
    await s.issue();
    s.source.serviceStatus = 'provided';
    s.source.attendanceRevision = 1;
    s.submit.mockRejectedValueOnce(new Error('timeout'));
    expect((await s.process(settlement)).state).toBe('unknown');
    s.confirmRefund(amountMinor);
    expect(await s.process(refund)).toEqual({ state: 'failed', review: true });
    expect(s.submit.mock.calls.filter(([r]) => r.kind === 'refund')).toHaveLength(0);
  });
  it('does not settle merely because the order has been paid', async () => {
    const s = setup();
    await s.issue();
    expect((await s.process(settlement)).review).toBe(true);
    expect(s.submit).toHaveBeenCalledTimes(1);
  });
  it('denies an excess or unconfirmed refund and a missing template', async () => {
    for (const failure of ['excess', 'pending', 'missing', 'other-attempt']) {
      const s = setup();
      await s.issue();
      s.confirmRefund(1000);
      if (failure === 'excess') s.source.refundedMinor = 1;
      if (failure === 'pending') s.source.refund = null;
      if (failure === 'missing') s.policy.refundAdvance = null;
      if (failure === 'other-attempt' && s.source.refund) s.source.refund.attemptId = id(222);
      expect((await s.process(refund)).review).toBe(true);
      expect(s.submit).toHaveBeenCalledTimes(1);
    }
  });
});

describe('L13 PostgreSQL transaction boundary on a local pg double', () => {
  it('rolls back the claim if outbox persistence fails before any dispatch', async () => {
    const s = setup();
    const trace: string[] = [];
    const pool = {
      connect: () =>
        Promise.resolve({
          release: () => trace.push('release'),
          query: (query: string, parameters: unknown[] = []) => {
            const sql = query.trim().replace(/\s+/g, ' ');
            trace.push(sql);
            const result = (...rows: unknown[]) => Promise.resolve({ rows, rowCount: rows.length });
            if (sql.includes('set_config')) expect(parameters).toEqual([tenantId]);
            if (sql.includes('for update of o')) return result(s.source);
            if (sql.includes('for update of d')) return result(s.docs.get('prepayment'));
            if (sql.includes('clock_timestamp() as now')) return result({ now: s.clock.now });
            if (sql.startsWith('update games.sale_documents')) return result(1);
            if (sql.startsWith('insert into audit.outbox_events'))
              throw new Error('test outbox unavailable');
            return result();
          },
        }),
    } as unknown as Pool;
    s.services.store = new GameFiscalRepository(pool);
    await expect(s.process()).rejects.toThrow('test outbox unavailable');
    expect(trace.slice(-2)).toEqual(['rollback', 'release']);
    expect(trace.some((q) => q.startsWith('insert into games.sale_commands'))).toBe(true);
    expect(s.submit).not.toHaveBeenCalled();
  });
});
