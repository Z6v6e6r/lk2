import { randomUUID as uid } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PilotOptions } from './pilot-cycle.js';
import {
  reviewLocalStatement,
  reviewLocalStatementWithTariff,
  type LocalFeeSource,
  type FeeTariff,
} from './pilot-owners.js';

function setup() {
  const owner = {
    tenantId: uid(),
    stationId: uid(),
    sellerId: uid(),
    sellerProfileId: uid(),
    sellerProfileVersion: 2,
    acquiringRouteId: uid(),
    merchantId: uid(),
    environment: 'test' as const,
    day: '2030-07-12',
  };
  const scope = {
    ...owner,
    actorId: uid(),
    correlationId: uid(),
    settlementRequired: true,
    grantId: uid(),
    expiresAt: new Date(Date.now() + 300000).toISOString(),
  };
  const fiscal = { cashboxId: uid(), fiscalRouteId: uid(), fiscalPolicyVersion: 1 };
  const order = { orderId: uid(), attemptId: uid(), bankId: uid() };
  const capture = { ...order, amountMinor: 800000, refundId: null, bankRefundId: null };
  const refund = { ...order, amountMinor: 200000, refundId: uid(), bankRefundId: uid() };
  const packet = {
    binding: { ...owner, ...fiscal },
    asOf: new Date().toISOString(),
    complete: true,
    nextCursor: null,
    total: 2,
    currency: 'RUB',
    chargeback: false,
    settled: true,
    feeMinor: 10000,
    payoutMinor: 590000,
    entries: [capture, refund],
  };
  const ledger = [refund, capture].map((entry) => ({
    ...entry,
    ...fiscal,
    valid: true,
    originalId: uid(),
    documentId: uid(),
    proofId: uid(),
    refundedMinor: 200000,
  }));
  const granted = vi.fn(() => true);
  const options: PilotOptions = {
    scope,
    newSalesEnabled: false,
    config: { APP_ENV: 'local', VIVA_MODE: 'mock' },
    allows: (s, role) => role === 'review' && s.actorId === scope.actorId && granted(),
    fiscal: {} as PilotOptions['fiscal'],
    review: {} as PilotOptions['review'],
  };
  const query = vi.fn((sql: string, args?: unknown[]) =>
    Promise.resolve({
      rows: args && sql.includes('from games.sale_orders') ? ledger : [],
    }),
  );
  const release = vi.fn();
  const connect = vi.fn(() => Promise.resolve({ query, release }));
  const pool = { connect } as unknown as Pool;
  const read = vi.fn((): Promise<unknown> => Promise.resolve(packet));
  const review = () => reviewLocalStatement(options, pool, { environment: 'test', read });
  return { options, scope, packet, read, granted, ledger, query, release, connect, review, pool };
}

