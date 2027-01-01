import { randomUUID as uuid } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AdminApiComponents, components } from '@phub/api-contracts';
import { queryOne } from '../../../../../packages/database/src/connection.js';
import { currentSaleProtection } from '../local-offers/protection.js';
import { requireSale, type Actor } from '../local-orders/order.js';
import { profileSchema } from '../local-payments/seller-profile.js';
import { assertPinnedRoute, assertSaleProfile } from '../local-payments/seller-profile.js';
import {
  inspectGame,
  openBook,
  type LockedBook,
  type PersonalOrder,
} from '../share-settlement/ledger.js';
import { startShare } from '../share-settlement/checkout.js';
import { type Mutation } from './contract.js';
import type { Application, Loaded, Store } from './store.js';

type User = components['schemas']['OpenGameRoster'];
type Desk = AdminApiComponents['schemas']['AdminOpenGameRoster'];
export function openLedger(db: Store, s: Loaded, now: number) {
  const { r, b, orders } = s;
  const profile = profileSchema.parse(b.profile);
  const { acquiring, fiscal } = db.options.port.route;
  // A changed emulator configuration must never move a committed order to a new route.
  const seller = orders[0]?.snapshot?.order.payment.seller ?? {
    profile,
    merchantId: acquiring.merchantId,
    cashboxId: fiscal.cashboxId,
  };
  const binding = {
    tenantId: db.tenant,
    stationId: db.actor.stationId,
    courtId: b.courtId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    poolVersion: b.poolVersion,
    mappingVersion: b.mappingVersion,
    serviceId: b.serviceId,
    serviceVersion: b.serviceVersion,
    saleScope: 'NEW_SALE_PREBLOCKED' as const,
    currency: 'RUB' as const,
    seller,
  };
  const book = openBook(
    {
      tenantId: db.tenant,
      gameId: r.gameId,
      bookingId: b.bookingId,
      organizerId: b.organizerId,
      startsAt: binding.startsAt,
      sellerProfileId: profile.sellerProfileId,
      sellerProfileVersion: profile.sellerProfileVersion,
      termsVersion: b.termsVersion,
      priceVersion: b.priceVersion,
      courtMinor: b.amountMinor,
      currency: 'RUB',
    },
    binding,
    orders[0]?.snapshot?.offerId ?? uuid(),
  );
  book.rosterVersion = r.revision;
  book.cancelled = r.state === 'cancelled';
  for (const row of orders) {
    const o = row.snapshot?.order;
    requireSale(
      o &&
        o.payment.orderId === row.id &&
        o.payment.attemptId === row.attemptId &&
        o.payerId === row.payerId &&
        o.contactId === row.contactId &&
        row.amountMinor === o.payment.amountMinor &&
        row.snapshot.offerId === book.offerId &&
        isDeepStrictEqual(o.payment, {
          ...binding,
          orderId: row.id,
          attemptId: row.attemptId,
          amountMinor: row.amountMinor,
        }) &&
        row.state === storedStatus(o),
    );
    book.orders.push(o);
    book.documents.push(...row.snapshot.documents);
  }
  const tx: LockedBook = {
    book,
    now,
    allows: (actor, _scope, stationId) =>
      actor.tenantId === db.tenant &&
      actor.actorId === db.actor.actorId &&
      stationId === db.actor.stationId,
  };
  return tx;
}
export function storedStatus(o: PersonalOrder) {
  if (o.refund?.bankConfirmed)
    return o.refund.amountMinor === o.payment.amountMinor ? 'refunded' : 'partially_refunded';
  return o.paymentStatus;
}
export function state(tx: LockedBook, s: Loaded): User['status'] {
  if (s.r.state === 'cancelled') return 'cancelled';
  if (
    s.r.declinedOffer ||
    tx.book.orders.some(
      (o) =>
        o.payerId === tx.book.terms.organizerId &&
        o.assignment.kind === 'seat' &&
        o.paymentStatus === 'declined',
    ) ||
    tx.book.orders.some(
      (o) =>
        (o.detached === 'leave' && !o.refund?.bankConfirmed) ||
        (o.detached === 'late' && !o.refund?.documentId),
    )
  )
    return 'reconciling';
  if (
    s.r.state === 'draft' &&
    !tx.book.orders.some((o) => o.paymentStatus === 'captured' && !o.detached)
  )
    return 'draft';
  return (
    {
      cancelled: 'cancelled',
      draft: 'draft',
      reconcile: 'reconciling',
      cancel_and_refund: 'reconciling',
      recruiting: 'recruiting',
      offer: 'topup',
      complete: 'confirmed',
      whole_court: 'converted',
    } as const
  )[inspectGame(tx.book, tx.now).state];
}
export const active = (a: Application) => a.state !== 'left' && a.state !== 'expired';
function application(a: Application): Desk['applications'][number] {
  const base = { applicationId: a.id, applicationVersion: a.revision };
  const seat = a.seat as 1 | 2 | 3 | 4;
  switch (a.state) {
    case 'queued':
      return { ...base, state: a.state, queuePosition: a.position! };
    case 'invited':
    case 'held':
      return { ...base, state: a.state, seat, expiresAt: a.expiresAt!.toISOString() };
    case 'paid':
    case 'pending':
      return { ...base, state: a.state, seat };
    case 'left':
    case 'expired':
      return { ...base, state: a.state, ...(a.seat ? { seat } : {}) };
    default:
      throw Error('COVERAGE_HAS_NO_PLAYER');
  }
}
export function view(db: Store, s: Loaded, tx: LockedBook, desk: boolean): User | Desk {
  const { r, b, apps, orders } = s;
  const base = {
    gameId: r.gameId,
    bookingId: b.bookingId,
    stationId: db.actor.stationId,
    courtId: b.courtId,
    status: state(tx, s),
    rosterVersion: r.revision,
    startsAt: b.startsAt.toISOString(),
    recruitmentClosesAt: r.closesAt.toISOString(),
    topUpExpiresAt: r.topupUntil.toISOString(),
    seats: ([1, 2, 3, 4] as const).map((seat) => {
      const a = apps.find((a) => a.seat === seat && active(a));
      return {
        seat,
        state:
          a && a.state !== 'expired' && a.state !== 'left' && a.state !== 'queued'
            ? a.state
            : ('available' as const),
        seatVersion: r.seatVersions[seat - 1]!,
      };
    }),
  };
  if (desk)
    return { ...base, applications: apps.filter((a) => a.state !== 'covered').map(application) };
  const own = apps.find((a) => a.playerId === db.actor.actorId && active(a));
  const result: User = {
    ...base,
    myOrders: orders
      .filter((o) => o.payerId === db.actor.actorId)
      .map((row) => {
        const { assignment: a, payment } = row.snapshot.order;
        return {
          orderId: row.id,
          orderVersion: row.revision,
          kind: a.kind,
          seats: (a.kind === 'seat' ? [a.seat] : a.offer.seats) as (1 | 2 | 3 | 4)[],
          amountMinor: payment.amountMinor,
          currency: 'RUB',
          paymentStatus: row.state as User['myOrders'][number]['paymentStatus'],
          documentIds: row.documentIds,
        };
      }),
  };
  requireSale(
    result.myOrders.length <= 100 && result.myOrders.every((o) => o.documentIds.length <= 100),
  );
  if (own) {
    const a = application(own);
    requireSale(a.state !== 'left' && a.state !== 'expired');
    result.myApplication = a as NonNullable<User['myApplication']>;
  }
  if (base.status === 'topup' && db.actor.actorId === b.organizerId) {
    const decision = inspectGame(tx.book, tx.now);
    requireSale(decision.state === 'offer');
    const {
      offerId,
      rosterVersion,
      termsVersion,
      priceVersion,
      seats,
      amountMinor,
      currency,
      expiresAt,
      requiresConversion,
    } = decision.offer;
    result.topUpOffer = {
      offerId,
      rosterVersion,
      termsVersion,
      priceVersion,
      sellerName: db.options.sellerName,
      seats: seats as (1 | 2 | 3 | 4)[],
      amountMinor,
      currency,
      expiresAt,
      requiresConversion,
    };
  }
  return result;
}

