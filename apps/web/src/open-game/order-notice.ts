import { isId, saleTime } from '../game-sales/order-status.js';
import { belongs, type Access, type PersonalOrder } from './open-game.js';

// Only this opaque reference may cross the synthetic notification channel.
// The trusted server resolves its current recipient independently of the event.
export type OrderNotice = Readonly<{ noticeId: string }>;
export type OrderDestination =
  | { applicationId: string; purpose?: never }
  | { purpose: 'cancelled-organizer'; applicationId?: never };
type Target = OrderNotice &
  OrderDestination & {
    access: Access;
    stationId: string;
    gameId: string;
    orderId: string;
    // Present together on an independently delivered, revision-bound notice.
    rosterVersion?: number;
    orderVersion?: number;
    issuedAt: string;
    expiresAt: string;
  };
export type OrderNotices = {
  subscribe: (listener: (message: unknown) => void) => () => void;
  resolve: (noticeId: string) => Promise<Target | null>;
  // Revision-bound deliveries share one opening across all attached previews.
  // Read-only checks continue to use resolve. Legacy local hints have no revisions.
  claim?: (noticeId: string) => Promise<Target | null>;
};
export type OriginalOrder = {
  access: Access;
  freshUntil: string;
  order: PersonalOrder;
  cancelledGame?: true;
};
export interface NoticeActions {
  orderNoticeActive(): Access | null;
  recheckOrderNotice(): Promise<boolean>;
  subscribeOrderNotices(listener: (event: OrderNotice, until: string) => void): () => void;
  openOrderNotice(event: OrderNotice): Promise<OriginalOrder>;
}

function requireNotice(value: unknown): asserts value {
  if (!value) throw Error('OPEN_GAME_NOTICE_UNAVAILABLE');
}
function noticeId(message: unknown) {
  if (
    !message ||
    typeof message !== 'object' ||
    Array.isArray(message) ||
    !Object.hasOwn(message, 'noticeId') ||
    Object.keys(message).length !== 1
  )
    return;
  const value = (message as OrderNotice).noticeId;
  if (isId(value) && value === value.toLowerCase()) return value;
}

// A timeout abandons only the local read. No late completion can continue
// with an order lookup, reveal the order, dispatch a command or navigate.
export async function boundedNoticeRead<T>(work: (live: () => boolean) => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  const start = Date.now();
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('OPEN_GAME_NOTICE_UNAVAILABLE')), 4000);
    });
    return await Promise.race([
      timeout,
      work(() => active && Date.now() >= start && Date.now() < start + 4000),
    ]);
  } finally {
    active = false;
    clearTimeout(timer);
  }
}

