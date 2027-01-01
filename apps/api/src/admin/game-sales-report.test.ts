import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { readGameSalesAnalytics } from './game-sales-analytics.js';
import { readPostgresGameSalesDay } from './game-sales-postgres.js';
import {
  readGameSalesDay,
  readVerifiedGameSalesDay,
  type GameSalesPrimary,
} from './game-sales-report.js';
import type { GameSalesReader } from './game-sales-source.js';

const { paid, profile } = examples;
const { tenantId, stationId, sellerId } = profile;
const { orderId, amountMinor } = paid;
const origin = { tenantId, stationId, sellerId };
const query = { stationId, sellerId, day: '2030-01-15' };
const asOf = '2030-01-15T10:00:00Z';
const clock = () => Date.parse(asOf);
const binding = {
  ...origin,
  day: query.day,
  environment: profile.environment,
  grantId: randomUUID(),
  actorId: randomUUID(),
};
const grant = {
  ...binding,
  audience: 'admin',
  active: true,
  permission: 'game_sales.shift.read',
  expiresAt: '2030-02-01T10:00:00Z',
};
function source(snapshot: unknown, overrides: Partial<GameSalesReader> = {}): GameSalesReader {
  return {
    current: () => Promise.resolve(grant),
    read: () => Promise.resolve(snapshot),
    ...overrides,
  };
}
function fact(kind: string, amount = amountMinor, occurredAt = paid.updatedAt) {
  return {
    ...origin,
    orderId,
    entryId: randomUUID(),
    kind,
    amountMinor: amount,
    occurredAt,
    currency: 'RUB',
  };
}
function document(kind: string, amount = amountMinor) {
  return {
    orderId,
    documentId: randomUUID(),
    kind,
    amountMinor: amount,
    status: 'issued',
    currency: 'RUB',
  };
}
const capture = fact('capture');
const facts = [fact('sale'), capture, fact('advance'), fact('payout', 790000), fact('fee', 10000)];
const row = {
  owner: 'LK2',
  tenantId,
  order: paid,
  original: {
    bookingId: paid.bookingId,
    gameId: paid.gameId,
    order: { ...paid, tenantId, seller: { profile, merchantId: 'private' } },
  },
  facts,
  documents: [document('prepayment')],
  settlementRequired: true,
  debtMinor: 0,
  expectedPayoutDay: query.day,
  attendanceStatus: null,
  bank: {
    ...origin,
    orderId,
    currency: 'RUB',
    grossMinor: amountMinor,
    refundedMinor: 0,
    payoutMinor: 790000,
    feeMinor: 10000,
    settled: true,
  },
  protection: 'VERIFIED',
  paymentDeadline: null,
  payerId: randomUUID(),
  receiptContact: 'private',
};
function daily(at = asOf) {
  const ok = { asOf: at, complete: true };
  return {
    binding,
    asOf: at,
    sources: {
      orders: ok,
      bank: ok,
      payments: ok,
      services: ok,
      receipts: ok,
      refunds: ok,
      protection: ok,
    },
    orders: [row],
    nextCursor: null,
  };
}
const read = (item: unknown) =>
  readGameSalesDay(source({ ...daily(), orders: [item] }), query, clock);

// Synthetic owner only. In the host the two arrays come from the original
// booking, order.created receipt and protection ledger, not the rows being checked.
function primaryFor(rows: (typeof row)[]): GameSalesPrimary {
  const bookings = rows.map(({ order, facts }, i) => {
    const { orderId, bookingId, gameId, courtId, startsAt, endsAt } = order;
    const { entryId, occurredAt, amountMinor } = facts.find((f) => f.kind === 'sale')!;
    return {
      ...origin,
      orderId,
      bookingId,
      gameId,
      courtId,
      startsAt,
      endsAt,
      source: 'customer' as const,
      protectionEvidenceId: i ? randomUUID() : examples.protection.evidenceId,
      sale: { entryId, occurredAt, amountMinor, currency: 'RUB' as const },
    };
  });
  return {
    binding: { ...binding, environment: 'test' },
    asOf,
    complete: true,
    nextCursor: null,
    bookings,
    blocks: bookings.map(({ courtId, startsAt, endsAt, protectionEvidenceId }) => ({
      ...origin,
      courtId,
      startsAt,
      endsAt,
      evidenceId: protectionEvidenceId,
      state: 'technical_block',
    })),
  };
}

function secondRental(changes: Partial<typeof paid> = {}) {
  const order = {
    ...paid,
    orderId: randomUUID(),
    bookingId: randomUUID(),
    gameId: randomUUID(),
    ...changes,
  };
  return {
    ...row,
    order,
    original: {
      bookingId: order.bookingId,
      gameId: order.gameId,
      order: { ...row.original.order, ...order },
    },
    facts: facts.map((f) => ({ ...f, orderId: order.orderId, entryId: randomUUID() })),
    documents: row.documents.map((d) => ({
      ...d,
      orderId: order.orderId,
      documentId: randomUUID(),
    })),
    bank: { ...row.bank, orderId: order.orderId },
  };
}

const verified = (snapshot: unknown) => readVerifiedGameSalesDay(source(snapshot), query, clock);

it('projects the L01 paid order once, scopes the pinned seller and drops all private fields', async () => {
  const report = await read({
    ...row,
    facts: [...facts, { ...capture, notificationId: randomUUID() }],
  });
  expect(report).toMatchObject({
    version: 1,
    ...origin,
    status: 'matched',
    complete: true,
    missingSources: [],
    ageSeconds: 0,
    rows: [
      {
        orderId,
        orderVersion: 3,
        bookingStatus: 'confirmed',
        status: 'matched',
        attendanceStatus: null,
        reasons: [],
      },
    ],
    totals: {
      salesMinor: 800000,
      capturedMinor: 800000,
      advanceMinor: 800000,
      providedMinor: 0,
      payoutMinor: 790000,
      feeMinor: 10000,
      refundedMinor: 0,
      cancelledMinor: 0,
      debtMinor: 0,
    },
  });
  expect(report.rows[0]?.entries).toHaveLength(5);
  expect(report.rows[0]?.totals).toEqual(report.totals);
  expect(JSON.stringify(report)).not.toMatch(
    /merchantId|private|payerId|receiptContact|actorId|grantId|acquiringRouteId|notificationId/,
  );
});

