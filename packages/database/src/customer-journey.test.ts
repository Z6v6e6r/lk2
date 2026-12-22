import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { journeyFixture } from './customer-journey.fixture.js';
import { hashCustomerJourneyFact, parseJourneyFact } from './customer-journey-facts.js';
import { reviewCustomerOrder, type Movement } from './customer-journey.js';
const { first, sport, q17, paid, order } = journeyFixture({
  tenant: randomUUID(),
  station: randomUUID(),
  userId: randomUUID(),
  sourceId: randomUUID(),
});
it('rejects free text, invalid attendance, mutable identity, seller substitutions and inconsistent decisions', () => {
  for (const bad of [
    { ...first, contact: 'untrusted' },
    { ...first, data: { ...first.data, occupied: 9 } },
    { ...first, data: { ...first.data, state: 'CANCELLED', attendance: 'ATTENDED' } },
    { ...sport, data: { ...sport.data, score: 'free text' } },
    { ...sport, ref: '70000000000' },
    { ...paid, participant: 'PLAYER' },
    { ...paid, seller: 'LUNDA' },
    { ...paid, revision: 2 },
    { ...q17, data: { ...q17.data, balance: 2 } },
    { ...q17, data: { ...q17.data, bookings: [q17.data.bookings[0], q17.data.bookings[0]] } },
    { ...q17, data: { ...q17.data, quote: { ...q17.data.quote, priceMinor: 0 } } },
  ]) {
    expect(() => hashCustomerJourneyFact(bad)).toThrow('CUSTOMER_JOURNEY_INVALID');
  }
});
it('discounts reserves once and distinguishes an unknown balance from zero', () => {
  const before = { ...q17, data: { ...q17.data, balance: 6, balanceMode: 'BEFORE_RESERVES' } };
  expect(parseJourneyFact(before)).toEqual(before);
  const unknown = {
    ...q17,
    data: {
      ...q17.data,
      balance: null,
      balanceMode: 'UNKNOWN',
      quote: { ...q17.data.quote, priceMinor: null, code: 'SOURCE_UNKNOWN' },
    },
  };
  expect(parseJourneyFact(unknown)).toEqual(unknown);
});
it('blocks misleading totals for excess returns, lost receipts and uncertain outcomes', () => {
  const o = parseJourneyFact(order);
  if (o.kind !== 'ORDER') throw new Error();
  expect(reviewCustomerOrder(o, [], false)).toMatchObject({
    flags: ['INCOMPLETE'],
    netMinor: null,
  });
  const capture: Movement = {
    ...paid.data,
    type: 'CAPTURE',
    at: paid.occurredAt,
    ref: paid.ref,
    operationId: paid.operationId,
  };
  const review = (ops: Movement[]) => reviewCustomerOrder(o, ops, false);
  expect(
    review([capture, { ...capture, type: 'REFUND', amountMinor: 900001, payment: 'P-1' }]),
  ).toMatchObject({ review: 'OPEN', netMinor: null, flags: ['EXCESS_REFUND'] });
  expect(review([{ ...capture, amountMinor: 100, receipt: null }]).flags).toEqual([
    'RECEIPT_MISSING',
    'AMOUNT_MISMATCH',
    'PAID_WITHOUT_SERVICE',
  ]);
  expect(review([{ ...capture, type: 'UNKNOWN' }]).netMinor).toBeNull();
  expect(reviewCustomerOrder(o, [capture], true).netMinor).toBeNull();
});
