import { randomUUID as uid } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  registerGamePayment,
  reconcileGamePayment,
  type AlfaAttempt,
  type AttemptJournal,
} from '../local-payments/game-payment.js';
import { startShare } from './checkout.js';
import { cancelShares, declineOffer, leaveShare, observePayment, ownOrder } from './ledger.js';
import { unfinished } from './obligations.js';
import {
  scenario,
  close,
  expiry,
  person,
  worker,
  advance,
  complete,
} from './scenario.test-fixture.js';

it('publishes only after original organizer capture and rejects stale or duplicate claims', () => {
  const s = scenario();
  expect(() => s.sell(2)).toThrow();
  const order = s.seat(1).begin();
  expect(s.inspect().state).toBe('reconcile');
  s.observe(order, 'authorized');
  expect(() => s.sell(2)).toThrow();
  const captured = s.observe(order);
  expect(s.inspect().state).toBe('recruiting');
  const version = s.tx.book.rosterVersion;
  observePayment(s.tx, worker, captured);
  expect(s.tx.book.rosterVersion).toBe(version);
  const second = person();
  const stale = s.seat(2);
  s.sell(2, second);
  expect(() => stale.begin()).toThrow();
  expect(() => s.sell(2, person(), 2)).toThrow();
  expect(() => s.sell(3, second)).toThrow();
  expect(s.tx.book.orders).toHaveLength(2);
});

it('rejects a seat held for someone other than its payer before creating an order', () => {
  const s = scenario();
  s.sell(1);
  const next = s.seat(2);
  if (!next.source.hold) throw new Error('missing seat hold');
  next.source.hold.participantId = person().actorId;
  const before = structuredClone(s.tx.book);
  expect(next.begin).toThrow('FORBIDDEN');
  expect(s.tx.book).toEqual(before);
});

it.each([1, 2, 3])('D01 accept-%d, one exact separate top-up, no artificial attendance', (n) => {
  const s = scenario();
  for (let i = 1; i <= n; i++) s.sell(i);
  s.tx.now = close;
  const c = s.topup();
  expect(c.body.offer.amountMinor).toBe(2500 * (4 - n));
  expect(c.body.convertToWholeCourt).toBe(n === 1);
  expect(() =>
    startShare(
      s.tx,
      s.organizer,
      c.key,
      { ...c.body, convertToWholeCourt: n !== 1 },
      () => c.source,
    ),
  ).toThrow();
  const topup = c.begin();
  expect(s.inspect().state).toBe('reconcile');
  const first = structuredClone(s.tx.book);
  expect(
    startShare(s.tx, s.organizer, c.key, c.body, () => {
      throw new Error('must replay');
    }),
  ).toEqual({ created: false, orderId: topup.payment.orderId });
  expect(s.tx.book).toEqual(first);
  expect(() =>
    startShare(
      s.tx,
      s.organizer,
      c.key,
      { ...c.body, offer: { ...c.body.offer, amountMinor: 5 } },
      () => c.source,
    ),
  ).toThrow();
  expect(() => s.sell(n + 1)).toThrow();
  const paid = s.observe(topup);
  observePayment(s.tx, worker, paid);
  expect(s.inspect().state).toBe(n === 1 ? 'whole_court' : 'complete');
  expect(s.tx.book.orders.filter((o) => o.assignment.kind === 'seat')).toHaveLength(n);
  expect(s.tx.book.orders.reduce((v, o) => v + o.payment.amountMinor, 0)).toBe(10001);
  expect(() => s.sell(n + 1)).toThrow();
});

it('D01 five hundred kopecks discount stay with the participant, no transfer to the organizer', () => {
  const s = scenario();
  s.sell(1);
  const b = s.sell(2, person(), 1, 500);
  expect(b.assignment).toMatchObject({ seat: 2, discountMinor: 500 });
  s.tx.now = close;
  s.observe(s.topup().begin());
  expect(s.tx.book.orders.map((o) => o.payment.amountMinor)).toEqual([2501, 2000, 5000]);
});

it('D01 stale offer, seller, roster, price, deadline, seat set, action and payer cannot be changed', () => {
  const s = scenario();
  s.sell(1);
  s.sell(2);
  s.tx.now = close;
  const c = s.topup();
  const send = (input: unknown) => startShare(s.tx, s.organizer, uid(), input, () => c.source);
  for (const patch of [
    { amountMinor: 4999 },
    { sellerProfileId: uid() },
    { sellerProfileVersion: 2 },
    { gameId: uid() },
    { bookingId: uid() },
    { expiresAt: new Date(expiry + 1).toISOString() },
    { rosterVersion: 1 },
    { termsVersion: 7 },
    { priceVersion: 7 },
    { offerId: uid() },
    { seats: [3, 3] },
    { seats: [4, 3] },
    { other: true },
  ]) {
    expect(() => send({ ...c.body, offer: { ...c.body.offer, ...patch } })).toThrow();
  }
  expect(() => send({ ...c.body, accept: false })).toThrow();
  expect(() => startShare(s.tx, person(), uid(), c.body, () => c.source)).toThrow();
  s.tx.now = expiry;
  c.source.gate = { ...c.source.gate, now: expiry };
  expect(c.begin).toThrow();
  expect(s.inspect().state).toBe('cancel_and_refund');
  expect(s.tx.book.orders).toHaveLength(2);
});

