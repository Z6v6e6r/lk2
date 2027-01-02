// Stand-only one-shot sender for one invitation or one cancelled organizer order. Never imported
// by the app. All readers are bound to the same authenticated D07 principal.
// No client-selected recipient, command port, persistent queue or external transport.
import { isId, saleTime } from '../game-sales/order-status.js';
import { belongs, type Access } from './open-game.js';
import type { OpenGameHost } from './open-game-sdk.js';
import { boundedNoticeRead, type OrderDestination, type OrderNotices } from './order-notice.js';
import { readSeat, type SeatJournal } from './seat-journal.js';

type Scope = { access: Access; stationId: string; day: string };
type Selection = { gameId: string; orderId: string } & OrderDestination;
type Source = {
  environment: 'test';
  current: () => Scope | null;
  directory: NonNullable<OpenGameHost['directory']>;
  roster: OpenGameHost['client']['roster'];
  read: SeatJournal['read'];
  // Normal stand context bound to the same authenticated player and revision.
  context?: OpenGameHost['context'];
};
type Ref = NonNullable<Awaited<ReturnType<OrderNotices['resolve']>>>;

// Optional stand-owned slot. A restarted sender must reuse the original clock
// and reference, and must never silently replace a failed slot with a local one.
export type TestNoticeClock = Pick<Ref, 'noticeId' | 'issuedAt' | 'expiresAt'>;
export type TestNoticeSlot = {
  readonly original?: TestNoticeClock;
  bind(clock: TestNoticeClock, proof: string): void;
  verify(claimed: boolean): void;
  take(): void;
  revoke(): void;
};

function requireScope(valid: unknown): asserts valid {
  if (!valid) throw Error('TEST_DELIVERY_UNAVAILABLE');
}

