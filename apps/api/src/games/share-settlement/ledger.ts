import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { authorize, id, requireSale, type Actor } from '../local-orders/order.js';
import {
  paymentOrder,
  type AlfaAttempt,
  type PaymentOrder,
} from '../local-payments/game-payment.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import {
  canLeave,
  offerSchema,
  recruitment,
  termsSchema,
  type Terms,
  type Offer,
} from '../open-rules/rules.js';

const binding = paymentOrder.omit({ orderId: true, attemptId: true, amountMinor: true });
export type SeatAssignment = {
  kind: 'seat';
  applicationId: string;
  seat: number;
  seatVersion: number;
  participantId: string;
  discountMinor: number;
  basisId: string | null;
};
export type TopUp = { kind: 'topup'; offer: Offer; convertToWholeCourt: boolean };
export type PersonalOrder = {
  assignment: SeatAssignment | TopUp;
  payerId: string;
  contactId: string;
  contactVersion: number;
  payment: PaymentOrder;
  expiresAt: string;
  paymentRevision: number;
  paymentStatus: 'pending' | 'captured' | 'declined';
  bankId: string | null;
  detached: null | 'cancel' | 'leave' | 'late';
  keyDigest: string;
  payloadDigest: string;
  advanceId: string | null;
  refund: {
    refundId: string;
    amountMinor: number;
    documentId: string | null;
    bankConfirmed: boolean;
    verifiedEvidenceId: string | null;
  } | null;
};
export type ShareBook = {
  documents: {
    orderId: string;
    documentId: string;
    originalId: string;
    jobId: string;
    proofId: string;
    intentDigest: string;
  }[];
  terms: Terms;
  binding: z.infer<typeof binding>;
  rosterVersion: number;
  cancelled: boolean;
  declinedOffer: Offer | null;
  offerId: string;
  orders: PersonalOrder[];
};

export function openBook(
  input: Terms,
  source: Omit<PaymentOrder, 'orderId' | 'attemptId' | 'amountMinor'>,
  offerId: string,
): ShareBook {
  const terms = termsSchema.parse(input);
  const snapshot = binding.parse(source);
  const p = snapshot.seller.profile;
  requireSale(
    terms.tenantId === snapshot.tenantId &&
      snapshot.tenantId === p.tenantId &&
      terms.sellerProfileId === p.sellerProfileId &&
      terms.sellerProfileVersion === p.sellerProfileVersion &&
      snapshot.stationId === p.stationId &&
      snapshot.serviceId === p.serviceId &&
      snapshot.serviceVersion === p.serviceVersion &&
      snapshot.startsAt === terms.startsAt &&
      Date.parse(snapshot.endsAt) > Date.parse(terms.startsAt),
  );
  return {
    terms,
    binding: snapshot,
    orders: [],
    documents: [],
    rosterVersion: 1,
    cancelled: false,
    declinedOffer: null,
    offerId: id.parse(offerId),
  };
}

// Internal port only. Each change runs synchronously under the owner’s game and order locks.
// The store commits state, command receipt, audit and outbox atomically or rolls them all back.
export type LockedBook = {
  book: ShareBook;
  now: number;
  allows: (
    actor: Actor,
    scope: 'pay' | 'leave' | 'read' | 'cancel' | 'reconcile' | 'receipts' | 'refund',
    stationId: string,
  ) => boolean;
};
export function check(tx: LockedBook, actor: Actor, scope: Parameters<LockedBook['allows']>[1]) {
  authorize(actor, ['pay', 'leave', 'read'].includes(scope) ? 'user' : 'internal');
  requireSale(
    Number.isSafeInteger(tx.now) &&
      actor.tenantId === tx.book.terms.tenantId &&
      tx.allows(actor, scope, tx.book.binding.stationId) === true,
    'FORBIDDEN',
  );
}

export function inspectGame(book: ShareBook, now: number) {
  if (
    !book.cancelled &&
    (book.declinedOffer ||
      book.orders.some((o) => o.assignment.kind === 'topup' && o.paymentStatus === 'declined'))
  )
    return { state: 'cancel_and_refund' } as const;
  const active = book.orders.filter((o) => !o.detached && o.paymentStatus === 'captured');
  return recruitment(
    book.terms,
    {
      rosterVersion: book.rosterVersion,
      cancelled: book.cancelled,
      unresolved: book.orders.some(
        (o) => o.paymentStatus === 'pending' || (o.detached === 'late' && !o.refund?.documentId),
      ),
      paid: active.flatMap(({ assignment: a }) =>
        a.kind === 'seat' ? [{ participantId: a.participantId, seat: a.seat }] : [],
      ),
      covered: active.flatMap(({ assignment: a }) => (a.kind === 'topup' ? a.offer.seats : [])),
    },
    now,
    book.offerId,
  );
}

