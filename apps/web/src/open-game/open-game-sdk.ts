import type { components } from '@phub/api-contracts';
import type { createOpenSeatsClient } from '@phub/api-sdk';
import { isId, saleTime } from '../game-sales/order-status.js';
import {
  belongs,
  checkedFeed,
  command,
  type Access,
  type OpenGame,
  type OpenGameCommand,
  type OpenGamePreview,
  type PersonalOrder,
} from './open-game.js';

type Roster = components['schemas']['OpenGameRoster'];
type Order = components['schemas']['OpenSeatOrder'];
type Client = ReturnType<typeof createOpenSeatsClient>;
type Creation = components['schemas']['OpenGameCreate'];
type Mine = OpenGame['mine'];
type Quote = NonNullable<Mine['seatOffer']> & { quoteId: string; holdId?: string };

// D02 omits the catalogue labels, last authorized quote and actor capabilities.
// The test host must supply these for this exact actor and roster revision.
export type OpenGameContext = Pick<
  Mine,
  'access' | 'organizer' | 'seller' | 'terms' | 'receiptContactId'
> &
  Pick<OpenGame, 'gameId' | 'rosterVersion' | 'station' | 'court' | 'endsAt'> & {
    freshUntil: string;
    keys: Omit<Mine['keys'], 'pay'>;
    seatOffer?: Quote;
    refunds?: readonly { orderId: string; orderVersion: number; returnedMinor: number }[];
  };

export interface OpenGameHost extends Pick<
  OpenGamePreview,
  'environment' | 'active' | 'subscribe'
> {
  client: Client;
  gameIds(): readonly string[] | Promise<readonly string[]>;
  context(roster: Roster): OpenGameContext | Promise<OpenGameContext>;
  // Drafts have an owner-issued temporary ID and a binding to the original hold.
  drafts?(): readonly Roster[] | Promise<readonly Roster[]>;
  // This lookup is read-only. Missing evidence must never trigger a new create.
  readCreation?(body: Creation, key: string): Promise<{ gameId: string } | null>;
  onCreated?(draftId: string, gameId: string): void;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('OPEN_GAME_SNAPSHOT_UNAVAILABLE');
}
function version(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 2147483647;
}
function sanitizeOrder(o: Order): Order {
  check(
    isId(o.orderId) &&
      version(o.orderVersion) &&
      o.currency === 'RUB' &&
      version(o.amountMinor) &&
      o.amountMinor <= 10000000 &&
      ['pending', 'unknown', 'captured', 'declined', 'partially_refunded', 'refunded'].includes(
        o.paymentStatus,
      ) &&
      Array.isArray(o.seats) &&
      o.seats.length >= 1 &&
      new Set(o.seats).size === o.seats.length &&
      o.seats.every((s) => Number.isInteger(s) && s >= 1 && s <= 4) &&
      ((o.kind === 'seat' && o.seats.length === 1) ||
        (o.kind === 'topup' && o.seats.length <= 3)) &&
      Array.isArray(o.documentIds) &&
      o.documentIds.length <= 100 &&
      o.documentIds.every(isId) &&
      new Set(o.documentIds).size === o.documentIds.length,
  );
  const { orderId, orderVersion, kind, seats, amountMinor, currency, paymentStatus, documentIds } =
    o;
  return {
    orderId,
    orderVersion,
    kind,
    seats: seats.slice(),
    amountMinor,
    currency,
    paymentStatus,
    documentIds: documentIds.slice(),
  };
}
function paidOrders(r: Roster, c: OpenGameContext) {
  check(Array.isArray(r.myOrders) && r.myOrders.length <= 100);
  const orders: PersonalOrder[] = r.myOrders.map(sanitizeOrder);
  const docs = orders.flatMap((o) => o.documentIds);
  check(
    new Set(orders.map((o) => o.orderId)).size === orders.length &&
      new Set(docs).size === docs.length,
  );
  for (const refund of c.refunds ?? []) {
    const o = orders.find((o) => o.orderId === refund.orderId);
    check(
      o &&
        o.orderVersion === refund.orderVersion &&
        o.returnedMinor === undefined &&
        version(refund.returnedMinor) &&
        ((o.paymentStatus === 'partially_refunded' && refund.returnedMinor < o.amountMinor) ||
          (o.paymentStatus === 'refunded' && refund.returnedMinor === o.amountMinor)),
    );
    o.returnedMinor = refund.returnedMinor;
  }
  return orders;
}

