import { randomUUID as uid } from 'node:crypto';
import { expect, it } from 'vitest';
import { cancelShares, leaveShare, observePayment, ownOrder } from './ledger.js';
import { unfinished, recordReceipt, recordRefund, reserveRefund } from './obligations.js';
import {
  scenario,
  worker,
  person,
  close,
  advance,
  reserve,
  receipt,
  complete,
  expiry,
} from './scenario.test-fixture.js';

it('four personal advances for one court, contact isolation and an independent replacement', () => {
  const s = scenario();
  const { tx } = s;
  const b = person();
  const orders = [s.sell(1), s.sell(2, b), s.sell(3), s.sell(4)];
  expect(s.inspect().state).toBe('complete');
  expect(new Set(orders.map((o) => o.payment.orderId)).size).toBe(4);
  expect(new Set(orders.map((o) => o.payment.courtId)).size).toBe(1);
  expect(unfinished(tx, worker).map((x) => x.task)).toEqual(Array<string>(4).fill('prepayment'));
  for (const o of orders) advance(tx, o);
  const old = orders[1]!;
  const untouched = orders.filter((o) => o !== old);
  const snapshot = structuredClone(untouched);
  expect(unfinished(tx, worker)).toEqual([]);
  const oldId = old.payment.orderId;
  expect(ownOrder(tx, b, oldId)).toEqual({
    orderId: oldId,
    kind: 'seat',
    seats: [2],
    amountMinor: 2500,
    currency: 'RUB',
    paymentStatus: 'captured',
    advanceId: old.advanceId,
    refundDocumentId: null,
    refundedMinor: 0,
  });
  expect(() => ownOrder(tx, s.organizer, oldId)).toThrow('FORBIDDEN');
  expect(() => leaveShare(tx, s.organizer, oldId, tx.book.rosterVersion)).toThrow('FORBIDDEN');
  expect(() => leaveShare(tx, b, oldId, tx.book.rosterVersion - 1)).toThrow();
  expect(() =>
    leaveShare(tx, s.organizer, orders[0]!.payment.orderId, tx.book.rosterVersion),
  ).toThrow();
  leaveShare(tx, b, oldId, tx.book.rosterVersion);
  expect(s.inspect().state).toBe('recruiting');
  expect(() => s.sell(2, person(), 1)).toThrow();
  const replacement = s.sell(2, person(), 2, 300);
  expect(replacement.payment.amountMinor).toBe(2200);
  expect(replacement.payment.orderId).not.toBe(oldId);
  expect(() => ownOrder(tx, b, replacement.payment.orderId)).toThrow();
  expect(() => reserve(tx, replacement)).toThrow();
  const replacementBefore = structuredClone(replacement);
  complete(tx, old);
  expect(ownOrder(tx, b, oldId).refundedMinor).toBe(2500);
  expect(untouched).toEqual(snapshot);
  expect(replacement).toEqual(replacementBefore);
  expect(tx.book.cancelled).toBe(false);
  expect(s.inspect().state).toBe('complete');
});

it('D01 late separate top-up after cancellation creates a new obligation without reviving the game', () => {
  const s = scenario(),
    { tx } = s;
  const originals = [s.sell(1), s.sell(2)];
  tx.now = close;
  const c = s.topup();
  const o = c.begin();
  s.observe(o, 'unknown');
  expect(c.begin()).toBe(o);
  expect(s.inspect().state).toBe('reconcile');
  cancelShares(tx, worker, tx.book.rosterVersion);
  for (const prior of originals) {
    advance(tx, prior);
    complete(tx, prior);
  }
  expect(unfinished(tx, worker).map((x) => x.task)).toEqual(['reconcile_payment']);
  tx.now = expiry + 1;
  const captured = s.observe(o);
  observePayment(tx, worker, captured);
  expect(s.inspect().state).toBe('cancelled');
  expect(unfinished(tx, worker).map((x) => x.task)).toEqual(['prepayment']);
  advance(tx, o);
  complete(tx, o);
  expect(tx.book.orders.map((p) => p.refund?.amountMinor)).toEqual([2501, 2500, 5000]);
  expect(unfinished(tx, worker)).toEqual([]);
  expect(c.begin()).toBe(o);
  expect(s.inspect().state).toBe('cancelled');
});

