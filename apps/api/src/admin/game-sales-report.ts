import { z } from 'zod';
import {
  assertBinding,
  binding,
  consistent,
  id,
  instant,
  money,
  readScoped,
  stationDay,
  version,
  GameSalesReadError,
  type GameSalesBinding,
  type GameSalesReader,
} from './game-sales-source.js';

const sources = [
  'orders',
  'payments',
  'bank',
  'receipts',
  'services',
  'refunds',
  'protection',
] as const;
type Source = (typeof sources)[number];
type Status = 'matched' | 'open' | 'incomplete';
export type GameSalesReason =
  | 'CAPTURE_WITHOUT_CONFIRMED_SLOT'
  | 'UNKNOWN_ATTEMPT'
  | 'RECEIPT_OVERDUE'
  | 'REFUND_UNVERIFIED'
  | 'PAYOUT_MISMATCH'
  | 'PROTECTION_LOST'
  | 'PAYOUT_PENDING'
  | 'SOURCE_MISSING'
  | 'SERVICE_UNKNOWN'
  | 'DEBT_OPEN'
  | 'PAYMENT_ABANDONED';
const maxAgeSeconds = 900;
const columns = {
  sale: 'salesMinor',
  capture: 'capturedMinor',
  advance: 'advanceMinor',
  service: 'providedMinor',
  refund: 'refundedMinor',
  payout: 'payoutMinor',
  fee: 'feeMinor',
  cancellation: 'cancelledMinor',
} as const;
type Kind = keyof typeof columns;
type Totals = Record<(typeof columns)[Kind] | 'debtMinor', number | null>;
const dependencies: Record<Source, readonly (keyof Totals)[]> = {
  orders: [...Object.values(columns), 'debtMinor'],
  payments: ['capturedMinor', 'advanceMinor', 'debtMinor'],
  bank: ['payoutMinor', 'feeMinor'],
  receipts: [],
  services: ['providedMinor', 'debtMinor'],
  refunds: ['refundedMinor', 'debtMinor'],
  protection: [],
};

const entry = z.object({
  entryId: id,
  kind: z.enum([
    'sale',
    'capture',
    'advance',
    'service',
    'refund',
    'payout',
    'fee',
    'cancellation',
  ]),
  occurredAt: instant,
  amountMinor: money.positive(),
});
type Entry = z.infer<typeof entry>;
// The persisted entry ID identifies the underlying operation, not a notification.
// This envelope is the trusted owner's projection, not a browser or provider DTO.
const fact = entry.extend({
  tenantId: id,
  orderId: id,
  stationId: id,
  sellerId: id,
  currency: z.literal('RUB'),
});
const order = z.object({
  orderId: id,
  bookingId: id,
  gameId: id,
  stationId: id,
  courtId: id,
  version,
  startsAt: instant,
  endsAt: instant,
  updatedAt: instant,
  saleScope: z.literal('NEW_SALE_PREBLOCKED'),
  currency: z.literal('RUB'),
  amountMinor: money.positive(),
  bookingStatus: z.enum(['pending', 'confirmed', 'cancelled', 'review', 'completed']),
  paymentStatus: z.enum([
    'not_started',
    'registered',
    'registration_unknown',
    'authorized',
    'captured',
    'declined',
    'unknown',
  ]),
  receiptStatus: z.enum(['not_started', 'pending', 'issued', 'failed', 'unknown']),
  serviceStatus: z.enum(['not_provided', 'provided', 'cancelled', 'unknown']),
  refundStatus: z.enum(['none', 'review', 'pending', 'partial', 'refunded', 'failed', 'unknown']),
});
const profile = z.object({
  tenantId: id,
  stationId: id,
  sellerId: id,
  sellerProfileId: id,
  sellerProfileVersion: version,
  environment: z.enum(['test', 'production']),
});
const document = z.object({
  documentId: id,
  orderId: id,
  kind: z.enum(['prepayment', 'settlement', 'refund']),
  status: z.enum(['pending', 'issued', 'failed', 'unknown']),
  amountMinor: money.positive(),
  currency: z.literal('RUB'),
});
const item = z.object({
  owner: z.literal('LK2'),
  tenantId: id,
  order,
  // L08 createGameOrder audit snapshot, stripped of merchant, contact and account details.
  original: z.object({
    bookingId: id,
    gameId: id,
    order: z.object({
      orderId: id,
      tenantId: id,
      stationId: id,
      courtId: id,
      startsAt: instant,
      endsAt: instant,
      amountMinor: money.positive(),
      currency: z.literal('RUB'),
      seller: z.object({ profile }),
    }),
  }),
  // Full order history through asOf, not just entries posted in the selected day.
  facts: z.array(fact).max(2048),
  documents: z.array(document).max(256),
  // From the pinned seller's fiscal policy in L13, never a request parameter.
  settlementRequired: z.boolean(),
  attendanceStatus: z.enum(['not_marked', 'present', 'absent']).nullable(),
  debtMinor: money.nullable(),
  expectedPayoutDay: z.iso.date().nullable(),
  bank: z
    .object({
      tenantId: id,
      stationId: id,
      sellerId: id,
      orderId: id,
      currency: z.literal('RUB'),
      grossMinor: money,
      refundedMinor: money,
      payoutMinor: money,
      feeMinor: money,
      settled: z.boolean(),
    })
    .nullable(),
  protection: z.enum(['VERIFIED', 'PENDING', 'UNKNOWN', 'CONFLICT', 'LOST']),
  paymentDeadline: instant.nullable(),
});
type Item = z.infer<typeof item>;
const snapshot = z.object({
  binding,
  asOf: instant,
  sources: z.partialRecord(z.enum(sources), z.object({ complete: z.boolean(), asOf: instant })),
  orders: z.array(item).max(5000),
  nextCursor: z.null(),
});