it('separates December prepayment, January settlement, service and partial refund by the Moscow posting day', async () => {
  const prepaid = '2029-12-31T20:55:00Z';
  const settlement = '2030-01-17T21:05:00Z';
  const provided = '2030-01-16T19:30:00+03:00';
  const refund = '2030-01-17T10:00:00Z';
  const cutoff = '2030-01-18T10:00:00Z';
  const original = {
    ...row.original,
    order: {
      ...row.original.order,
      seller: { profile: { ...profile, validFrom: '2029-12-01T00:00:00Z' } },
    },
  };
  const order = {
    ...paid,
    updatedAt: refund,
    serviceStatus: 'provided',
    bookingStatus: 'completed',
    refundStatus: 'partial',
  };
  const closed = {
    ...row,
    original,
    order,
    attendanceStatus: 'present',
    expectedPayoutDay: '2030-01-18',
    facts: [
      fact('sale', amountMinor, prepaid),
      fact('capture', amountMinor, prepaid),
      fact('advance', amountMinor, prepaid),
      fact('payout', 690000, settlement),
      fact('fee', 10000, settlement),
      fact('service', amountMinor, provided),
      fact('refund', 100000, refund),
    ],
    documents: [...row.documents, document('settlement'), document('refund', 100000)],
    bank: { ...row.bank, refundedMinor: 100000, payoutMinor: 690000 },
  };
  for (const [day, values] of [
    [
      '2029-12-31',
      {
        capturedMinor: 800000,
        advanceMinor: 800000,
        providedMinor: 0,
        payoutMinor: 0,
        refundedMinor: 0,
      },
    ],
    ['2030-01-18', { capturedMinor: 0, payoutMinor: 690000, feeMinor: 10000, providedMinor: 0 }],
    ['2030-01-16', { capturedMinor: 0, providedMinor: 800000, refundedMinor: 0 }],
    ['2030-01-17', { capturedMinor: 0, providedMinor: 0, refundedMinor: 100000 }],
  ] as const) {
    const owner = source({ ...daily(cutoff), binding: { ...binding, day }, orders: [closed] });
    const result = await readGameSalesDay(owner, { ...query, day }, () => Date.parse(cutoff));
    expect(result).toMatchObject({ status: 'matched', totals: values });
  }
});

