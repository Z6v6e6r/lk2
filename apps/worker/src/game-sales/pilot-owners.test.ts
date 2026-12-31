import { randomUUID as uid } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { PilotOptions } from './pilot-cycle.js';
import { runLocalSaleCycle, runLocalSaleWorker, type LocalSaleOwners } from './pilot-owners.js';
import type { Source, Work } from './pilot-queue-source.js';

function setup(role: Work = 'payment') {
  const tenantId = uid(),
    actorId = uid(),
    stationId = uid(),
    orderId = uid(),
    attemptId = uid(),
    evidence = uid();
  const scope: PilotOptions['scope'] = {
    tenantId,
    actorId,
    stationId,
    sellerId: uid(),
    sellerProfileId: uid(),
    sellerProfileVersion: 1,
    merchantId: uid(),
    acquiringRouteId: uid(),
    grantId: uid(),
    correlationId: uid(),
    environment: 'test',
    day: '2031-02-01',
    settlementRequired: true,
    expiresAt: new Date(Date.now() + 300000).toISOString(),
  };
  let granted = true;
  const options: PilotOptions = {
    config: { APP_ENV: 'local', VIVA_MODE: 'mock' },
    newSalesEnabled: false,
    scope,
    allows: (_scope, action) => granted && action === role,
    fiscal: {} as PilotOptions['fiscal'],
    review: {} as PilotOptions['review'],
  };
  const row: Source = {
    orderId,
    attemptId,
    orderVersion: 3,
    eventId: uid(),
    amountMinor: 40000,
    state: role === 'payment' ? 'registration_unknown' : role === 'refund' ? 'pending' : 'captured',
    refundId: role === 'refund' ? uid() : null,
    refundVersion: role === 'refund' ? 4 : null,
    bookingId: uid(),
    gameId: uid(),
    intervalId: uid(),
    payerId: uid(),
    safeCapture: role === 'booking',
    priorDelivery: 0,
    holdId: uid(),
    courtId: uid(),
  };
  const proofId = uid();
  let active = true,
    proof = true;
  const ack: unknown[][] = [];
  const verified: unknown[][] = [];
  const query = (sql: string, args: unknown[] = []) => {
    const rows: unknown[] = [];
    if (sql.includes('src.event_id "eventId"')) rows.push({ ...row });
    if (sql.includes('insert into games.sale_delivery'))
      rows.push({ leaseId: uid(), delivery: args[10], until: new Date(Date.now() + 15000) });
    if (
      sql.includes('select c.event_id "proofId"') ||
      sql.includes('select g.id from games.sale_orders')
    ) {
      verified.push(args);
      if (proof) rows.push({ proofId });
    }
    if (sql.includes('update games.sale_delivery')) {
      if (!active) return Promise.resolve({ rowCount: 0, rows });
      ack.push(args);
    }
    return Promise.resolve({ rows, rowCount: rows.length || 1 });
  };
  const connect = vi.fn(() => Promise.resolve({ query, release: vi.fn() }));
  const pool = { connect } as unknown as Pool;
  const reconcilePayment = vi.fn<LocalSaleOwners['reconcilePayment']>(() =>
    Promise.resolve({
      orderId,
      attemptId,
      paymentStatus: 'captured',
      requiresReconciliation: false,
    }),
  );
  const confirmGame = vi.fn<LocalSaleOwners['confirmGame']>(() =>
    Promise.resolve({ gameId: row.gameId, state: 'SCHEDULED', version: 2 }),
  );
  const refundEvidence = vi.fn<NonNullable<LocalSaleOwners['refundEvidence']>>(() =>
    Promise.resolve(evidence),
  );
  const verifyRefund = vi.fn<NonNullable<LocalSaleOwners['verifyRefund']>>((cmd) =>
    Promise.resolve({
      manualPermit: false,
      refund: {
        refundId: row.refundId,
        amountMinor: row.amountMinor,
        orderId,
        version: cmd.body.expectedVersion + 1,
        currency: 'RUB',
        status: cmd.action === 'close' ? 'confirmed' : 'pending',
      },
    }),
  );
  const owners = { reconcilePayment, confirmGame, refundEvidence, verifyRefund };
  return {
    options,
    scope,
    row,
    pool,
    connect,
    proofId,
    owners,
    ack,
    verified,
    evidence,
    run: () => runLocalSaleCycle(options, pool, owners),
    revoke: () => {
      granted = false;
    },
    lose: () => {
      active = false;
    },
    missing: () => {
      proof = false;
    },
  };
}

