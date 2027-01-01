// Stand-only one-shot sender for a single synthetic invitation. Never imported
// by the app. All readers are bound to the same authenticated D07 principal.
// No client-selected recipient, command port, persistent queue or external I/O.
import { isId, saleTime } from '../game-sales/order-status.js';
import { belongs, type Access } from './open-game.js';
import type { OpenGameHost } from './open-game-sdk.js';
import { boundedNoticeRead, type OrderNotices } from './order-notice.js';
import { readSeat, type SeatJournal } from './seat-journal.js';

type Scope = { access: Access; stationId: string; day: string };
type Invitation = { gameId: string; orderId: string; applicationId: string };
type Source = {
  environment: 'test';
  current: () => Scope | null;
  directory: NonNullable<OpenGameHost['directory']>;
  roster: OpenGameHost['client']['roster'];
  read: SeatJournal['read'];
};
type Ref = NonNullable<Awaited<ReturnType<OrderNotices['resolve']>>>;

function requireScope(valid: unknown): asserts valid {
  if (!valid) throw Error('TEST_DELIVERY_UNAVAILABLE');
}

export function createTestOrderDelivery(source: Source) {
  const { current, directory, roster, read } = source;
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
  let record: { target: Ref; receiptId: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempted = false;
  let claimed = false;
  let disposed = false;
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    record = undefined;
    listener = undefined;
  }
  function verify(live: () => boolean) {
    const now = current();
    requireScope(
      !disposed &&
        listener &&
        live() &&
        source.environment === 'test' &&
        source.current === current &&
        source.directory === directory &&
        source.roster === roster &&
        source.read === read &&
        now &&
        belongs(access, now.access) &&
        stationId === now.stationId &&
        day === now.day,
    );
  }
  async function evidence(input: Invitation, live: () => boolean) {
    const { gameId, orderId, applicationId } = input;
    const ids = [gameId, orderId, applicationId, stationId, tenantId, userId, grantId];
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
        r.myApplication === undefined &&
        r.myOrders.length === 1,
    );
    const order = r.myOrders[0];
    requireScope(
      order?.orderId === orderId &&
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
      receiptId: original.receiptId,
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
      claimed = true;
      return notices.resolve(noticeId);
    },
    async resolve(noticeId) {
      const entry = record;
      if (!entry || entry.target.noticeId !== noticeId) return null;
      try {
        const { target } = entry;
        const live = () =>
          Date.now() >= saleTime(target.issuedAt) && Date.now() < saleTime(target.expiresAt);
        requireScope(live());
        const proof = await boundedNoticeRead((alive) => evidence(target, () => alive() && live()));
        verify(live);
        requireScope(
          record === entry &&
            live() &&
            proof.receiptId === entry.receiptId &&
            proof.rosterVersion === target.rosterVersion &&
            proof.orderVersion === target.orderVersion,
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
    async publish({ gameId, orderId, applicationId }: Invitation) {
      if (disposed || attempted || !listener) return false;
      attempted = true;
      try {
        const input = { gameId, orderId, applicationId };
        const { receiptId, validUntil, rosterVersion, orderVersion } = await boundedNoticeRead(
          (live) => evidence(input, live),
        );
        const start = Date.now();
        const end = Math.min(start + 30000, validUntil);
        verify(() => Date.now() < end);
        const noticeId = crypto.randomUUID();
        const target = {
          ...input,
          access,
          stationId,
          noticeId,
          rosterVersion,
          orderVersion,
          issuedAt: new Date(start).toISOString(),
          expiresAt: new Date(end).toISOString(),
        };
        record = { target, receiptId };
        timer = setTimeout(dispose, end - start);
        listener(Object.freeze({ noticeId }));
        return true;
      } catch {
        dispose();
        return false;
      }
    },
  };
}
