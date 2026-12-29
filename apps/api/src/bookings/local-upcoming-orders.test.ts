import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import {
  readOwnGameOrder,
  readOwnGameOrders,
  type UpcomingGameReaders,
} from './local-upcoming-orders.js';

const access = { userId: randomUUID(), tenantId: randomUUID(), grantId: randomUUID() };
const viewer = {
  ...access,
  audience: 'user',
  expiresAt: '2030-01-15T10:00:00Z',
  mayPlay: true,
  active: true,
};
const clock = () => Date.parse('2030-01-15T09:05:00Z');
const oldId = randomUUID(),
  futureId = randomUUID();
const order = examples.paid;
const entry = {
  order: { ...order, providerReference: 'private' },
  owner: 'LK2',
  tenantId: access.tenantId,
  payerId: access.userId,
  station: 'Станция',
  court: 'Корт 1',
  timeZone: 'Europe/Moscow',
  refunds: [],
  result: 'unknown',
  receiptContact: 'hidden',
};
const local = { ...access, asOf: new Date(clock()).toISOString(), entries: [entry] };
const old = {
  ...access,
  upcomingVersion: 'v2',
  expiresAt: '2030-01-15T09:20:00Z',
  entries: [
    { bookingId: oldId, gameId: oldId, owner: 'LK1', independent: true },
    { bookingId: futureId, owner: 'VIVA', independent: true },
    { bookingId: order.bookingId, gameId: order.gameId, owner: 'LK2', independent: false },
  ],
};
function source(change: Partial<UpcomingGameReaders> = {}): UpcomingGameReaders {
  return {
    resolveViewer: () => Promise.resolve(viewer),
    readLocal: () => Promise.resolve(local),
    readLegacyAccess: () => Promise.resolve(old),
    ...change,
  };
}
it('keeps independently granted originals, excludes even aliases and drops private fields', async () => {
  const read = source({
    readLegacyAccess: () =>
      Promise.resolve({
        ...old,
        entries: [
          ...old.entries.slice(0, 2),
          { bookingId: randomUUID(), gameId: order.gameId, owner: 'VIVA', independent: true },
        ],
      }),
  });
  const page = await readOwnGameOrders(read, clock);
  expect(page.legacyGameAccess).toEqual({
    viewerUserId: access.userId,
    active: access,
    upcomingVersion: 'v2',
    accessUntil: '2030-01-15T09:20:00.000Z',
    bookingIds: [oldId, futureId],
  });
  expect(page.gameOrders).toMatchObject({
    state: 'ready',
    entries: [{ order: { orderId: order.orderId } }],
  });
  expect(JSON.stringify(page)).not.toMatch(/providerReference|receiptContact|hidden|private/);
  expect((await readOwnGameOrder(read, order.orderId, clock))?.order.orderId).toBe(order.orderId);
  expect(await readOwnGameOrder(read, randomUUID(), clock)).toBeNull();
});
it('keeps old games and future reservations after local expiry or outage', async () => {
  for (const readLocal of [
    () => Promise.resolve({ ...local, asOf: '2030-01-15T09:04:00Z' }),
    () => Promise.reject(Error('offline')),
  ]) {
    const page = await readOwnGameOrders(source({ readLocal }), clock);
    expect(page.legacyGameAccess?.bookingIds).toEqual([oldId, futureId]);
    expect(page.gameOrders.state).toBe('unavailable');
    expect(await readOwnGameOrder(source({ readLocal }), order.orderId, clock)).toBeNull();
  }
});
it.each([
  { tenantId: randomUUID() },
  { grantId: randomUUID() },
  { expiresAt: '2030-01-15T09:05:00Z' },
  { entries: [...old.entries, old.entries[0]] },
])('rejects invalid original proof %#', async (delta) => {
  const page = await readOwnGameOrders(
    source({ readLegacyAccess: () => Promise.resolve({ ...old, ...delta }) }),
    clock,
  );
  expect(page.legacyGameAccess).toBeUndefined();
  expect(page.gameOrders.state).toBe('ready');
});
it.each([
  { userId: randomUUID() },
  { expiresAt: '2030-01-15T09:05:00Z' },
  { active: false },
  { mayPlay: false },
  { grantId: randomUUID() },
  { audience: 'admin' },
])('revalidates viewer after both lookups %#', async (delta) => {
  const resolveViewer = vi
    .fn()
    .mockResolvedValueOnce(viewer)
    .mockResolvedValue({ ...viewer, ...delta });
  expect(await readOwnGameOrders(source({ resolveViewer }), clock)).toEqual({
    gameOrders: { state: 'revoked' },
  });
});
it('caps an independent legacy grant at the actual session expiry', async () => {
  const expiresAt = '2030-01-15T09:06:00.000Z';
  const page = await readOwnGameOrders(
    source({ resolveViewer: () => Promise.resolve({ ...viewer, expiresAt }) }),
    clock,
  );
  expect(page.legacyGameAccess?.accessUntil).toBe(expiresAt);
});
it.each([
  { tenantId: randomUUID() },
  { userId: randomUUID() },
  { grantId: randomUUID() },
  { entries: [entry, entry] },
  { entries: [{ ...entry, payerId: randomUUID() }] },
  { entries: [{ ...entry, owner: 'VIVA' }] },
  {
    entries: [
      {
        ...entry,
        refunds: [
          {
            refundId: randomUUID(),
            orderId: order.orderId,
            amountMinor: order.amountMinor + 1,
            version: 1,
            currency: 'RUB',
            status: 'confirmed',
          },
        ],
      },
    ],
  },
])('fails closed on a mixed or ambiguous snapshot %#', async (delta) => {
  const read = source({ readLocal: () => Promise.resolve({ ...local, ...delta }) });
  expect(await readOwnGameOrder(read, order.orderId, clock)).toBeNull();
});
