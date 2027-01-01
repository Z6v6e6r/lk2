import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { currentSaleProtection } from '../local-offers/protection.js';

import type { components, InternalApiComponents } from '@phub/api-contracts';
import { z } from 'zod';

import type {
  BookingContext,
  GameOrderRepository,
  GameOrderTransaction,
  OrderActor,
  OrderRow,
  ResolveReceiptContact,
  ProtectionRow,
} from '../../../../../packages/database/src/game-order-repository.js';
import type { AlfaTestPort } from '../local-payments/alfa.js';
import { paymentOrder, validateClaim, type SaleGate } from '../local-payments/game-payment.js';
import {
  GameSalePaymentError,
  gameSaleId,
  gameSaleVersion as version,
  profileSchema,
} from '../local-payments/seller-profile.js';

export const id = gameSaleId.toLowerCase();
type Event = InternalApiComponents['schemas']['GameSaleEvent'];
type Status = components['schemas']['GameSaleOrder'];
export type Actor = OrderActor & { audience: 'user' | 'internal' };
export interface OrderServices {
  store: GameOrderRepository;
  // All grants, receipt attestations and routes come from the trusted composition
  // root. L07 uses the same transaction and locked contact, never provider I/O.
  allows(actor: Actor, scope: 'pay' | 'reconcile', stationId: string): boolean;
  verifiedContact: ResolveReceiptContact;
  // Only for new admissions. Recording an observation must still work after a stop.
  admit?(booking: BookingContext, proof: ProtectionRow): void;
  port: AlfaTestPort;
}

export function requireSale(
  condition: unknown,
  code: GameSalePaymentError['code'] = 'SALE_VERSION_CONFLICT',
): asserts condition {
  if (!condition) throw new GameSalePaymentError(code);
}
export function authorize(actor: Actor, audience: Actor['audience']) {
  requireSale(
    actor.audience === audience &&
      [actor.tenantId, actor.actorId, actor.correlationId].every(
        (value) => id.safeParse(value).success && value === value.toLowerCase(),
      ),
    'FORBIDDEN',
  );
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function command(operation: string, key: string, fields: readonly (string | number)[]) {
  requireSale(typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key));
  return { operation, keyDigest: digest(key), payloadDigest: digest(JSON.stringify(fields)) };
}
export function events(
  tenantId: string,
  aggregateId: string,
  aggregateVersion: number,
  now: Date,
  type: Event['type'],
  extra?: Event['type'],
): [Event, ...Event[]] {
  const fact: Event = {
    eventId: randomUUID(),
    tenantId,
    aggregateId,
    aggregateVersion,
    commandId: randomUUID(),
    occurredAt: now.toISOString(),
    type,
    schemaVersion: 1,
  };
  return extra ? [fact, { ...fact, eventId: randomUUID(), type: extra }] : [fact];
}
const snapshot = z.strictObject({
  order: paymentOrder.omit({ attemptId: true }),
  priceVersion: version,
  termsVersion: version,
  bookingId: id,
  gameId: id,
  contactVersion: version,
});
export function pinned(order: OrderRow) {
  const found = snapshot.safeParse(order.snapshot);
  requireSale(
    found.success &&
      found.data.order.orderId === order.orderId &&
      found.data.order.amountMinor === order.amountMinor &&
      found.data.bookingId === order.bookingId &&
      found.data.gameId === order.gameId,
  );
  return found.data;
}
export async function locked(
  tx: GameOrderTransaction,
  services: OrderServices,
  actor: Actor,
  orderId: string,
) {
  const row = await tx.lockOrder(orderId);
  requireSale(row && (actor.audience === 'internal' || row.payerId === actor.actorId), 'FORBIDDEN');
  const sale = pinned(row);
  requireSale(
    sale.order.tenantId === actor.tenantId &&
      services.allows(
        actor,
        actor.audience === 'internal' ? 'reconcile' : 'pay',
        sale.order.stationId,
      ) === true,
    'FORBIDDEN',
  );
  return { row, sale };
}