describe('isolated sale owner handoff', () => {
  it('only reads the accepted attempt and binds the original lease to the owner event', async () => {
    const h = setup();
    expect(await h.run()).toMatchObject({
      state: 'complete',
      payment: 'observed',
      newSalesEnabled: false,
    });
    expect(h.owners.reconcilePayment).toHaveBeenCalledWith(
      { tenantId: h.scope.tenantId, orderId: h.row.orderId, attemptId: h.row.attemptId },
      expect.anything(),
    );
    expect(h.ack[0]?.slice(3, 5)).toEqual(['observed', h.proofId]);
    expect(h.verified[0]).toContain(h.row.orderVersion + 1);
    expect(h.owners.confirmGame).not.toHaveBeenCalled();
  });
  it.each(['production', 'provider', 'expired', 'role'])(
    'rejects %s before touching the database',
    async (mode) => {
      const h = setup();
      if (mode === 'production')
        Object.assign(h.options, { config: { APP_ENV: 'production', VIVA_MODE: 'mock' } });
      if (mode === 'provider')
        Object.assign(h.options, { config: { APP_ENV: 'ci', VIVA_MODE: 'live' } });
      if (mode === 'expired')
        Object.assign(h.options, { scope: { ...h.scope, expiresAt: new Date(0).toISOString() } });
      if (mode === 'role') h.revoke();
      await h.run();
      expect(h.connect).not.toHaveBeenCalled();
    },
  );
  it('does not trust a successful response without a matching payment journal entry', async () => {
    const h = setup();
    h.missing();
    expect(await h.run()).toMatchObject({ payment: 'review' });
    expect(h.ack[0]?.slice(3, 5)).toEqual(['review', null]);
  });
  it('routes another attempt to review before looking for a ledger proof', async () => {
    const h = setup();
    h.owners.reconcilePayment.mockResolvedValue({
      orderId: h.row.orderId,
      attemptId: uid(),
      paymentStatus: 'captured',
      requiresReconciliation: false,
    });
    expect(await h.run()).toMatchObject({ payment: 'review' });
    expect(h.verified).toHaveLength(0);
  });
  it.each([0, 7, 8])(
    'bounds unresolved deliveries across successive owner events after %s attempts',
    async (previous) => {
      const h = setup();
      h.row.priorDelivery = previous;
      h.owners.reconcilePayment.mockResolvedValue({
        attemptId: h.row.attemptId,
        orderId: h.row.orderId,
        paymentStatus: 'unknown',
        requiresReconciliation: true,
      });
      expect(await h.run()).toMatchObject({ payment: previous >= 7 ? 'review' : 'deferred' });
      expect(h.owners.reconcilePayment).toHaveBeenCalledTimes(previous === 8 ? 0 : 1);
      expect(h.ack[0]?.[12]).toEqual(previous + 1);
    },
  );
  it('retains the original event on a failed read without logging the rejected value', async () => {
    const h = setup();
    h.owners.reconcilePayment.mockRejectedValue(Error('synthetic-private'));
    const res = await h.run();
    expect(res).toMatchObject({ payment: 'deferred' });
    expect(JSON.stringify(res)).not.toContain('synthetic-private');
  });
  it('fences the in-flight callback after revocation or shutdown', async () => {
    const h = setup(),
      ctrl = new AbortController();
    const report = vi.fn();
    h.owners.reconcilePayment.mockImplementation((_key, g) => {
      ctrl.abort();
      g.assertCurrent();
      throw Error('unreachable');
    });
    await runLocalSaleWorker([h.options, h.pool, h.owners], ctrl.signal, report, 250);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ payment: 'denied' }));
    expect(h.ack).toHaveLength(0);
  });
  it('never acknowledges a replaced lease', async () => {
    const h = setup();
    h.lose();
    expect(await h.run()).toMatchObject({ payment: 'lost' });
    expect(h.ack).toHaveLength(0);
  });
  it('checks one exact court and reuses the event key when confirming a capture', async () => {
    const h = setup('booking');
    expect(await h.run()).toMatchObject({ booking: 'applied' });
    expect(h.owners.confirmGame).toHaveBeenCalledWith(
      expect.objectContaining({
        courtId: h.row.courtId,
        stationId: h.scope.stationId,
        actorId: h.scope.actorId,
      }),
      h.row.eventId,
      {
        action: 'confirm',
        holdId: h.row.holdId,
        gameId: h.row.gameId,
        orderId: h.row.orderId,
        expectedGameVersion: 1,
        expectedOrderVersion: h.row.orderVersion,
      },
      expect.anything(),
    );
    expect(h.ack[0]?.slice(3, 5)).toEqual(['applied', null]);
  });
  it('does not even try to confirm late disputed payments', async () => {
    const h = setup('booking');
    h.row.safeCapture = false;
    expect(await h.run()).toMatchObject({ booking: 'review' });
    expect(h.owners.confirmGame).not.toHaveBeenCalled();
  });
  it('rejects a game missing a committed scheduled event', async () => {
    const h = setup('booking');
    h.missing();
    expect(await h.run()).toMatchObject({ booking: 'review' });
  });
  it('does not construct refund commands from the original operator record alone', async () => {
    const h = setup('refund');
    h.owners.refundEvidence.mockResolvedValue(null);
    expect(await h.run()).toMatchObject({ refund: 'deferred' });
    expect(h.owners.verifyRefund).not.toHaveBeenCalled();
  });
  it('only sends a verify command with a separate statement reference', async () => {
    const h = setup('refund');
    expect(await h.run()).toMatchObject({ refund: 'observed' });
    expect(h.owners.verifyRefund).toHaveBeenCalledWith(
      {
        action: 'verify',
        refundId: h.row.refundId,
        key: h.row.eventId,
        body: { expectedVersion: 4, evidenceId: h.evidence },
      },
      expect.anything(),
    );
    expect(h.verified[0]?.[9]).toBe(h.row.orderVersion + 1);
  });
  it('only closes a bank-confirmed refund and does not advance the financial order', async () => {
    const h = setup('refund');
    h.row.state = 'confirmed';
    h.row.refundVersion = 5;
    expect(await h.run()).toMatchObject({ refund: 'closed' });
    expect(h.owners.refundEvidence).not.toHaveBeenCalled();
    expect(h.owners.verifyRefund).toHaveBeenCalledWith(
      {
        action: 'close',
        refundId: h.row.refundId,
        key: h.row.eventId,
        body: { expectedVersion: 5 },
      },
      expect.anything(),
    );
    expect(h.verified[0]?.[9]).toBe(h.row.orderVersion);
  });
});
