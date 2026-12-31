import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { reconcileGameSales, type GameSalesReviewOwner } from './game-sales-reconciliation.js';

const asOf = '2030-01-15T10:00:00Z';
const clock = () => Date.parse(asOf);
const scope = {
  tenantId: randomUUID(),
  stationId: randomUUID(),
  sellerId: randomUUID(),
  day: '2030-01-15',
};
const grant = {
  ...scope,
  grantId: randomUUID(),
  permission: 'game_sales.reconcile',
  active: true,
  environment: 'test',
  expiresAt: '2030-01-15T11:00:00Z',
};
const row = {
  orderId: randomUUID(),
  orderVersion: 3,
  stationId: scope.stationId,
  sellerId: scope.sellerId,
  reasons: [
    'UNKNOWN_ATTEMPT',
    'UNKNOWN_ATTEMPT',
    'PAYOUT_PENDING',
    'RECEIPT_OVERDUE',
    'REFUND_UNVERIFIED',
    'PROTECTION_LOST',
  ],
};
const report = { ...scope, version: 1, asOf, ageSeconds: 0, complete: true, rows: [row] };
const frame = { grantId: grant.grantId, environment: grant.environment, report };
const firstSeenAt = '2030-01-15T09:45:00Z';
function owner(overrides: Partial<GameSalesReviewOwner> = {}) {
  const firstSeen = vi.fn(() => Promise.resolve(firstSeenAt));
  const putIfCurrent = vi.fn<GameSalesReviewOwner['putIfCurrent']>().mockResolvedValue('saved');
  const service: GameSalesReviewOwner = {
    current: () => Promise.resolve(grant),
    read: () => Promise.resolve(frame),
    firstSeen,
    putIfCurrent,
    ...overrides,
  };
  return { service, putIfCurrent, firstSeen };
}

it('uses original episode timestamps, skips early and expected events and treats duplicate commit as success', async () => {
  const { service, putIfCurrent } = owner();
  expect(await reconcileGameSales(service, clock)).toBe('saved');
  const signals = putIfCurrent.mock.calls[0]?.[2];
  expect(signals).toEqual([
    {
      orderId: row.orderId,
      orderVersion: 3,
      reason: 'UNKNOWN_ATTEMPT',
      assigneeRole: 'finance',
      firstSeenAt,
      dueAt: '2030-01-15T10:00:00.000Z',
      blockNewSale: true,
    },
    {
      orderId: row.orderId,
      orderVersion: 3,
      reason: 'RECEIPT_OVERDUE',
      assigneeRole: 'finance',
      firstSeenAt,
      dueAt: '2030-01-15T10:15:00.000Z',
      blockNewSale: false,
    },
    {
      orderId: row.orderId,
      orderVersion: 3,
      reason: 'PROTECTION_LOST',
      assigneeRole: 'operations',
      firstSeenAt,
      dueAt: '2030-01-15T09:50:00.000Z',
      blockNewSale: true,
    },
  ]);
  putIfCurrent.mockResolvedValueOnce('duplicate');
  expect(await reconcileGameSales(service, clock)).toBe('duplicate');
  expect(putIfCurrent.mock.calls[1]).toEqual(putIfCurrent.mock.calls[0]);
  putIfCurrent.mockResolvedValueOnce('stale');
  expect(await reconcileGameSales(service, clock)).toBe('retry');
});

it('flags an incomplete, stale or empty statement once without acting on stale order reasons', async () => {
  for (const change of [
    { complete: false, rows: [] },
    { rows: [] },
    { asOf: '2030-01-15T09:44:59Z' },
  ]) {
    const { service, putIfCurrent } = owner({
      read: () => Promise.resolve({ ...frame, report: { ...report, ...change } }),
    });
    expect(await reconcileGameSales(service, clock)).toBe('saved');
    expect(putIfCurrent.mock.calls[0]?.[2]).toMatchObject([
      {
        orderId: null,
        orderVersion: null,
        reason: 'SOURCE_MISSING',
        assigneeRole: 'operations',
        blockNewSale: true,
      },
    ]);
  }
});

