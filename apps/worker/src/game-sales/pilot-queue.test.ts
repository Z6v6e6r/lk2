import { runPilotWorker } from './pilot-worker.js';
import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { PilotCycle, PilotCycleScope } from './pilot-cycle.js';
import { runPostgresGameSalePilotCycle, type QueueOwners } from './pilot-queue.js';

function setup() {
  const scope: PilotCycleScope = {
    tenantId: uid(),
    actorId: uid(),
    stationId: uid(),
    sellerId: uid(),
    sellerProfileId: uid(),
    sellerProfileVersion: 1,
    acquiringRouteId: uid(),
    merchantId: uid(),
    grantId: uid(),
    correlationId: uid(),
    environment: 'test',
    day: '2031-02-01',
    settlementRequired: true,
    expiresAt: new Date(Date.now() + 300000).toISOString(),
  };
  const source = {
    orderId: uid(),
    attemptId: uid(),
    orderVersion: 2,
    eventId: uid(),
    amountMinor: 40000,
    state: 'unknown',
    refundId: null,
    refundVersion: null,
    gameId: uid(),
    intervalId: uid(),
    bookingId: uid(),
    payerId: uid(),
    safeCapture: false,
  };
  const lease = {
    leaseId: uid(),
    delivery: 1,
    until: new Date(Date.now() + 10000),
    state: 'leased',
    active: true,
    proofId: null,
  };
  let allowed = true;
  const statements: string[] = [];
  const ack: string[] = [];
  let hook = (sql: string) => {
    statements.push(sql);
  };
  const query = (sql: string, args: unknown[] = []) => {
    hook(sql);
    const rows: unknown[] = [];
    if (sql.includes('from games.sale_orders o')) rows.push({ ...source });
    if (sql.includes('insert into games.sale_delivery') || sql.includes('select lease_id'))
      rows.push({ ...lease });
    if (sql.includes('update games.sale_delivery')) ack.push(String(args[3]));
    return Promise.resolve({ rowCount: 1, rows });
  };
  const connect = vi.fn(() => Promise.resolve({ query, release: vi.fn() }));
  const options: Omit<PilotCycle, 'recovery' | 'progress'> = {
    config: { APP_ENV: 'local', VIVA_MODE: 'mock' },
    newSalesEnabled: false,
    scope,
    allows: (_s, r) => allowed && r === 'payment',
    fiscal: {} as PilotCycle['fiscal'],
    review: {} as PilotCycle['review'],
  };
  const readOriginal = vi.fn<QueueOwners['readOriginal']>((_scope, job) =>
    Promise.resolve({ job, outcome: 'verified', proofId: uid() }),
  );
  const owners: QueueOwners = { readOriginal, confirmOnce: vi.fn(), projectOnce: vi.fn() };
  return {
    connect,
    owners,
    scope,
    options,
    lease,
    source,
    ack,
    statements,
    readOriginal,
    run: (config = options.config) =>
      runPostgresGameSalePilotCycle({ ...options, config }, { connect } as unknown as Pool, owners),
    revokeAt(fragment: string) {
      hook = (sql) => {
        statements.push(sql);
        if (sql.includes(fragment)) allowed = false;
      };
    },
  };
}
describe('postgres pilot owner fences', () => {
  it('does not open a connection outside the isolated mock cycle', async () => {
    const h = setup();
    expect(await h.run({ APP_ENV: 'production', VIVA_MODE: 'mock' })).toEqual({ state: 'denied' });
    expect(await h.run({ APP_ENV: 'ci', VIVA_MODE: 'sandbox' })).toEqual({ state: 'denied' });
    expect(h.connect).not.toHaveBeenCalled();
  });
  it('guards the original read and both commits with admissions stopped', async () => {
    const h = setup();
    expect(await h.run()).toMatchObject({ payment: 'observed' });
    expect(h.ack).toEqual(['observed']);
    expect(h.statements.filter((s) => s === 'commit')).toHaveLength(2);
    expect(h.readOriginal).toHaveBeenCalledTimes(1);
  });
  it.each(['insert into games.sale_delivery', 'update games.sale_delivery'])(
    'rolls back after a late revoke at %s',
    async (term) => {
      const h = setup();
      h.revokeAt(term);
      expect(await h.run()).toMatchObject({ payment: 'denied' });
      expect(h.statements.at(-1)).toBe('rollback');
      if (term.startsWith('insert')) expect(h.readOriginal).not.toHaveBeenCalled();
    },
  );
  it.each(['order', 'merchant amount', 'expired', 'another lease'])(
    'never records stale proof after %s drift',
    async (change) => {
      const h = setup();
      h.readOriginal.mockImplementationOnce((_s, job) => {
        if (change === 'order') h.source.orderVersion++;
        if (change === 'merchant amount') h.source.amountMinor++;
        if (change === 'expired') h.lease.active = false;
        if (change === 'another lease') h.lease.leaseId = uid();
        return Promise.resolve({ job, outcome: 'verified', proofId: uid() });
      });
      expect(await h.run()).toMatchObject({ payment: 'lost' });
      expect(h.ack).toEqual([]);
      expect(h.statements.at(-1)).toBe('rollback');
    },
  );
  it('routes a repeatedly timed out lease to review without another original request', async () => {
    const h = setup();
    h.lease.delivery = 9;
    expect(await h.run()).toMatchObject({ payment: 'review' });
    expect(h.readOriginal).not.toHaveBeenCalled();
    expect(h.ack).toEqual(['review']);
  });
  it('rolls back a malformed confirmation before marking the original event for review', async () => {
    const h = setup();
    h.source.safeCapture = true;
    h.source.state = 'captured';
    h.options.allows = (_scope, role) => role === 'booking';
    h.owners.confirmOnce = async (db) => {
      await db.query('select 1 /* simulated owner mutation */');
      return { orderId: uid() };
    };
    expect(await h.run()).toMatchObject({ booking: 'review' });
    const pos = h.statements.findIndex((sql) => sql.includes('simulated owner mutation'));
    expect(pos).toBeGreaterThan(0);
    expect(h.statements[pos + 1]).toBe('rollback');
    expect(h.ack).toEqual(['review']);
  });
  it('expands without granting privileges, changing producer tables or sharing a tenant key', () => {
    const sql = readFileSync(
      new URL(
        '../../../../packages/database/migrations/0147_game_sale_delivery.sql',
        import.meta.url,
      ),
      'utf8',
    );
    expect(sql).not.toMatch(/\b(drop|delete|grant|revoke|truncate|update|insert)\b/i);
    expect(sql).toContain('primary key (tenant_id,event_id)');
    expect(sql).toContain('force row level security');
    expect(sql.match(/current_setting\('app.tenant_id',true\)/g)).toHaveLength(2);
    expect(sql.match(/foreign key \(tenant_id,/g)).toHaveLength(3);
  });
});

describe('test stand supervisor', () => {
  function worker() {
    const h = setup();
    const ctrl = new AbortController();
    const report = vi.fn();
    const run = (intervalMs = 250, config = h.options.config) =>
      runPilotWorker(
        [{ ...h.options, config }, { connect: h.connect } as unknown as Pool, h.owners],
        ctrl.signal,
        report,
        intervalMs,
      );
    return { h, ctrl, report, run };
  }
  it('refuses real providers, invalid polling budgets and pre-aborted tasks before any connection', async () => {
    const { h, ctrl, report, run } = worker();
    await expect(run(0)).rejects.toThrow('INVALID_PILOT_INTERVAL');
    await run(250, { APP_ENV: 'production', VIVA_MODE: 'mock' });
    await run(250, { APP_ENV: 'local', VIVA_MODE: 'live' });
    ctrl.abort();
    await run();
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith({ state: 'denied' });
    expect(h.connect).not.toHaveBeenCalled();
  });
  it('does not acknowledge in-flight work after a shutdown', async () => {
    const { h, ctrl, report, run } = worker();
    h.readOriginal.mockImplementationOnce((_scope, job) => {
      ctrl.abort();
      return Promise.resolve({ job, outcome: 'verified' as const, proofId: uid() });
    });
    await run();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ payment: 'denied' }));
    expect(h.ack).toEqual([]);
  });
  it('runs serially then stops polling when the immutable grant expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { h, report } = worker();
      const until = new Date(Date.now() + 450).toISOString();
      report.mockImplementationOnce(() => vi.setSystemTime(new Date(until)));
      await runPilotWorker(
        [
          { ...h.options, scope: { ...h.scope, expiresAt: until } },
          { connect: h.connect } as unknown as Pool,
          h.owners,
        ],
        new AbortController().signal,
        report,
        250,
      );
      expect(report).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenNthCalledWith(1, expect.objectContaining({ state: 'complete' }));
      expect(report).toHaveBeenLastCalledWith({ state: 'denied' });
    } finally {
      vi.useRealTimers();
    }
  });
});
