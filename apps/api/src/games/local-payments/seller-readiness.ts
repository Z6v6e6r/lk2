import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import {
  assertPinnedRoute,
  assertSaleProfile,
  gameSaleId as id,
  gameSaleTimestamp as timestamp,
  gameSaleVersion as version,
  type PinnedSeller,
  profileSchema,
  type TestSettlementRoute,
} from './seller-profile.js';

const pinned = z.strictObject({ profile: profileSchema, merchantId: id, cashboxId: id });
const target = z.strictObject({
  tenantId: id,
  stationId: id,
  serviceId: id,
  serviceVersion: version,
  startsAt: timestamp,
  endsAt: timestamp,
  day: z.iso.date(),
  seller: pinned,
});
const fiscalBinding = z.strictObject({ approvalId: id, registerId: id, ofdId: id });
const snapshot = z.strictObject({
  complete: z.literal(true),
  nextCursor: z.null(),
  seller: pinned,
  approval: fiscalBinding.extend({
    category: z.literal('court_rental'),
    acquiring: z.literal('alfa'),
    issuer: z.literal('cloudkassir'),
    merchantProof: id,
    registerProof: id,
    ofdProof: id,
    validFrom: timestamp,
    validUntil: timestamp,
  }),
  // The worker still owns tariff approval, rounding and reconciliation.
  tariff: z.strictObject({
    environment: z.literal('test'),
    tenantId: id,
    stationId: id,
    sellerId: id,
    sellerProfileId: id,
    sellerProfileVersion: version,
    acquiringRouteId: id,
    merchantId: id,
    currency: z.literal('RUB'),
    tariffId: id,
    revision: version,
    approvalId: id,
    validFrom: z.iso.date(),
    validUntil: z.iso.date(),
    rateBps: z.int().min(0).max(10_000),
    rounding: z.enum(['floor', 'half_up', 'half_even']),
    refundPolicy: z.enum(['retain_original', 'reprice_net']),
  }),
  // References to independent test capability checks, never receipt contents.
  receipts: fiscalBinding.extend({
    originalPrepayment: id,
    originalSettlement: id,
    refundAdvance: id,
    refundSettled: id,
  }),
});

export type RentalSellerTarget = z.infer<typeof target>;
export type RentalSellerSnapshot = z.infer<typeof snapshot>;
export interface RentalSellerRegistry {
  readonly heads: readonly PinnedSeller[];
  readonly route: TestSettlementRoute;
  /** Independent, current approval for the entire snapshot including the proof references. */
  approved(candidate: RentalSellerSnapshot): boolean;
}

type Blocker = 'input' | 'profile' | 'route' | 'approval' | 'tariff' | 'receipts' | 'unverified';
const testOnly = { environment: 'test', salesEnabled: false } as const;
function blocked(reason: Blocker) {
  return { ...testOnly, state: 'blocked', reason } as const;
}
const serviceDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });

/** Server-only diagnostic for one preselected pilot slot. Never grants permission to sell. */
export function inspectRentalSeller(
  expected: RentalSellerTarget,
  registry: RentalSellerRegistry,
  input: unknown,
  nowMs: number,
) {
  let phase: Blocker = 'input';
  try {
    const order = target.parse(expected);
    const data = snapshot.parse(input);
    const start = Date.parse(order.startsAt);
    const end = Date.parse(order.endsAt);
    if (
      !Number.isSafeInteger(nowMs) ||
      nowMs >= start ||
      start >= end ||
      order.day !== serviceDay.format(start)
    )
      return blocked('input');

    phase = 'profile';
    const { seller, approval: a, tariff: t, receipts: r } = data;
    const p = seller.profile;
    if (!isDeepStrictEqual(order.seller, seller) || Date.parse(p.validUntil) < end)
      return blocked('profile');
    const heads = z.array(pinned).parse(registry.heads);
    assertSaleProfile(order, heads, nowMs);
    // Any new overlap before the slot ends starts at another head's validFrom.
    for (const head of heads) {
      const from = Date.parse(head.profile.validFrom);
      if (nowMs < from && from < end) assertSaleProfile(order, heads, from);
    }
    phase = 'route';
    if (p.fiscalIssuer !== 'direct') return blocked('route');
    Object.freeze(p);
    assertPinnedRoute(Object.freeze(seller), registry.route);

    if (Date.parse(a.validFrom) > nowMs || Date.parse(a.validUntil) < end)
      return blocked('approval');
    if (
      t.tenantId !== p.tenantId ||
      t.stationId !== p.stationId ||
      t.sellerId !== p.sellerId ||
      t.sellerProfileId !== p.sellerProfileId ||
      t.sellerProfileVersion !== p.sellerProfileVersion ||
      t.acquiringRouteId !== p.acquiringRouteId ||
      t.merchantId !== seller.merchantId ||
      t.validFrom > order.day ||
      order.day >= t.validUntil
    )
      return blocked('tariff');

    const proofs = [
      a.approvalId,
      a.registerId,
      a.ofdId,
      a.merchantProof,
      a.registerProof,
      a.ofdProof,
      t.tariffId,
      t.approvalId,
      r.originalPrepayment,
      r.originalSettlement,
      r.refundAdvance,
      r.refundSettled,
    ];
    if (
      r.approvalId !== a.approvalId ||
      r.registerId !== a.registerId ||
      r.ofdId !== a.ofdId ||
      new Set(proofs.map((value) => value.toLowerCase())).size !== proofs.length
    )
      return blocked('receipts');

    phase = 'unverified';
    // Zod isolated this copy. Approval must see the exact values checked above.
    for (const part of [a, t, r]) Object.freeze(part);
    if (registry.approved(Object.freeze(data)) !== true) return blocked('unverified');
    return { ...testOnly, state: 'matched', reason: null } as const;
  } catch {
    return blocked(phase);
  }
}
