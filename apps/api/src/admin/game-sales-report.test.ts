import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { readGameSalesAnalytics } from './game-sales-analytics.js';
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
