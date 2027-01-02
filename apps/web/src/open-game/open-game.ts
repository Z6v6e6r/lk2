import type { NoticeActions } from './order-notice.js';
import type { components } from '@phub/api-contracts';
import { isId, saleTime } from '../game-sales/order-status.js';

// Only the authenticated roster supplies seat ownership and personal orders.
export type PersonalOrder = components['schemas']['OpenSeatOrder'] & { returnedMinor?: number };
export type Access = { tenantId: string; userId: string; grantId: string };
type Seat = 1 | 2 | 3 | 4;
type SeatState = 'available' | 'invited' | 'held' | 'pending' | 'paid' | 'covered';
type Offer = {
  offerId: string;
  priceVersion: number;
  termsVersion: number;
  rosterVersion: number;
  sellerName: string;
  seats: Seat[];
  amountMinor: number;
  expiresAt: string;
  requiresConversion: boolean;
};
type MyApplication = {
  applicationId: string;
  applicationVersion: number;
  state: 'queued' | 'invited' | 'held' | 'pending' | 'paid' | 'left' | 'expired';
  seat?: Seat;
  queuePosition?: number;
  expiresAt?: string;
};
type MyOrder = {
  access: Access;
  gameId: string;
  applicationId: string;
  orderId: string;
  orderVersion: number;
  kind: 'seat' | 'topup';
  seats: Seat[];
  amountMinor: number;
  currency: 'RUB';
  paymentStatus: 'not_started' | 'pending' | 'unknown' | 'captured' | 'declined';
  refund: 'none' | 'review' | 'pending' | 'refunded';
};
export type Intent =
  'create' | 'apply' | 'queue' | 'acceptInvite' | 'pay' | 'leave' | 'acceptTopUp' | 'declineTopUp';

export type OpenGame = {
  // For a new listing this is the server-assigned draft, not a local game ID.
  gameId: string;
  rosterVersion: number;
  status:
    'draft' | 'recruiting' | 'reconciling' | 'topup' | 'confirmed' | 'converted' | 'cancelled';
  station: string;
  court: string;
  startsAt: string;
  endsAt: string;
  recruitmentClosesAt: string;
  topUpExpiresAt: string;
  seats: { seat: Seat; state: SeatState }[];
  mine: {
    access: Access;
    gameId: string;
    organizer: boolean;
    seller: string;
    receiptContactId?: string;
    terms: string;
    myApplication?: MyApplication;
    myOrder?: MyOrder;
    // The full roster also includes orders for seats that have already been released.
    myOrders?: PersonalOrder[];
    seatOffer?: Offer;
    seatPending?: boolean;
    seatRecorded?: boolean;
    closedInvitation?: 'declined' | 'refunded';
    topUpOffer?: Offer;
    // Issued by the owner, stable across tabs, retries and devices.
    keys: Partial<Record<Intent, string>>;
  };
};
export type OpenGameFeed = {
  creationPending?: boolean;
  access: Access;
  freshUntil: string;
  entries: OpenGame[];
};
export type OpenGameCommand = {
  intent: Intent;
  gameId: string;
  expectedVersion: number;
  operationKey: string;
  application?: { applicationId: string; applicationVersion: number };
  order?: { orderId: string; orderVersion: number };
  offer?: Pick<Offer, 'offerId' | 'priceVersion' | 'termsVersion' | 'seats'> & {
    acceptedAmountMinor: number;
  };
  receiptContactId?: string;
  confirmConversion: boolean;
};
export interface OpenGamePreview extends Partial<NoticeActions> {
  readonly environment: 'test';
  active(): Access | null;
  subscribe(invalidate: () => void): () => void;
  read(): Promise<OpenGameFeed>;
  // References only. A roster snapshot cannot supply a fiscal file or receipt URL.
  cancelledDocuments?(
    gameId: string,
    orderId: string,
  ): Promise<{
    order: PersonalOrder;
    expires: number;
    recheck: () => Promise<boolean>;
  }>;
  // No redirect URL or untrusted payment result enters the component.
  send(command: OpenGameCommand): Promise<void>;
}

const positive = (v: number) => Number.isSafeInteger(v) && v > 0;
const money = (v: number) => positive(v) && v <= 10_000_000;
const seatNumber = (n: number) => positive(n) && n <= 4;
export function belongs(a: Access, b: Access | null) {
  return (
    !!a &&
    !!b &&
    isId(a.tenantId) &&
    isId(a.userId) &&
    isId(a.grantId) &&
    a.tenantId === b.tenantId &&
    a.userId === b.userId &&
    a.grantId === b.grantId
  );
}