it('D01 resume the incomplete portion of a cancellation, never double refund a closed order', () => {
  const s = scenario(),
    { tx } = s;
  const a = s.sell(1),
    b = s.sell(2),
    c = s.sell(3);
  tx.now = close;
  const top = s.topup().begin();
  s.observe(top);
  for (const o of tx.book.orders) advance(tx, o);
  cancelShares(tx, worker, tx.book.rosterVersion);
  complete(tx, a);
  complete(tx, c);
  const original = structuredClone(a);
  const proof = reserve(tx, b);
  const snapshot = structuredClone(tx.book);
  tx.book = structuredClone(snapshot);
  const pending = tx.book.orders[1]!;
  const balance = tx.book.orders[3]!;
  expect(unfinished(tx, worker).map((x) => [x.orderId, x.task])).toEqual([
    [b.payment.orderId, 'reconcile_refund'],
    [top.payment.orderId, 'refund_decision'],
  ]);
  expect(() => recordRefund(tx, worker, pending.payment, { ...proof, state: 'unknown' })).toThrow();
  expect(() =>
    recordRefund(tx, worker, pending.payment, { ...proof, verifiedBy: proof.recordedBy }),
  ).toThrow();
  expect(() =>
    recordRefund(tx, worker, pending.payment, { ...proof, attemptId: balance.payment.attemptId }),
  ).toThrow();
  expect(() =>
    recordReceipt(
      tx,
      worker,
      pending.payment,
      pending.contactId,
      proof.amountMinor,
      receipt(pending, 'refund'),
    ),
  ).toThrow();
  expect(tx.book).toEqual(snapshot);
  recordRefund(tx, worker, pending.payment, proof);
  recordRefund(tx, worker, pending.payment, proof);
  expect(unfinished(tx, worker).map((x) => x.task)).toEqual(['refund_receipt', 'refund_decision']);
  const refund = receipt(pending, 'refund');
  recordReceipt(tx, worker, pending.payment, pending.contactId, proof.amountMinor, refund);
  recordReceipt(tx, worker, pending.payment, pending.contactId, proof.amountMinor, refund);
  complete(tx, balance);
  cancelShares(tx, worker, 1);
  expect(unfinished(tx, worker)).toEqual([]);
  expect(tx.book.orders[0]).toEqual(original);
  expect(() => reserve(tx, pending)).toThrow();
  expect(tx.book.orders.reduce((v, o) => v + (o.refund?.amountMinor ?? 0), 0)).toBe(10001);
});

it('rejects a first receipt for another equal-value order before recording any document', () => {
  const s = scenario();
  const { tx } = s;
  s.sell(1);
  const a = s.sell(2);
  const b = s.sell(3);
  expect(a.payment.amountMinor).toBe(b.payment.amountMinor);
  const before = structuredClone(tx.book);
  const own = receipt(b);
  const apply = (doc: typeof own) =>
    recordReceipt(tx, worker, b.payment, b.contactId, b.payment.amountMinor, doc);
  expect(() => apply(receipt(a))).toThrow();
  for (const mismatch of [
    { tenantId: uid() },
    { orderId: a.payment.orderId },
    { attemptId: a.payment.attemptId },
    { payerId: a.payerId },
    { contactId: a.contactId },
    { contactVersion: b.contactVersion + 1 },
    { amountMinor: b.payment.amountMinor + 1 },
  ]) {
    expect(() => apply({ ...own, ...mismatch })).toThrow();
  }
  expect(tx.book).toEqual(before);
  apply(own);
  expect(b.advanceId).toBe(own.documentId);
  expect(a.advanceId).toBeNull();
});

it('rejects invalid receipts, incompatible journal snapshots and crossed bank IDs', () => {
  const s = scenario(),
    { tx } = s;
  const a = s.sell(1);
  const b = s.seat(2).begin();
  const observed = {
    order: b.payment,
    revision: 1,
    bankId: a.bankId,
    paymentStatus: 'captured',
    requiresReconciliation: false,
  } as const;
  expect(() => observePayment(tx, worker, observed)).toThrow();
  expect(() =>
    observePayment(tx, worker, {
      ...observed,
      order: { ...b.payment, amountMinor: 2499 },
      bankId: uid(),
    }),
  ).toThrow();
  s.observe(b);
  const doc = receipt(a);
  const apply = (d = doc) =>
    recordReceipt(tx, worker, a.payment, a.contactId, a.payment.amountMinor, d);
  expect(() => apply({ ...doc, state: 'pending' })).toThrow();
  expect(() => apply({ ...doc, journal: null })).toThrow();
  expect(() =>
    recordReceipt(tx, worker, a.payment, b.contactId, a.payment.amountMinor, doc),
  ).toThrow();
  apply();
  apply();
  expect(() => apply({ ...doc, jobId: uid() })).toThrow();
  for (const copy of [
    { jobId: doc.jobId },
    { originalId: doc.originalId },
    { journal: doc.journal },
  ]) {
    expect(() =>
      recordReceipt(tx, worker, b.payment, b.contactId, b.payment.amountMinor, {
        ...receipt(b),
        ...copy,
      }),
    ).toThrow();
  }
  expect(() =>
    recordReceipt(tx, worker, b.payment, b.contactId, b.payment.amountMinor, doc),
  ).toThrow();
  expect(() => apply(receipt(a))).toThrow();
  expect(() => recordReceipt(tx, worker, b.payment, b.contactId, 1, receipt(b))).toThrow();
  expect(b.advanceId).toBeNull();
});

it('uses an independently authorized refund amount bounded by the original discounted payment', () => {
  const s = scenario(),
    { tx } = s;
  s.sell(1);
  const b = person();
  const o = s.sell(2, b, 1, 500);
  advance(tx, o);
  tx.now = close;
  expect(() => leaveShare(tx, b, o.payment.orderId, tx.book.rosterVersion)).toThrow();
  cancelShares(tx, worker, tx.book.rosterVersion);
  expect(() => reserve(tx, o, 2500)).toThrow();
  const partial = reserve(tx, o, 1500);
  expect(() =>
    reserveRefund(tx, worker, {
      refundId: partial.refundId,
      orderId: partial.orderId,
      attemptId: partial.attemptId,
      amountMinor: 1600,
    }),
  ).toThrow();
  recordRefund(tx, worker, o.payment, partial);
  expect(ownOrder(tx, b, o.payment.orderId).refundedMinor).toBe(1500);
});