export function covered(
  b: BookingContext,
  proof: ProtectionRow | undefined,
  now: Date,
): proof is ProtectionRow {
  return (
    b.enabled === true &&
    b.gameEligible === true &&
    b.holdExpiresAt > now &&
    b.startsAt > now &&
    !!proof &&
    proof.state === 'VERIFIED' &&
    proof.revision >= b.protectionRevision &&
    proof.verifiedAt instanceof Date &&
    proof.validUntil instanceof Date &&
    currentSaleProtection(proof.verifiedAt.getTime(), proof.validUntil.getTime(), now.getTime())
  );
}

export async function admission(
  tx: GameOrderTransaction,
  services: OrderServices,
  actor: Actor,
  b: BookingContext,
  orderId: string,
  attemptId: string,
  original?: ReturnType<typeof pinned>,
): Promise<SaleGate> {
  requireSale(
    b.payerId === actor.actorId &&
      b.gameEligible === true &&
      services.allows(actor, 'pay', b.stationId) === true,
    'FORBIDDEN',
  );
  const binding = Object.freeze({
    tenantId: actor.tenantId,
    payerId: b.payerId,
    contactId: b.contactId,
    version: b.contactVersion,
  });
  requireSale(
    isDeepStrictEqual(await tx.resolveContact(services.verifiedContact, binding), binding),
    'FORBIDDEN',
  );
  const { proof, now } = await tx.coverage(b.intervalId);
  requireSale(b.bookingState === 'held' && b.holdExpiresAt > now, 'SALE_HOLD_EXPIRED');
  requireSale(b.quoteExpiresAt > now, 'SALE_QUOTE_EXPIRED');
  requireSale(!b.revoked, 'SALE_PROFILE_INACTIVE');
  requireSale(covered(b, proof, now), 'SALE_PROTECTION_UNVERIFIED');
  services.admit?.(b, proof);
  const parsed = profileSchema.safeParse(b.profile);
  requireSale(parsed.success && parsed.data.state === 'published', 'SALE_PROFILE_INACTIVE');
  const profile = parsed.data;
  const { acquiring, fiscal } = services.port.route;
  const seller = { profile, merchantId: acquiring.merchantId, cashboxId: fiscal.cashboxId };
  const interval = {
    tenantId: actor.tenantId,
    stationId: b.stationId,
    courtId: b.courtId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    poolVersion: b.poolVersion,
    mappingVersion: b.mappingVersion,
  };
  const order = {
    ...interval,
    orderId,
    attemptId,
    serviceId: b.serviceId,
    serviceVersion: b.serviceVersion,
    saleScope: 'NEW_SALE_PREBLOCKED' as const,
    currency: b.currency,
    amountMinor: b.amountMinor,
    seller,
  };
  if (original)
    requireSale(
      isDeepStrictEqual({ ...original.order, attemptId }, order) &&
        b.priceVersion === original.priceVersion &&
        b.contactVersion === original.contactVersion &&
        b.termsVersion === original.termsVersion,
      'SALE_VERSION_CONFLICT',
    );
  // 0146 excludes overlapping live heads for a given station, service and environment.
  return {
    order,
    heads: [seller],
    payable: true,
    now: now.getTime(),
    holdExpiresAt: b.holdExpiresAt.toISOString(),
    protection: {
      ...interval,
      protectionMode: 'PREBLOCKED',
      protectionState: proof.state,
      expectedVersion: proof.revision - 1,
      verifiedAt: proof.verifiedAt.toISOString(),
      validUntil: proof.validUntil.toISOString(),
      evidenceId: proof.evidenceId,
    },
  };
}

