import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { readGameSalesAnalytics } from './game-sales-analytics.js';
import { readGameSalesDay } from './game-sales-report.js';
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
