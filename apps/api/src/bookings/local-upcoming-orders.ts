import type { components } from '@phub/api-contracts';
import { z } from 'zod';

const id = z.uuid().transform((s) => s.toLowerCase());
const date = z.iso
  .datetime({ offset: true })
  .refine((v) => Number.isFinite(Date.parse(v)))
  .transform((v) => new Date(v).toISOString());
const positive = z.int().positive().max(2147483647);
const money = positive.max(10000000);
const access = z.strictObject({ tenantId: id, userId: id, grantId: id });
const session = access.extend({
  audience: z.literal('user'),
  expiresAt: date,
  active: z.literal(true),
  mayPlay: z.literal(true),
});
const order = z
  .object({
    orderId: id,
    gameId: id,
    bookingId: id,
    stationId: id,
    courtId: id,
    version: positive,
    startsAt: date,
    endsAt: date,
    currency: z.literal('RUB'),
    amountMinor: money,
    saleScope: z.literal('NEW_SALE_PREBLOCKED'),
    bookingStatus: z.enum(['pending', 'confirmed', 'cancelled', 'review', 'completed']),
    paymentStatus: z.enum([
      'not_started',
      'registered',
      'registration_unknown',
      'authorized',
      'captured',
      'unknown',
      'declined',
    ]),
    receiptStatus: z.enum(['not_started', 'pending', 'issued', 'failed', 'unknown']),
    serviceStatus: z.enum(['not_provided', 'provided', 'cancelled', 'unknown']),
    refundStatus: z.enum(['none', 'review', 'pending', 'partial', 'refunded', 'failed', 'unknown']),
    updatedAt: date,
  })
  .refine((o) => Date.parse(o.startsAt) < Date.parse(o.endsAt));
