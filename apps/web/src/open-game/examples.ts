import type { OpenGame, OpenGameFeed } from './open-game.js';

// Synthetic D01 seed. This module is only imported by the isolated component tests.
export const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const access = { tenantId: id(1), userId: id(2), grantId: id(3) };
export const close = Date.parse('2030-01-16T13:00:00Z');
export const stamp = (minutes: number) => new Date(close + minutes * 60_000).toISOString();
export function listing(): OpenGame {
  return {
    gameId: id(4),
    rosterVersion: 4,
    status: 'recruiting',
    station: 'Ясенево',
    court: 'Корт №3',
    startsAt: stamp(120),
    endsAt: stamp(210),
    recruitmentClosesAt: stamp(0),
    topUpExpiresAt: stamp(15),
    seats: [
      { seat: 1, state: 'paid' },
      { seat: 2, state: 'paid' },
      { seat: 3, state: 'available' },
      { seat: 4, state: 'available' },
    ],
    mine: {
      gameId: id(4),
      access: { ...access },
      organizer: false,
      seller: 'Учебный клуб',
      terms:
        'До оплаты можно отказаться без списания. Возврат после оплаты зависит от срока отмены.',
      receiptContactId: id(5),
      seatOffer: {
        offerId: id(6),
        sellerName: 'Учебный клуб',
        seats: [3],
        rosterVersion: 4,
        amountMinor: 2500,
        priceVersion: 1,
        termsVersion: 2,
        requiresConversion: false,
        expiresAt: stamp(0),
      },
      keys: { apply: id(7) },
    },
  };
}
export function held(): OpenGame {
  const g = listing();
  g.mine.keys = { pay: id(8) };
  g.mine.myApplication = {
    applicationId: id(9),
    applicationVersion: 2,
    state: 'held',
    seat: 3,
    expiresAt: stamp(-10),
  };
  g.mine.myOrder = {
    access: { ...access },
    gameId: g.gameId,
    applicationId: id(9),
    orderId: id(10),
    orderVersion: 1,
    kind: 'seat',
    seats: [3],
    amountMinor: 2500,
    currency: 'RUB',
    paymentStatus: 'not_started',
    refund: 'none',
  };
  g.seats[2]!.state = 'held';
  return g;
}

export function underfilled(count: 1 | 2 | 3): OpenGame {
  const g = listing();
  g.status = 'topup';
  g.mine.organizer = true;
  g.seats.forEach((s) => (s.state = s.seat <= count ? 'paid' : 'available'));
  g.mine.myApplication = { applicationId: id(11), applicationVersion: 3, state: 'paid', seat: 1 };
  g.mine.myOrder = {
    access: { ...access },
    gameId: g.gameId,
    applicationId: id(11),
    orderId: id(12),
    orderVersion: 2,
    kind: 'seat',
    seats: [1],
    amountMinor: 2501,
    currency: 'RUB',
    paymentStatus: 'captured',
    refund: 'none',
  };
  g.mine.topUpOffer = {
    ...g.mine.seatOffer!,
    offerId: id(13),
    seats: g.seats.slice(count).map((s) => s.seat),
    amountMinor: 2500 * (4 - count),
    expiresAt: stamp(15),
    requiresConversion: count === 1,
  };
  delete g.mine.seatOffer;
  g.mine.keys = { acceptTopUp: id(14), declineTopUp: id(15) };
  return g;
}
export function feed(...entries: OpenGame[]): OpenGameFeed {
  return { access: { ...access }, freshUntil: stamp(30), entries };
}