// Verify the physical fence separately from permission to sell a new share.
// Closing admission must not discard a journal observation for a prior order.
export async function protection(
  db: Pick<Store, 'db' | 'tenant' | 'now'>,
  s: { b: Pick<Loaded['b'], 'enabled' | 'intervalId' | 'protectionRevision'> },
) {
  const { b } = s;
  const current = await queryOne<{
    revision: number;
    evidenceId: string;
    state: string;
    verifiedAt: Date;
    validUntil: Date;
  }>(
    db.db,
    `
 select revision,evidence_id "evidenceId",
 case when isfinite(verified_at) and isfinite(valid_until)
   and extract(epoch from valid_until)-extract(epoch from verified_at) <= 300
   then state else 'UNKNOWN' end as state,
 verified_at "verifiedAt",valid_until "validUntil"
 from games.sale_protection where tenant_id=$1 and interval_id=$2 order by revision desc limit 1 for share`,
    [db.tenant, b.intervalId],
  );
  const now = await db.now();
  return b.enabled &&
    current &&
    current.state === 'VERIFIED' &&
    current.revision >= b.protectionRevision &&
    current.verifiedAt instanceof Date &&
    current.validUntil instanceof Date &&
    currentSaleProtection(current.verifiedAt.getTime(), current.validUntil.getTime(), now)
    ? { current, now }
    : null;
}
export async function proof(db: Store, s: Loaded, tx: LockedBook) {
  const { seller, stationId, tenantId, courtId, startsAt, endsAt, poolVersion, mappingVersion } =
    tx.book.binding;
  const verified = await protection(db, s);
  requireSale(
    verified && db.options.admit(db.actor, s.b.intervalId) === true,
    'SALE_PROTECTION_UNVERIFIED',
  );
  const { current, now } = verified;
  requireSale(
    isDeepStrictEqual(seller.profile, profileSchema.parse(s.b.profile)),
    'SALE_PROFILE_INACTIVE',
  );
  assertPinnedRoute(seller, db.options.port.route);
  assertSaleProfile(tx.book.binding, [seller], now);
  return {
    tenantId,
    stationId,
    courtId,
    startsAt,
    endsAt,
    poolVersion,
    mappingVersion,
    protectionMode: 'PREBLOCKED' as const,
    protectionState: 'VERIFIED' as const,
    verifiedAt: current.verifiedAt.toISOString(),
    validUntil: current.validUntil.toISOString(),
    evidenceId: current.evidenceId,
    expectedVersion: current.revision,
  };
}