// SC-27 is a server-side reconciliation against the source records, never a
// flag on an order or a count submitted by the caller.
const slot = z.strictObject({
  tenantId: id,
  stationId: id,
  sellerId: id,
  courtId: id,
  startsAt: instant,
  endsAt: instant,
});
const primary = z.strictObject({
  binding,
  asOf: instant,
  complete: z.boolean(),
  nextCursor: z.null(),
  bookings: z
    .array(
      slot.extend({
        source: z.literal('customer'),
        orderId: id,
        bookingId: id,
        gameId: id,
        protectionEvidenceId: id,
        sale: z.strictObject({
          entryId: id,
          occurredAt: instant,
          amountMinor: money.positive(),
          currency: z.literal('RUB'),
        }),
      }),
    )
    .max(5000),
  blocks: z
    .array(
      slot.extend({
        evidenceId: id,
        state: z.literal('technical_block'),
      }),
    )
    .max(5000),
});
// Older L16 snapshots did not require a scope on the creation receipt. For
// SC-27 the immutable receipt must independently confirm the current scope.
const verifiedItem = item.extend({
  original: item.shape.original.extend({
    order: item.shape.original.shape.order.extend({ saleScope: order.shape.saleScope }),
  }),
});
const verifiedOrders = snapshot.extend({ orders: z.array(verifiedItem).max(5000) }).strict();
export const gameSalesLedger = verifiedOrders.extend({ complete: z.literal(true) });
const verifiedSnapshot = verifiedOrders.extend({ primary: primary.nullish() });
export type GameSalesPrimary = z.input<typeof primary>;

function assertCapacity(orders: Item[]) {
  // An order may have been cancelled and its window sold again. Keep the
  // cancellation in the financial history, but never count two live rentals.
  const through = new Map<string, number>();
  const active = orders.map((row) => row.order).filter((o) => o.bookingStatus !== 'cancelled');
  for (const o of active.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))) {
    const start = Date.parse(o.startsAt);
    consistent((through.get(o.courtId) ?? start) <= start);
    through.set(o.courtId, Date.parse(o.endsAt));
  }
}