const create = z.strictObject({
  holdId: id,
  quoteId: id,
  termsVersion: version,
  acceptedAmountMinor: z.int().positive().max(10_000_000),
  receiptContactId: id,
});
// gameId is the server's private draft binding, never part of the checkout body.
export async function createGameOrder(
  services: OrderServices,
  actor: Actor,
  gameId: string,
  key: string,
  input: unknown,
) {
  authorize(actor, 'user');
  const request = create.safeParse(input);
  requireSale(request.success && id.safeParse(gameId).success);
  const c = request.data;
  const cmd = command('createGameOrder', key, [
    gameId,
    c.holdId,
    c.quoteId,
    c.termsVersion,
    c.acceptedAmountMinor,
    c.receiptContactId,
  ]);
  return services.store.run(actor, async (tx) => {
    requireSale(await tx.activePayer(), 'FORBIDDEN');
    const replay = await tx.receipt(cmd);
    if (replay) {
      requireSale(cmd.payloadDigest === replay.payloadDigest, 'IDEMPOTENCY_KEY_REUSED');
      await locked(tx, services, actor, replay.aggregateId);
      return { orderId: replay.aggregateId, version: replay.version };
    }
    const b = await tx.lockBooking({
      gameId,
      holdId: c.holdId,
      quoteId: c.quoteId,
      contactId: c.receiptContactId,
    });
    requireSale(b, 'FORBIDDEN');
    requireSale(
      b.termsVersion === c.termsVersion && b.amountMinor === c.acceptedAmountMinor,
      'SALE_PRICE_CHANGED',
    );
    const orderId = randomUUID();
    const gate = await admission(tx, services, actor, b, orderId, randomUUID());
    validateClaim(gate.order, gate, services.port);
    const order = paymentOrder.omit({ attemptId: true }).strip().parse(gate.order);
    const outcome = snapshot.parse({
      order,
      bookingId: b.bookingId,
      gameId: b.gameId,
      priceVersion: b.priceVersion,
      termsVersion: b.termsVersion,
      contactVersion: b.contactVersion,
    });
    await tx.insertOrder(orderId, b, c.quoteId);
    await tx.record(
      cmd,
      outcome,
      events(actor.tenantId, orderId, 1, new Date(gate.now), 'order.created'),
    );
    return { orderId, version: 1 };
  });
}

const statusSchema = z.object({
  paymentStatus: z.enum([
    'not_started',
    'registered',
    'registration_unknown',
    'authorized',
    'captured',
    'unknown',
    'declined',
  ]),
  receiptStatus: z.enum(['not_started', 'pending', 'issued', 'failed', 'unknown']),
  serviceStatus: z.enum(['not_provided', 'provided', 'cancelled', 'unknown']),
  refundStatus: z.enum(['none', 'review', 'pending', 'partial', 'refunded', 'failed', 'unknown']),
});
export async function resumeGameOrder(
  services: OrderServices,
  actor: Actor,
  orderId: string,
): Promise<Status> {
  authorize(actor, 'user');
  requireSale(id.safeParse(orderId).success);
  return services.store.run(actor, async (tx) => {
    requireSale(await tx.activePayer(), 'FORBIDDEN');
    const { row, sale } = await locked(tx, services, actor, orderId);
    return lockedStatus(tx, row, sale);
  });
}
export async function lockedStatus(
  tx: GameOrderTransaction,
  row: OrderRow,
  sale: ReturnType<typeof pinned>,
): Promise<Status> {
  const orderId = row.orderId;
  const s = await tx.status(row.orderId);
  requireSale(s);
  const statuses = statusSchema.safeParse(
    s.paymentStatus === 'registering' ? { ...s, paymentStatus: 'registration_unknown' } : s,
  );
  requireSale(
    statuses.success &&
      (row.capturedMinor === row.amountMinor) === (s.paymentStatus === 'captured'),
  );
  const { stationId, courtId, startsAt, endsAt, amountMinor, currency, saleScope } = sale.order;
  const bookingStatus =
    s.bookingState === 'released'
      ? row.capturedMinor > 0 && s.refundStatus !== 'refunded'
        ? 'review'
        : 'cancelled'
      : s.bookingState === 'confirmed' ||
          s.bookingState === 'review' ||
          s.bookingState === 'completed'
        ? s.bookingState
        : 'pending';
  return {
    orderId,
    gameId: row.gameId,
    bookingId: row.bookingId,
    version: row.version,
    stationId,
    courtId,
    startsAt,
    endsAt,
    amountMinor,
    currency,
    saleScope,
    bookingStatus,
    ...statuses.data,
    updatedAt: s.updatedAt.toISOString(),
  };
}