function valid(g: OpenGame, access: Access) {
  const m = g.mine,
    app = m.myApplication,
    o = m.myOrder;
  const close = saleTime(g.recruitmentClosesAt);
  return (
    belongs(m.access, access) &&
    isId(g.gameId) &&
    g.gameId === m.gameId &&
    positive(g.rosterVersion) &&
    ['draft', 'recruiting', 'reconciling', 'topup', 'confirmed', 'converted', 'cancelled'].includes(
      g.status,
    ) &&
    typeof m.organizer === 'boolean' &&
    [m.seller, m.terms, g.station, g.court].every((s) => typeof s === 'string' && s.trim()) &&
    saleTime(g.startsAt) === close + 7200000 &&
    saleTime(g.endsAt) > saleTime(g.startsAt) &&
    saleTime(g.topUpExpiresAt) === close + 900000 &&
    g.seats.length === 4 &&
    g.seats.every(
      (s, i) =>
        s.seat === i + 1 &&
        ['available', 'invited', 'held', 'pending', 'paid', 'covered'].includes(s.state),
    ) &&
    (!app ||
      (['queued', 'invited', 'held', 'pending', 'paid', 'left', 'expired'].includes(app.state) &&
        isId(app.applicationId) &&
        positive(app.applicationVersion) &&
        (app.seat === undefined || seatNumber(app.seat)) &&
        (app.state !== 'queued' ||
          (positive(app.queuePosition ?? 0) && app.seat === undefined)))) &&
    (!o ||
      (!!app &&
        belongs(o.access, access) &&
        o.gameId === g.gameId &&
        o.applicationId === app?.applicationId &&
        isId(o.orderId) &&
        positive(o.orderVersion) &&
        o.currency === 'RUB' &&
        ['not_started', 'pending', 'unknown', 'captured', 'declined'].includes(o.paymentStatus) &&
        ['none', 'review', 'pending', 'refunded'].includes(o.refund) &&
        money(o.amountMinor) &&
        o.seats.length > 0 &&
        o.seats.every(seatNumber) &&
        new Set(o.seats).size === o.seats.length &&
        ((o.kind === 'seat' && o.seats.length === 1 && o.seats[0] === app?.seat) ||
          (o.kind === 'topup' && m.organizer && !o.seats.some((s) => s === app?.seat))))) &&
    (!m.topUpOffer || m.organizer) &&
    !!m.keys
  );
}

export function checkedFeed(data: OpenGameFeed, access: Access | null, now: number): OpenGameFeed {
  if (!belongs(data.access, access) || !(saleTime(data.freshUntil) > now))
    throw Error('OPEN_GAME_EXPIRED');
  const games = new Map<string, OpenGame>();
  for (const g of data.entries) {
    if (!valid(g, data.access)) throw Error('OPEN_GAME_INVALID');
    const previous = games.get(g.gameId);
    // Duplicate token pages may repeat a row. Conflicting revisions require a new read.
    if (previous && JSON.stringify(previous) !== JSON.stringify(g))
      throw Error('OPEN_GAME_CONFLICT');
    games.set(g.gameId, g);
  }
  return { ...data, entries: Array.from(games.values()) };
}

export function ownSeat(g: OpenGame) {
  const seat = g.mine.myApplication?.seat;
  return seat && g.seats[seat - 1]?.state;
}
export function uncertain(g: OpenGame) {
  const { myOrder: o, myApplication: a } = g.mine;
  return (
    g.status === 'reconciling' ||
    g.mine.myOrders?.some((q) => q.paymentStatus === 'unknown' || q.paymentStatus === 'pending') ===
      true ||
    a?.state === 'pending' ||
    o?.paymentStatus === 'pending' ||
    o?.paymentStatus === 'unknown'
  );
}

function matchesOffer(g: OpenGame, offer: Offer, now: number, topUp: boolean) {
  const open = g.seats.filter((s) => s.state === 'available').map((s) => s.seat);
  const end = saleTime(offer.expiresAt);
  if (
    !isId(offer.offerId) ||
    offer.sellerName !== g.mine.seller ||
    !positive(offer.priceVersion) ||
    !positive(offer.termsVersion) ||
    offer.rosterVersion !== g.rosterVersion ||
    !money(offer.amountMinor) ||
    !(now < end) ||
    !Array.isArray(offer.seats) ||
    !offer.seats.length ||
    !offer.seats.every(seatNumber)
  )
    return false;
  if (topUp)
    return (
      end === saleTime(g.topUpExpiresAt) &&
      g.seats.every((s) => s.state === 'paid' || s.state === 'available') &&
      open.length === offer.seats.length &&
      open.every((n, i) => n === offer.seats[i]) &&
      offer.requiresConversion === (open.length === 3)
    );
  const seat = offer.seats[0];
  return (
    end <= saleTime(g.recruitmentClosesAt) &&
    offer.requiresConversion === false &&
    offer.seats.length === 1 &&
    !!seat &&
    (g.mine.myApplication?.seat === seat || (!g.mine.myApplication && open.includes(seat)))
  );
}

