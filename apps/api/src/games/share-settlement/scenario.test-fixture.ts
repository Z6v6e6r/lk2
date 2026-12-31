import { randomUUID as uid } from 'node:crypto';
import type { RefundRow } from '../../../../../packages/database/src/game-refund-repository.js';
import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import type { Actor } from '../local-orders/order.js';
import type { AlfaAttempt } from '../local-payments/game-payment.js';
import { applySellerProfile, type TestSettlementRoute } from '../local-payments/seller-profile.js';
import {
  inspectGame,
  openBook,
  findOrder,
  observePayment,
  type LockedBook,
  type PersonalOrder,
} from './ledger.js';
import { startShare, type Admission } from './checkout.js';
import { reserveRefund, recordRefund, recordReceipt, type ShareReceipt } from './obligations.js';

const { profile, offer, splitPreview, protection } = fixture;
export const close = Date.parse(splitPreview.closesAt);
export const expiry = Date.parse(splitPreview.expiresAt);
const instant = (ts: number) => new Date(ts).toISOString();
const { tenantId, stationId, sellerId } = profile;
export function person(): Actor {
  return { tenantId, actorId: uid(), correlationId: uid(), audience: 'user' };
}
export const worker: Actor = { ...person(), audience: 'internal' };

export function scenario() {
  const organizer = person();
  const account = { tenantId, sellerId, inn: '0'.repeat(10), environment: 'test' } as const;
  const route: TestSettlementRoute = {
    matchesPublishedInn: (p, value) => p.tenantId === tenantId && value === account.inn,
    seller: account,
    acquiring: {
      ...account,
      bank: 'alfa',
      routeId: profile.acquiringRouteId,
      merchantId: uid(),
      issuesReceipts: false,
    },
    fiscal: {
      ...account,
      routeId: profile.fiscalRouteId,
      cashboxId: uid(),
      policyVersion: profile.fiscalPolicyVersion,
      directIssuance: true,
    },
  };
  const seller = applySellerProfile(
    { canPublish: true, tenantId, stationId },
    null,
    profile,
    route,
  );
  const { priceVersion, termsVersion, courtId, startsAt, endsAt, serviceId, serviceVersion } =
    offer;
  const { sellerProfileId, sellerProfileVersion } = profile;
  const { gameId, bookingId, offerId } = splitPreview;
  const terms = {
    tenantId,
    gameId,
    bookingId,
    organizerId: organizer.actorId,
    startsAt,
    sellerProfileId,
    sellerProfileVersion,
    priceVersion,
    termsVersion,
    courtMinor: 10001,
    currency: 'RUB',
  } as const;
  const binding = {
    tenantId,
    stationId,
    courtId,
    startsAt,
    endsAt,
    serviceId,
    serviceVersion,
    seller,
    saleScope: 'NEW_SALE_PREBLOCKED',
    currency: 'RUB',
    poolVersion: protection.poolVersion,
    mappingVersion: protection.mappingVersion,
  } as const;
  const tx: LockedBook = {
    book: openBook(terms, binding, offerId),
    now: close - 600000,
    allows: () => true,
  };
  const inspect = () => inspectGame(tx.book, tx.now);
  function admission(payerId: string, amountMinor: number, hold: Admission['hold']): Admission {
    return {
      payerId,
      hold,
      priceVersion,
      termsVersion,
      contact: { id: uid(), ownerId: payerId, version: 1 },
      gate: {
        payable: true,
        now: tx.now,
        heads: [seller],
        holdExpiresAt: instant(hold ? close : expiry),
        order: { ...binding, orderId: uid(), attemptId: uid(), amountMinor },
        protection: {
          ...protection,
          verifiedAt: instant(tx.now),
          validUntil: instant(tx.now + 60000),
          protectionMode: 'PREBLOCKED',
          protectionState: 'VERIFIED',
        },
      },
      port: {
        route,
        request: () => {
          throw new Error('registration not expected');
        },
      },
    };
  }
  function seat(n: number, who = n === 1 ? organizer : person(), seatVersion = 1, discount = 0) {
    const applicationId = uid();
    const amountMinor = (n === 1 ? 2501 : 2500) - discount;
    const body = {
      kind: 'seat',
      gameId,
      bookingId,
      rosterVersion: tx.book.rosterVersion,
      applicationId,
      seat: n,
      seatVersion,
      priceVersion,
      termsVersion,
      amountMinor,
      currency: 'RUB',
    };
    const key = uid();
    const source = admission(who.actorId, amountMinor, {
      tenantId,
      gameId,
      applicationId,
      seat: n,
      seatVersion,
      payerId: who.actorId,
      participantId: who.actorId,
      benefit: discount
        ? { state: 'verified', discountMinor: discount, basisId: uid() }
        : { state: 'none' },
    });
    return {
      body,
      source,
      key,
      who,
      begin: () => findOrder(tx.book, startShare(tx, who, key, body, () => source).orderId),
    };
  }
  function topup() {
    const state = inspect();
    if (state.state !== 'offer') throw new Error('no offer');
    const body = {
      kind: 'topup',
      offer: state.offer,
      accept: true,
      convertToWholeCourt: state.offer.requiresConversion,
    };
    const source = admission(organizer.actorId, body.offer.amountMinor, null);
    const key = uid();
    return {
      body,
      source,
      key,
      begin: () => findOrder(tx.book, startShare(tx, organizer, key, body, () => source).orderId),
    };
  }
  function observe(o: PersonalOrder, status: AlfaAttempt['paymentStatus'] = 'captured') {
    const observation = {
      order: o.payment,
      paymentStatus: status,
      bankId: o.bankId ?? uid(),
      revision: o.paymentRevision + 1,
      requiresReconciliation: status !== 'captured' && status !== 'declined',
    };
    observePayment(tx, worker, observation);
    return observation;
  }
  function sell(n: number, who?: Actor, seatVersion = 1, discount = 0) {
    const o = seat(n, who, seatVersion, discount).begin();
    observe(o);
    return o;
  }
  return { organizer, tx, seat, topup, sell, observe, inspect };
}

