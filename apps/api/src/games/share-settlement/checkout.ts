import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { command, id, requireSale, type Actor } from '../local-orders/order.js';
import { validateClaim, type SaleGate } from '../local-payments/game-payment.js';
import type { AlfaTestPort } from '../local-payments/alfa.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import { minor } from '../local-refunds/financial-evidence.js';
import {
  deadlines,
  offerSchema,
  priceSeat,
  seatNumber,
  type SeatBenefit,
} from '../open-rules/rules.js';
import {
  check,
  inspectGame,
  type LockedBook,
  type PersonalOrder,
  type SeatAssignment,
} from './ledger.js';

const seatCommand = z.strictObject({
  kind: z.literal('seat'),
  gameId: id,
  bookingId: id,
  rosterVersion: version,
  applicationId: id,
  seat: seatNumber,
  seatVersion: version,
  priceVersion: version,
  termsVersion: version,
  amountMinor: minor,
  currency: z.literal('RUB'),
});
const request = z.discriminatedUnion('kind', [
  seatCommand,
  z.strictObject({
    kind: z.literal('topup'),
    offer: offerSchema,
    accept: z.literal(true),
    convertToWholeCourt: z.boolean(),
  }),
]);

// D07 locks an active hold and resolves the payer, participant and right independently of
// the request. L07 verifies the receipt contact. New orders only, no payment dispatch here.
export type Admission = {
  gate: SaleGate;
  port: AlfaTestPort;
  payerId: string;
  contact: { ownerId: string; id: string; version: number };
  priceVersion: number;
  termsVersion: number;
  hold: null | {
    applicationId: string;
    participantId: string;
    seat: number;
    seatVersion: number;
    payerId: string;
    gameId: string;
    tenantId: string;
    benefit: SeatBenefit;
  };
};

function seatAssignment(
  tx: LockedBook,
  actor: Actor,
  c: z.infer<typeof seatCommand>,
  source: Admission,
): SeatAssignment {
  const { book: b, now } = tx;
  const t = b.terms;
  const h = source.hold;
  requireSale(
    h &&
      h.applicationId === c.applicationId &&
      h.payerId === actor.actorId &&
      h.participantId === h.payerId &&
      h.tenantId === t.tenantId &&
      h.gameId === t.gameId &&
      h.seat === c.seat &&
      h.seatVersion === c.seatVersion &&
      id.parse(h.participantId) === h.participantId,
    'FORBIDDEN',
  );
  requireSale(
    c.gameId === t.gameId &&
      c.bookingId === t.bookingId &&
      c.rosterVersion === b.rosterVersion &&
      c.priceVersion === t.priceVersion &&
      c.termsVersion === t.termsVersion,
  );
  const close = Date.parse(deadlines(t.startsAt).recruitmentClosesAt);
  requireSale(now < close && Date.parse(source.gate.holdExpiresAt) <= close, 'SALE_HOLD_EXPIRED');
  const status = inspectGame(b, now).state;
  requireSale(
    status === 'recruiting' ||
      (status === 'draft' && h.participantId === t.organizerId && h.payerId === t.organizerId),
  );
  for (const o of b.orders) {
    const a = o.assignment;
    if (a.kind === 'topup') continue;
    requireSale(
      a.applicationId !== h.applicationId && (a.seat !== h.seat || a.seatVersion < h.seatVersion),
    );
    if (!o.detached && o.paymentStatus !== 'declined') {
      requireSale(a.seat !== h.seat && a.participantId !== h.participantId);
    }
  }
  const price = priceSeat(t.courtMinor, h.seat, h.benefit);
  requireSale(c.amountMinor === price.amountMinor);
  return {
    kind: 'seat',
    applicationId: c.applicationId,
    seat: h.seat,
    seatVersion: h.seatVersion,
    participantId: h.participantId,
    discountMinor: price.discountMinor,
    basisId: price.basisId,
  };
}

export function startShare(
  tx: LockedBook,
  actor: Actor,
  key: string,
  input: unknown,
  resolve: () => Admission,
) {
  check(tx, actor, 'pay');
  const result = request.safeParse(input);
  requireSale(result.success);
  const c = result.data;
  const { book: b, now } = tx;
  const { terms: t } = b;
  const { keyDigest, payloadDigest } = command('startShare', key, [t.gameId, JSON.stringify(c)]);
  const existing = b.orders.find((o) => o.payerId === actor.actorId && o.keyDigest === keyDigest);
  if (existing) {
    requireSale(existing.payloadDigest === payloadDigest);
    return { orderId: existing.payment.orderId, created: false };
  }
  requireSale(!b.cancelled);
  const source = resolve();
  const { gate, contact } = source;
  requireSale(
    actor.actorId === source.payerId &&
      actor.actorId === contact.ownerId &&
      id.parse(contact.id) === contact.id &&
      version.safeParse(contact.version).success,
    'FORBIDDEN',
  );
  requireSale(
    gate.now === now &&
      source.priceVersion === t.priceVersion &&
      source.termsVersion === t.termsVersion,
  );
  let assignment: PersonalOrder['assignment'];
  if (c.kind === 'seat') assignment = seatAssignment(tx, actor, c, source);
  else {
    requireSale(actor.actorId === t.organizerId && source.hold === null, 'FORBIDDEN');
    const current = inspectGame(b, now);
    requireSale(
      current.state === 'offer' &&
        isDeepStrictEqual(current.offer, c.offer) &&
        c.convertToWholeCourt === current.offer.requiresConversion &&
        gate.holdExpiresAt === c.offer.expiresAt,
    );
    requireSale(!b.orders.some((o) => o.assignment.kind === 'topup'));
    assignment = { kind: 'topup', offer: c.offer, convertToWholeCourt: c.convertToWholeCourt };
  }
  const amountMinor = c.kind === 'seat' ? c.amountMinor : c.offer.amountMinor;
  const { orderId, attemptId } = gate.order;
  const payment = { ...b.binding, orderId, attemptId, amountMinor };
  requireSale(
    id.parse(orderId) === orderId &&
      id.parse(attemptId) === attemptId &&
      !b.orders.some((o) => o.payment.orderId === orderId || o.payment.attemptId === attemptId),
  );
  validateClaim(payment, gate, source.port);
  b.orders.push({
    assignment,
    payment: structuredClone(payment),
    payerId: actor.actorId,
    contactId: contact.id,
    contactVersion: contact.version,
    keyDigest,
    payloadDigest,
    expiresAt: gate.holdExpiresAt,
    paymentRevision: 0,
    paymentStatus: 'pending',
    bankId: null,
    detached: null,
    advanceId: null,
    refund: null,
  });
  b.rosterVersion++;
  return { orderId, created: true };
}