function project(r: Roster, c: OpenGameContext, access: Access) {
  check(
    belongs(c.access, access) &&
      r.gameId === c.gameId &&
      r.rosterVersion === c.rosterVersion &&
      [r.bookingId, r.stationId, r.courtId].every(isId) &&
      version(r.rosterVersion) &&
      r.seats.length === 4 &&
      r.seats.every((s) => version(s.seatVersion)) &&
      (!r.topUpOffer || r.topUpOffer.currency === 'RUB'),
  );
  const keys = { ...c.keys };
  // There is no pay command. The first accepted quote starts the original order.
  check(
    !Object.hasOwn(keys, 'pay') &&
      Object.values(keys).every(isId) &&
      new Set(Object.values(keys)).size === Object.values(keys).length,
  );
  const quote = c.seatOffer;
  if (quote) check(isId(quote.quoteId) && (!quote.holdId || isId(quote.holdId)));
  const orders = paidOrders(r, c);
  const app = r.myApplication;
  const mine: Mine = {
    gameId: r.gameId,
    access: { ...access },
    organizer: c.organizer,
    seller: c.seller,
    terms: c.terms,
    keys,
    myOrders: orders,
    ...(app ? { myApplication: { ...app } } : {}),
    ...(c.receiptContactId ? { receiptContactId: c.receiptContactId } : {}),
    ...(r.topUpOffer ? { topUpOffer: r.topUpOffer } : {}),
    ...(quote ? { seatOffer: quote } : {}),
  };
  // An old order never assigns its seat to the current viewer.
  const own =
    app && 'seat' in app
      ? orders.filter(
          (o) =>
            o.kind === 'seat' &&
            o.seats[0] === app.seat &&
            o.paymentStatus !== 'refunded' &&
            o.paymentStatus !== 'partially_refunded' &&
            o.paymentStatus !== 'declined',
        )
      : [];
  const seat = own[0];
  if (
    app &&
    seat &&
    own.length === 1 &&
    (seat.paymentStatus === 'pending' ||
      seat.paymentStatus === 'captured' ||
      seat.paymentStatus === 'unknown')
  ) {
    mine.myOrder = {
      ...seat,
      access: { ...access },
      gameId: r.gameId,
      applicationId: app.applicationId,
      paymentStatus: seat.paymentStatus,
      refund: 'none',
    };
  }
  const game: OpenGame = {
    gameId: r.gameId,
    rosterVersion: r.rosterVersion,
    status: r.status,
    station: c.station,
    court: c.court,
    startsAt: r.startsAt,
    endsAt: c.endsAt,
    recruitmentClosesAt: r.recruitmentClosesAt,
    topUpExpiresAt: r.topUpExpiresAt,
    seats: r.seats.map(({ seat, state }) => ({ seat, state })),
    mine,
  };
  return { game, quote, freshUntil: c.freshUntil };
}

function dispatch(
  client: Client,
  action: OpenGameCommand,
  quote: Quote | undefined,
  remember: (body: Creation) => void,
) {
  const {
    intent,
    gameId,
    operationKey: key,
    expectedVersion,
    offer,
    receiptContactId,
    application,
  } = action;
  if (intent === 'queue') return client.apply(gameId, { action: 'queue', expectedVersion }, key);
  if (intent === 'leave') {
    check(application);
    return client.leave(gameId, { expectedVersion, applicationId: application.applicationId }, key);
  }
  check(offer);
  if (intent === 'declineTopUp')
    return client.declineTopUp(gameId, { expectedVersion, offerId: offer.offerId }, key);
  check(receiptContactId);
  const { termsVersion, acceptedAmountMinor } = offer;
  if (intent === 'acceptTopUp')
    return client.acceptTopUp(
      gameId,
      { expectedVersion, ...offer, receiptContactId, confirmConversion: action.confirmConversion },
      key,
    );
  check(quote && quote.offerId === offer.offerId);
  const body = { quoteId: quote.quoteId, receiptContactId, termsVersion, acceptedAmountMinor };
  if (intent === 'create') {
    check(quote.holdId);
    const creation = { holdId: quote.holdId, ...body };
    remember(creation);
    return client.create(creation, key);
  }
  if (intent === 'acceptInvite') {
    check(application);
    return client.acceptInvite(
      gameId,
      { expectedVersion, applicationId: application.applicationId, ...body },
      key,
    );
  }
  check(intent === 'apply' && offer.seats[0]);
  return client.apply(
    gameId,
    { action: 'hold', expectedVersion, seat: offer.seats[0], ...body },
    key,
  );
}