it('cannot match a short or missing advance, an early service, a shifted fee or a foreign payout', async () => {
  const short = {
    ...row,
    facts: [...facts.filter((e) => e.kind !== 'advance'), fact('advance', 1)],
    documents: [document('prepayment', 1)],
  };
  expect(await read(short)).toMatchObject({ status: 'incomplete', missingSources: ['payments'] });
  const provided = {
    ...row,
    order: { ...paid, serviceStatus: 'provided', bookingStatus: 'completed' },
    facts: [...facts, fact('service')],
    documents: [...row.documents, document('settlement')],
  };
  expect(await read(provided)).toMatchObject({
    status: 'incomplete',
    missingSources: ['services'],
  });
  const at = '2030-01-16T17:00:00Z';
  const completed = (item: unknown) =>
    readGameSalesDay(source({ ...daily(at), orders: [item] }), query, () => Date.parse(at));
  const duplicate = {
    ...provided,
    facts: [...facts, fact('service', 1, at), fact('service', amountMinor - 1, at)],
  };
  expect(await completed(duplicate)).toMatchObject({
    status: 'incomplete',
    missingSources: ['services'],
  });
  const noSettlement = {
    ...provided,
    facts: [...facts, fact('service', amountMinor, at)],
    documents: row.documents,
  };
  expect(await completed(noSettlement)).toMatchObject({
    status: 'open',
    rows: [{ reasons: ['RECEIPT_OVERDUE'] }],
  });
  expect(await completed({ ...noSettlement, settlementRequired: false })).toMatchObject({
    status: 'matched',
  });
  const endsAt = '2030-01-16T17:00:00.000001Z';
  await expect(
    completed({
      ...noSettlement,
      order: { ...provided.order, endsAt },
      original: { ...row.original, order: { ...row.original.order, endsAt } },
    }),
  ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  const noAdvance = {
    ...provided,
    documents: [document('settlement')],
    facts: [...facts.filter((e) => e.kind !== 'advance'), fact('service', amountMinor, at)],
  };
  expect(
    await readGameSalesDay(source({ ...daily(at), orders: [noAdvance] }), query, () =>
      Date.parse(at),
    ),
  ).toMatchObject({ status: 'incomplete', missingSources: ['payments'] });
  const shifted = {
    ...row,
    facts: [...facts.slice(0, 3), fact('payout', 1), fact('fee', amountMinor - 1)],
  };
  expect(await read(shifted)).toMatchObject({
    status: 'open',
    rows: [{ reasons: ['PAYOUT_MISMATCH'] }],
  });
  await expect(read({ ...row, bank: { ...row.bank, sellerId: randomUUID() } })).rejects.toThrow(
    'GAME_SALES_UNAVAILABLE',
  );
});

it('keeps delayed statements open and escalates overdue or inconsistent settlement', async () => {
  const waiting = { ...row, bank: null, facts: facts.slice(0, 3) };
  expect(await read(waiting)).toMatchObject({
    status: 'open',
    rows: [{ reasons: ['PAYOUT_PENDING'] }],
  });
  for (const item of [
    { ...waiting, expectedPayoutDay: '2030-01-14' },
    { ...row, bank: { ...row.bank, grossMinor: 790000 } },
    { ...row, facts: facts.slice(0, 4) },
  ]) {
    expect(await read(item)).toMatchObject({
      status: 'open',
      rows: [{ reasons: ['PAYOUT_MISMATCH'] }],
    });
  }
});

it('never reports an unavailable or empty register as a verified zero', async () => {
  const old = '2030-01-15T09:44:59Z';
  const owner = source({
    ...daily(),
    sources: { ...daily().sources, bank: { complete: true, asOf: old } },
  });
  expect(await readGameSalesDay(owner, query, clock)).toMatchObject({
    status: 'incomplete',
    ageSeconds: 901,
    missingSources: ['bank'],
    totals: { payoutMinor: null, feeMinor: null, capturedMinor: amountMinor },
  });
  expect(await readGameSalesDay(source({ ...daily(), orders: [] }), query, clock)).toMatchObject({
    complete: false,
    status: 'incomplete',
    missingSources: ['orders'],
    totals: { capturedMinor: null, salesMinor: null, debtMinor: null },
  });
  const missing = source({
    ...daily(),
    sources: { ...daily().sources, payments: { asOf, complete: false } },
  });
  expect(await readGameSalesDay(missing, query, clock)).toMatchObject({
    status: 'incomplete',
    missingSources: ['payments'],
    totals: { capturedMinor: null, advanceMinor: null },
  });
});

it('exposes an unknown registration, abandoned authorization, missing receipt and unverified refund', async () => {
  const open = {
    ...row,
    order: examples.unknown.order,
    facts: [fact('sale')],
    documents: [],
    bank: null,
  };
  expect(await read(open)).toMatchObject({
    status: 'incomplete',
    totals: { capturedMinor: null },
    rows: [{ reasons: ['SOURCE_MISSING', 'UNKNOWN_ATTEMPT'] }],
  });
  expect(
    await read({
      ...open,
      order: { ...open.order, paymentStatus: 'registered' },
      paymentDeadline: paid.updatedAt,
    }),
  ).toMatchObject({
    status: 'open',
    rows: [{ reasons: ['PAYMENT_ABANDONED'] }],
  });
  expect(
    await read({
      ...row,
      documents: [],
      protection: 'CONFLICT',
      order: { ...paid, bookingStatus: 'review', refundStatus: 'unknown' },
    }),
  ).toMatchObject({
    status: 'incomplete',
    totals: { refundedMinor: null },
    rows: [
      {
        reasons: [
          'CAPTURE_WITHOUT_CONFIRMED_SLOT',
          'PROTECTION_LOST',
          'RECEIPT_OVERDUE',
          'REFUND_UNVERIFIED',
          'SOURCE_MISSING',
        ],
      },
    ],
  });
  expect(
    await read({
      ...row,
      order: {
        ...paid,
        bookingStatus: 'cancelled',
        serviceStatus: 'cancelled',
        refundStatus: 'pending',
      },
      facts: [...facts, fact('cancellation')],
    }),
  ).toMatchObject({
    status: 'open',
    totals: { cancelledMinor: amountMinor },
    rows: [{ reasons: ['REFUND_UNVERIFIED'] }],
  });
});

it('requires a current station, seller and administrator grant on both sides of the read', async () => {
  const fetch = vi.fn(() => Promise.resolve(daily()));
  for (const override of [
    { stationId: randomUUID() },
    { sellerId: randomUUID() },
    { audience: 'user' },
    { active: false },
    { permission: 'read' },
    { expiresAt: asOf },
  ]) {
    const owner = source(null, {
      current: () => Promise.resolve({ ...grant, ...override }),
      read: fetch,
    });
    await expect(readGameSalesDay(owner, query, clock)).rejects.toThrow('GAME_SALES_DENIED');
  }
  await expect(
    readGameSalesDay(source(null, { read: fetch }), { ...query, tenantId }, clock),
  ).rejects.toThrow('GAME_SALES_DENIED');
  expect(fetch).not.toHaveBeenCalled();
  const current = vi
    .fn()
    .mockResolvedValueOnce(grant)
    .mockResolvedValueOnce({ ...grant, grantId: randomUUID() });
  await expect(readGameSalesDay(source(daily(), { current }), query, clock)).rejects.toThrow(
    'GAME_SALES_DENIED',
  );
});

it('refuses partial pages, mismatched snapshots, foreign or conflicting financial entries and raw owner errors', async () => {
  for (const item of [
    { ...row, tenantId: randomUUID() },
    { ...row, owner: 'VIVA' },
    {
      ...row,
      original: {
        ...row.original,
        order: {
          ...row.original.order,
          seller: { profile: { ...profile, environment: 'production' } },
        },
      },
    },
    {
      ...row,
      original: { ...row.original, order: { ...row.original.order, courtId: randomUUID() } },
    },
    { ...row, facts: [...facts, { ...capture, amountMinor: 1 }] },
    { ...row, facts: [...facts, fact('fee', 0)] },
    { ...row, facts: [...facts, { ...capture, sellerId: randomUUID() }] },
    { ...row, documents: [{ ...document('prepayment'), orderId: randomUUID() }] },
  ])
    await expect(read(item)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  for (const bad of [
    { nextCursor: 'more' },
    { binding: { ...binding, tenantId: randomUUID() } },
    { orders: [row, row] },
  ]) {
    await expect(readGameSalesDay(source({ ...daily(), ...bad }), query, clock)).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  }
  await expect(
    readGameSalesDay(
      source(null, { read: () => Promise.reject(new Error('private')) }),
      query,
      clock,
    ),
  ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
});

it('deduplicates funnel stages and rejection categories, clips capacity at midnight and ignores technical blocks', async () => {
  const selected = {
    ...origin,
    journeyId: randomUUID(),
    eventId: randomUUID(),
    stage: 'selected',
    occurredAt: paid.updatedAt,
    refusal: null,
  };
  const events = ['quoted', 'held', 'bank_redirect', 'captured', 'booking_shown'].map((stage) => ({
    ...selected,
    stage,
    eventId: randomUUID(),
  }));
  const declined = {
    ...selected,
    eventId: randomUUID(),
    stage: 'bank_redirect',
    refusal: 'bank_declined',
    raw: 'private',
  };
  const slot = {
    ...origin,
    courtId: paid.courtId,
    startsAt: '2030-01-14T20:00:00Z',
    endsAt: '2030-01-14T21:30:00Z',
    state: 'sold',
  };
  const data = {
    binding,
    asOf,
    complete: true,
    nextCursor: null,
    events: [selected, selected, ...events, declined, { ...declined, eventId: randomUUID() }],
    intervals: [
      slot,
      { ...slot, state: 'technical_block' },
      { ...slot, courtId: randomUUID(), state: 'repair' },
    ],
  };
  const result = await readGameSalesAnalytics(source(data), query, clock);
  expect(result).toMatchObject({
    minutes: { sold: 30, repair: 30, idle: 0, available: 0 },
    funnel: { selected: 1, quoted: 1, held: 1, bank_redirect: 1, captured: 1, booking_shown: 1 },
    rejected: { bank_declined: 1 },
  });
  expect(JSON.stringify(result)).not.toMatch(/private|journeyId|raw|eventId/);
  for (const bad of [
    { intervals: [slot, slot] },
    { events: [selected, { ...declined, refusal: 'private' }] },
    { events: [{ ...selected, stationId: randomUUID() }] },
    { events: [selected, { ...selected, stage: 'held' }] },
  ]) {
    await expect(readGameSalesAnalytics(source({ ...data, ...bad }), query, clock)).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  }
});

it('SC-27 reconciles one FULL and one independent B1 without exporting the protection or booking', async () => {
  const primary = primaryFor([row]);
  const data = { ...daily(), primary };
  const result = await verified(data);
  expect(result.actorId).toBe(binding.actorId);
  expect(result.report).not.toHaveProperty('actorId');
  expect(result).not.toHaveProperty('grantId');
  expect(result.report).toEqual(await read(row));
  expect(result.report.totals.salesMinor).toBe(800000);
  expect(result.verification).toEqual({
    status: 'verified',
    customerOrders: 1,
    technicalBlocks: 1,
    salesFromTechnicalBlocks: 0,
  });
  expect(JSON.stringify(result)).not.toContain(examples.protection.evidenceId);
  expect(JSON.stringify(result)).not.toContain(paid.bookingId);
  expect(JSON.stringify(result)).not.toContain(paid.courtId);
  const duplicate = { ...row, facts: [...facts, { ...facts[0]!, notificationId: randomUUID() }] };
  expect(await verified({ ...data, orders: [duplicate] })).toEqual(result);
});

it('SC-27 requires the original creation scope without changing the L16 receipt contract', async () => {
  const primary = primaryFor([row]);
  const legacy = await read(row);
  for (const saleScope of [undefined, 'TECHNICAL_BLOCK']) {
    const original = { ...row.original, order: { ...row.original.order, saleScope } };
    const receipt = { ...row, original };
    expect(await read(receipt)).toEqual(legacy);
    await expect(verified({ ...daily(), orders: [receipt], primary })).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  }
});

it('SC-27 never confirms an unobserved zero or closes uncertain amounts', async () => {
  const primary = primaryFor([row]);
  for (const proof of [
    undefined,
    null,
    { ...primary, complete: false },
    { ...primary, blocks: [] },
    { ...primary, bookings: [] },
  ]) {
    expect(await verified({ ...daily(), primary: proof })).toMatchObject({
      actorId: binding.actorId,
      report: {
        status: 'incomplete',
        complete: false,
        totals: { salesMinor: null, capturedMinor: null },
        rows: [{ status: 'incomplete', totals: { salesMinor: null } }],
      },
      verification: {
        status: 'incomplete',
        customerOrders: null,
        technicalBlocks: null,
        salesFromTechnicalBlocks: null,
      },
    });
  }
  for (const partial of [
    { orders: [{ ...row, protection: 'UNKNOWN' }] },
    { orders: [{ ...row, facts: facts.filter((f) => f.kind !== 'sale') }] },
    { sources: { ...daily().sources, protection: { asOf, complete: false } } },
    { sources: { ...daily().sources, orders: { asOf: '2030-01-15T09:44:59Z', complete: true } } },
  ]) {
    expect(await verified({ ...daily(), primary, ...partial })).toMatchObject({
      report: { status: 'incomplete', totals: { salesMinor: null, capturedMinor: null } },
      verification: { status: 'incomplete', salesFromTechnicalBlocks: null },
    });
  }
});

it('SC-27 rejects a disguised technical sale and all mismatches with the original snapshot', async () => {
  const p = primaryFor([row]),
    b = p.bookings[0]!,
    block = p.blocks[0]!;
  const badBooking = (delta: object) => ({ ...p, bookings: [{ ...b, ...delta }] });
  const badBlock = (delta: object) => ({ ...p, blocks: [{ ...block, ...delta }] });
  for (const bad of [
    { ...p, binding: { ...p.binding, grantId: randomUUID() } },
    { ...p, asOf: paid.updatedAt },
    { ...p, nextCursor: 'next' },
    badBooking({ source: 'technical_block' }),
    badBooking({ source: 'desk' }),
    ...[
      'orderId',
      'gameId',
      'bookingId',
      'courtId',
      'tenantId',
      'stationId',
      'sellerId',
      'protectionEvidenceId',
    ].map((k) => badBooking({ [k]: randomUUID() })),
    badBooking({ sale: { ...b.sale, entryId: randomUUID() } }),
    badBooking({ sale: { ...b.sale, amountMinor: 1 } }),
    badBooking({ sale: { ...b.sale, occurredAt: asOf } }),
    badBlock({ state: 'sold' }),
    badBlock({ amountMinor: 800000 }),
    badBlock({ startsAt: asOf }),
    ...['courtId', 'tenantId', 'stationId', 'sellerId', 'evidenceId'].map((k) =>
      badBlock({ [k]: randomUUID() }),
    ),
    { ...p, blocks: [block, block] },
    { ...p, bookings: [b, b] },
    ...[
      b.orderId,
      b.gameId,
      b.bookingId,
      b.sale.entryId,
      capture.entryId,
      row.documents[0]!.documentId,
    ].map((evidenceId) => ({
      ...badBlock({ evidenceId }),
      bookings: [{ ...b, protectionEvidenceId: evidenceId }],
    })),
  ])
    await expect(verified({ ...daily(), primary: bad })).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  await expect(verified({ ...daily(), primary: p, intervals: [block] })).rejects.toThrow(
    'GAME_SALES_UNAVAILABLE',
  );
});

it('SC-27 rejects overlapping rentals under new identities, but allows a neighbouring interval and another court', async () => {
  for (const second of [secondRental(), secondRental({ startsAt: '2030-01-16T15:15:00Z' })]) {
    const orders = [second, row];
    const data = { ...daily(), orders, primary: primaryFor(orders) };
    await expect(verified(data)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
    await expect(readGameSalesDay(source(data), query, clock)).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  }
  for (const second of [
    secondRental({ startsAt: paid.endsAt, endsAt: '2030-01-16T21:00:00+03:00' }),
    secondRental({ courtId: randomUUID() }),
  ]) {
    const orders = [second, row];
    const primary = primaryFor(orders);
    expect(await verified({ ...daily(), orders, primary })).toMatchObject({
      verification: {
        status: 'verified',
        customerOrders: 2,
        technicalBlocks: 2,
        salesFromTechnicalBlocks: 0,
      },
      report: { status: 'matched', totals: { salesMinor: 1600000 } },
    });
    primary.bookings[1]!.protectionEvidenceId = primary.blocks[0]!.evidenceId;
    await expect(verified({ ...daily(), orders, primary })).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  }
});

it('SC-27 retains cancellation history without counting the previous booking as active', async () => {
  const previous = secondRental({
    bookingStatus: 'cancelled',
    serviceStatus: 'cancelled',
    refundStatus: 'pending',
  });
  previous.facts.push({ ...fact('cancellation'), orderId: previous.order.orderId });
  const orders = [previous, row];
  const primary = primaryFor(orders);
  expect(await verified({ ...daily(), orders, primary })).toMatchObject({
    verification: { status: 'verified', customerOrders: 2, technicalBlocks: 2 },
    report: { status: 'open', totals: { salesMinor: 1600000, cancelledMinor: 800000 } },
  });
  previous.facts.pop();
  expect(await verified({ ...daily(), orders, primary })).toMatchObject({
    verification: { status: 'incomplete', salesFromTechnicalBlocks: null },
    report: { status: 'incomplete', totals: { salesMinor: null } },
  });
});

it('SC-27 checks the test-only grant and revocation and rejects client selection of the proof', async () => {
  const snapshot = { ...daily(), primary: primaryFor([row]) };
  const read = vi.fn().mockResolvedValue(snapshot);
  const owner = source(snapshot, {
    read,
    current: () => Promise.resolve({ ...grant, environment: 'production' }),
  });
  await expect(readVerifiedGameSalesDay(owner, query, clock)).rejects.toThrow('GAME_SALES_DENIED');
  await expect(
    readVerifiedGameSalesDay(
      source(snapshot, { read }),
      { ...query, primary: snapshot.primary },
      clock,
    ),
  ).rejects.toThrow('GAME_SALES_DENIED');
  expect(read).not.toHaveBeenCalled();
  const current = vi
    .fn()
    .mockResolvedValueOnce(grant)
    .mockResolvedValueOnce({ ...grant, active: false });
  await expect(
    readVerifiedGameSalesDay(source(snapshot, { read, current }), query, clock),
  ).rejects.toThrow('GAME_SALES_DENIED');
  expect(read).toHaveBeenCalledTimes(1);
});

function dbOrder() {
  return {
    ...origin,
    profileId: profile.sellerProfileId,
    profileVersion: profile.sellerProfileVersion,
    orderId,
    gameId: paid.gameId,
    bookingId: paid.bookingId,
    revision: paid.version,
    courtId: examples.protection.courtId,
    source: 'customer',
    bookingStatus: 'confirmed',
    startsAt: new Date(examples.protection.startsAt),
    endsAt: new Date(examples.protection.endsAt),
    amountMinor: examples.offer.amountMinor,
    evidenceId: examples.protection.evidenceId,
    mode: 'PREBLOCKED',
    protectionState: 'VERIFIED',
    saleId: facts[0]!.entryId,
    saleAt: new Date(paid.updatedAt),
    serviceId: null,
    serviceAt: null,
    refund: null,
    cancellation: null,
    refundedMinor: 0,
    documents: [{ id: row.documents[0]!.documentId, kind: 'prepayment', state: 'issued' }],
    validBooking: true,
    validReceipt: true,
    validCapture: true,
    validService: true,
  };
}
// Exercise the real read-snapshot transaction wrapper with an in-memory client.
function postgres(records: unknown[], beforeRead?: () => void) {
  const statements: string[] = [];
  const args: unknown[] = [];
  const release = vi.fn();
  const db = {
    query: (sql: string, values?: unknown[]) => {
      statements.push(sql.trim());
      if (values) args.push(values);
      if (sql.includes('from games.sale_orders')) beforeRead?.();
      return Promise.resolve({ rows: records });
    },
    release,
  };
  const pool = { connect: () => Promise.resolve(db) } as unknown as Pool;
  return { pool, statements, args, release };
}
const ledger = () => ({ ...daily(), complete: true });

it('SC-27 independently scopes the PG cohort and never accepts a ledger-supplied proof', async () => {
  const db = postgres([dbOrder()]);
  const result = await readPostgresGameSalesDay(db.pool, source(ledger()), query, clock);
  expect(result).toEqual(await verified({ ...daily(), primary: primaryFor([row]) }));
  expect(db.statements).toEqual([
    'begin isolation level repeatable read read only',
    "select set_config('app.tenant_id', $1, true)",
    expect.stringContaining('from games.sale_orders'),
    'commit',
  ]);
  expect(db.args).toEqual([[tenantId], [tenantId, stationId, sellerId, query.day]]);
  // The day predicate on the outer query must not hide an earlier visit or
  // a second creation on a different day. These checks cover the full history.
  const sql = db.statements[2]!.replace(/\s+/g, ' ');
  for (const [alias, operation] of [
    ['c', 'createGameOrder'],
    ['k', 'recordGameSaleAttendance'],
  ] as const) {
    expect(sql).toContain(
      `not exists(select from games.sale_commands ${alias}2 where ${alias}2.tenant_id=o.tenant_id ` +
        `and ${alias}2.aggregate_id=o.id and ${alias}2.operation='${operation}' and ${alias}2.id<>${alias}.id)`,
    );
  }
  expect(sql).toContain("v.attendance_status='not_marked'");
  expect(sql).toContain("'axis','service','attendanceStatus','not_marked'");
  expect(sql).toContain("t.merchant_reference=t.id and t.state='captured'");
  expect(sql).toContain("ev.event_type='payment.captured'");
  expect(sql).toContain(
    "min((e.payload->>'occurredAt')::timestamptz)>=cap.captured_at::timestamptz",
  );
  expect(sql).toContain('r2.tenant_id=o.tenant_id and r2.id<>r.id');
  for (const field of ['recorded_evidence_id', 'verified_evidence_id']) {
    expect(sql).toContain(`r2.${field} in (r.recorded_evidence_id,r.verified_evidence_id)`);
  }
  expect(sql).toContain('x.aggregate_version=6 or x.actor_id=');
  expect(sql).toContain('cc.aggregate_version=cap.aggregate_version+1');
  expect(sql).toContain("cq.key_digest=encode(sha256(convert_to(cc.id::text,'UTF8')),'hex')");
  expect(sql).toContain("cb.id=cc.event_id and cb.event_type='booking.cancelled'");
  expect(sql).toContain("cg.event_type='game.cancelled.v1'");
  expect(sql).toContain('cb.occurred_at=ca.occurred_at');
  expect(sql).toContain('cg.occurred_at=ca.occurred_at');
  expect(sql).toContain("cg.occurred_at at time zone 'Europe/Moscow'");
  expect(sql).toContain(
    'from games.participations m where m.tenant_id=g.tenant_id and m.game_id=g.id',
  );
  expect(sql).toContain(
    "jsonb_agg(m.user_id order by m.id) filter(where m.state='ACTIVE') cancellation_users",
  );
  expect(sql).toContain("cg.payload->'participantUserIds'=ro.cancellation_users");
  expect(sql).toContain(
    "'game.join.v1','GAME_JOIN_V1','game.participation.confirmed.v1','PARTICIPANT'",
  );
  expect(sql).toContain("'game.leave.v1','GAME_LEAVE_V1','game.participation.left.v1','NONE'");
  expect(sql).toContain("j.actor_user_id=m.user_id and j.state='COMPLETED'");
  expect(sql).toContain('then m.joined_at else m.left_at end');
  expect(sql).toContain('a.action=j.action and a.correlation_id=ev.correlation_id');
  expect(sql).toContain("m.payment_state='NOT_REQUIRED'");
  expect(sql).toContain('count(*)=count(distinct m.id)');
  expect(sql).toContain('count(distinct l.user_id) people');
  expect(sql).toContain('bool_and(size=people)');
  expect(sql).toContain('ro.exits between 0 and 3');
  expect(sql).toContain('generate_series(3,11)');
  expect(sql).toContain('prior.user_id=next.user_id and prior.first_revision<next.first_revision');
  expect(sql).toContain('prior.exit_revision>=next.first_revision');
  expect(sql).toContain('prior.left_at>next.joined_at');
  expect(sql).toContain('count(*)=g.revision-3 and count(distinct revision)=count(*)');
  expect(sql).toContain('seq.revision<g.revision');
  expect(sql).toContain('exit_revision>first_revision');
  // The writer allows the same timestamp for the guest's join and exit,
  // but never allows a guest to leave before their own membership starts.
  expect(sql).toContain(
    "m.state='LEFT' and m.left_at>=s.occurred_at and m.left_at>=m.joined_at and m.updated_at=m.left_at",
  );
  expect(sql).toContain('l.first_revision<=mv.revision');
  expect(sql).toContain('mv.revision<l.exit_revision');
  expect(sql).toContain('filter(where size not between 1 and 4)=0');
  expect(sql).toContain("then 'game.roster.completed.v1' else 'game.roster.reopened.v1'");
  expect(sql).toContain('jsonb_agg(l.user_id order by l.joined_at,l.id)');
  expect(sql).toContain("'participantUserIds',ms.users");
  // Transaction start times can be reversed when two players queue on the game lock.
  expect(sql).not.toContain('order by completed_at');
  expect(sql).toContain('m.updated_at<ca.occurred_at');
  expect(sql).not.toContain('idempotency_key');
  expect(db.release).toHaveBeenCalledOnce();
  for (const bad of [
    { complete: false },
    { nextCursor: 'more' },
    { primary: primaryFor([row]) },
    { binding: { ...binding, actorId: randomUUID() } },
    { asOf: '2030-01-15T09:44:59Z' },
  ]) {
    await expect(
      readPostgresGameSalesDay(db.pool, source({ ...ledger(), ...bad }), query, clock),
    ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  }
  expect(db.release).toHaveBeenCalledOnce();
});

it('SC-27 rejects incomplete PG cohorts, unknown proofs and changed order identities or revisions', async () => {
  const r = dbOrder();
  for (const rows of [
    [],
    [r, r],
    Array(5001).fill(r),
    ...[
      'tenantId',
      'stationId',
      'sellerId',
      'profileId',
      'bookingId',
      'orderId',
      'gameId',
      'courtId',
      'saleId',
    ].map((key) => [{ ...r, [key]: randomUUID() }]),
    ...['validBooking', 'validReceipt', 'validCapture', 'validService'].map((key) => [
      { ...r, [key]: false },
    ]),
    [{ ...r, source: 'desk' }],
    [{ ...r, protectionState: 'UNKNOWN' }],
    [{ ...r, amountMinor: amountMinor - 1 }],
    [{ ...r, revision: paid.version + 1 }],
    [{ ...r, saleAt: new Date(asOf) }],
    [{ ...r, startsAt: new Date(asOf) }],
    [{ ...r, documents: [] }],
    [{ ...r, serviceId: randomUUID() }],
  ]) {
    await expect(
      readPostgresGameSalesDay(postgres(rows).pool, source(ledger()), query, clock),
    ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  }
});

it('SC-27 checks the service event on its posting day against the PG service projection', async () => {
  const at = '2030-01-16T17:00:00Z';
  const day = '2030-01-16';
  const service = fact('service', amountMinor, at);
  const receipt = document('settlement');
  const order = { ...paid, serviceStatus: 'provided', updatedAt: at };
  const test = {
    ...daily(at),
    complete: true,
    binding: { ...binding, day },
    orders: [{ ...row, order, facts: [...facts, service], documents: [...row.documents, receipt] }],
  };
  const r = dbOrder();
  const data = {
    ...r,
    serviceId: service.entryId,
    serviceAt: new Date(at),
    documents: [...r.documents, { id: receipt.documentId, kind: receipt.kind, state: 'issued' }],
  };
  const run = (pg: unknown, attendanceStatus: string | null = null) =>
    readPostgresGameSalesDay(
      postgres([pg]).pool,
      source({
        ...test,
        orders: test.orders.map((item) => ({ ...item, attendanceStatus })),
      }),
      { ...query, day },
      () => Date.parse(at),
    );
  expect(await run(data)).toMatchObject({
    report: { status: 'matched', totals: { providedMinor: amountMinor, salesMinor: 0 } },
    verification: { status: 'verified', salesFromTechnicalBlocks: 0 },
  });
  expect((await run(data, 'not_marked')).report.status).toBe('matched');
  for (const status of ['present', 'absent']) {
    await expect(run(data, status)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  }
  for (const delta of [
    { validReceipt: false },
    { serviceId: randomUUID() },
    { serviceAt: new Date(asOf) },
    { validService: false },
    { serviceId: null, serviceAt: null },
  ]) {
    await expect(run({ ...data, ...delta })).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  }
});

function refundFixture(amount = 200000) {
  const day = '2030-01-17';
  const verifiedAt = '2030-01-16T21:15:00Z';
  const closedAt = '2030-01-17T21:15:00Z';
  const cutoff = '2030-01-17T21:16:00Z';
  const full = amount === amountMinor;
  const refund = {
    id: randomUUID(),
    orderId,
    entryId: randomUUID(),
    documentId: randomUUID(),
    occurredAt: verifiedAt,
    captureId: capture.entryId,
    capturedAt: capture.occurredAt,
    closedAt,
    receipts: { valid: true, prepaymentAt: asOf, refundAt: '2030-01-16T21:16:00Z' },
    amountMinor: amount,
    valid: true,
  };
  const base = dbOrder();
  const pg = {
    ...base,
    revision: 8,
    refundedMinor: amount,
    refund,
    documents: [...base.documents, { id: refund.documentId, kind: 'refund', state: 'issued' }],
  };
  const posting = { ...fact('refund', amount, verifiedAt), entryId: refund.entryId };
  const receipt = { ...document('refund', amount), documentId: refund.documentId };
  const ownerRow = {
    ...row,
    order: {
      ...paid,
      version: 8,
      refundStatus: full ? 'refunded' : 'partial',
      updatedAt: verifiedAt,
    },
    documents: [...row.documents, receipt],
    facts: [
      ...facts.filter((f) => f.kind !== 'fee' && f.kind !== 'payout'),
      posting,
      ...(full ? [] : [fact('payout', 590000), fact('fee', 10000)]),
    ],
    bank: {
      ...row.bank,
      refundedMinor: amount,
      payoutMinor: full ? 0 : 590000,
      feeMinor: full ? 0 : 10000,
    },
  };
  const run = (pgDelta: object = {}, rowDelta: object = {}, selectDay = day) => {
    const db = postgres([{ ...pg, ...pgDelta }]);
    const snapshot = {
      ...daily(cutoff),
      complete: true,
      binding: { ...binding, day: selectDay },
      orders: [{ ...ownerRow, ...rowDelta }],
    };
    return readPostgresGameSalesDay(db.pool, source(snapshot), { ...query, day: selectDay }, () =>
      Date.parse(cutoff),
    );
  };
  return { run, pg, refund, ownerRow, receipt, posting };
}

it.each([200000, 800000])(
  'SC-27 posts a closed refund of %i once on the verified bank day',
  async (amount) => {
    const { run, refund } = refundFixture(amount);
    const result = await run();
    expect(result).toMatchObject({
      report: {
        status: 'matched',
        day: '2030-01-17',
        totals: { salesMinor: 0, capturedMinor: 0, refundedMinor: amount },
        rows: [
          {
            refundStatus: amount === amountMinor ? 'refunded' : 'partial',
            entries: [{ kind: 'refund', entryId: refund.entryId, amountMinor: amount }],
          },
        ],
      },
      verification: {
        status: 'verified',
        customerOrders: 1,
        technicalBlocks: 1,
        salesFromTechnicalBlocks: 0,
      },
    });
    expect(JSON.stringify(result)).not.toContain(refund.id);
    expect(JSON.stringify(result)).not.toContain(refund.documentId);
    expect((await run({}, {}, query.day)).report.totals).toMatchObject({
      salesMinor: amountMinor,
      capturedMinor: amountMinor,
      refundedMinor: 0,
    });
    await expect(run({}, {}, '2030-01-18')).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  },
);

function cancelledFixture(amount = amountMinor) {
  const { run, refund, ownerRow } = refundFixture(amount);
  const posting = fact('cancellation', amountMinor, '2030-01-16T13:00:00.123Z');
  const cancellation = {
    entryId: posting.entryId,
    occurredAt: posting.occurredAt,
    amountMinor,
    valid: true,
    orderId,
    bookingId: paid.bookingId,
    gameId: paid.gameId,
    refundId: refund.id,
    roster: { valid: true, size: 1, exits: 0, gameVersion: 3 },
    version: paid.version + 1,
  };
  const revision = cancellation.version + 5;
  const order = { ...ownerRow.order, version: revision, bookingStatus: 'cancelled' };
  const facts = [...ownerRow.facts, posting];
  const read = (pg: object = {}, owner: object = {}, day = '2030-01-16') =>
    run(
      { bookingStatus: 'released', revision, cancellation, ...pg },
      { order, facts, ...owner },
      day,
    );
  return { read, order, cancellation, refund, posting, facts, before: ownerRow.facts };
}

it('SC-27 posts the organizer cancellation once, separately from the bank refund', async () => {
  const { read, posting, refund } = cancelledFixture();
  const result = await read();
  expect(result).toMatchObject({
    report: {
      status: 'matched',
      day: '2030-01-16',
      totals: { salesMinor: 0, capturedMinor: 0, cancelledMinor: amountMinor, refundedMinor: 0 },
      rows: [
        {
          bookingStatus: 'cancelled',
          serviceStatus: 'not_provided',
          entries: [
            { kind: 'cancellation', entryId: posting.entryId, occurredAt: posting.occurredAt },
          ],
        },
      ],
    },
    verification: { status: 'verified', customerOrders: 1, salesFromTechnicalBlocks: 0 },
  });
  expect(JSON.stringify(result)).not.toContain(refund.id);
  expect((await read({}, {}, query.day)).report.totals).toMatchObject({
    salesMinor: amountMinor,
    capturedMinor: amountMinor,
    cancelledMinor: 0,
    refundedMinor: 0,
  });
  expect((await read({}, {}, '2030-01-17')).report.totals).toMatchObject({
    cancelledMinor: 0,
    refundedMinor: amountMinor,
  });
});

it.each([
  [2, 0, 4],
  [3, 0, 5],
  [4, 0, 6],
  [1, 1, 5],
  [2, 1, 6],
  [3, 1, 7],
  [4, 1, 8],
  [1, 2, 7],
  [2, 2, 8],
  [3, 2, 9],
  [4, 2, 10],
  [1, 3, 9],
  [4, 3, 12],
] as const)(
  'SC-27 counts one refund for %i remaining players and %i exits at revision %i',
  async (size, exits, gameVersion) => {
    const { read, cancellation } = cancelledFixture();
    const proof = { ...cancellation, roster: { valid: true, size, exits, gameVersion } };
    const cancelled = await read({ cancellation: proof });
    expect(cancelled.report.status).toBe('matched');
    expect(cancelled.report.rows).toHaveLength(1);
    expect(cancelled.report.totals).toMatchObject({
      cancelledMinor: amountMinor,
      refundedMinor: 0,
    });
    expect(cancelled.verification).toMatchObject({ status: 'verified', customerOrders: 1 });
    expect(JSON.stringify(cancelled)).not.toContain('roster');
    const returned = await read({ cancellation: proof }, {}, '2030-01-17');
    expect(returned.report.totals).toMatchObject({ cancelledMinor: 0, refundedMinor: amountMinor });
    expect(returned.report.rows).toHaveLength(1);
  },
);

it('SC-27 refuses an unproven roster, inconsistent revision, or leaked member fields', async () => {
  const { read, cancellation } = cancelledFixture();
  for (const roster of [
    undefined,
    null,
    { valid: false, size: 2, exits: 0, gameVersion: 4 },
    { valid: false, size: 3, exits: 1, gameVersion: 7 },
    { valid: null, size: 3, exits: 0, gameVersion: 5 },
    { valid: true, size: 0, exits: 0, gameVersion: 2 },
    { valid: true, size: 5, exits: 0, gameVersion: 7 },
    { valid: true, size: 3, exits: 0, gameVersion: 4 },
    { valid: true, size: 3, exits: 0, gameVersion: 6 },
    { valid: true, size: 3, exits: 1, gameVersion: 5 },
    { valid: true, size: 3, exits: 1, gameVersion: 8 },
    { valid: false, size: 3, exits: 2, gameVersion: 9 },
    { valid: true, size: 3, exits: 2, gameVersion: 8 },
    { valid: true, size: 3, exits: 2, gameVersion: 10 },
    { valid: true, size: 2, exits: 2.5, gameVersion: 9 },
    { valid: true, size: 4, exits: -1, gameVersion: 4 },
    { valid: true, size: 1, exits: 4, gameVersion: 11 },
    { valid: true, size: 3, exits: '2', gameVersion: 9 },
    { valid: true, size: 4, exits: 3, gameVersion: 12, participationId: randomUUID() },
    { valid: true, size: 3, gameVersion: 7 },
    {
      valid: true,
      size: 2,
      exits: 0,
      gameVersion: 4,
      participantUserIds: [randomUUID(), randomUUID()],
    },
  ])
    await expect(read({ cancellation: { ...cancellation, roster } })).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
});

it('SC-27 blocks an uncertain return without a second read or a financial retry', async () => {
  const uncertain = {
    ...row,
    order: { ...paid, bookingStatus: 'review', refundStatus: 'unknown' },
  };
  const read = vi.fn().mockResolvedValueOnce({ ...ledger(), orders: [uncertain] });
  const db = postgres([dbOrder()]);
  await expect(
    readPostgresGameSalesDay(db.pool, source(null, { read }), query, clock),
  ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  expect(read).toHaveBeenCalledOnce();
  expect(db.statements).toEqual([]);
  const { read: reconcile, refund } = cancelledFixture();
  await expect(reconcile({ refund: { ...refund, valid: false } })).rejects.toThrow(
    'GAME_SALES_UNAVAILABLE',
  );
  await expect(reconcile({ refund: { ...refund, closedAt: null } })).rejects.toThrow(
    'GAME_SALES_UNAVAILABLE',
  );
  // Only an independent read of the closed original return can unblock the sale.
  expect((await reconcile()).report.status).toBe('matched');
});

it('SC-27 requires one fully refunded release without service or stale protection', async () => {
  const { read, cancellation, refund } = cancelledFixture();
  await expect(cancelledFixture(200000).read()).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  for (const change of [
    { cancellation: null },
    { bookingStatus: 'confirmed' },
    { refund: null },
    { refund: { ...refund, valid: false } },
    { validCapture: false },
    { protectionState: 'UNKNOWN' },
    { serviceAt: new Date(paid.endsAt), serviceId: randomUUID() },
    ...[
      { valid: false },
      { valid: null },
      { version: cancellation.version + 1 },
      { orderId: randomUUID() },
      { bookingId: randomUUID() },
      { gameId: randomUUID() },
      { refundId: randomUUID() },
      { amountMinor: 1 },
      { entryId: randomUUID() },
      { occurredAt: '2030-01-16T13:00:00.124Z' },
    ].map((delta) => ({ cancellation: { ...cancellation, ...delta } })),
  ])
    await expect(read(change)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
});

it('SC-27 refuses an unbound, duplicate, mistimed or partial cancellation posting', async () => {
  const { read, cancellation, before, order, posting, facts } = cancelledFixture();
  for (const change of [
    { order: { ...order, bookingStatus: 'review' } },
    { attendanceStatus: 'not_marked' },
    { facts: before },
    { facts: [...facts, posting] },
    { facts: [...facts, fact('service')] },
    ...[
      { entryId: randomUUID() },
      { orderId: randomUUID() },
      { tenantId: randomUUID() },
      { amountMinor: 1 },
      { occurredAt: '2030-01-16T13:00:00.124Z' },
    ].map((delta) => ({ facts: [...before, { ...posting, ...delta }] })),
  ])
    await expect(read({}, change)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  for (const occurredAt of [paid.updatedAt, paid.startsAt, '2030-01-16T21:16:00Z'])
    await expect(
      read(
        { cancellation: { ...cancellation, occurredAt } },
        { facts: [...before, { ...posting, occurredAt }] },
        query.day,
      ),
    ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
});

it('SC-27 checks both receipt event times before reporting a closed refund', async () => {
  const { run, refund } = refundFixture();
  for (const delta of [
    { valid: false },
    { valid: null },
    { prepaymentAt: undefined },
    { refundAt: null },
    { prepaymentAt: paid.updatedAt },
    { prepaymentAt: '2030-01-16T21:16:00.001Z' },
    { prepaymentAt: '2030-01-17T21:15:01Z' },
    { refundAt: '2030-01-16T21:14:59Z' },
    { refundAt: '2030-01-17T21:15:01Z' },
    { refundAt: '2030-01-17T21:19:00Z' },
  ]) {
    await expect(
      run({ refund: { ...refund, receipts: { ...refund.receipts, ...delta } } }),
    ).rejects.toThrow('GAME_SALES_UNAVAILABLE');
  }
  const simultaneous = { ...refund.receipts, prepaymentAt: refund.receipts.refundAt };
  expect((await run({ refund: { ...refund, receipts: simultaneous } })).report.status).toBe(
    'matched',
  );
  for (const refundAt of [refund.occurredAt, refund.closedAt]) {
    const result = await run({ refund: { ...refund, receipts: { ...refund.receipts, refundAt } } });
    expect(result.report.status).toBe('matched');
  }
});

it('SC-27 refuses unsupported PG refund histories, stale receipts and cross-order identifiers', async () => {
  const { run, pg, refund } = refundFixture();
  for (const change of [
    { valid: false },
    { valid: null },
    { orderId: randomUUID() },
    { id: refund.entryId },
    { id: pg.evidenceId },
    { entryId: randomUUID() },
    { documentId: randomUUID() },
    { amountMinor: 1 },
    { occurredAt: '2030-01-16T21:16:00Z' },
    { closedAt: asOf },
    { captureId: randomUUID() },
    { capturedAt: asOf },
    { closedAt: '2030-01-20T12:00:00Z' },
  ])
    await expect(run({ refund: { ...refund, ...change } })).rejects.toThrow(
      'GAME_SALES_UNAVAILABLE',
    );
  for (const change of [
    { refund: null },
    { refundedMinor: 0 },
    { refundedMinor: 1 },
    { validCapture: false },
    { protectionState: 'UNKNOWN' },
    { documents: pg.documents.slice(0, 1) },
    { documents: pg.documents.map((d) => (d.kind === 'refund' ? { ...d, state: 'pending' } : d)) },
    { documents: pg.documents.map((d) => (d.kind === 'refund' ? { ...d, id: randomUUID() } : d)) },
  ])
    await expect(run(change)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
});

it('SC-27 refuses missing, duplicated or disputed bank, refund and receipt facts', async () => {
  const { run, ownerRow, receipt, posting } = refundFixture();
  const { order, bank, documents, facts } = ownerRow;
  const withoutPosting = facts.filter((f) => f.kind !== 'refund');
  const withoutReceipt = documents.filter((d) => d.kind !== 'refund');
  for (const delta of [
    ...['unknown', 'none', 'refunded', 'review', 'pending'].map((refundStatus) => ({
      order: { ...order, refundStatus },
    })),
    { bank: null },
    { bank: { ...bank, settled: false } },
    { bank: { ...bank, refundedMinor: 1 } },
    { bank: { ...bank, orderId: randomUUID() } },
    { documents: withoutReceipt },
    { documents: [...documents, receipt] },
    { documents: [...withoutReceipt, { ...receipt, amountMinor: 1 }] },
    { documents: [...withoutReceipt, { ...receipt, orderId: randomUUID() }] },
    { facts: withoutPosting },
    { facts: [...facts, posting] },
    { facts: [...withoutPosting, { ...posting, entryId: randomUUID() }] },
    { facts: [...withoutPosting, { ...posting, amountMinor: 1 }] },
    { facts: [...withoutPosting, { ...posting, tenantId: randomUUID() }] },
  ])
    await expect(run({}, delta)).rejects.toThrow('GAME_SALES_UNAVAILABLE');
});

it('SC-27 rechecks at both waits, rolls back failures and never reads PG with a live grant', async () => {
  let valid = true;
  const current = () => Promise.resolve({ ...grant, active: valid });
  const db = postgres([dbOrder()], () => {
    valid = false;
  });
  const run = (overrides: Partial<GameSalesReader>) =>
    readPostgresGameSalesDay(db.pool, source(ledger(), overrides), query, clock);
  await expect(
    run({ current: () => Promise.resolve({ ...grant, environment: 'production' }) }),
  ).rejects.toThrow('GAME_SALES_DENIED');
  await expect(
    run({
      current,
      read: () => {
        valid = false;
        return Promise.resolve(ledger());
      },
    }),
  ).rejects.toThrow('GAME_SALES_DENIED');
  expect(db.statements).toHaveLength(0);
  valid = true;
  await expect(run({ current })).rejects.toThrow('GAME_SALES_DENIED');
  expect(db.release).toHaveBeenCalledOnce();
  const lost = postgres([], () => {
    throw Error('driver details');
  });
  await expect(readPostgresGameSalesDay(lost.pool, source(ledger()), query, clock)).rejects.toThrow(
    'GAME_SALES_UNAVAILABLE',
  );
  expect(lost.statements.at(-1)).toBe('rollback');
  expect(lost.release).toHaveBeenCalledOnce();
});