// Decline the exact current proposal only. The cancellation owner still has to resolve the obligations.
export function declineOffer(tx: LockedBook, actor: Actor, input: unknown) {
  check(tx, actor, 'leave');
  requireSale(tx.book.terms.organizerId === actor.actorId, 'FORBIDDEN');
  const offer = offerSchema.parse(input);
  if (isDeepStrictEqual(offer, tx.book.declinedOffer)) return;
  const decision = inspectGame(tx.book, tx.now);
  requireSale(decision.state === 'offer' && isDeepStrictEqual(offer, decision.offer));
  tx.book.declinedOffer = offer;
  tx.book.rosterVersion++;
}

export function findOrder(book: ShareBook, orderId: string) {
  const o = book.orders.find((o) => o.payment.orderId === orderId);
  requireSale(o, 'FORBIDDEN');
  return o;
}

export function ownOrder(tx: LockedBook, actor: Actor, orderId: string) {
  check(tx, actor, 'read');
  const o = findOrder(tx.book, orderId);
  requireSale(o.payerId === actor.actorId, 'FORBIDDEN');
  const a = o.assignment;
  return {
    orderId,
    kind: a.kind,
    seats: a.kind === 'seat' ? [a.seat] : [...a.offer.seats],
    amountMinor: o.payment.amountMinor,
    currency: o.payment.currency,
    paymentStatus: o.paymentStatus,
    advanceId: o.advanceId,
    refundDocumentId: o.refund?.documentId ?? null,
    refundedMinor: o.refund?.bankConfirmed ? o.refund.amountMinor : 0,
  };
}

// Only a verified L04/L08 journal observation. Never bind a client/provider body here.
export function observePayment(tx: LockedBook, actor: Actor, attempt: AlfaAttempt) {
  check(tx, actor, 'reconcile');
  const book = tx.book;
  const o = findOrder(book, attempt.order.orderId);
  requireSale(
    isDeepStrictEqual(attempt.order, o.payment) && version.safeParse(attempt.revision).success,
  );
  if (attempt.revision < o.paymentRevision) return;
  const { bankId, paymentStatus } = attempt;
  requireSale(o.bankId === null || bankId === o.bankId);
  if (bankId !== null)
    requireSale(
      id.parse(bankId) === bankId && !book.orders.some((p) => p !== o && p.bankId === bankId),
    );
  const next =
    paymentStatus === 'captured' ||
    (paymentStatus === 'declined' && attempt.requiresReconciliation === false)
      ? paymentStatus
      : 'pending';
  if (attempt.revision === o.paymentRevision || o.paymentStatus !== 'pending') {
    requireSale(next === o.paymentStatus && bankId === o.bankId);
    return;
  }
  requireSale(next === 'pending' || bankId !== null);
  requireSale(next !== 'captured' || attempt.requiresReconciliation === false);
  o.paymentRevision = attempt.revision;
  o.bankId = bankId;
  if (next === 'pending') return;
  o.paymentStatus = next;
  if (next === 'captured' && !o.detached && tx.now >= Date.parse(o.expiresAt)) o.detached = 'late';
  book.rosterVersion++;
}

export function leaveShare(
  tx: LockedBook,
  actor: Actor,
  orderId: string,
  expectedRosterVersion: number,
) {
  check(tx, actor, 'leave');
  const book = tx.book;
  const o = findOrder(book, orderId);
  requireSale(
    o.assignment.kind === 'seat' && actor.actorId === o.assignment.participantId,
    'FORBIDDEN',
  );
  if (o.detached === 'leave') return;
  requireSale(
    !book.cancelled &&
      !o.detached &&
      book.rosterVersion === expectedRosterVersion &&
      o.paymentStatus === 'captured' &&
      canLeave(book.terms, actor.actorId, tx.now),
  );
  o.detached = 'leave';
  book.rosterVersion++;
}

// A cancellation decision is independently authorized by L14. A participant exit never calls this.
export function cancelShares(tx: LockedBook, actor: Actor, expectedRosterVersion: number) {
  check(tx, actor, 'cancel');
  const book = tx.book;
  if (book.cancelled) return;
  requireSale(book.rosterVersion === expectedRosterVersion);
  book.cancelled = true;
  for (const o of book.orders) o.detached ??= 'cancel';
  book.rosterVersion++;
}
