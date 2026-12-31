import { z } from 'zod';
import { id, requireSale } from '../local-orders/order.js';
import {
  gameSaleTimestamp as instant,
  gameSaleVersion as version,
} from '../local-payments/seller-profile.js';
import { minor } from '../local-refunds/financial-evidence.js';

export const seatNumber = z.int().min(1).max(4);
export const termsSchema = z.strictObject({
  tenantId: id,
  gameId: id,
  bookingId: id,
  organizerId: id,
  startsAt: instant,
  sellerProfileId: id,
  sellerProfileVersion: version,
  termsVersion: version,
  priceVersion: version,
  courtMinor: minor.min(4),
  currency: z.literal('RUB'),
});
export type Terms = z.infer<typeof termsSchema>;

export function deadlines(startsAt: string) {
  const close = Date.parse(instant.parse(startsAt)) - 2 * 60 * 60 * 1000;
  return {
    recruitmentClosesAt: new Date(close).toISOString(),
    topUpExpiresAt: new Date(close + 15 * 60 * 1000).toISOString(),
  };
}

const positions = [1, 2, 3, 4] as const;
export function baseMinor(total: number, seat: number) {
  requireSale(minor.min(4).safeParse(total).success && seatNumber.safeParse(seat).success);
  return Math.floor(total / 4) + (seat <= total % 4 ? 1 : 0);
}

// A verified benefit is resolved by the original entitlement owner under the game lock.
// A zero-price entitlement needs its own non-bank path. Never silently charge full price.
const benefit = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('verified'), basisId: id, discountMinor: minor }),
]);
export type SeatBenefit = z.infer<typeof benefit>;
export function priceSeat(total: number, seat: number, right: unknown) {
  const base = baseMinor(total, seat);
  const proof = benefit.safeParse(right);
  requireSale(
    proof.success && (proof.data.state === 'none' || proof.data.discountMinor < base),
    'FORBIDDEN',
  );
  const discountMinor = proof.data.state === 'verified' ? proof.data.discountMinor : 0;
  return {
    baseMinor: base,
    discountMinor,
    amountMinor: base - discountMinor,
    basisId: proof.data.state === 'verified' ? proof.data.basisId : null,
  };
}

export const offerSchema = z.strictObject({
  offerId: id,
  gameId: id,
  bookingId: id,
  rosterVersion: version,
  termsVersion: version,
  priceVersion: version,
  sellerProfileId: id,
  sellerProfileVersion: version,
  seats: z.array(seatNumber).min(1).max(3),
  amountMinor: minor,
  currency: z.literal('RUB'),
  expiresAt: instant,
  requiresConversion: z.boolean(),
});
export type Offer = z.infer<typeof offerSchema>;

export type ActiveSeat = { seat: number; participantId: string };
export type RosterSnapshot = {
  rosterVersion: number;
  paid: ActiveSeat[];
  covered: number[];
  unresolved: boolean;
  cancelled: boolean;
};
// D07 supplies active assignments only. A covered seat never becomes an attendee.
export function recruitment(t: Terms, r: RosterSnapshot, now: number, offerId: string) {
  const { recruitmentClosesAt, topUpExpiresAt } = deadlines(t.startsAt);
  requireSale(Number.isSafeInteger(now));
  if (r.cancelled) return { state: 'cancelled' } as const;
  const taken = [...r.paid.map((s) => s.seat), ...r.covered];
  requireSale(
    taken.every((n) => seatNumber.safeParse(n).success) &&
      new Set(taken).size === taken.length &&
      new Set(r.paid.map((s) => s.participantId)).size === r.paid.length,
  );
  const published = r.paid.some((s) => s.participantId === t.organizerId);
  if (!published) {
    requireSale(!taken.length);
    if (r.unresolved) return { state: 'reconcile' } as const;
    return {
      state: now < Date.parse(recruitmentClosesAt) ? 'draft' : 'cancel_and_refund',
    } as const;
  }
  if (taken.length === 4)
    return { state: r.paid.length === 1 ? 'whole_court' : 'complete' } as const;
  requireSale(!r.covered.length);
  if (now < Date.parse(recruitmentClosesAt)) return { state: 'recruiting' } as const;
  if (r.unresolved) return { state: 'reconcile' } as const;
  if (now >= Date.parse(topUpExpiresAt)) return { state: 'cancel_and_refund' } as const;
  const seats = positions.filter((n) => !taken.includes(n));
  const {
    gameId,
    bookingId,
    sellerProfileId,
    sellerProfileVersion,
    priceVersion,
    termsVersion,
    currency,
  } = t;
  const offer = offerSchema.parse({
    gameId,
    bookingId,
    offerId,
    sellerProfileId,
    sellerProfileVersion,
    priceVersion,
    termsVersion,
    currency,
    seats,
    expiresAt: topUpExpiresAt,
    rosterVersion: r.rosterVersion,
    requiresConversion: r.paid.length === 1,
    amountMinor: seats.reduce((sum, n) => sum + baseMinor(t.courtMinor, n), 0),
  });
  return { state: 'offer', offer } as const;
}

export function canLeave(t: Terms, participantId: string, now: number) {
  return (
    participantId !== t.organizerId &&
    Number.isSafeInteger(now) &&
    now < Date.parse(deadlines(t.startsAt).recruitmentClosesAt)
  );
}