const unknown = { state: 'unknown', review: true };
const matched = {
  state: 'matched',
  basis: 'arithmetic',
  captures: 1,
  refunds: 1,
  grossMinor: 800000,
  refundedMinor: 200000,
  feeMinor: 10000,
  payoutMinor: 590000,
};
afterEach(() => vi.useRealTimers());
describe('service-day bank statement and the L08/L13/L15 journals', () => {
  it('matches in any order, never sends an operation, and returns counters only', async () => {
    const s = setup();
    expect(await s.review()).toEqual(matched);
    expect(s.read).toHaveBeenCalledOnce();
    expect(s.connect).toHaveBeenCalledOnce();
    expect(s.release).toHaveBeenCalledOnce();
    const sql = s.query.mock.calls.map(([text]) => text);
    expect(sql[0]).toBe('begin isolation level repeatable read read only');
    expect(sql.at(-1)).toBe('commit');
    expect(sql.join('\n')).not.toMatch(/\b(?:insert|update|delete)\b/i);
    const scope = s.scope;
    const [select, params] = s.query.mock.calls.find(([text]) =>
      text.includes('from games.sale_orders'),
    )!;
    expect(params).toEqual([
      scope.tenantId,
      scope.stationId,
      scope.sellerId,
      scope.sellerProfileId,
      scope.sellerProfileVersion,
      scope.acquiringRouteId,
      scope.merchantId,
      scope.day,
    ]);
    for (const key of [
      'createGameOrder',
      'observeGameSaleAttempt',
      'closeGameSaleRefund',
      'receipt_original',
      'gameFiscalTransition',
      'game_payment',
      'game_refund',
      'time zone',
      'limit 5001',
    ])
      expect(select).toContain(key);
  });
  it('matches a capture with no refunds and does not invent a refund for a second document', async () => {
    const s = setup();
    s.ledger.shift();
    s.ledger[0]!.refundedMinor = 0;
    s.packet.entries.pop();
    s.packet.total = 1;
    s.packet.payoutMinor = 790000;
    expect(await s.review()).toEqual({
      ...matched,
      refunds: 0,
      refundedMinor: 0,
      payoutMinor: 790000,
    });
  });
  it('requires local test scope, grant, and a live session before even loading the statement', async () => {
    for (const alter of [
      (s: ReturnType<typeof setup>) => s.granted.mockReturnValue(false),
      (s: ReturnType<typeof setup>) => Object.assign(s.options.config, { VIVA_MODE: 'real' }),
      (s: ReturnType<typeof setup>) => Object.assign(s.options.config, { APP_ENV: 'production' }),
      (s: ReturnType<typeof setup>) => Object.assign(s.scope, { environment: 'production' }),
      (s: ReturnType<typeof setup>) =>
        Object.assign(s.scope, { expiresAt: new Date(0).toISOString() }),
    ]) {
      const s = setup();
      alter(s);
      expect(await s.review()).toEqual({ state: 'denied' });
      expect(s.read).not.toHaveBeenCalled();
      expect(s.connect).not.toHaveBeenCalled();
    }
  });
  it('discards evidence after revocation and times out a stalled reader without retrying', async () => {
    const s = setup();
    s.read.mockImplementationOnce(() => {
      s.granted.mockReturnValue(false);
      return Promise.resolve(s.packet);
    });
    expect(await s.review()).toEqual({ state: 'denied' });
    expect(s.connect).not.toHaveBeenCalled();
    vi.useFakeTimers();
    const h = setup();
    h.read.mockReturnValueOnce(new Promise(() => {}));
    const pending = h.review();
    await vi.advanceTimersByTimeAsync(5001);
    expect(await pending).toEqual(unknown);
    expect(h.connect).not.toHaveBeenCalled();
    expect(h.read).toHaveBeenCalledOnce();
  });
  it('conservatively hides failed reads and never exposes database errors or account data', async () => {
    const s = setup();
    s.read.mockRejectedValueOnce(new Error('private'));
    expect(await s.review()).toEqual(unknown);
    const p = setup();
    p.connect.mockRejectedValueOnce(new Error('private'));
    expect(await p.review()).toEqual(unknown);
    const q = setup();
    q.query.mockImplementation((sql) => {
      if (sql.includes('from games.sale_orders')) q.granted.mockReturnValue(false);
      return Promise.resolve({ rows: q.ledger });
    });
    expect(await q.review()).toEqual({ state: 'denied' });
    expect(q.release).toHaveBeenCalledOnce();
  });
  it('does not trust an incomplete, stale, future, unsettled or numerically inconsistent statement', async () => {
    for (const delta of [
      { complete: false },
      { nextCursor: 'more' },
      { total: 1 },
      { feeMinor: 10001 },
      { payoutMinor: 589999 },
      { chargeback: true },
      { settled: false },
      { currency: 'USD' },
      { extra: 'private' },
      { asOf: new Date(Date.now() + 30000).toISOString() },
      { asOf: new Date(Date.now() - 900001).toISOString() },
    ]) {
      const s = setup();
      s.read.mockResolvedValueOnce({ ...s.packet, ...delta });
      expect(await s.review()).toEqual(unknown);
    }
  });
  it('checks merchant, original seller version, cashbox, station and day even if balances match', async () => {
    for (const key of [
      'tenantId',
      'stationId',
      'sellerId',
      'sellerProfileId',
      'sellerProfileVersion',
      'merchantId',
      'acquiringRouteId',
      'cashboxId',
      'fiscalRouteId',
      'fiscalPolicyVersion',
      'day',
    ]) {
      const s = setup();
      Object.assign(s.packet.binding, {
        [key]: key.endsWith('Version') ? 3 : key === 'day' ? '2030-07-13' : uid(),
      });
      expect(await s.review()).toEqual(unknown);
    }
  });
  it('does not net missing, additional, duplicate or unverified operations', async () => {
    const changes = [
      { valid: false },
      { bankId: null },
      { documentId: null },
      { originalId: null },
      { proofId: null },
      { bankRefundId: null },
      { amountMinor: 200001 },
    ];
    for (const delta of changes) {
      const s = setup();
      Object.assign(s.ledger[0]!, delta);
      expect(await s.review()).toEqual(unknown);
    }
    for (const key of ['attemptId', 'bankId', 'orderId', 'refundId', 'bankRefundId']) {
      const s = setup();
      Object.assign(s.packet.entries[1]!, { [key]: uid() });
      expect(await s.review()).toEqual(unknown);
    }
    for (const key of ['originalId', 'proofId', 'documentId'] as const) {
      const s = setup();
      s.ledger[1]![key] = s.ledger[0]![key];
      expect(await s.review()).toEqual(unknown);
    }
    const short = setup();
    short.ledger.shift();
    expect(await short.review()).toEqual(unknown);
    const hidden = setup();
    hidden.ledger[1]!.refundedMinor = 0;
    expect(await hidden.review()).toEqual(unknown);
    const dup = setup();
    dup.packet.entries[1] = dup.packet.entries[0]!;
    expect(await dup.review()).toEqual(unknown);
    const dupe = setup();
    dupe.ledger[0] = dupe.ledger[1]!;
    expect(await dupe.review()).toEqual(unknown);
  });
});