it('treats a stale bank source as missing even under a freshly generated report', async () => {
  const rows = [{ ...row, reasons: ['SOURCE_MISSING', 'PAYOUT_MISMATCH'] }];
  const expired = { ...report, ageSeconds: 901, complete: false, rows };
  const { service, putIfCurrent } = owner({
    read: () => Promise.resolve({ ...frame, report: expired }),
  });
  expect(await reconcileGameSales(service, clock)).toBe('saved');
  expect(putIfCurrent.mock.calls[0]?.[2].map((signal) => signal.reason)).toEqual([
    'SOURCE_MISSING',
  ]);
});

it('refuses obsolete data after a slow lookup and invalid order revisions', async () => {
  let now = clock();
  const slow = owner({
    firstSeen: () => {
      now = clock() + 901000;
      return Promise.resolve(firstSeenAt);
    },
  });
  expect(await reconcileGameSales(slow.service, () => now)).toBe('retry');
  expect(slow.putIfCurrent).not.toHaveBeenCalled();
  const invalid = owner({
    read: () =>
      Promise.resolve({
        ...frame,
        report: { ...report, rows: [{ ...row, orderVersion: 2147483648 }] },
      }),
  });
  expect(await reconcileGameSales(invalid.service, clock)).toBe('retry');
  expect(invalid.putIfCurrent).not.toHaveBeenCalled();
});

it('does not open a case for a statement still within its expected day', async () => {
  const pending = { ...row, reasons: ['PAYOUT_PENDING'] };
  const { service, putIfCurrent, firstSeen } = owner({
    read: () => Promise.resolve({ ...frame, report: { ...report, rows: [pending] } }),
  });
  expect(await reconcileGameSales(service, clock)).toBe('idle');
  expect(putIfCurrent).not.toHaveBeenCalled();
  expect(firstSeen).not.toHaveBeenCalled();
});

it('isolates tenant, station, seller, environment and grant before any lookup and rejects duplicate rows', async () => {
  for (const change of [
    { grantId: randomUUID() },
    { environment: 'production' },
    { report: { ...report, tenantId: randomUUID() } },
    { report: { ...report, day: '2030-01-14' } },
    { report: { ...report, rows: [row, row] } },
    { report: { ...report, rows: [{ ...row, stationId: randomUUID() }] } },
    { report: { ...report, rows: [{ ...row, sellerId: randomUUID() }] } },
  ]) {
    const { service, putIfCurrent, firstSeen } = owner({
      read: () => Promise.resolve({ ...frame, ...change }),
    });
    expect(await reconcileGameSales(service, clock)).toBe('denied');
    expect(putIfCurrent).not.toHaveBeenCalled();
    expect(firstSeen).not.toHaveBeenCalled();
  }
});

it('rejects expired or revoked grants, unknown codes, unsafe clocks and source exceptions without leaking text', async () => {
  const current = vi
    .fn()
    .mockResolvedValueOnce(grant)
    .mockResolvedValueOnce({ ...grant, active: false });
  for (const overrides of [
    { current },
    { current: () => Promise.resolve({ ...grant, expiresAt: asOf }) },
  ]) {
    const { service, putIfCurrent } = owner(overrides);
    expect(await reconcileGameSales(service, clock)).toBe('denied');
    expect(putIfCurrent).not.toHaveBeenCalled();
  }
  for (const overrides of [
    { firstSeen: () => Promise.resolve(grant.expiresAt) },
    { read: () => Promise.reject(new Error('private')) },
    {
      read: () =>
        Promise.resolve({
          ...frame,
          report: { ...report, rows: [{ ...row, reasons: ['private'] }] },
        }),
    },
  ]) {
    const { service, putIfCurrent } = owner(overrides);
    expect(await reconcileGameSales(service, clock)).toBe('retry');
    expect(putIfCurrent).not.toHaveBeenCalled();
  }
});
