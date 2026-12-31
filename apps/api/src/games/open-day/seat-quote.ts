import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { id, requireSale } from '../local-orders/order.js';
import { gameSaleVersion } from '../local-payments/seller-profile.js';
import { deadlines, priceSeat } from '../open-rules/rules.js';
import { active, openLedger, proof, state } from '../open-seats/book.js';
import { invitation } from '../open-seats/contract.js';
import type { Loaded, Store } from '../open-seats/store.js';

// A seat number never substitutes for the original invitation or its owner.
export const seatSelection = invitation.or(invitation.omit({ applicationId: true }));
type Selection = z.infer<typeof seatSelection>;

export async function verifyQuoteContact(db: Store, contactId: string, version: number) {
  const contact = Object.freeze({
    tenantId: db.tenant,
    payerId: db.actor.actorId,
    contactId,
    version: gameSaleVersion.parse(version),
  });
  requireSale(
    isDeepStrictEqual(await db.options.verifiedContact(db.db, contact), contact),
    'FORBIDDEN',
  );
}

function checkSeat(s: Loaded, actorId: string, input: Selection, now: number) {
  const { b, r } = s;
  requireSale(
    actorId !== b.organizerId && b.state === 'confirmed' && r.scheduled && r.state === 'recruiting',
    'FORBIDDEN',
  );
  requireSale(input.expectedVersion === r.revision);
  const close = r.closesAt.getTime();
  requireSale(
    close === Date.parse(deadlines(b.startsAt.toISOString()).recruitmentClosesAt) && now < close,
    'SALE_QUOTE_EXPIRED',
  );
  const current = s.apps.filter(active);
  const own = current.find((a) => a.playerId === actorId);
  if (!('applicationId' in input)) {
    requireSale(
      !own && !current.some((a) => a.state === 'queued' || a.seat === input.seat),
      'FORBIDDEN',
    );
    return close;
  }
  requireSale(
    own?.id === input.applicationId &&
      own.state === 'invited' &&
      own.seat === input.seat &&
      own.expiresAt &&
      now < own.expiresAt.getTime() &&
      own.expiresAt.getTime() <= close,
    'FORBIDDEN',
  );
  return own.expiresAt.getTime();
}

// The booking, interval, roster, applications and orders are locked by the
// same D07 store as apply/acceptInvite. This read never creates a quote or hold.
export async function readSeatQuote(
  db: Store,
  s: Loaded,
  receiptContactId: string,
  input: Selection,
) {
  const { b, r } = s;
  const { actorId, stationId } = db.actor;
  const now = await db.now();
  const close = checkSeat(s, actorId, input, now);
  const tx = openLedger(db, s, now);
  requireSale(state(tx, s) === 'recruiting');
  const fence = await proof(db, s, tx);
  const { sellerProfileId, sellerProfileVersion } = tx.book.terms;
  const result = await db.db.query<{ quoteId: string; expiresAt: Date; version: number }>(
    `
 select q.id "quoteId", q.expires_at "expiresAt", c.version
 from games.sale_quotes q
 join profile.contacts c on c.tenant_id=q.tenant_id and c.user_id=q.payer_id
 where q.tenant_id=$1 and q.payer_id=$2 and q.station_id=$3 and q.interval_id=$4
 and q.profile_id=$5 and q.profile_version=$6 and q.amount_minor=$7 and q.terms_version=$8
 and q.protection_revision=$9 and q.currency='RUB' and c.id=$10 and c.type in ('EMAIL','PHONE')
 and q.expires_at>$11 and q.service_id=$12 and q.service_version=$13
 limit 2 for share of q,c`,
    [
      db.tenant,
      actorId,
      stationId,
      b.intervalId,
      sellerProfileId,
      sellerProfileVersion,
      b.amountMinor,
      b.termsVersion,
      fence.expectedVersion,
      receiptContactId,
      new Date(await db.now()),
      b.serviceId,
      b.serviceVersion,
    ],
  );
  const row = result.rows[0];
  requireSale(row && result.rows.length === 1 && row.quoteId !== b.quoteId, 'SALE_QUOTE_EXPIRED');
  const quoteId = id.parse(row.quoteId);
  await verifyQuoteContact(db, receiptContactId, row.version);
  const expires = Math.min(
    close,
    row.expiresAt.getTime(),
    Date.parse(fence.validUntil),
    Date.parse(tx.book.binding.seller.profile.validUntil),
  );
  requireSale((await db.now()) < expires, 'SALE_QUOTE_EXPIRED');
  requireSale(db.options.admit(db.actor, b.intervalId) === true, 'SALE_PROTECTION_UNVERIFIED');
  const amount = priceSeat(b.amountMinor, input.seat, db.options.benefit(db.actor, quoteId));
  return {
    offerId: quoteId,
    quoteId,
    seats: [input.seat] as [number],
    rosterVersion: r.revision,
    amountMinor: amount.amountMinor,
    priceVersion: b.priceVersion,
    termsVersion: b.termsVersion,
    sellerName: db.options.sellerName,
    requiresConversion: false,
    expiresAt: new Date(expires).toISOString(),
  };
}