function acceptance(offer: Offer) {
  return {
    offerId: offer.offerId,
    priceVersion: offer.priceVersion,
    termsVersion: offer.termsVersion,
    seats: offer.seats.slice(),
    acceptedAmountMinor: offer.amountMinor,
  };
}

export function command(g: OpenGame, intent: Intent, now: number): OpenGameCommand | undefined {
  const m = g.mine,
    app = m.myApplication,
    order = m.myOrder,
    key = m.keys[intent];
  if (
    !key ||
    !isId(key) ||
    g.status === 'cancelled' ||
    m.seatPending ||
    m.closedInvitation ||
    uncertain(g) ||
    (m.myOrders?.length &&
      (!app ||
        m.myOrders.some(
          (q) =>
            q.kind === 'topup' ||
            q.paymentStatus === 'partially_refunded' ||
            q.paymentStatus === 'refunded',
        ))) ||
    saleTime(g.startsAt) <= now ||
    (order && order.refund !== 'none')
  )
    return;
  const record: OpenGameCommand = {
    intent,
    gameId: g.gameId,
    expectedVersion: g.rosterVersion,
    operationKey: key,
    confirmConversion: false,
  };
  const recruiting = g.status === 'recruiting' && now < saleTime(g.recruitmentClosesAt);
  const beforeClose =
    recruiting || (g.status === 'confirmed' && now < saleTime(g.recruitmentClosesAt));
  const draft = g.status === 'draft' && m.organizer && now < saleTime(g.recruitmentClosesAt);
  if (app)
    record.application = {
      applicationId: app.applicationId,
      applicationVersion: app.applicationVersion,
    };
  if (intent === 'leave') {
    if (
      app &&
      !m.organizer &&
      beforeClose &&
      ((app.state === 'queued' && !order) ||
        (app.state === 'paid' && ownSeat(g) === 'paid' && order?.paymentStatus === 'captured'))
    )
      return record;
    return;
  }
  if (intent === 'queue')
    return beforeClose &&
      !m.organizer &&
      !app &&
      !order &&
      !g.seats.some((s) => s.state === 'available')
      ? record
      : undefined;
  if (intent === 'acceptTopUp' || intent === 'declineTopUp') {
    const offer = m.topUpOffer;
    if (
      g.status !== 'topup' ||
      now < saleTime(g.recruitmentClosesAt) ||
      !m.organizer ||
      app?.state !== 'paid' ||
      ownSeat(g) !== 'paid' ||
      order?.kind !== 'seat' ||
      order.paymentStatus !== 'captured' ||
      !offer ||
      !matchesOffer(g, offer, now, true)
    )
      return;
    if (intent === 'declineTopUp') return { ...record, offer: acceptance(offer) };
    if (!m.receiptContactId || !isId(m.receiptContactId)) return;
    return {
      ...record,
      offer: acceptance(offer),
      receiptContactId: m.receiptContactId,
      confirmConversion: offer.requiresConversion,
    };
  }
  const offer = m.seatOffer;
  if (!offer || !matchesOffer(g, offer, now, false)) return;
  if (!m.receiptContactId || !isId(m.receiptContactId)) return;
  record.receiptContactId = m.receiptContactId;
  record.offer = acceptance(offer);
  if (intent === 'create' && draft && !app && !order) return record;
  if (intent === 'apply' && recruiting && !m.organizer && !app && !order) return record;
  const expires = saleTime(app?.expiresAt);
  if (!(now < expires && expires <= saleTime(g.recruitmentClosesAt))) return;
  if (
    intent === 'acceptInvite' &&
    recruiting &&
    !m.organizer &&
    app?.state === 'invited' &&
    ownSeat(g) === 'invited' &&
    !order
  )
    return record;
  if (
    intent === 'pay' &&
    (recruiting || draft) &&
    app?.state === 'held' &&
    ownSeat(g) === 'held' &&
    order?.kind === 'seat' &&
    order.paymentStatus === 'not_started' &&
    order.amountMinor === offer.amountMinor
  ) {
    return {
      ...record,
      order: { orderId: order.orderId, orderVersion: order.orderVersion },
    };
  }
}
