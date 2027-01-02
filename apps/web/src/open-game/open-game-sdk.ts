import { orderNotices, type NoticeActions } from './order-notice.js';
import type { components } from '@phub/api-contracts';
import type { createOpenSeatsClient } from '@phub/api-sdk';
import { readSeat, reserveSeat, type SeatJournal } from './seat-journal.js';
import { isId, saleTime } from '../game-sales/order-status.js';
import {
  personalQuote,
  sameTarget,
  type Target,
  type Quote,
  type SeatQuoteReader,
} from './personal-quote.js';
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
    // Current request's server-only reader. Directory participants never use a static offer.
    seatQuote?: SeatQuoteReader;
    refunds?: readonly { orderId: string; orderVersion: number; returnedMinor: number }[];
  };

type PendingCreation = { draftId: string; operationKey: string };
export type OpenGameDirectory = {
  access: Access;
  freshUntil: string;
  games: readonly { gameId: string; rosterVersion: number }[];
  // A test stand can restore these references from its authenticated command journal.
  // Never recover order details, prices or actor claims from the browser.
  pendingCreations?: readonly PendingCreation[];
};

export interface OpenGameHost extends Pick<
  OpenGamePreview,
  'environment' | 'active' | 'subscribe'
> {
  client: Client;
  // Optional only for older standalone synthetic hosts. Never downgrade a bound journal.
  seatJournal?: SeatJournal | undefined;
  directory?: () => OpenGameDirectory | Promise<OpenGameDirectory>;
  // Compatibility with standalone D05 previews. Never used when directory is present.
  gameIds?(): readonly string[] | Promise<readonly string[]>;
  context: (roster: Roster) => OpenGameContext | Promise<OpenGameContext>;
  // Drafts have an owner-issued temporary ID and a binding to the original hold.
  drafts?(): readonly Roster[] | Promise<readonly Roster[]>;
  // This lookup is read-only. Missing evidence must never trigger a new create.
  readCreation?(body: Creation, key: string): Promise<{ gameId: string } | null>;
  lookupCreation?(draftId: string, operationKey: string): Promise<{ gameId: string } | null>;
  onCreated?(draftId: string, gameId: string): void;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('OPEN_GAME_SNAPSHOT_UNAVAILABLE');
}
function bounded(rows: readonly unknown[]) {
  return Array.isArray(rows) && rows.length <= 100;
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

function project(r: Roster, c: OpenGameContext, access: Access, personal: boolean) {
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
  const quote = personal ? undefined : c.seatOffer;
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
  return { game, quote, freshUntil: c.freshUntil, binding: undefined as Target | undefined };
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

// Preserve up to ten full directories per grant. Evicting a previous game
// could let an older quote become actionable after changing the selected day.
const maxTrackedGames = 1000;
type Row = ReturnType<typeof project>;
export function createOpenGamePreview(host: OpenGameHost): OpenGamePreview & {
  order(gameId: string, orderId: string): Promise<Order>;
} {
  const { directory: source, client: originalClient } = host;
  const directory = source?.bind(host);
  const journal = host.seatJournal;
  const read = journal?.read;
  const reserve = journal?.reserve;
  const claimed = new Set<string>();
  // The host keeps operation keys stable across reloads. A rotated key on
  // a stale read is not proof that the original seat command failed.
  let joining: { access: Access; games: Map<string, string> } | undefined;
  let seen: { access: Access; versions: Map<string, number> } | undefined;
  // The host keeps the canonical list across reloads. Hold the lost response
  // only in memory and only for the initiating grant.
  const pending = new Map<string, { access: Access; draftId: string; body?: Creation }>();
  const restored = new Map<string, { access: Access; draftId: string; gameId: string }>();
  let generation = 0;
  let latest: { access: Access; rows: Row[]; at: number; expires: number } | undefined;
  function current(access: Access | null): asserts access is Access {
    check(host.environment === 'test' && access && belongs(access, host.active()));
    check(
      host.seatJournal === journal &&
        (journal === undefined ||
          (directory &&
            journal &&
            typeof read === 'function' &&
            typeof reserve === 'function' &&
            journal.read === read &&
            journal.reserve === reserve)),
    );
  }
  async function recover(
    access: Access,
    epoch: number,
    snapshot?: { rows: Row[]; expires: number },
  ) {
    function verify() {
      current(access);
      check(generation === epoch && (!snapshot || snapshot.expires > Date.now()));
    }
    for (const [key, original] of pending) {
      verify();
      check(belongs(original.access, access));
      const receipt =
        original.body && host.readCreation
          ? await host.readCreation({ ...original.body }, key).catch(() => null)
          : await host.lookupCreation?.(original.draftId, key).catch(() => null);
      verify();
      if (!receipt || !isId(receipt.gameId) || !host.onCreated) continue;
      if (snapshot) {
        const row = snapshot.rows.find((r) => r.game.gameId === receipt.gameId);
        if (!row?.game.mine.organizer || !row.game.mine.myOrders?.some((o) => o.kind === 'seat'))
          continue;
      }
      host.onCreated(original.draftId, receipt.gameId);
      pending.delete(key);
      if (snapshot)
        restored.set(key, {
          access: { ...access },
          draftId: original.draftId,
          gameId: receipt.gameId,
        });
    }
  }
  async function load(access: Access, epoch: number, confirming?: string) {
    const verify = () => {
      current(access);
      check(generation === epoch);
    };
    verify();
    let ids: string[];
    let expires = Infinity;
    const versions = new Map<string, number>();
    const history = new Map(seen && belongs(seen.access, access) ? seen.versions : undefined);
    let unresolved: readonly PendingCreation[] = [];
    if (directory) {
      const index = await directory();
      verify();
      check(belongs(index.access, access) && bounded(index.games));
      expires = saleTime(index.freshUntil);
      check(expires > Date.now());
      for (const { gameId, rosterVersion } of index.games) {
        check(
          isId(gameId) &&
            version(rosterVersion) &&
            !versions.has(gameId) &&
            rosterVersion >= (history.get(gameId.toLowerCase()) ?? 0),
        );
        versions.set(gameId, rosterVersion);
        history.set(gameId.toLowerCase(), rosterVersion);
        check(history.size <= maxTrackedGames);
      }
      ids = [...versions.keys()];
      if (index.pendingCreations !== undefined) {
        const refs = index.pendingCreations;
        check(
          bounded(refs) &&
            refs.every((r) => isId(r.draftId) && isId(r.operationKey)) &&
            new Set(refs.map((r) => r.draftId)).size === refs.length &&
            new Set(refs.map((r) => r.operationKey)).size === refs.length,
        );
        unresolved = refs.map(({ draftId, operationKey }) => ({ draftId, operationKey }));
      }
    } else {
      check(typeof host.gameIds === 'function');
      ids = [...(await host.gameIds())];
      verify();
    }
    const blocked = new Set([...pending.values()].map((p) => p.draftId));
    for (const ref of unresolved) blocked.add(ref.draftId);
    for (const ref of restored.values()) blocked.add(ref.draftId);
    const drafts = [...((await host.drafts?.()) ?? [])].filter((d) => !blocked.has(d.gameId));
    verify();
    const all = [...ids, ...drafts.map((d) => d.gameId)];
    check(
      all.every(isId) &&
        new Set(all).size === all.length &&
        all.length <= 100 &&
        drafts.every((d) => d.status === 'draft' && d.myOrders.length === 0 && !d.myApplication),
    );
    const rows = await Promise.all(
      all.map(async (id, i) => {
        const r = i < ids.length ? await host.client.roster(id) : drafts[i - ids.length];
        verify();
        check(r && r.gameId === id && (!versions.has(id) || versions.get(id) === r.rosterVersion));
        const c = await host.context(r);
        verify();
        const personal = i < ids.length && (!!directory || !!c.seatQuote);
        const row = project(r, c, access, personal);
        if (personal && (!confirming || confirming === id)) {
          const previous =
            joining && belongs(joining.access, access) ? joining.games.get(id) : undefined;
          if (journal && !row.game.mine.organizer) {
            const result = await readSeat(journal, row.game, r.stationId, previous);
            verify();
            if (result?.operationKey) {
              joining ??= { access: { ...access }, games: new Map() };
              check(belongs(joining.access, access));
              joining.games.set(id, result.operationKey);
            }
            if (!result || result.state === 'unknown') {
              row.game.mine.seatPending = true;
              return row;
            }
            if (result.state === 'recorded') {
              row.game.mine.seatRecorded = true;
              if (result.closedInvitation) row.game.mine.closedInvitation = result.closedInvitation;
              return row;
            }
          } else if (previous && !r.myOrders.length) {
            row.game.mine.seatPending = true;
            return row;
          }
          const now = Date.now();
          check(expires > now);
          checkedFeed({ access, freshUntil: row.freshUntil, entries: [row.game] }, access, now);
          const priced = await personalQuote(
            row.game,
            r.stationId,
            r.seats,
            directory ? c.seatQuote : undefined,
          );
          verify();
          if (priced) {
            row.binding = priced.target;
            row.quote = row.game.mine.seatOffer = priced.quote;
          }
        }
        return row;
      }),
    );
    verify();
    check(expires > Date.now());
    return { rows, expires, versions, unresolved, history };
  }
  function selected(gameId: string) {
    const snapshot = latest;
    check(snapshot);
    current(snapshot.access);
    const row = snapshot.rows.find((x) => x.game.gameId === gameId);
    check(
      row &&
        Date.now() >= snapshot.at &&
        snapshot.expires > Date.now() &&
        saleTime(row.freshUntil) > Date.now(),
    );
    return { snapshot, row };
  }
  async function readOrder(gameId: string, orderId: string) {
    const { snapshot, row } = selected(gameId);
    const expected = row.game.mine.myOrders?.find((o) => o.orderId === orderId);
    check(expected);
    const read = sanitizeOrder(await host.client.order(gameId, orderId));
    check(
      selected(gameId).snapshot === snapshot &&
        JSON.stringify(read) === JSON.stringify(sanitizeOrder(expected)),
    );
    return read;
  }
  async function cancelledDocuments(gameId: string, orderId: string) {
    const { snapshot, row } = selected(gameId);
    check(
      directory &&
        row.game.status === 'cancelled' &&
        row.game.mine.myOrders?.some((o) => o.orderId === orderId),
    );
    const readDay = directory;
    let expires = snapshot.expires;
    const valid = () => {
      check(
        host.directory === source &&
          host.client === originalClient &&
          selected(gameId).snapshot === snapshot &&
          expires > Date.now(),
      );
    };
    async function checkDay() {
      valid();
      const index = await readDay();
      valid();
      check(belongs(index.access, snapshot.access) && bounded(index.games));
      const [game, ...duplicates] = index.games.filter((g) => g.gameId === gameId);
      check(game && duplicates.length === 0 && game.rosterVersion === row.game.rosterVersion);
      expires = Math.min(expires, saleTime(index.freshUntil));
      valid();
      return true;
    }
    await checkDay();
    valid();
    const order = await readOrder(gameId, orderId);
    await checkDay();
    valid();
    return {
      order,
      get expires() {
        return expires;
      },
      recheck: checkDay,
    };
  }
  function bindNotices(): Partial<NoticeActions> {
    // A broken optional source must not take down normal D09 reads.
    try {
      const source = journal?.notices;
      if (
        !source ||
        !directory ||
        !journal ||
        typeof source.subscribe !== 'function' ||
        typeof source.resolve !== 'function'
      )
        return {};
      const { client, context, directory: scope } = host;
      return orderNotices(
        source,
        () => {
          const grant = host.active();
          current(grant);
          check(
            journal.notices === source &&
              host.directory === scope &&
              host.client === client &&
              host.context === context,
          );
          return grant;
        },
        (open) => {
          if (open) {
            ++generation;
            latest = undefined;
          }
          return generation;
        },
        async (target, verify) => {
          const { access, gameId, stationId, orderId, applicationId } = target;
          // A day change can replace the selected list without replacing its
          // reader. Verify the same listing again after the private read.
          const listing = async (checkScope: () => void) => {
            const index = await directory();
            checkScope();
            const validUntil = saleTime(index.freshUntil);
            check(belongs(index.access, access) && validUntil > Date.now() && bounded(index.games));
            const [item, ...others] = index.games.filter(
              (g) => g.gameId.toLowerCase() === gameId.toLowerCase(),
            );
            check(
              item?.gameId === gameId &&
                !others.length &&
                version(item.rosterVersion) &&
                item.rosterVersion >=
                  (seen && belongs(seen.access, access)
                    ? (seen.versions.get(gameId.toLowerCase()) ?? 0)
                    : 0),
            );
            return { validUntil, versionAtRead: item.rosterVersion };
          };
          const { validUntil, versionAtRead } = await listing(verify);
          check(target.rosterVersion === undefined || target.rosterVersion === versionAtRead);
          const r = await client.roster(gameId);
          verify();
          check(
            r.gameId === gameId && r.stationId === stationId && r.rosterVersion === versionAtRead,
          );
          const c = await context.call(host, r);
          verify();
          const row = project(r, c, access, true);
          const expires = Math.min(validUntil, saleTime(row.freshUntil));
          check(expires > Date.now());
          checkedFeed(
            { access, freshUntil: row.freshUntil, entries: [row.game] },
            access,
            Date.now(),
          );
          const cancelled = target.purpose === 'cancelled-organizer';
          const expected = row.game.mine.myOrders?.find((o) => o.orderId === orderId);
          check(
            expected &&
              (target.orderVersion === undefined || expected.orderVersion === target.orderVersion),
          );
          if (cancelled) {
            // This signal is only a pointer. Require the current organizer's exact
            // cancelled game and personal order, never an invitation fallback.
            check(
              row.game.mine.organizer === true &&
                row.game.status === 'cancelled' &&
                target.rosterVersion === versionAtRead &&
                target.orderVersion === expected.orderVersion,
            );
          } else {
            check(!row.game.mine.organizer);
            const previous =
              joining && belongs(joining.access, access) ? joining.games.get(gameId) : undefined;
            const record = await readSeat(journal, row.game, stationId, previous);
            verify();
            check(
              record?.state === 'recorded' &&
                record.closedInvitation &&
                record.applicationId === applicationId &&
                row.game.mine.myOrders?.[0] === expected &&
                record.closedInvitation === expected.paymentStatus &&
                target.noticeId !== record.operationKey &&
                target.noticeId !== record.receiptId &&
                expires > Date.now(),
            );
          }
          const order = sanitizeOrder(await client.order(gameId, orderId));
          verify();
          check(JSON.stringify(order) === JSON.stringify(sanitizeOrder(expected)));
          const confirmed = await listing(verify);
          check(confirmed.versionAtRead === versionAtRead);
          return {
            order,
            expires: Math.min(expires, confirmed.validUntil),
            // Silent day changes must invalidate an already open receipt even
            // when the original host forgets to signal through its subscription.
            recheck: async () =>
              (await listing(() => current(access))).versionAtRead === versionAtRead,
          };
        },
      );
    } catch {
      return {};
    }
  }
  return {
    ...bindNotices(),
    environment: 'test',
    active: () => (host.environment === 'test' ? host.active() : null),
    subscribe(invalidate) {
      const drop = () => {
        ++generation;
        latest = undefined;
      };
      const unsubscribe = host.subscribe(() => {
        drop();
        invalidate();
      });
      return () => {
        drop();
        unsubscribe();
      };
    },
    async read() {
      const epoch = ++generation;
      latest = undefined;
      const grant = host.active();
      if (seen && !belongs(seen.access, grant)) seen = undefined;
      if (joining && !belongs(joining.access, grant)) joining = undefined;
      current(grant);
      const access = { ...grant };
      for (const [key, record] of pending) if (!belongs(record.access, access)) pending.delete(key);
      for (const [key, record] of restored)
        if (!belongs(record.access, access)) restored.delete(key);
      if (!directory && pending.size) await recover(access, epoch);
      const { rows, expires, versions, unresolved, history } = await load(access, epoch);
      const at = Date.now();
      current(access);
      check(generation === epoch);
      const freshUntil = new Date(
        Math.min(
          expires,
          rows.length ? Math.min(...rows.map((row) => saleTime(row.freshUntil))) : at + 30000,
        ),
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
      if (directory) {
        for (const { operationKey, draftId } of unresolved) {
          const prior = restored.get(operationKey);
          if (prior) {
            check(prior.draftId === draftId && versions.has(prior.gameId));
            continue;
          }
          const existing = pending.get(operationKey);
          if (existing) check(existing.draftId === draftId);
          else pending.set(operationKey, { access: { ...access }, draftId });
        }
        check(
          pending.size <= 100 &&
            new Set([...pending.values()].map((p) => p.draftId)).size === pending.size,
        );
        if (pending.size) {
          await recover(access, epoch, { rows, expires: saleTime(freshUntil) });
          current(access);
          check(generation === epoch && saleTime(freshUntil) > Date.now());
          feed.creationPending = pending.size > 0;
        }
        seen = { access: { ...access }, versions: history };
      }
      latest = {
        access: { ...access },
        rows: structuredClone(rows),
        at,
        expires: saleTime(freshUntil),
      };
      return feed;
    },
    order: readOrder,
    ...(directory ? { cancelledDocuments } : {}),
    async send(action) {
      const { snapshot, row } = selected(action.gameId);
      const original = command(row.game, action.intent, Date.now());
      check(
        original &&
          JSON.stringify(original) === JSON.stringify(action) &&
          !claimed.has(original.operationKey),
      );
      // Re-read the owner-issued grant and quote immediately before the single write.
      const { rows, unresolved, expires } = await load(
        snapshot.access,
        generation,
        original.gameId,
      );
      check(
        expires > Date.now() && !unresolved.some((p) => p.operationKey === original.operationKey),
      );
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
          sameTarget(next.binding, row.binding) &&
          next.quote?.expiresAt === row.quote?.expiresAt &&
          next.quote?.quoteId === row.quote?.quoteId &&
          next.quote?.holdId === row.quote?.holdId &&
          next.game.mine.terms === row.game.mine.terms &&
          next.game.mine.seller === row.game.mine.seller &&
          !claimed.has(accepted.operationKey),
      );
      if (next.binding) {
        joining ??= { access: { ...snapshot.access }, games: new Map() };
        check(belongs(joining.access, snapshot.access));
        joining.games.set(accepted.gameId, accepted.operationKey);
      }
      claimed.add(accepted.operationKey);
      const epoch = ++generation;
      latest = undefined;
      if (journal && next.binding) {
        check(next.quote);
        const reservation = await reserveSeat(journal, next.binding, accepted, next.quote);
        current(snapshot.access);
        // A competing tab may already have reserved a different key. Follow the
        // winner on subsequent reads, but never treat its intent as our permit.
        if (
          reservation?.state === 'existing' &&
          joining &&
          belongs(joining.access, snapshot.access) &&
          joining.games.get(accepted.gameId) === accepted.operationKey
        ) {
          joining.games.set(accepted.gameId, reservation.operationKey);
        }
        check(reservation?.state === 'inserted');
        const now = Date.now();
        check(
          epoch === generation &&
            now >= snapshot.at &&
            now < Math.min(snapshot.expires, expires, saleTime(next.freshUntil)) &&
            JSON.stringify(command(next.game, accepted.intent, now)) === JSON.stringify(accepted),
        );
      }
      // Preserve the exact request before dispatch. An early invalidation or
      // an unreadable reply must not silently restore the draft capability.
      const response = await dispatch(host.client, accepted, next.quote, (creation) => {
        pending.set(accepted.operationKey, {
          access: snapshot.access,
          draftId: accepted.gameId,
          body: { ...creation },
        });
      });
      current(snapshot.access);
      check(generation === epoch && isId(response.gameId));
      if (accepted.intent === 'create') {
        if (host.onCreated) {
          host.onCreated(accepted.gameId, response.gameId);
          pending.delete(accepted.operationKey);
        }
      } else check(response.gameId === accepted.gameId);
      // The response can already be stale. The UI refreshes from the owner on
      // success, timeout and return from the bank, without replaying the POST.
    },
  };
}