function verifyOrigins(
  data: z.infer<typeof verifiedSnapshot>,
  target: GameSalesBinding,
  seen: Set<string>,
) {
  const proof = data.primary;
  if (!proof) return false;
  assertBinding(target, proof.binding);
  consistent(proof.asOf === data.asOf);
  const checkSlot = (s: z.infer<typeof slot>) =>
    consistent(
      s.tenantId === target.tenantId &&
        s.stationId === target.stationId &&
        s.sellerId === target.sellerId &&
        Date.parse(s.startsAt) < Date.parse(s.endsAt),
    );
  const blocks = new Map(proof.blocks.map((b) => [b.evidenceId, b]));
  const bookings = new Map(proof.bookings.map((b) => [b.orderId, b]));
  consistent(blocks.size === proof.blocks.length && bookings.size === proof.bookings.length);
  for (const block of proof.blocks) {
    checkSlot(block);
    // Keep technical evidence IDs out of *all* financial and order namespaces.
    // projectRow and uniqueFacts check this same set before counting any entry.
    seen.add(block.evidenceId);
  }
  for (const booking of proof.bookings) checkSlot(booking);
  if (
    !proof.complete ||
    !data.orders.length ||
    bookings.size !== data.orders.length ||
    blocks.size !== bookings.size
  )
    return false;
  let verified = true;
  for (const { order: o, facts, protection } of data.orders) {
    const b = bookings.get(o.orderId);
    consistent(
      b &&
        b.bookingId === o.bookingId &&
        b.gameId === o.gameId &&
        b.courtId === o.courtId &&
        b.startsAt === o.startsAt &&
        b.endsAt === o.endsAt,
    );
    const block = blocks.get(b.protectionEvidenceId);
    consistent(
      block &&
        block.courtId === b.courtId &&
        block.startsAt === b.startsAt &&
        block.endsAt === b.endsAt,
    );
    blocks.delete(block.evidenceId);
    const sale = facts.find((f) => f.kind === 'sale');
    if (!sale || protection !== 'VERIFIED') verified = false;
    if (sale)
      consistent(
        sale.entryId === b.sale.entryId &&
          sale.occurredAt === b.sale.occurredAt &&
          sale.amountMinor === b.sale.amountMinor &&
          sale.amountMinor === o.amountMinor,
      );
  }
  return verified && blocks.size === 0;
}

function totals(
  entries: readonly Entry[],
  debtMinor: number | null,
  missing: ReadonlySet<Source>,
): Totals {
  const values: Totals = {
    salesMinor: 0,
    capturedMinor: 0,
    advanceMinor: 0,
    providedMinor: 0,
    refundedMinor: 0,
    payoutMinor: 0,
    feeMinor: 0,
    cancelledMinor: 0,
    debtMinor,
  };
  for (const e of entries) {
    const key = columns[e.kind];
    values[key] = (values[key] ?? 0) + e.amountMinor;
    consistent(Number.isSafeInteger(values[key]));
  }
  for (const source of missing) for (const key of dependencies[source]) values[key] = null;
  return values;
}