describe('fee and payout attested independently of the statement', () => {
  function priced(alter: Partial<FeeTariff> = {}) {
    const s = setup();
    const {
      tenantId,
      stationId,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
      acquiringRouteId,
      merchantId,
    } = s.scope;
    const approved: FeeTariff = {
      environment: 'test',
      tenantId,
      stationId,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
      acquiringRouteId,
      merchantId,
      currency: 'RUB',
      tariffId: uid(),
      revision: 3,
      approvalId: uid(),
      validFrom: s.scope.day,
      validUntil: '2030-07-13',
      rateBps: 100,
      rounding: 'half_up',
      refundPolicy: 'reprice_net',
      ...alter,
    };
    const record = { complete: true, nextCursor: null, tariffs: [structuredClone(approved)] };
    const source = {
      environment: 'test',
      read: vi.fn((): Promise<unknown> => Promise.resolve(record)),
      approved: vi.fn(
        (scope, candidate) =>
          isDeepStrictEqual(scope, s.scope) && isDeepStrictEqual(candidate, approved),
      ),
    } satisfies LocalFeeSource;
    const reader = { environment: 'test' as const, read: s.read };
    const verify = (port: LocalFeeSource | null = source) =>
      reviewLocalStatementWithTariff(s.options, s.pool, reader, port);
    function values(capture: number, returned: number, fee: number) {
      s.ledger[0]!.amountMinor = s.packet.entries[1]!.amountMinor = returned;
      s.ledger[1]!.amountMinor = s.packet.entries[0]!.amountMinor = capture;
      for (const row of s.ledger) row.refundedMinor = returned;
      s.packet.feeMinor = fee;
      s.packet.payoutMinor = capture - returned - fee;
    }
    values(800000, 200000, 6000);
    return { ...s, source, reader, record, approved, verify, values };
  }
  it('distinguishes a balanced statement from a confirmed tariff, with a single read of each source', async () => {
    const s = priced();
    expect(await s.verify()).toEqual({
      ...matched,
      state: 'tariff_matched',
      basis: 'tariff',
      feeMinor: 6000,
      payoutMinor: 594000,
    });
    expect(s.source.read).toHaveBeenCalledOnce();
    expect(s.read).toHaveBeenCalledOnce();
    expect(s.connect).toHaveBeenCalledOnce();
    expect(s.release.mock.invocationCallOrder[0]).toBeLessThan(
      s.source.read.mock.invocationCallOrder[0]!,
    );
    s.packet.feeMinor++;
    s.packet.payoutMinor--;
    expect(await s.review()).toMatchObject({ state: 'matched', basis: 'arithmetic' });
    expect(await s.verify()).toEqual(unknown);
  });
  it.each([
    ['half_up', 149, 0],
    ['half_up', 150, 1],
    ['half_up', 151, 1],
    ['half_even', 150, 0],
    ['half_even', 250, 2],
    ['floor', 199, 0],
    ['floor', 200, 1],
    ['half_up', 100, 0],
  ] as const)('uses %s after returning 100 of %i', async (rounding, capture, fee) => {
    const s = priced({ rounding });
    s.values(capture, 100, fee);
    expect(await s.verify()).toMatchObject({ state: 'tariff_matched', feeMinor: fee });
  });
  it('retains the original fee only with that explicit rule and accepts exact bounds', async () => {
    const s = priced({ refundPolicy: 'retain_original' });
    expect(await s.verify()).toEqual(unknown);
    s.values(800000, 200000, 8000);
    expect(await s.verify()).toMatchObject({ state: 'tariff_matched', feeMinor: 8000 });
    for (const rateBps of [0, 10000]) {
      const t = priced({ rateBps });
      t.values(10000000, 1, rateBps ? 9999999 : 0);
      expect(await t.verify()).toMatchObject({ state: 'tariff_matched' });
    }
  });
  it('groups multiple returns by original order and never rounds the day total', async () => {
    const s = priced();
    s.values(150, 50, 2);
    const fresh = { documentId: uid(), proofId: uid(), originalId: uid() };
    const extra = { refundId: uid(), bankRefundId: uid() };
    s.packet.entries.push({ ...s.packet.entries[1]!, ...extra });
    s.ledger.push({ ...s.ledger[0]!, ...extra, ...fresh });
    for (const row of s.ledger) row.refundedMinor = 100;
    const second = { orderId: uid(), attemptId: uid(), bankId: uid(), amountMinor: 50 };
    s.packet.entries.push({ ...s.packet.entries[0]!, ...second });
    s.ledger.push({
      ...s.ledger[1]!,
      ...second,
      refundedMinor: 0,
      documentId: uid(),
      proofId: uid(),
      originalId: uid(),
    });
    s.packet.total = 4;
    expect(await s.verify()).toMatchObject({
      state: 'tariff_matched',
      captures: 2,
      refunds: 2,
      feeMinor: 2,
      payoutMinor: 98,
    });
    s.packet.feeMinor = 1;
    s.packet.payoutMinor = 99;
    expect(await s.verify()).toEqual(unknown);
  });
  it('requires an independent test source, a complete series, and a single applicable revision', async () => {
    const s = priced();
    expect(await s.verify(null)).toEqual(unknown);
    expect(await s.verify(Object.assign(s.reader, { approved: s.source.approved }))).toEqual(
      unknown,
    );
    expect(s.read).not.toHaveBeenCalled();
    const prior = {
      ...s.approved,
      revision: 2,
      approvalId: uid(),
      validFrom: '2030-06-01',
      validUntil: s.scope.day,
    };
    for (const delta of [
      { tariffs: [] },
      { complete: false },
      { nextCursor: uid() },
      { tariffs: [prior] },
      { tariffs: [s.approved, { ...prior, validUntil: '2030-07-13' }] },
      { tariffs: [s.approved, { ...prior, revision: s.approved.revision }] },
      { tariffs: [s.approved, { ...prior, approvalId: s.approved.approvalId }] },
    ]) {
      s.source.read.mockResolvedValueOnce({ ...s.record, ...delta });
      expect(await s.verify()).toEqual(unknown);
    }
    s.record.tariffs.push(prior);
    expect(await s.verify()).toMatchObject({ state: 'tariff_matched' });
  });
  it('rejects invalid dates, binding drift and unknown policies even with a permissive attestor', async () => {
    const s = priced();
    s.source.approved.mockReturnValue(true);
    for (const patch of [
      { tenantId: uid() },
      { sellerId: uid() },
      { stationId: uid() },
      { merchantId: uid() },
      { acquiringRouteId: uid() },
      { sellerProfileId: uid() },
      { sellerProfileVersion: 4 },
      { environment: 'production' },
      { currency: 'USD' },
      { validFrom: '2030-02-29' },
      { validUntil: s.scope.day },
      { validFrom: '2030-07-14' },
      { rateBps: -1 },
      { rateBps: 10001 },
      { rateBps: 99.5 },
      { rateBps: undefined },
      { rateBps: '100' },
      { revision: 0 },
      { rounding: undefined },
      { refundPolicy: 'guess' },
      { approvalId: s.approved.tariffId },
      { fixedMinor: 45 },
    ]) {
      s.source.read.mockResolvedValueOnce({ ...s.record, tariffs: [{ ...s.approved, ...patch }] });
      expect(await s.verify()).toEqual(unknown);
    }
    expect(s.source.approved).not.toHaveBeenCalled();
  });
  it('rejects substituted approval, rate or revision even when arithmetic matches', async () => {
    const s = priced();
    for (const patch of [
      { approvalId: uid() },
      { rateBps: 50 },
      { revision: 4 },
      { tariffId: uid() },
    ]) {
      if ('rateBps' in patch) s.values(800000, 200000, 3000);
      else s.values(800000, 200000, 6000);
      s.source.read.mockResolvedValueOnce({ ...s.record, tariffs: [{ ...s.approved, ...patch }] });
      expect(await s.verify()).toEqual(unknown);
    }
  });
  it('discards late or revoked evidence, hides errors and never retries a reader', async () => {
    const s = priced();
    s.source.read.mockRejectedValueOnce(new Error('private'));
    expect(await s.verify()).toEqual(unknown);
    s.source.read.mockImplementationOnce(() => {
      s.granted.mockReturnValue(false);
      return Promise.resolve(s.record);
    });
    expect(await s.verify()).toEqual({ state: 'denied' });
    expect(s.source.approved).not.toHaveBeenCalled();
    vi.useFakeTimers();
    const blocked = priced();
    blocked.source.read.mockReturnValueOnce(new Promise(() => {}));
    const job = blocked.verify();
    await vi.advanceTimersByTimeAsync(5001);
    expect(await job).toEqual(unknown);
    expect(blocked.source.read).toHaveBeenCalledOnce();
  });
});
