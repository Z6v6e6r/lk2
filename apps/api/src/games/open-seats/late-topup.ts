import { isDeepStrictEqual } from 'node:util';
import { id, requireSale } from '../local-orders/order.js';
import { offerSchema } from '../open-rules/rules.js';
import type { LockedBook, PersonalOrder } from '../share-settlement/ledger.js';
import { capture, type LateCapture } from './late-invite.js';
import type { Store, Loaded } from './store.js';

// Only a completed full return of the original top-up can unblock the separate
// underfill decision. Retain the covered claims as a fence, never as paid seats.
export function settledTopUp(tx: LockedBook, o: PersonalOrder) {
  const r = o.refund;
  const docs = tx.book.documents.filter((d) => d.orderId === o.payment.orderId);
  return (
    o.assignment.kind === 'topup' &&
    o.payerId === tx.book.terms.organizerId &&
    o.paymentStatus === 'captured' &&
    o.detached === 'late' &&
    r?.bankConfirmed === true &&
    r.amountMinor === o.payment.amountMinor &&
    id.safeParse(r.verifiedEvidenceId).success &&
    id.safeParse(r.refundId).success &&
    id.safeParse(o.advanceId).success &&
    id.safeParse(r.documentId).success &&
    r.documentId !== o.advanceId &&
    docs.length === 2 &&
    docs.some((d) => d.documentId === o.advanceId) &&
    docs.some((d) => d.documentId === r.documentId)
  );
}

export async function assertLateTopUp(
  db: Store,
  s: Loaded,
  tx: LockedBook,
  o: PersonalOrder,
  evidence: LateCapture,
) {
  const a = o.assignment;
  requireSale(a.kind === 'topup');
  const offer = offerSchema.parse(a.offer);
  const fact = capture.parse(evidence);
  const captured = Date.parse(fact.capturedAt);
  const deadline = s.r.topupUntil.getTime();
  const claims = s.apps.filter((x) => x.state === 'covered');
  requireSale(
    !tx.book.cancelled &&
      s.r.scheduled &&
      s.b.state === 'confirmed' &&
      o.paymentStatus === 'captured' &&
      o.detached === 'late' &&
      !o.refund &&
      o.payerId === s.b.organizerId &&
      fact.attemptId === o.payment.attemptId &&
      fact.bankId === o.bankId &&
      fact.revision === o.paymentRevision &&
      captured >= deadline &&
      captured <= tx.now &&
      Date.parse(o.expiresAt) === deadline &&
      Date.parse(offer.expiresAt) === deadline &&
      offer.gameId === s.r.gameId &&
      offer.bookingId === s.b.bookingId &&
      offer.termsVersion === s.b.termsVersion &&
      offer.priceVersion === s.b.priceVersion &&
      offer.sellerProfileId === tx.book.terms.sellerProfileId &&
      offer.sellerProfileVersion === tx.book.terms.sellerProfileVersion &&
      offer.amountMinor === o.payment.amountMinor &&
      offer.offerId === tx.book.offerId &&
      offer.requiresConversion === (offer.seats.length === 3) &&
      a.convertToWholeCourt === offer.requiresConversion &&
      claims.every((x) => x.coveredBy === o.payment.orderId && x.playerId === null) &&
      isDeepStrictEqual(claims.map((x) => x.seat).sort(), offer.seats),
  );
  // Require the organizer's original, unique acceptance, not today's roster
  // version or an offer reconstructed from the remaining participants.
  const result = await db.db.query(
    `select 1 from games.open_share_orders o
    join games.open_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.payer_id=o.payer_id
    join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.game_id
      and c.operation='open.acceptTopUp' and c.actor_id=o.payer_id and c.aggregate_version=o.roster_version+1
    where o.tenant_id=$1 and o.game_id=$2 and o.payer_id=$3 and o.id=$4 and o.kind='topup'
      and o.state='captured' and o.offer_id=$5 and o.topup_seats=$6::smallint[] and o.roster_version=$7
      and o.terms_version=$8 and o.price_version=$9 and o.confirmed_conversion=$10 and o.amount_minor=$11
      and t.attempt_id=$12 and t.bank_id=$13 and t.payment_revision=$14 and t.detached='late'
    for share of t,o`,
    [
      db.tenant,
      s.r.gameId,
      o.payerId,
      o.payment.orderId,
      offer.offerId,
      offer.seats,
      offer.rosterVersion,
      offer.termsVersion,
      offer.priceVersion,
      offer.requiresConversion,
      offer.amountMinor,
      fact.attemptId,
      fact.bankId,
      fact.revision,
    ],
  );
  requireSale(result.rowCount === 1);
}