function uniqueFacts(row: Item, target: GameSalesBinding, cutoff: number, seen: Set<string>) {
  const entries = new Map<string, Entry>();
  for (const f of row.facts) {
    consistent(
      f.tenantId === target.tenantId &&
        f.stationId === target.stationId &&
        f.sellerId === target.sellerId &&
        f.orderId === row.order.orderId &&
        Date.parse(f.occurredAt) <= cutoff,
    );
    const value = entry.parse(f);
    const previous = entries.get(f.entryId);
    if (previous) {
      consistent(JSON.stringify(previous) === JSON.stringify(value));
      continue;
    }
    consistent(!seen.has(f.entryId));
    seen.add(f.entryId);
    entries.set(f.entryId, value);
  }
  return [...entries.values()].sort(
    (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.entryId.localeCompare(b.entryId),
  );
}

function projectRow(
  row: Item,
  target: GameSalesBinding,
  asOf: string,
  missing: ReadonlySet<Source>,
  seen: Set<string>,
) {
  const { order: o, original } = row;
  const pinned = original.order;
  const seller = pinned.seller.profile;
  const cutoff = Date.parse(asOf);
  consistent(
    row.tenantId === target.tenantId &&
      o.stationId === target.stationId &&
      Date.parse(o.startsAt) < Date.parse(o.endsAt) &&
      Date.parse(o.updatedAt) <= cutoff &&
      pinned.tenantId === row.tenantId &&
      pinned.stationId === o.stationId &&
      pinned.orderId === o.orderId &&
      pinned.courtId === o.courtId &&
      pinned.startsAt === o.startsAt &&
      pinned.endsAt === o.endsAt &&
      pinned.amountMinor === o.amountMinor &&
      original.gameId === o.gameId &&
      original.bookingId === o.bookingId &&
      seller.sellerId === target.sellerId &&
      seller.environment === target.environment &&
      seller.tenantId === row.tenantId &&
      seller.stationId === o.stationId,
  );
  const all = uniqueFacts(row, target, cutoff, seen);
  const ofKind = (kind: Kind) => all.filter((e) => e.kind === kind);
  const sum = (kind: Kind) => ofKind(kind).reduce((n, e) => n + e.amountMinor, 0);
  const captured = sum('capture'),
    refunded = sum('refund'),
    provided = sum('service');
  const reasons = new Set<GameSalesReason>();
  const entries = all.filter((e) => stationDay(e.occurredAt) === target.day);
  const absent = new Set(missing);
  if (
    ofKind('sale').length !== 1 ||
    sum('sale') !== o.amountMinor ||
    (o.bookingStatus === 'cancelled') !== sum('cancellation') > 0 ||
    sum('cancellation') > o.amountMinor
  )
    absent.add('orders');
  if (
    ofKind('capture').length > 1 ||
    captured !== (o.paymentStatus === 'captured' ? o.amountMinor : 0) ||
    // L08 issues one prepayment for the full court on capture. A later
    // settlement never removes the historical advance from reconciliation.
    sum('advance') !== captured ||
    ofKind('advance').length !== ofKind('capture').length ||
    ofKind('advance').some(
      (e) => !ofKind('capture').some((c) => stationDay(c.occurredAt) === stationDay(e.occurredAt)),
    )
  ) {
    absent.add('payments');
    reasons.add('UNKNOWN_ATTEMPT');
  }
  if (['unknown', 'registration_unknown'].includes(o.paymentStatus)) {
    absent.add('payments');
    reasons.add('UNKNOWN_ATTEMPT');
  }
  if (o.paymentStatus === 'authorized') reasons.add('UNKNOWN_ATTEMPT');
  if (
    row.paymentDeadline &&
    Date.parse(row.paymentDeadline) <= cutoff &&
    ['registered', 'not_started'].includes(o.paymentStatus)
  )
    reasons.add('PAYMENT_ABANDONED');
  if (captured > 0 && !['confirmed', 'completed', 'cancelled'].includes(o.bookingStatus)) {
    reasons.add('CAPTURE_WITHOUT_CONFIRMED_SLOT');
  }
  if (row.protection !== 'VERIFIED') reasons.add('PROTECTION_LOST');
  if (
    o.serviceStatus === 'unknown' ||
    row.debtMinor === null ||
    (o.serviceStatus === 'provided') !== provided > 0 ||
    ofKind('service').length > 1 ||
    (provided > 0 && (provided !== o.amountMinor || provided !== captured)) ||
    ofKind('service').some((e) => Date.parse(e.occurredAt) < Date.parse(o.endsAt))
  ) {
    absent.add('services');
    reasons.add('SERVICE_UNKNOWN');
  }
  if (row.debtMinor !== null && row.debtMinor > 0) reasons.add('DEBT_OPEN');
  if (
    ['pending', 'failed', 'unknown', 'review'].includes(o.refundStatus) ||
    (o.bookingStatus === 'cancelled' && captured > refunded)
  )
    reasons.add('REFUND_UNVERIFIED');
  if (
    o.refundStatus === 'unknown' ||
    refunded > captured ||
    (o.refundStatus === 'refunded' && (!captured || refunded !== captured)) ||
    (o.refundStatus === 'none' && refunded !== 0) ||
    (o.refundStatus === 'partial' && !(refunded > 0 && refunded < captured))
  ) {
    absent.add('refunds');
    reasons.add('REFUND_UNVERIFIED');
  }

  const issued = { prepayment: 0, settlement: 0, refund: 0 };
  for (const d of row.documents) {
    consistent(d.orderId === o.orderId && !seen.has(d.documentId));
    seen.add(d.documentId);
    if (d.status === 'issued') issued[d.kind] += d.amountMinor;
    else reasons.add('RECEIPT_OVERDUE');
  }
  if (
    (captured && o.receiptStatus !== 'issued') ||
    issued.prepayment !== captured ||
    row.documents.filter((d) => d.kind === 'prepayment').length !== ofKind('capture').length ||
    issued.settlement !== (row.settlementRequired ? provided : 0) ||
    row.documents.filter((d) => d.kind === 'settlement').length !==
      (row.settlementRequired && provided > 0 ? 1 : 0) ||
    row.documents
      .filter((d) => d.kind === 'refund')
      .map((d) => d.amountMinor)
      .sort()
      .join(',') !==
      ofKind('refund')
        .map((e) => e.amountMinor)
        .sort()
        .join(',') ||
    issued.refund !== refunded ||
    ['pending', 'failed', 'unknown'].includes(o.receiptStatus)
  )
    reasons.add('RECEIPT_OVERDUE');

  const { bank, expectedPayoutDay } = row;
  if (bank)
    consistent(
      bank.tenantId === target.tenantId &&
        bank.stationId === target.stationId &&
        bank.sellerId === target.sellerId &&
        bank.orderId === o.orderId,
    );
  if (captured || bank || sum('payout') || sum('fee')) {
    if (!bank?.settled) {
      reasons.add(
        expectedPayoutDay && expectedPayoutDay >= stationDay(asOf)
          ? 'PAYOUT_PENDING'
          : 'PAYOUT_MISMATCH',
      );
    } else if (
      bank.grossMinor !== captured ||
      bank.refundedMinor !== refunded ||
      bank.payoutMinor !== sum('payout') ||
      bank.feeMinor !== sum('fee') ||
      bank.grossMinor - bank.refundedMinor !== sum('payout') + sum('fee')
    ) {
      reasons.add('PAYOUT_MISMATCH');
    }
  }
  if (absent.size) reasons.add('SOURCE_MISSING');
  const daily = totals(entries, row.debtMinor, absent);
  const state: Status = absent.size
    ? 'incomplete'
    : reasons.size || !entries.length
      ? 'open'
      : 'matched';
  return {
    result: {
      orderId: o.orderId,
      stationId: o.stationId,
      sellerId: seller.sellerId,
      orderVersion: o.version,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
      bookingStatus: o.bookingStatus,
      paymentStatus: o.paymentStatus,
      receiptStatus: o.receiptStatus,
      serviceStatus: o.serviceStatus,
      refundStatus: o.refundStatus,
      attendanceStatus: absent.has('services') ? null : row.attendanceStatus,
      expectedPayoutDay,
      debtMinor: daily.debtMinor,
      status: state,
      reasons: [...reasons].sort(),
      entries,
      totals: daily,
    },
    absent,
  };
}

function project(
  data: z.infer<typeof snapshot>,
  target: GameSalesBinding,
  now: number,
  proof?: { seen: Set<string>; verified: boolean },
) {
  assertBinding(target, data.binding);
  assertCapacity(data.orders);
  const seen = proof?.seen ?? new Set<string>();
  const cutoff = Date.parse(data.asOf);
  consistent(cutoff <= now);
  const missing = new Set<Source>();
  let ageSeconds = Math.ceil((now - cutoff) / 1000);
  for (const key of sources) {
    const source = data.sources[key];
    if (!source) {
      missing.add(key);
      continue;
    }
    const observed = Date.parse(source.asOf);
    consistent(observed <= cutoff);
    const age = Math.ceil((now - observed) / 1000);
    ageSeconds = Math.max(ageSeconds, age);
    if (!source.complete || age > maxAgeSeconds) missing.add(key);
  }
  if (proof && (!proof.verified || missing.has('protection'))) {
    missing.add('orders');
    missing.add('protection');
  }
  const aggregateMissing = new Set(missing);
  const rows = data.orders
    .map((row) => {
      for (const key of [row.order.orderId, row.order.bookingId, row.order.gameId]) {
        consistent(!seen.has(key));
        seen.add(key);
      }
      const { result, absent } = projectRow(row, target, data.asOf, missing, seen);
      for (const source of absent) aggregateMissing.add(source);
      return result;
    })
    .sort((a, b) => a.orderId.localeCompare(b.orderId));
  if (!rows.length) aggregateMissing.add('orders');
  const complete = aggregateMissing.size === 0;
  const resultStatus: Status = !complete
    ? 'incomplete'
    : rows.some((row) => row.status !== 'matched')
      ? 'open'
      : 'matched';
  return {
    version: 1 as const,
    tenantId: target.tenantId,
    stationId: target.stationId,
    sellerId: target.sellerId,
    day: target.day,
    timeZone: 'Europe/Moscow' as const,
    currency: 'RUB' as const,
    asOf: data.asOf,
    ageSeconds,
    complete,
    status: resultStatus,
    missingSources: [...aggregateMissing].sort(),
    rows,
    totals: totals(
      rows.flatMap((r) => r.entries),
      rows.reduce((n, r) => n + (r.debtMinor ?? 0), 0),
      aggregateMissing,
    ),
  };
}

export type GameSalesDayReport = ReturnType<typeof project>;
export function readGameSalesDay(
  owner: GameSalesReader,
  input: unknown,
  clock: () => number = Date.now,
) {
  return readScoped(
    owner,
    input,
    (raw, target, now) => project(snapshot.parse(raw), target, now),
    clock,
  );
}

// Internal test host only. The existing report shape and public query stay unchanged.
export function readVerifiedGameSalesDay(
  owner: GameSalesReader,
  input: unknown,
  clock: () => number = Date.now,
) {
  return readScoped(
    {
      current: () => owner.current(),
      read(target) {
        if (target.environment !== 'test') throw new GameSalesReadError('GAME_SALES_DENIED');
        return owner.read(target);
      },
    },
    input,
    (raw, target, now) => {
      const data = verifiedSnapshot.parse(raw);
      const seen = new Set<string>();
      const verified = verifyOrigins(data, target, seen);
      const report = project(data, target, now, { seen, verified });
      // Attribute only the day's projected sale events. The independent set of
      // creation receipts is built from customer bookings, never from report rows.
      const customerSales = new Set(data.primary?.bookings.map((b) => b.sale.entryId));
      const salesFromTechnicalBlocks = report.rows.reduce(
        (n, row) =>
          n + row.entries.filter((e) => e.kind === 'sale' && !customerSales.has(e.entryId)).length,
        0,
      );
      if (verified && report.complete) consistent(salesFromTechnicalBlocks === 0);
      const verification =
        verified && report.complete && data.primary
          ? {
              status: 'verified' as const,
              customerOrders: data.primary.bookings.length,
              technicalBlocks: data.primary.blocks.length,
              salesFromTechnicalBlocks,
            }
          : {
              status: 'incomplete' as const,
              customerOrders: null,
              technicalBlocks: null,
              salesFromTechnicalBlocks: null,
            };
      return { actorId: target.actorId, report, verification };
    },
    clock,
  );
}