export function receipt(o: PersonalOrder, kind: ShareReceipt['kind'] = 'prepayment'): ShareReceipt {
  return {
    kind,
    tenantId: o.payment.tenantId,
    orderId: o.payment.orderId,
    attemptId: o.payment.attemptId,
    payerId: o.payerId,
    contactId: o.contactId,
    contactVersion: o.contactVersion,
    amountMinor: kind === 'prepayment' ? o.payment.amountMinor : (o.refund?.amountMinor ?? 0),
    refundId: kind === 'prepayment' ? null : (o.refund?.refundId ?? null),
    documentId: uid(),
    state: 'issued',
    jobId: uid(),
    originalId: uid(),
    journal: {
      reason: 'issued',
      state: 'issued',
      review: false,
      revision: 1,
      proofId: uid(),
      intentDigest: 'a'.repeat(64),
    },
  };
}
export function advance(tx: LockedBook, o: PersonalOrder) {
  recordReceipt(tx, worker, o.payment, o.contactId, o.payment.amountMinor, receipt(o));
}
export function reserve(
  tx: LockedBook,
  o: PersonalOrder,
  amountMinor = o.payment.amountMinor,
): RefundRow {
  const refundId = uid();
  const { orderId, attemptId } = o.payment;
  reserveRefund(tx, worker, { orderId, attemptId, refundId, amountMinor });
  const who = uid();
  return {
    orderId,
    attemptId,
    refundId,
    amountMinor,
    state: 'confirmed',
    reason: 'cancellation',
    version: 5,
    requestedBy: uid(),
    decidedBy: uid(),
    recordedBy: who,
    claimedBy: who,
    verifiedBy: uid(),
    recordedEvidenceId: uid(),
    verifiedEvidenceId: uid(),
    claimDigest: 'a'.repeat(64),
    recordDigest: 'b'.repeat(64),
    closed: false,
  };
}
export function complete(tx: LockedBook, o: PersonalOrder) {
  const r = reserve(tx, o);
  recordRefund(tx, worker, o.payment, r);
  recordReceipt(tx, worker, o.payment, o.contactId, r.amountMinor, receipt(o, 'refund'));
}
