import { randomUUID } from 'node:crypto';

// Synthetic source messages shared by the PostgreSQL tests and the local CUP acceptance exercise.
export function journeyFixture(scope: {
  tenant: string;
  station: string;
  sourceId: string;
  userId: string;
}) {
  const day = (n: number) => new Date(Date.UTC(2025, 2, n, 10)).toISOString();
  const base = {
    ...scope,
    origin: 'CUP',
    channel: 'LK1',
    revision: 1,
    operationId: null,
    occurredAt: day(1),
    checkedAt: day(1),
  };
  const first = {
    ...base,
    id: randomUUID(),
    participant: 'PLAYER',
    kind: 'ACTIVITY',
    ref: 'B-401',
    data: {
      service: 'GROUP',
      session: 'G-1',
      court: 'C-2',
      start: day(10),
      end: day(11),
      capacity: 8,
      occupied: 8,
      courtState: 'HELD',
      state: 'CONFIRMED',
      attendance: 'UNKNOWN',
      movedFrom: null,
    },
  };
  const second = {
    ...first,
    id: randomUUID(),
    ref: 'B-405',
    data: { ...first.data, session: 'G-2', start: day(12), end: day(13) },
  };
  const booked = [first, second].map(({ id, revision }) => ({ id, revision }));
  const q17 = {
    ...base,
    id: randomUUID(),
    origin: 'VIVA',
    participant: 'BENEFICIARY',
    kind: 'RIGHT',
    ref: 'A-7',
    operationId: randomUUID(),
    occurredAt: day(2),
    checkedAt: day(2),
    data: {
      product: 'START',
      version: 3,
      validFrom: day(1),
      validUntil: day(28),
      total: 10,
      spent: 4,
      restored: 0,
      reserved: 2,
      limit: 2,
      frozen: false,
      balanceMode: 'AFTER_RESERVES',
      balance: 4,
      bookings: booked,
      outside: 0,
      quote: {
        ref: 'Q-17',
        start: day(15),
        baseMinor: 380000,
        priceMinor: 380000,
        code: 'ACTIVE_SERVICES_LIMIT_REACHED',
      },
    },
  };
  const cancel = {
    ...second,
    revision: 2,
    occurredAt: day(3),
    checkedAt: day(3),
    data: { ...second.data, state: 'CANCELLED', occupied: 7 },
  };
  const q18 = {
    ...q17,
    revision: 2,
    occurredAt: day(4),
    checkedAt: day(4),
    operationId: randomUUID(),
    data: {
      ...q17.data,
      bookings: booked.slice(0, 1),
      balance: 5,
      reserved: 1,
      quote: { ...q17.data.quote, ref: 'Q-18', priceMinor: 0, code: 'DISCOUNT_APPLIED' },
    },
  };
  const sport = {
    ...base,
    id: randomUUID(),
    participant: 'PLAYER',
    kind: 'SPORT',
    ref: 'L-34',
    checkedAt: day(5),
    data: {
      result: 'WIN',
      score: '6-4 6-2',
      before: 'C',
      after: 'C+',
      ratingBefore: 1200,
      ratingAfter: 1230,
      actor: 'COACH',
      basis: 'GAME',
      deliveredAt: day(5),
    },
  };
  const order = {
    ...base,
    id: randomUUID(),
    participant: 'PAYER',
    kind: 'ORDER',
    ref: 'Z-590',
    seller: 'PADLHUB',
    accountId: randomUUID(),
    data: {
      service: 'MISSING',
      beneficiary: 'OTHER',
      certificate: 'GC-1',
      lines: [{ ref: 'I-1', priceMinor: 1000000, discountMinor: 100000 }],
      reconciled: false,
    },
  };
  const paid = {
    ...order,
    kind: 'MONEY',
    ref: 'P-1',
    operationId: randomUUID(),
    data: {
      type: 'CAPTURE',
      attempt: 'TRY-1',
      amountMinor: 900000,
      receipt: 'RC-1',
      payment: null,
    },
  };
  const refund = {
    ...paid,
    ref: 'R-1',
    operationId: randomUUID(),
    occurredAt: day(2),
    checkedAt: day(2),
    data: { ...paid.data, type: 'REFUND', amountMinor: 200000, receipt: 'RC-2', payment: 'P-1' },
  };
  const lunda = {
    ...order,
    id: randomUUID(),
    seller: 'LUNDA',
    origin: 'LUNDA',
    channel: 'WORKER',
    accountId: randomUUID(),
    data: {
      ...order.data,
      service: 'ISSUED',
      lines: [{ ref: 'I-1', priceMinor: 320000, discountMinor: 0 }],
    },
  };
  const other = {
    ...lunda,
    kind: 'MONEY',
    ref: paid.ref,
    operationId: randomUUID(),
    data: { ...paid.data, amountMinor: 320000 },
  };
  return { first, second, q17, cancel, q18, sport, order, paid, refund, lunda, other };
}
