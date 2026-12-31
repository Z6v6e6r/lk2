import { randomUUID as uid } from 'node:crypto';
import { expect, it } from 'vitest';
import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { baseMinor, canLeave, deadlines, priceSeat, recruitment, type Terms } from './rules.js';

const { splitPreview: split, profile } = fixture;
const t: Terms = {
  tenantId: profile.tenantId,
  gameId: split.gameId,
  bookingId: split.bookingId,
  organizerId: uid(),
  startsAt: split.startsAt,
  sellerProfileId: profile.sellerProfileId,
  sellerProfileVersion: profile.sellerProfileVersion,
  priceVersion: 1,
  termsVersion: 1,
  courtMinor: 10001,
  currency: 'RUB',
};
const roster = {
  rosterVersion: 4,
  paid: [
    { seat: 1, participantId: t.organizerId },
    { seat: 2, participantId: uid() },
  ],
  covered: [],
  unresolved: false,
  cancelled: false,
};
const close = Date.parse(split.closesAt),
  expiry = Date.parse(split.expiresAt);

it('pins the spare kopecks to the first seats, never a joining order', () => {
  for (const amount of [4, 5, 6, 7, 10000, 10001, 10002, 10003, 10000000]) {
    const shares = [1, 2, 3, 4].map((n) => baseMinor(amount, n));
    expect(shares.reduce((a, b) => a + b, 0)).toBe(amount);
    expect(shares).toEqual([...shares].sort((a, b) => b - a));
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
  }
  expect([1, 2, 3, 4].map((n) => baseMinor(10001, n))).toEqual([2501, 2500, 2500, 2500]);
  const basisId = uid();
  expect(priceSeat(10001, 2, { state: 'verified', discountMinor: 500, basisId })).toEqual({
    baseMinor: 2500,
    amountMinor: 2000,
    discountMinor: 500,
    basisId,
  });
  expect(priceSeat(10001, 2, { state: 'none' }).amountMinor).toBe(2500);
});
it.each([
  null,
  {},
  { state: 'unknown' },
  { state: 'none', discountMinor: 200 },
  { state: 'verified', discountMinor: 400 },
  { state: 'verified', basisId: uid(), discountMinor: 2500 },
  { state: 'verified', basisId: uid(), discountMinor: -1 },
])('refuses unsupported or unknown benefits %j', (right) => {
  expect(() => priceSeat(10001, 2, right)).toThrow('FORBIDDEN');
});
it.each([
  [3, 1],
  [9.2, 2],
  [10000001, 1],
  [10001, 0],
  [10001, 5],
] as const)('rejects invalid amount or position %d/%d', (amount, seat) => {
  expect(() => baseMinor(amount, seat)).toThrow();
});
it('matches the V1 clock, [close, expiry) and exit boundaries', () => {
  const d = deadlines(t.startsAt);
  expect(Date.parse(d.recruitmentClosesAt)).toBe(close);
  expect(Date.parse(d.topUpExpiresAt)).toBe(expiry);
  for (const [now, state] of [
    [close - 1, 'recruiting'],
    [close, 'offer'],
    [close + 1, 'offer'],
    [expiry - 1, 'offer'],
    [expiry, 'cancel_and_refund'],
    [expiry + 1, 'cancel_and_refund'],
  ] as const)
    expect(recruitment(t, roster, now, split.offerId).state).toBe(state);
  expect(canLeave(t, t.organizerId, close - 1)).toBe(false);
  expect(canLeave(t, uid(), close - 1)).toBe(true);
  expect(canLeave(t, uid(), close)).toBe(false);
});
it('refuses duplicate participants, coverage and unresolved balances', () => {
  const conflict = { seat: 3, participantId: t.organizerId };
  expect(() =>
    recruitment(t, { ...roster, paid: [...roster.paid, conflict] }, close, uid()),
  ).toThrow();
  expect(() => recruitment(t, { ...roster, covered: [1, 3] }, close, uid())).toThrow();
  expect(recruitment(t, { ...roster, unresolved: true }, expiry, uid()).state).toBe('reconcile');
  expect(
    recruitment(t, { ...roster, unresolved: true, cancelled: true }, expiry, uid()).state,
  ).toBe('cancelled');
});
