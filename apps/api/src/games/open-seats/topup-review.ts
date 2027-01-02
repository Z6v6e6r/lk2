import { settledTopUp } from './late-topup.js';
import { id, requireSale } from '../local-orders/order.js';
import { gameSaleVersion } from '../local-payments/seller-profile.js';
import { openLedger } from './book.js';
import { checkMode, principal, type OpenOptions, type Principal } from './contract.js';
import { inStore } from './store.js';

// Server-to-server test composition only. Never infer finance access from the
// roster, worker or cancellation grants. No payment or cancellation commands.
export async function readOpenTopUpReview(options: OpenOptions, actor: Principal, gameId: string) {
  checkMode(options);
  const p = Object.freeze(principal.parse(actor));
  requireSale(id.parse(gameId) === gameId);
  const authorize = async () => {
    requireSale((await options.canReadTopUpReview?.(p, gameId)) === true, 'FORBIDDEN');
  };
  await authorize();
  const result = await inStore(options, p, async (db) => {
    await db.active();
    const booking = await db.lock({ gameId });
    const s = await db.load(gameId, booking);
    const tx = openLedger(db, s, await db.now());
    const { book, now } = tx;
    requireSale(s.r.gameId === gameId && gameSaleVersion.safeParse(s.r.revision).success);
    const items: Array<{
      orderId: string;
      kind: 'TOPUP';
      reason: 'LATE_CAPTURE' | 'UNKNOWN_ATTEMPT';
      amountMinor: number;
      currency: 'RUB';
    }> = [];
    let seen = false;
    for (const row of s.orders) {
      const o = row.snapshot.order;
      requireSale(row.kind === o.assignment.kind);
      if (o.assignment.kind !== 'topup') continue;
      const { offer } = o.assignment;
      requireSale(
        !seen &&
          o.payerId === booking.organizerId &&
          row.detached === o.detached &&
          row.bankId === o.bankId &&
          row.paymentRevision === o.paymentRevision &&
          offer.offerId === book.offerId &&
          row.offerId === offer.offerId &&
          offer.termsVersion === booking.termsVersion &&
          offer.priceVersion === booking.priceVersion &&
          offer.gameId === gameId &&
          offer.bookingId === booking.bookingId &&
          offer.amountMinor === row.amountMinor &&
          offer.currency === 'RUB' &&
          Date.parse(offer.expiresAt) === s.r.topupUntil.getTime() &&
          Date.parse(o.expiresAt) === s.r.topupUntil.getTime() &&
          Number.isSafeInteger(row.amountMinor) &&
          row.amountMinor > 0 &&
          row.amountMinor <= 10_000_000 &&
          id.parse(row.id) === row.id &&
          id.parse(row.attemptId) === row.attemptId,
      );
      seen = true;
      // A regular in-progress checkout is not an incident. The journal preserves
      // inconclusive observations as pending. Its amount is never proof of capture.
      if (o.paymentStatus === 'pending') {
        requireSale(o.detached === null);
        if (now < s.r.topupUntil.getTime()) continue;
      } else {
        if (o.detached !== 'late') continue;
        requireSale(
          o.paymentStatus === 'captured' && id.safeParse(o.bankId).success && o.paymentRevision > 0,
        );
        if (o.refund?.documentId) {
          requireSale(settledTopUp(tx, o));
          continue;
        }
      }
      items.push({
        orderId: row.id,
        kind: 'TOPUP',
        reason: o.paymentStatus === 'pending' ? 'UNKNOWN_ATTEMPT' : 'LATE_CAPTURE',
        amountMinor: row.amountMinor,
        currency: 'RUB',
      });
    }
    return {
      tenantId: p.tenantId,
      stationId: p.stationId,
      gameId,
      rosterVersion: s.r.revision,
      items,
    };
  });
  await authorize();
  return result;
}