export function createTestOrderDelivery(source: Source, slot?: TestNoticeSlot) {
  requireScope(slot === undefined || (slot && Object.isFrozen(slot)));
  const { current, directory, roster, read, context } = source;
  const scope = current();
  requireScope(
    source.environment === 'test' &&
      scope &&
      belongs(scope.access, scope.access) &&
      isId(scope.stationId),
  );
  const { day, stationId } = scope;
  const { tenantId, userId, grantId } = scope.access;
  const access = { tenantId, userId, grantId };
  // Same Moscow calendar boundary as D10 readPlayerDay.
  const midnight = saleTime(day + 'T00:00:00+03:00');
  requireScope(Number.isFinite(midnight));
  let listener: ((message: unknown) => void) | undefined;
  let record: { target: Ref; proof: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempted = false;
  let claimed = false;
  let bound = false;
  let disposed = false;
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    record = undefined;
    listener = undefined;
  }
  // A sender may need to revoke after a local disconnect or lost race.
  // Local disposal alone must still permit an ordinary restart.
  function revoke() {
    dispose();
    if (!bound) return false;
    try {
      slot?.revoke();
      return true;
    } catch {
      return false;
    }
  }
  function verify(live: () => boolean) {
    const now = current();
    const authorized =
      now && belongs(access, now.access) && stationId === now.stationId && day === now.day;
    if (record && !authorized) revoke();
    requireScope(
      !disposed &&
        listener &&
        live() &&
        source.environment === 'test' &&
        source.current === current &&
        source.directory === directory &&
        source.roster === roster &&
        source.read === read &&
        source.context === context &&
        authorized,
    );
    if (record) slot?.verify(claimed);
  }
  async function evidence(input: Selection, live: () => boolean) {
    const { gameId, orderId, applicationId } = input;
    const cancelled = input.purpose === 'cancelled-organizer';
    const ids = [
      gameId,
      orderId,
      ...(cancelled ? [] : [input.applicationId]),
      stationId,
      tenantId,
      userId,
      grantId,
    ];
    requireScope(ids.every(isId) && new Set(ids.map((id) => id.toLowerCase())).size === ids.length);
    verify(live);
    const index = await directory();
    verify(live);
    const validUntil = saleTime(index.freshUntil);
    const withinLimit = (rows: readonly unknown[]) => Array.isArray(rows) && rows.length <= 100;
    requireScope(
      belongs(access, index.access) && validUntil > Date.now() && withinLimit(index.games),
    );
    const [item, ...duplicates] = index.games.filter(
      (g) => g.gameId.toLowerCase() === gameId.toLowerCase(),
    );
    requireScope(
      item?.gameId === gameId &&
        duplicates.length === 0 &&
        Number.isSafeInteger(item.rosterVersion) &&
        item.rosterVersion > 0,
    );
    const rosterVersion = item.rosterVersion;
    const r = await roster(gameId);
    verify(live);
    const starts = saleTime(r.startsAt);
    requireScope(
      r.gameId === gameId &&
        r.stationId === stationId &&
        r.rosterVersion === rosterVersion &&
        starts >= midnight &&
        starts < midnight + 86400000 &&
        withinLimit(r.myOrders),
    );
    if (!cancelled) requireScope(r.myApplication === undefined && r.myOrders.length === 1);
    const [order, ...others] = r.myOrders.filter(
      (o) => o.orderId.toLowerCase() === orderId.toLowerCase(),
    );
    requireScope(
      order?.orderId === orderId &&
        others.length === 0 &&
        Number.isSafeInteger(order.orderVersion) &&
        order.orderVersion > 0 &&
        Number.isSafeInteger(order.amountMinor) &&
        order.amountMinor > 0 &&
        order.amountMinor <= 10000000 &&
        Number.isInteger(order.seats[0]) &&
        order.seats[0]! >= 1 &&
        order.seats[0]! <= 4,
    );
    const orderVersion = order.orderVersion;
    if (cancelled) {
      requireScope(r.status === 'cancelled' && context);
      const c = await context(r);
      verify(live);
      const until = Math.min(validUntil, saleTime(c.freshUntil));
      requireScope(
        c.organizer === true &&
          c.gameId === gameId &&
          c.rosterVersion === rosterVersion &&
          belongs(access, c.access) &&
          until > Date.now(),
      );
      return {
        validUntil: until,
        rosterVersion,
        orderVersion,
        proof: JSON.stringify([
          day,
          input.purpose,
          order.kind,
          order.seats,
          order.amountMinor,
          order.paymentStatus,
          order.documentIds,
        ]),
      };
    }
    const original = await readSeat(
      { read },
      {
        gameId,
        rosterVersion,
        mine: { access, myOrders: [{ ...order, seats: order.seats.slice() }] },
      },
      stationId,
    );
    verify(live);
    requireScope(
      original?.state === 'recorded' &&
        original.closedInvitation &&
        original.applicationId === applicationId &&
        original.receiptId &&
        validUntil > Date.now(),
    );
    return {
      validUntil,
      rosterVersion,
      orderVersion,
      proof: JSON.stringify([
        day,
        original.receiptId,
        original.operationKey,
        original.closedInvitation,
        order.seats[0],
        order.amountMinor,
      ]),
    };
  }
  const notices: OrderNotices = {
    subscribe(fn) {
      requireScope(!disposed && !listener && typeof fn === 'function');
      listener = fn;
      return () => {
        if (listener !== fn) return;
        // StrictMode can detach before the sender even starts.
        if (attempted) dispose();
        else listener = undefined;
      };
    },
    async claim(noticeId) {
      // The test sender, not a tab, owns this one attempt. Consume synchronously
      // before any await. A lost answer must never grant a second opening.
      if (claimed || !record || record.target.noticeId !== noticeId) return null;
      try {
        slot?.take();
        claimed = true;
        return notices.resolve(noticeId);
      } catch {
        dispose();
        return null;
      }
    },
    async resolve(noticeId) {
      const entry = record;
      if (!entry || entry.target.noticeId !== noticeId) return null;
      try {
        const { target } = entry;
        const live = () =>
          Date.now() >= saleTime(target.issuedAt) && Date.now() < saleTime(target.expiresAt);
        verify(live);
        const fresh = await boundedNoticeRead((alive) => evidence(target, () => alive() && live()));
        verify(live);
        requireScope(
          record === entry &&
            live() &&
            fresh.proof === entry.proof &&
            fresh.rosterVersion === target.rosterVersion &&
            fresh.orderVersion === target.orderVersion,
        );
        return { ...target, access: { ...access } };
      } catch {
        dispose();
        return null;
      }
    },
  };
  return {
    notices: Object.freeze(notices),
    dispose,
    revoke,
    async publish(selection: Selection) {
      if (disposed || attempted || !listener) return false;
      attempted = true;
      try {
        const { gameId, orderId } = selection;
        requireScope(
          selection.purpose === 'cancelled-organizer'
            ? !Object.hasOwn(selection, 'applicationId')
            : selection.purpose === undefined && isId(selection.applicationId),
        );
        const input: Selection =
          selection.purpose === 'cancelled-organizer'
            ? { gameId, orderId, purpose: selection.purpose }
            : { gameId, orderId, applicationId: selection.applicationId };
        const { proof, validUntil, rosterVersion, orderVersion } = await boundedNoticeRead((live) =>
          evidence(input, live),
        );
        const start = Date.now();
        const clock = slot?.original ?? {
          noticeId: crypto.randomUUID(),
          issuedAt: new Date(start).toISOString(),
          expiresAt: new Date(Math.min(start + 30000, validUntil)).toISOString(),
        };
        const { noticeId, issuedAt, expiresAt } = clock;
        const end = saleTime(expiresAt);
        const live = () => Date.now() >= saleTime(issuedAt) && Date.now() < end;
        requireScope(isId(noticeId) && end <= validUntil && end - saleTime(issuedAt) <= 30000);
        verify(live);
        const target = {
          ...input,
          access,
          stationId,
          noticeId,
          rosterVersion,
          orderVersion,
          issuedAt,
          expiresAt,
        };
        slot?.bind(clock, JSON.stringify([target, proof]));
        bound = true;
        record = { target, proof };
        verify(live);
        timer = setTimeout(dispose, end - Date.now());
        listener(Object.freeze({ noticeId }));
        return true;
      } catch {
        dispose();
        return false;
      }
    },
  };
}
