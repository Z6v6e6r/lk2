import type { components } from '@phub/api-contracts';
import { isId, saleTime } from '../game-sales/order-status.js';
import { belongs, command, type Access, type OpenGame } from './open-game.js';

type Seat = components['schemas']['OpenSeat'];
type Offer = NonNullable<OpenGame['mine']['seatOffer']>;
export type Quote = Offer & { quoteId: string; holdId?: string };

export type Target = Readonly<{
  access: Readonly<Access>;
  gameId: string;
  stationId: string;
  receiptContactId: string;
  expectedVersion: number;
  seat: Seat['seat'];
  seatVersion: number;
  applicationId?: string;
  applicationVersion?: number;
  inviteExpiresAt?: string;
}>;

// The host must verify its authenticated binding, never derive access from the
// input. It returns the scope it actually checked with that owner's response.
export type SeatQuoteReader = (target: Target) => Promise<{
  target: Target;
  offer: Omit<Offer, 'seats'> & { seats: number[]; quoteId: string };
} | null>;

function selection(
  game: OpenGame,
  stationId: string,
  seats: Seat[],
  now: number,
): Target | undefined {
  const { mine, gameId, rosterVersion: expectedVersion } = game;
  const { myApplication: app, receiptContactId, keys } = mine;
  const close = saleTime(game.recruitmentClosesAt);
  if (
    game.status !== 'recruiting' ||
    mine.organizer ||
    mine.myOrders?.length ||
    !receiptContactId ||
    !isId(receiptContactId) ||
    !(now < close)
  )
    return;
  const seat = app
    ? seats.find((s) => s.seat === app.seat)
    : seats.find((s) => s.state === 'available');
  if (!seat || !(app ? keys.acceptInvite : keys.apply)) return;
  const base = {
    access: Object.freeze({ ...mine.access }),
    gameId,
    stationId,
    receiptContactId,
    expectedVersion,
    seat: seat.seat,
    seatVersion: seat.seatVersion,
  };
  if (!app) return Object.freeze(base);
  if (
    app.state !== 'invited' ||
    seat.state !== 'invited' ||
    !app.expiresAt ||
    !(now < saleTime(app.expiresAt) && saleTime(app.expiresAt) <= close)
  )
    return;
  return Object.freeze({
    ...base,
    applicationId: app.applicationId,
    applicationVersion: app.applicationVersion,
    inviteExpiresAt: app.expiresAt,
  });
}

export function sameTarget(a: Target | undefined, b: Target | undefined) {
  if (!a || !b) return a === b;
  return (
    belongs(a.access, b.access) &&
    a.stationId === b.stationId &&
    a.gameId === b.gameId &&
    a.receiptContactId === b.receiptContactId &&
    a.expectedVersion === b.expectedVersion &&
    a.seat === b.seat &&
    a.seatVersion === b.seatVersion &&
    a.applicationId === b.applicationId &&
    a.applicationVersion === b.applicationVersion &&
    a.inviteExpiresAt === b.inviteExpiresAt
  );
}

// A failed price read must leave the roster and existing orders readable.
// Sending always re-reads both the roster and the quote, including their deadlines.
export async function personalQuote(
  game: OpenGame,
  stationId: string,
  seats: Seat[],
  read: SeatQuoteReader | undefined,
) {
  const target = selection(game, stationId, seats, Date.now());
  if (!target || !read) return;
  // A slow owner cannot block the rest of the catalog. Ignore late replies
  // both during display and at confirmation. Never retry a timed-out read.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 4000);
  });
  const intent = target.applicationId ? 'acceptInvite' : 'apply';
  try {
    const reply = await Promise.race([read(target), deadline]);
    if (!reply || !sameTarget(target, reply.target)) return;
    const o = reply.offer;
    if (
      !isId(o.quoteId) ||
      o.offerId !== o.quoteId ||
      Object.hasOwn(o, 'holdId') ||
      !Array.isArray(o.seats) ||
      o.seats.length !== 1 ||
      o.seats[0] !== target.seat ||
      o.priceVersion > 2147483647 ||
      o.termsVersion > 2147483647 ||
      (target.inviteExpiresAt && !(saleTime(o.expiresAt) <= saleTime(target.inviteExpiresAt)))
    )
      return;
    const quote: Quote = {
      quoteId: o.quoteId,
      offerId: o.offerId,
      seats: [target.seat],
      priceVersion: o.priceVersion,
      termsVersion: o.termsVersion,
      rosterVersion: o.rosterVersion,
      amountMinor: o.amountMinor,
      expiresAt: o.expiresAt,
      sellerName: o.sellerName,
      requiresConversion: o.requiresConversion,
    };
    if (!command({ ...game, mine: { ...game.mine, seatOffer: quote } }, intent, Date.now())) return;
    return { target, quote };
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}
