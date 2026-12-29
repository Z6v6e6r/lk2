import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  applyFact,
  factId,
  factVersion,
  gameServiceHistory,
  readFact,
  requireFact,
  type FactServices,
  type ServiceActor,
} from './game-service-facts.js';
import type { LockedSale } from '../../../../packages/database/src/game-service-repository.js';

type Organizer = Extract<ServiceActor, { audience: 'user' }>;
const input = z.strictObject({
  expectedVersion: factVersion,
  reason: z.literal('customer_request'),
});
const money = z.int().min(0).max(10_000_000);
const source = z.strictObject({
  tenantId: factId,
  stationId: factId,
  sellerId: factId,
  sellerProfileId: factId,
  sellerProfileVersion: factVersion,
  termsVersion: factVersion,
  serviceId: factId,
  serviceVersion: factVersion,
  priceVersion: factVersion,
});
const policy = z.strictObject({ source, amountMinor: money });
type SaleSource = z.infer<typeof source>;
export interface CancellationServices extends FactServices {
  // Resolve only the original signed rule. A missing, disputed or ambiguous
  // rule returns null. No fallback to today's schedule or merchant.
  evaluate(
    rule: Readonly<SaleSource>,
    sale: Readonly<{
      orderId: string;
      amountMinor: number;
      refundedMinor: number;
      startsAt: string;
      endsAt: string;
      now: string;
    }>,
  ): z.infer<typeof policy> | null;
}
const obligation = z.strictObject({
  expectedVersion: factVersion,
  amountMinor: money.positive(),
  currency: z.literal('RUB'),
  reason: z.literal('cancellation'),
});
const base = {
  decisionId: factId,
  orderId: factId,
  bookingId: factId,
  gameId: factId,
  version: factVersion,
  source,
};
const decision = z.discriminatedUnion('outcome', [
  z.strictObject({
    ...base,
    outcome: z.literal('review'),
    release: z.literal('retained'),
    refund: z.null(),
    reason: z.enum(['payment', 'service', 'schedule', 'policy']),
  }),
  z.strictObject({
    ...base,
    outcome: z.literal('cancelled'),
    release: z.literal('released'),
    refund: obligation.nullable(),
    reason: z.literal('customer_request'),
  }),
]);
export type CancellationDecision = z.infer<typeof decision>;
function original(s: LockedSale, actor: ServiceActor) {
  const {
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    termsVersion,
    serviceId,
    serviceVersion,
    priceVersion,
  } = s;
  return Object.freeze(
    readFact(
      source,
      {
        tenantId: actor.tenantId,
        stationId: actor.stationId,
        sellerId,
        sellerProfileId,
        sellerProfileVersion,
        termsVersion,
        serviceId,
        serviceVersion,
        priceVersion,
      },
      'SALE_VERSION_CONFLICT',
    ),
  );
}
function decide(
  services: CancellationServices,
  s: LockedSale,
  actor: ServiceActor,
): CancellationDecision {
  const { orderId, bookingId, gameId, startsAt, endsAt, now, amountMinor, refundedMinor } = s;
  const version = s.version + 1;
  const rule = original(s, actor);
  const fields = { decisionId: randomUUID(), orderId, bookingId, gameId, version, source: rule };
  const review = (reason: 'payment' | 'service' | 'schedule' | 'policy'): CancellationDecision => ({
    ...fields,
    outcome: 'review',
    release: 'retained',
    refund: null,
    reason,
  });
  const history = gameServiceHistory(s);
  if (!s.settled) return review('payment');
  // A past service (even if later corrected), game result or elapsed booking
  // is never rolled back into inventory by an organizer cancellation.
  if (history.records.length) return review('service');
  if (
    s.gameState !== 'SCHEDULED' ||
    s.bookingState !== 'confirmed' ||
    now >= startsAt ||
    s.bookingVersion >= 2147483647 ||
    s.gameVersion >= 2147483647
  )
    return review('schedule');
  // A prior bank return still awaits fiscal confirmation. Let L15 close it
  // before committing the next obligation. This wait never consumes the key.
  requireFact(s.receiptPending === false, 'SALE_PAYMENT_UNRESOLVED');
  const resolved = policy.safeParse(
    services.evaluate(
      rule,
      Object.freeze({ orderId, amountMinor, refundedMinor, startsAt, endsAt, now }),
    ),
  );
  if (
    !resolved.success ||
    JSON.stringify(resolved.data.source) !== JSON.stringify(rule) ||
    resolved.data.amountMinor > s.capturedMinor - refundedMinor
  )
    return review('policy');
  const refund =
    resolved.data.amountMinor === 0
      ? null
      : {
          expectedVersion: version,
          amountMinor: resolved.data.amountMinor,
          currency: 'RUB' as const,
          reason: 'cancellation' as const,
        };
  return {
    ...fields,
    outcome: 'cancelled',
    reason: 'customer_request',
    release: 'released',
    refund,
  };
}

// Private decision only. L17 re-reads the authorized L08 checkout for the user.
// L15 may request a refund only with this decisionId as its idempotency key and
// separate finance authority. No reserved balance or bank state changes here.
export async function cancelGameSale(
  services: CancellationServices,
  context: Organizer,
  orderId: string,
  requestKey: string,
  raw: unknown,
) {
  const body = readFact(input, raw);
  return applyFact(
    services,
    context,
    orderId,
    requestKey,
    'cancelGameSale',
    body,
    (prior, s, actor) => {
      const created = readFact(decision, prior.result, 'SALE_VERSION_CONFLICT');
      requireFact(
        created.decisionId === prior.id &&
          created.orderId === s.orderId &&
          created.bookingId === s.bookingId &&
          created.gameId === s.gameId &&
          created.version === prior.version &&
          JSON.stringify(created.source) === JSON.stringify(original(s, actor)) &&
          (!created.refund ||
            (created.refund.expectedVersion === created.version &&
              created.refund.amountMinor <= s.capturedMinor)),
      );
      return created;
    },
    async (tx, s, actor, cmd) => {
      const result = readFact(decision, decide(services, s, actor), 'SALE_VERSION_CONFLICT');
      if (result.outcome === 'cancelled') await tx.cancel(s, result.decisionId);
      await tx.record(
        s,
        cmd,
        result.decisionId,
        result,
        result.outcome === 'cancelled' ? 'booking.cancelled' : 'reconciliation.required',
      );
      return result;
    },
  );
}