it('D01 full, stale acceptance after D won the race, no fifth payment', () => {
  const s = scenario();
  [1, 2, 3].forEach((n) => s.sell(n));
  const prior = s.tx.now;
  s.tx.now = close;
  const stale = s.topup();
  s.tx.now = prior;
  s.sell(4);
  s.tx.now = close;
  expect(stale.begin).toThrow();
  expect(s.inspect().state).toBe('complete');
  expect(s.tx.book.orders).toHaveLength(4);
});

it('D01 explicitly declining is restricted to the organizer and blocks paying the stale proposal', () => {
  const s = scenario();
  s.sell(1);
  s.tx.now = close;
  const c = s.topup();
  expect(() => declineOffer(s.tx, person(), c.body.offer)).toThrow();
  declineOffer(s.tx, s.organizer, c.body.offer);
  declineOffer(s.tx, s.organizer, c.body.offer);
  expect(c.begin).toThrow();
  expect(s.inspect().state).toBe('cancel_and_refund');
});

it('D01 bank refusal requires reconciliation before cancellation and never authorizes a second top-up', () => {
  const s = scenario();
  s.sell(1);
  s.tx.now = close;
  const c = s.topup();
  const o = c.begin();
  observePayment(s.tx, worker, {
    order: o.payment,
    revision: 1,
    bankId: uid(),
    paymentStatus: 'declined',
    requiresReconciliation: true,
  });
  expect(s.inspect().state).toBe('reconcile');
  s.observe(o, 'declined');
  expect(s.inspect().state).toBe('cancel_and_refund');
  expect(() => startShare(s.tx, s.organizer, uid(), c.body, () => c.source)).toThrow();
});

it('D01 unknown personal payment blocks a top-up, late proof cannot occupy the seat', () => {
  const s = scenario();
  s.sell(1);
  s.sell(2);
  const c = s.seat(3).begin();
  s.observe(c, 'unknown');
  s.tx.now = close;
  expect(s.inspect().state).toBe('reconcile');
  expect(() => s.topup()).toThrow();
  s.observe(c);
  expect(c.detached).toBe('late');
  expect(s.inspect().state).toBe('reconcile');
  advance(s.tx, c);
  complete(s.tx, c);
  expect(s.topup().body.offer.seats).toEqual([3, 4]);
});

it('L04 lost registration is looked up twice under original identity without a second bank command', async () => {
  const s = scenario();
  s.sell(1);
  s.sell(2);
  s.tx.now = close;
  const c = s.topup();
  const o = c.begin();
  const payment = o.payment;
  let row: AlfaAttempt | null = null;
  const journal: AttemptJournal = {
    transact(key, decide) {
      expect(key).toEqual({ tenantId: payment.tenantId, orderId: payment.orderId });
      const change = decide(row, c.source.gate);
      if (change.save) {
        row = change.save;
        observePayment(s.tx, worker, row);
      }
      return Promise.resolve(change.result);
    },
  };
  const { amountMinor: amount } = payment;
  const bankId = uid();
  const request = vi.fn((method: string) => {
    if (method === 'register.do') return Promise.reject(new Error('lost registration'));
    return Promise.resolve({
      orderId: bankId,
      merchantId: payment.seller.merchantId,
      orderNumber: payment.attemptId.replaceAll('-', ''),
      amount,
      currency: 643,
      orderStatus: 2,
      errorCode: 0,
      actionCode: 0,
      paymentAmountInfo: {
        paymentState: 'DEPOSITED',
        totalAmount: amount,
        approvedAmount: amount,
        depositedAmount: amount,
        refundedAmount: 0,
      },
    });
  });
  const port = { ...c.source.port, request };
  await Promise.all([
    registerGamePayment(journal, port, payment),
    registerGamePayment(journal, port, payment),
  ]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(s.inspect().state).toBe('reconcile');
  expect(c.begin()).toBe(o);
  await reconcileGamePayment(journal, port, payment);
  expect(request.mock.calls.map((args) => args[0])).toEqual([
    'register.do',
    'getOrderStatusExtended.do',
    'getOrderStatusExtended.do',
  ]);
  expect(s.inspect().state).toBe('complete');
});

it('rejects crossed tenant, price, contact, receipt grant, access revocation and unverified protection', () => {
  const s = scenario();
  const c = s.seat(1);
  expect(() =>
    startShare(s.tx, { ...s.organizer, tenantId: uid() }, c.key, c.body, () => c.source),
  ).toThrow();
  expect(() =>
    startShare(s.tx, s.organizer, c.key, c.body, () => ({ ...c.source, priceVersion: 2 + 1 })),
  ).toThrow();
  c.source.contact.ownerId = uid();
  expect(c.begin).toThrow();
  c.source.contact.ownerId = s.organizer.actorId;
  c.source.gate = {
    ...c.source.gate,
    protection: { ...c.source.gate.protection, protectionState: 'UNKNOWN' },
  };
  expect(c.begin).toThrow();
  expect(s.tx.book.orders).toHaveLength(0);
  const d = s.seat(1);
  const o = d.begin();
  s.tx.allows = () => false;
  expect(() => d.begin()).toThrow();
  expect(() => ownOrder(s.tx, s.organizer, o.payment.orderId)).toThrow();
  expect(() => s.observe(o)).toThrow();
  expect(() => cancelShares(s.tx, worker, s.tx.book.rosterVersion)).toThrow();
  expect(() => unfinished(s.tx, worker)).toThrow();
  expect(() => leaveShare(s.tx, s.organizer, o.payment.orderId, s.tx.book.rosterVersion)).toThrow();
});