type Charge = Extract<
  Mutation,
  { op: 'apply' | 'create' | 'acceptInvite' | 'acceptTopUp' }
>['body'];
export async function charge(
  db: Store,
  s: Loaded,
  tx: LockedBook,
  actor: Actor,
  key: string,
  c: Charge,
  application: Application | null,
) {
  requireSale('acceptedAmountMinor' in c);
  const { b, r } = s;
  const { actorId: payerId, tenantId } = actor;
  const contact = await queryOne<{ version: number }>(
    db.db,
    `select version from profile.contacts where tenant_id=$1 and id=$2 and user_id=$3 and type in ('EMAIL','PHONE') for share`,
    [tenantId, c.receiptContactId, payerId],
  );
  requireSale(contact, 'FORBIDDEN');
  const binding = Object.freeze({
    tenantId,
    payerId,
    contactId: c.receiptContactId,
    version: contact.version,
  });
  requireSale(
    isDeepStrictEqual(await db.options.verifiedContact(db.db, binding), binding),
    'FORBIDDEN',
  );
  const protection = await proof(db, s, tx);
  const { book } = tx;
  const order = {
    ...book.binding,
    orderId: uuid(),
    attemptId: uuid(),
    amountMinor: c.acceptedAmountMinor,
  };
  const hold = { gameId: r.gameId, tenantId, payerId, participantId: payerId };
  const common = {
    payerId,
    port: db.options.port,
    priceVersion: b.priceVersion,
    termsVersion: b.termsVersion,
    contact: { id: c.receiptContactId, ownerId: payerId, version: contact.version },
  };
  const gate = { payable: true, heads: [book.binding.seller], order, protection };
  if ('quoteId' in c) {
    requireSale(application && application.seat);
    const seat = application.seat,
      seatVersion = r.seatVersions[seat - 1]!;
    const quote = await queryOne<{ expiresAt: Date }>(
      db.db,
      `select expires_at "expiresAt" from games.sale_quotes
 where tenant_id=$1 and id=$2 and payer_id=$3 and interval_id=$4 and profile_id=$5 and profile_version=$6
 and amount_minor=$7 and terms_version=$8 and protection_revision=$9 for share`,
      [
        tenantId,
        c.quoteId,
        payerId,
        b.intervalId,
        book.terms.sellerProfileId,
        book.terms.sellerProfileVersion,
        b.amountMinor,
        c.termsVersion,
        protection.expectedVersion,
      ],
    );
    requireSale(quote, 'SALE_QUOTE_EXPIRED');
    tx.now = await db.now();
    const expiry = Math.min(
      quote.expiresAt.getTime(),
      r.closesAt.getTime(),
      application.expiresAt?.getTime() ?? Infinity,
      b.state === 'held' ? b.holdExpiresAt.getTime() : Infinity,
    );
    requireSale(tx.now < expiry, 'SALE_HOLD_EXPIRED');
    const applicationId = application.id;
    const benefit = db.options.benefit(db.actor, c.quoteId);
    const outcome = startShare(
      tx,
      actor,
      key,
      {
        kind: 'seat',
        gameId: r.gameId,
        bookingId: b.bookingId,
        rosterVersion: r.revision,
        applicationId,
        seat,
        seatVersion,
        priceVersion: b.priceVersion,
        termsVersion: c.termsVersion,
        amountMinor: c.acceptedAmountMinor,
        currency: 'RUB',
      },
      () => ({
        ...common,
        hold: { ...hold, seat, seatVersion, applicationId, benefit },
        gate: { ...gate, now: tx.now, holdExpiresAt: new Date(expiry).toISOString() },
      }),
    );
    requireSale(outcome.created);
  } else {
    tx.now = await db.now();
    const decision = inspectGame(book, tx.now);
    requireSale(
      decision.state === 'offer' &&
        c.offerId === decision.offer.offerId &&
        c.priceVersion === decision.offer.priceVersion &&
        c.termsVersion === decision.offer.termsVersion &&
        isDeepStrictEqual(c.seats, decision.offer.seats) &&
        c.acceptedAmountMinor === decision.offer.amountMinor,
    );
    const outcome = startShare(
      tx,
      actor,
      key,
      {
        kind: 'topup',
        offer: decision.offer,
        accept: true,
        convertToWholeCourt: c.confirmConversion,
      },
      () => ({
        ...common,
        hold: null,
        gate: { ...gate, now: tx.now, holdExpiresAt: decision.offer.expiresAt },
      }),
    );
    requireSale(outcome.created);
  }
  const o = book.orders.at(-1)!;
  const a = o.assignment;
  if (application) await db.app(r, { ...application, state: 'pending', expiresAt: null });
  await db.one(
    `insert into games.open_share_orders(tenant_id,game_id,id,kind,payer_id,application_id,seat,offer_id,
 receipt_contact_id,topup_seats,roster_version,terms_version,price_version,amount_minor,confirmed_conversion,state,revision)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending',1)`,
    [
      tenantId,
      r.gameId,
      order.orderId,
      a.kind,
      payerId,
      application?.id ?? null,
      application?.seat ?? null,
      'quoteId' in c ? c.quoteId : c.offerId,
      c.receiptContactId,
      'seats' in c ? c.seats : null,
      r.revision,
      b.termsVersion,
      b.priceVersion,
      c.acceptedAmountMinor,
      'confirmConversion' in c && c.confirmConversion,
    ],
  );
  await db.one(
    `insert into games.open_attempts(tenant_id,order_id,payer_id,attempt_id,snapshot) values($1,$2,$3,$4,$5)`,
    [
      tenantId,
      order.orderId,
      payerId,
      order.attemptId,
      {
        order: o,
        offerId: book.offerId,
        documents: [],
        // Preserve the locked invitation's deadline before its pending projection clears it.
        ...(application?.state === 'invited' && application.expiresAt
          ? { acceptedInviteUntil: application.expiresAt.toISOString() }
          : {}),
      },
    ],
  );
  if (a.kind === 'topup')
    for (const seat of a.offer.seats) {
      r.seatVersions[seat - 1] = r.seatVersions[seat - 1]! + 1;
      await db.app(r, {
        id: uuid(),
        playerId: null,
        seat,
        revision: 1,
        state: 'covered',
        position: null,
        expiresAt: null,
        coveredBy: order.orderId,
      });
    }
}
