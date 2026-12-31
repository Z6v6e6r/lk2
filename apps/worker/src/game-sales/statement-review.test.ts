import { randomUUID as uid } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PilotOptions } from './pilot-cycle.js';
import { reviewLocalStatement } from './pilot-owners.js';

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
  return { options, scope, packet, read, granted, ledger, query, release, connect, review };
}

const unknown = { state: 'unknown', review: true };
const matched = {
  state: 'matched',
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