const refund = z.object({
  refundId: id,
  orderId: id,
  version: positive,
  amountMinor: money,
  currency: z.literal('RUB'),
  status: z.enum(['requested', 'approved', 'pending', 'unknown', 'confirmed', 'rejected']),
});
const title = z.string().trim().min(1).max(120);
const row = z.object({
  tenantId: id,
  payerId: id,
  owner: z.literal('LK2'),
  station: title,
  court: title,
  timeZone: title.refine((zone) => {
    try {
      new Intl.DateTimeFormat('ru-RU', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }),
  order,
  refunds: z.array(refund).max(64),
  result: z.enum(['missing', 'recorded', 'unknown']),
});
const local = z.object({
  tenantId: id,
  userId: id,
  grantId: id,
  asOf: date,
  entries: z.array(row).max(250),
});
const historic = z.object({
  tenantId: id,
  userId: id,
  grantId: id,
  upcomingVersion: z.string().min(1).max(100),
  expiresAt: date,
  entries: z
    .array(
      z.object({
        bookingId: id,
        gameId: id.optional(),
        owner: z.enum(['LK1', 'VIVA', 'LK2']),
        independent: z.boolean(),
      }),
    )
    .max(500),
});
type Access = z.infer<typeof access>;
type Snapshot = Pick<components['schemas']['GameSaleCheckout'], 'order' | 'refunds'>;
type Entry = Snapshot & {
  access: Access;
  station: string;
  court: string;
  timeZone: string;
  result: 'missing' | 'recorded' | 'unknown';
};
type Legacy = {
  viewerUserId: string;
  active: Access;
  accessUntil: string;
  upcomingVersion: string;
  bookingIds: string[];
};
type Ready = {
  state: 'ready';
  active: Access;
  freshUntil: string;
  accessUntil: string;
  entries: Entry[];
};
type Output = {
  gameOrders: Ready | { state: 'unavailable' | 'revoked' };
  legacyGameAccess?: Legacy;
};

// Host adapters are server-only. resolveViewer validates the current signed session, grants
// and revocation. Each owner reads a single consistent snapshot for that principal.
// Independent means the original owner has excluded every LK2 alias, even during an outage.
export interface UpcomingGameReaders {
  resolveViewer(): Promise<unknown>;
  readLocal(viewer: Readonly<Access>): Promise<unknown>;
  readLegacyAccess(viewer: Readonly<Access>): Promise<unknown>;
}
function same(a: Access, b: Access) {
  return a.tenantId === b.tenantId && a.userId === b.userId && a.grantId === b.grantId;
}
function project(snapshot: unknown, active: Access, until: number, now: number): Ready | undefined {
  const parsed = local.safeParse(snapshot);
  if (!parsed.success || !same(parsed.data, active)) return;
  const asOf = Date.parse(parsed.data.asOf);
  if (asOf > now || now - asOf >= 60000) return;
  const used = new Set<string>();
  const distinct = (value: string) => !used.has(value) && !!used.add(value);
  const entries: Entry[] = [];
  for (const item of parsed.data.entries) {
    const { order: o, refunds, station, court, timeZone, result } = item;
    if (
      item.tenantId !== active.tenantId ||
      item.payerId !== active.userId ||
      Date.parse(o.updatedAt) > asOf ||
      !distinct(o.orderId) ||
      !distinct(o.gameId) ||
      !distinct(o.bookingId)
    )
      return;
    let reserved = 0;
    for (const r of refunds) {
      if (r.orderId !== o.orderId || !distinct(r.refundId)) return;
      if (r.status !== 'rejected') reserved += r.amountMinor;
    }
    if (reserved > o.amountMinor) return;
    entries.push({ order: o, refunds, station, court, timeZone, result, access: active });
  }
  entries.sort(
    (a, b) =>
      Date.parse(a.order.startsAt) - Date.parse(b.order.startsAt) ||
      a.order.orderId.localeCompare(b.order.orderId),
  );
  return {
    state: 'ready',
    active,
    entries,
    accessUntil: new Date(until).toISOString(),
    freshUntil: new Date(Math.min(until, asOf + 60000)).toISOString(),
  };
}

export async function readOwnGameOrders(
  readers: UpcomingGameReaders,
  clock: () => number = Date.now,
): Promise<Output> {
  const closed = { gameOrders: { state: 'revoked' } } as const;
  try {
    const first = session.safeParse(await readers.resolveViewer());
    if (!first.success || Date.parse(first.data.expiresAt) <= clock()) return closed;
    const { tenantId, userId, grantId } = first.data;
    const active = Object.freeze({ tenantId, userId, grantId });
    const [sales, old] = await Promise.allSettled([
      Promise.resolve().then(() => readers.readLocal(active)),
      Promise.resolve().then(() => readers.readLegacyAccess(active)),
    ]);
    const last = session.safeParse(await readers.resolveViewer());
    const now = clock();
    if (!last.success || !same(first.data, last.data) || !Number.isSafeInteger(now)) return closed;
    const until = Math.min(Date.parse(first.data.expiresAt), Date.parse(last.data.expiresAt));
    if (until <= now) return closed;
    const ready =
      sales.status === 'fulfilled' ? project(sales.value, active, until, now) : undefined;
    const out: Output = { gameOrders: ready ?? { state: 'unavailable' } };
    const original = historic.safeParse(old.status === 'fulfilled' ? old.value : undefined);
    if (
      !original.success ||
      !same(original.data, active) ||
      Date.parse(original.data.expiresAt) <= now
    )
      return out;
    const ids = new Set((ready?.entries ?? []).flatMap((e) => [e.order.gameId, e.order.bookingId]));
    const known = new Set<string>();
    const bookingIds: string[] = [];
    for (const e of original.data.entries) {
      const aliases = new Set([e.bookingId, e.gameId ?? e.bookingId]);
      if ([...aliases].some((v) => known.has(v))) return out;
      for (const alias of aliases) known.add(alias);
      if (e.independent && e.owner !== 'LK2' && [...aliases].every((v) => !ids.has(v)))
        bookingIds.push(e.bookingId);
    }
    // The host must invalidate on grant change, pageshow or accessUntil, independent of order freshness.
    out.legacyGameAccess = {
      viewerUserId: userId,
      active,
      accessUntil: new Date(Math.min(until, Date.parse(original.data.expiresAt))).toISOString(),
      upcomingVersion: original.data.upcomingVersion,
      bookingIds,
    };
    return out;
  } catch {
    return closed;
  }
}

// A link conveys an identifier only. Always re-authorize on another device or after expiry.
export async function readOwnGameOrder(
  readers: UpcomingGameReaders,
  orderId: unknown,
  clock: () => number = Date.now,
) {
  const key = id.safeParse(orderId);
  if (!key.success) return null;
  const { gameOrders } = await readOwnGameOrders(readers, clock);
  if (gameOrders.state !== 'ready' || Date.parse(gameOrders.freshUntil) <= clock()) return null;
  return gameOrders.entries.find((e) => e.order.orderId === key.data) ?? null;
}