type Row = ReturnType<typeof project>;
export function createOpenGamePreview(host: OpenGameHost): OpenGamePreview & {
  order(gameId: string, orderId: string): Promise<Order>;
} {
  const claimed = new Set<string>();
  // The host keeps the canonical list across reloads. Hold the lost response
  // only in memory and only for the initiating grant.
  const pending = new Map<string, { access: Access; draftId: string; body: Creation }>();
  let generation = 0;
  let latest: { access: Access; rows: Row[]; at: number } | undefined;
  function current(access: Access | null): asserts access is Access {
    check(host.environment === 'test' && access && belongs(access, host.active()));
  }
  async function recover(access: Access, epoch: number) {
    for (const [key, original] of pending) {
      current(access);
      if (!belongs(original.access, access)) {
        pending.delete(key);
        continue;
      }
      if (!host.readCreation) continue;
      const result = await host.readCreation({ ...original.body }, key).catch(() => null);
      current(access);
      check(epoch === generation);
      if (!result || !isId(result.gameId) || !host.onCreated) continue;
      pending.delete(key);
      host.onCreated(original.draftId, result.gameId);
    }
  }
  async function load(access: Access) {
    current(access);
    const ids = [...(await host.gameIds())];
    const drafts = [...((await host.drafts?.()) ?? [])].filter(
      (d) =>
        !Array.from(pending.values()).some(
          (p) => p.draftId === d.gameId && belongs(access, p.access),
        ),
    );
    current(access);
    const all = [...ids, ...drafts.map((d) => d.gameId)];
    check(
      all.every(isId) &&
        new Set(all).size === all.length &&
        all.length <= 100 &&
        drafts.every((d) => d.status === 'draft' && d.myOrders.length === 0 && !d.myApplication),
    );
    return Promise.all(
      all.map(async (id, i) => {
        const r = i < ids.length ? await host.client.roster(id) : drafts[i - ids.length];
        current(access);
        check(r && r.gameId === id);
        const c = await host.context(r);
        current(access);
        return project(r, c, access);
      }),
    );
  }
  function selected(gameId: string) {
    const snapshot = latest;
    check(snapshot);
    current(snapshot.access);
    const row = snapshot.rows.find((x) => x.game.gameId === gameId);
    check(row && Date.now() >= snapshot.at && saleTime(row.freshUntil) > Date.now());
    return { snapshot, row };
  }
  return {
    environment: 'test',
    active: () => (host.environment === 'test' ? host.active() : null),
    subscribe(invalidate) {
      return host.subscribe(() => {
        ++generation;
        latest = undefined;
        invalidate();
      });
    },
    async read() {
      const epoch = ++generation;
      latest = undefined;
      const grant = host.active();
      current(grant);
      const access = { ...grant };
      if (pending.size) await recover(access, epoch);
      const rows = await load(access);
      const at = Date.now();
      current(access);
      check(generation === epoch);
      const freshUntil = new Date(
        rows.length ? Math.min(...rows.map((row) => saleTime(row.freshUntil))) : at + 30000,
      ).toISOString();
      const feed = checkedFeed(
        {
          access,
          freshUntil,
          entries: rows.map((row) => row.game),
          creationPending: pending.size > 0,
        },
        access,
        at,
      );
      latest = { access: { ...access }, rows: structuredClone(rows), at };
      return feed;
    },
    async order(gameId, orderId) {
      const { snapshot, row } = selected(gameId);
      const expected = row.game.mine.myOrders?.find((o) => o.orderId === orderId);
      check(expected);
      const read = sanitizeOrder(await host.client.order(gameId, orderId));
      check(
        selected(gameId).snapshot === snapshot &&
          JSON.stringify(read) === JSON.stringify(sanitizeOrder(expected)),
      );
      return read;
    },
    async send(action) {
      const { snapshot, row } = selected(action.gameId);
      const original = command(row.game, action.intent, Date.now());
      check(
        original &&
          JSON.stringify(original) === JSON.stringify(action) &&
          !claimed.has(original.operationKey),
      );
      // Re-read the owner-issued grant and quote immediately before the single write.
      const rows = await load(snapshot.access);
      check(selected(original.gameId).snapshot === snapshot);
      const next = rows.find((item) => item.game.gameId === original.gameId);
      check(next);
      checkedFeed(
        { access: snapshot.access, freshUntil: next.freshUntil, entries: [next.game] },
        snapshot.access,
        Date.now(),
      );
      const accepted = command(next.game, original.intent, Date.now());
      check(
        accepted &&
          JSON.stringify(accepted) === JSON.stringify(original) &&
          next.quote?.quoteId === row.quote?.quoteId &&
          next.quote?.holdId === row.quote?.holdId &&
          next.game.mine.terms === row.game.mine.terms &&
          next.game.mine.seller === row.game.mine.seller &&
          !claimed.has(accepted.operationKey),
      );
      claimed.add(accepted.operationKey);
      ++generation;
      latest = undefined;
      let body: Creation | undefined;
      let response: Roster;
      try {
        response = await dispatch(host.client, accepted, next.quote, (creation) => {
          body = { ...creation };
        });
        current(snapshot.access);
        check(isId(response.gameId));
      } catch (error) {
        if (
          body &&
          host.readCreation &&
          host.onCreated &&
          belongs(snapshot.access, host.active())
        ) {
          pending.set(accepted.operationKey, {
            access: snapshot.access,
            draftId: accepted.gameId,
            body,
          });
        }
        throw error;
      }
      if (accepted.intent === 'create') host.onCreated?.(accepted.gameId, response.gameId);
      else check(response.gameId === accepted.gameId);
      // The response can already be stale. The UI refreshes from the owner on
      // success, timeout and return from the bank, without replaying the POST.
    },
  };
}