export function orderNotices(
  source: OrderNotices,
  current: () => Access,
  epoch: (open?: boolean) => number,
  lookup: (
    target: Target,
    verify: () => void,
  ) => Promise<{ order: PersonalOrder; expires: number; recheck: () => Promise<boolean> }>,
): NoticeActions {
  const { resolve, subscribe, claim } = source;
  let disconnects = 0;
  const received = new Set<string>();
  const opened = new Set<string>();
  const handledOrders = new Set<string>();
  let presented: Target | undefined;
  let sequence = 0;
  let opening = false;
  let displayed:
    { generation: number; owner: Access; end: number; check: () => Promise<boolean> } | undefined;
  function verifyScope(owner: Access, generation: number, live: () => boolean) {
    requireNotice(
      live() &&
        generation === epoch() &&
        source.resolve === resolve &&
        source.claim === claim &&
        source.subscribe === subscribe &&
        belongs(owner, current()),
    );
  }
  async function recipient(id: string, owner: Access, verify: () => void, take = false) {
    verify();
    const ref = await (take && claim ? claim : resolve).call(source, id);
    verify();
    requireNotice(ref && ref.noticeId === id && belongs(owner, ref.access));
    const { stationId, gameId, orderId, issuedAt, expiresAt, rosterVersion, orderVersion } = ref;
    const cancelled = ref.purpose === 'cancelled-organizer';
    requireNotice(
      cancelled
        ? !Object.hasOwn(ref, 'applicationId')
        : ref.purpose === undefined && isId(ref.applicationId),
    );
    if (
      cancelled ||
      claim !== undefined ||
      rosterVersion !== undefined ||
      orderVersion !== undefined
    ) {
      requireNotice(
        typeof claim === 'function' &&
          claim !== resolve &&
          saleTime(expiresAt) - saleTime(issuedAt) <= 30000 &&
          Number.isSafeInteger(rosterVersion) &&
          rosterVersion &&
          rosterVersion > 0 &&
          Number.isSafeInteger(orderVersion) &&
          orderVersion &&
          orderVersion > 0,
      );
    }
    const ids = [
      id,
      stationId,
      gameId,
      orderId,
      ...(cancelled ? [] : [ref.applicationId]),
      owner.tenantId,
      owner.userId,
      owner.grantId,
    ];
    requireNotice(
      ids.every(isId) &&
        new Set(ids.map((value) => value.toLowerCase())).size === ids.length &&
        saleTime(issuedAt) <= Date.now() &&
        Date.now() < saleTime(expiresAt),
    );
    const destination: OrderDestination = cancelled
      ? { purpose: 'cancelled-organizer' }
      : { applicationId: ref.applicationId };
    return {
      noticeId: id,
      access: owner,
      stationId,
      gameId,
      orderId,
      ...destination,
      issuedAt,
      expiresAt,
      ...(rosterVersion && orderVersion ? { rosterVersion, orderVersion } : {}),
    };
  }
  return {
    orderNoticeActive() {
      try {
        const shown = displayed;
        if (!shown) return null;
        verifyScope(shown.owner, shown.generation, () => Date.now() < shown.end);
        return { ...shown.owner };
      } catch {
        displayed = undefined;
        return null;
      }
    },
    async recheckOrderNotice() {
      const shown = displayed;
      if (!shown) return false;
      const valid = await shown.check().catch(() => false);
      if (shown !== displayed) return false;
      if (!valid) displayed = undefined;
      return valid;
    },
    subscribeOrderNotices(listener) {
      let listening = true;
      const receive = (message: unknown) => {
        if (!listening) return;
        const id = noticeId(message);
        if (!id || received.has(id) || opened.has(id) || received.size >= 1000) return;
        received.add(id);
        const ticket = ++sequence;
        void boundedNoticeRead(async (live) => {
          const owner = { ...current() },
            generation = epoch();
          const verify = () => {
            requireNotice(listening && ticket === sequence);
            verifyScope(owner, generation, live);
          };
          const ref = await recipient(id, owner, verify);
          verify();
          if (handledOrders.has(ref.orderId)) return;
          presented = ref;
          listener({ noticeId: id }, ref.expiresAt);
        }).catch(() => {});
      };
      try {
        const stop = subscribe.call(source, receive);
        requireNotice(typeof stop === 'function');
        return () => {
          listening = false;
          ++disconnects;
          presented = undefined;
          displayed = undefined;
          ++sequence;
          try {
            stop();
          } catch {
            /* Optional source cannot disable ordinary roster reads. */
          }
        };
      } catch {
        listening = false;
        return () => {};
      }
    },
    async openOrderNotice(event) {
      const id = noticeId(event);
      requireNotice(id && !opening && !opened.has(id) && opened.size < 1000);
      const original = presented;
      requireNotice((!claim && !received.has(id)) || original?.noticeId === id);
      opened.add(id);
      const owner = { ...current() };
      if (original) requireNotice(original.noticeId === id && belongs(original.access, owner));
      const generation = epoch(true),
        connection = disconnects;
      presented = undefined;
      // A duplicate may be delivered with a new envelope ID while this
      // request is pending. It cannot revoke or replace the selected order.
      ++sequence;
      opening = true;
      displayed = undefined;
      return boundedNoticeRead(async (live) => {
        const verify = () => {
          requireNotice(connection === disconnects);
          verifyScope(owner, generation, live);
        };
        const target = await recipient(id, owner, verify, true);
        requireNotice(!original || JSON.stringify(target) === JSON.stringify(original));
        requireNotice(!handledOrders.has(target.orderId));
        handledOrders.add(target.orderId);
        const { order, expires, recheck } = await lookup(target, () => {
          verify();
          requireNotice(Date.now() < saleTime(target.expiresAt));
        });
        const after = await recipient(id, owner, verify);
        const end = Math.min(expires, saleTime(target.expiresAt));
        verify();
        requireNotice(JSON.stringify(after) === JSON.stringify(target) && Date.now() < end);
        displayed = {
          generation,
          owner: { ...owner },
          end,
          check: () =>
            boundedNoticeRead(async (alive) => {
              const confirm = () => {
                verifyScope(owner, generation, alive);
                requireNotice(displayed?.generation === generation && Date.now() < end);
              };
              confirm();
              const valid = await recheck();
              confirm();
              if (!valid) return false;
              const recipientNow = await recipient(id, owner, confirm);
              confirm();
              return JSON.stringify(recipientNow) === JSON.stringify(target);
            }),
        };
        return {
          access: owner,
          freshUntil: new Date(end).toISOString(),
          order,
          ...(target.purpose === 'cancelled-organizer' ? { cancelledGame: true as const } : {}),
        };
      })
        .catch(() => {
          throw Error('OPEN_GAME_NOTICE_UNAVAILABLE');
        })
        .finally(() => {
          opening = false;
        });
    },
  };
}
