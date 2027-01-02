import { randomUUID as uid } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  close,
  expiry,
  scenario,
  worker,
  receipt,
  reserve,
} from '../share-settlement/scenario.test-fixture.js';
import { startShare } from '../share-settlement/checkout.js';
import {
  cancelShares,
  findOrder,
  leaveShare,
  type PersonalOrder,
} from '../share-settlement/ledger.js';
import { outcome } from './cancellations.js';
import type { Loaded } from './store.js';
import {
  readOpenTopUpReview,
  runOpenCancellations,
  refundOpenSeat,
  refundLateInvite,
  recordLateTopUpRefund,
  expireOpenInvites,
  observeOpenSeat,
  type OpenOptions,
} from './routes.js';

// SQL transcripts exercise transaction and projection boundaries. PostgreSQL concurrency
// and RLS are verified separately in the isolated cross-product stand.
function fixture() {
  const x = scenario();
  const { book } = x.tx;
  const { tenantId, stationId } = book.binding;
  const { gameId, organizerId, bookingId } = book.terms;
  const p = { tenantId, tenantKey: 'test', stationId, actorId: worker.actorId };
  const calls: { sql: string; args: unknown[] }[] = [];
  const opts: OpenOptions = {
    environment: 'local',
    pool: { connect: () => Promise.resolve(client) } as unknown as Pool,
    testNow: () => new Date(x.tx.now),
    authorize: () => Promise.resolve(null),
    authorizeWorker: (who) => Promise.resolve(who.actorId === p.actorId),
    authorizeCancellation: (w, g) => Promise.resolve(w.actorId === p.actorId && g === gameId),
    verifiedContact: () => Promise.resolve(null),
    port: x.seat(1).source.port,
    sellerName: 'Test',
    canReadCreation: () => Promise.resolve(false),
    canReadInvite: () => Promise.resolve(false),
    admit: () => false,
    benefit: () => ({ state: 'none' }),
  };
  const b = {
    ...book.binding,
    organizerId,
    bookingId,
    profile: book.binding.seller.profile,
    state: 'confirmed',
    startsAt: new Date(book.binding.startsAt),
    endsAt: new Date(book.binding.endsAt),
    priceVersion: book.terms.priceVersion,
    termsVersion: book.terms.termsVersion,
    amountMinor: book.terms.courtMinor,
  };
  const r = {
    gameId,
    state: 'recruiting',
    revision: 4,
    seatVersions: [2, 2, 2, 1],
    scheduled: true,
    closesAt: new Date(close),
    topupUntil: new Date(expiry),
    declinedOffer: false,
  };
  const ids = [gameId];
  const accepts: { inviteUntil: string; quoteUntil: Date }[] = [];
  const snapshot = (o: PersonalOrder) => ({
    // D07 persists the UTC instants read from PostgreSQL, D06's example uses +03:00.
    order: structuredClone({
      ...o,
      payment: { ...o.payment, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString() },
    }),
    offerId: book.offerId,
    documents: [],
  });
  let prior: { op: unknown; digest: unknown; key: unknown; response: unknown } | undefined;
  function replay() {
    expect(calls.at(-1)?.sql).toBe('commit');
    const cmd = calls.find((q) => q.sql.includes('insert into games.sale_commands'))!.args;
    const res = calls.find((q) => q.sql.includes('insert into games.open_command_results'))!.args;
    prior = { op: cmd[3], key: cmd[4], digest: cmd[5], response: res[5] };
  }
  const client = {
    release: vi.fn(),
    query(sql: string, args: unknown[] = []) {
      calls.push({ sql, args });
      const rows = (...items: unknown[]) => ({ rows: items, rowCount: items.length });
      if (sql.includes("c.operation='open.acceptTopUp'")) {
        expect(args.slice(0, 3)).toEqual([tenantId, gameId, organizerId]);
        expect(sql).toContain("o.kind='topup'");
        expect(sql).toContain('c.actor_id=o.payer_id');
        expect(sql).toContain('o.topup_seats=');
        return rows(...accepts);
      }
      if (sql.includes("c.operation='open.acceptInvite'")) {
        expect(args.slice(0, 3)).toEqual([tenantId, gameId, stationId]);
        expect(sql).toContain("t.snapshot->>'acceptedInviteUntil'");
        expect(sql).not.toContain('open_command_results');
        expect(sql).toContain('o.payer_id=$5');
        expect(sql).toContain('t.attempt_id=$8');
        expect(sql).toContain('t.payment_revision=$10');
        return rows(...accepts);
      }
      if (sql.includes('order by r.game_id limit')) {
        expect(args[0]).toBe(tenantId);
        expect(args[1]).toBe(stationId);
        expect(sql).toContain('g.station_id=$2');
        expect(sql).toContain("p.environment='test'");
        return rows(...ids.map((gameId) => ({ gameId })));
      }
      if (sql.includes('from games.sale_commands c') && sql.includes('payload_digest digest'))
        return prior && prior.op === args[2] && prior.key === args[3]
          ? rows({ stationId, digest: prior.digest, response: prior.response })
          : rows();
      if (sql.includes('from games.sale_bookings b')) return rows(b);
      if (sql.includes('for update of r,g')) return rows(structuredClone(r));
      if (sql.includes('from games.open_applications where'))
        return rows(
          ...book.orders.flatMap((o): object[] => {
            const a = o.assignment;
            if (a.kind === 'topup')
              return a.offer.seats.map((seat) => ({
                id: uid(),
                seat,
                playerId: null,
                state: 'covered',
                revision: 1,
                position: null,
                expiresAt: null,
                coveredBy: o.payment.orderId,
              }));
            return [
              {
                id: a.applicationId,
                seat: a.seat,
                playerId: o.payerId,
                state: o.detached || o.paymentStatus === 'pending' ? 'pending' : 'paid',
                revision: 1,
                position: null,
                expiresAt: null,
                coveredBy: null,
              },
            ];
          }),
        );
      if (sql.includes('select t.snapshot') && sql.includes('from games.open_attempts t')) {
        const order = book.orders.find((o) => o.payment.orderId === args[2]);
        return order
          ? rows({ snapshot: snapshot(order), cancelled: r.state === 'cancelled' })
          : rows();
      }
      if (sql.includes('left join games.open_attempts'))
        return rows(
          ...book.orders.map((o) => ({
            id: o.payment.orderId,
            payerId: o.payerId,
            contactId: o.contactId,
            amountMinor: o.payment.amountMinor,
            state: o.paymentStatus,
            kind: o.assignment.kind,
            offerId: book.offerId,
            detached: o.detached,
            paymentRevision: o.paymentRevision,
            bankId: o.bankId,
            attemptId: o.payment.attemptId,
            snapshot: snapshot(o),
            revision: 1,
            documentIds: [],
          })),
        );
      return rows({});
    },
  };
  function cancelled() {
    cancelShares(x.tx, worker, book.rosterVersion);
    r.scheduled = false;
    r.state = 'cancelled';
    b.state = 'review';
  }
  return { ...x, p, opts, calls, ids, accepts, b, r, gameId, cancelled, replay };
}

describe('D10 local finance read for the shift', () => {
  function offered() {
    const f = fixture();
    f.opts.canReadTopUpReview = (p, g) =>
      Promise.resolve(
        p.actorId === f.p.actorId &&
          p.tenantId === f.p.tenantId &&
          p.stationId === f.p.stationId &&
          g === f.gameId,
      );
    f.sell(1);
    f.sell(2);
    f.tx.now = close;
    const read = () => readOpenTopUpReview(f.opts, f.p, f.gameId);
    return { ...f, read };
  }
  it('distinguishes unresolved money at expiry from a late capture on the same original', async () => {
    const f = offered();
    expect((await f.read()).items).toEqual([]);
    const o = f.topup().begin();
    f.observe(o, 'unknown');
    f.tx.now = expiry - 1;
    expect((await f.read()).items).toEqual([]);
    f.tx.now = expiry;
    const result = {
      tenantId: f.p.tenantId,
      stationId: f.p.stationId,
      gameId: f.gameId,
      rosterVersion: f.r.revision,
      items: [
        {
          orderId: o.payment.orderId,
          kind: 'TOPUP',
          amountMinor: 5000,
          currency: 'RUB',
          reason: 'UNKNOWN_ATTEMPT',
        },
      ],
    };
    expect(await f.read()).toStrictEqual(result);
    f.observe(o, 'captured');
    f.r.revision++;
    result.rosterVersion++;
    result.items[0]!.reason = 'LATE_CAPTURE';
    const before = structuredClone(f.tx.book);
    expect(await f.read()).toStrictEqual(result);
    expect(await f.read()).toStrictEqual(result);
    expect(f.tx.book).toEqual(before);
    expect(f.calls.some((q) => /^\s*(insert|update|delete)\b/i.test(q.sql))).toBe(false);
  });
  it.each(['captured', 'declined'] as const)('does not flag an on-time %s', async (status) => {
    const f = offered();
    const o = f.topup().begin();
    f.observe(o, status);
    f.tx.now = expiry + 1;
    expect((await f.read()).items).toEqual([]);
  });
  it('keeps a capture with lost protection visible before expiry', async () => {
    const f = offered();
    const o = f.topup().begin();
    f.observe(o);
    o.detached = 'late';
    expect((await f.read()).items).toMatchObject([{ reason: 'LATE_CAPTURE', amountMinor: 5000 }]);
  });
  it('requires an independent finance grant and rechecks it even for an empty answer', async () => {
    const f = offered();
    delete f.opts.canReadTopUpReview;
    await expect(f.read()).rejects.toThrow('FORBIDDEN');
    expect(f.calls).toHaveLength(0);
    const auth = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    f.opts.canReadTopUpReview = auth;
    await expect(f.read()).rejects.toThrow('FORBIDDEN');
    expect(auth).toHaveBeenCalledTimes(2);
  });
  it('denies a wrong principal, station, tenant, game or mode before reading', async () => {
    const f = offered();
    for (const field of ['actorId', 'stationId', 'tenantId']) {
      await expect(
        readOpenTopUpReview(f.opts, { ...f.p, [field]: uid() }, f.gameId),
      ).rejects.toThrow('FORBIDDEN');
    }
    await expect(readOpenTopUpReview(f.opts, f.p, uid())).rejects.toThrow('FORBIDDEN');
    f.opts.environment = 'production' as 'local';
    await expect(f.read()).rejects.toThrow('OPEN_SEATS_TEST_ONLY');
    expect(f.calls).toHaveLength(0);
  });
  it('rejects duplicate or mismatched top-up evidence', async () => {
    const f = offered();
    const o = f.topup().begin();
    f.observe(o);
    o.detached = 'late';
    f.tx.book.orders.push(structuredClone(o));
    await expect(f.read()).rejects.toThrow();
    f.tx.book.orders.pop();
    if (o.assignment.kind !== 'topup') throw Error('Expected top-up');
    const original = o.assignment.offer;
    for (const change of [
      { offerId: uid() },
      { termsVersion: original.termsVersion + 1 },
      { priceVersion: original.priceVersion + 1 },
    ]) {
      o.assignment = { ...o.assignment, offer: { ...original, ...change } };
      await expect(f.read()).rejects.toThrow();
    }
    o.assignment = { ...o.assignment, offer: original };
    o.payment = { ...o.payment, amountMinor: o.payment.amountMinor + 1 };
    await expect(f.read()).rejects.toThrow();
  });
});

describe('D10 local cancellation ownership', () => {
  it('refuses late workers, ambiguous authorities, unbounded scans and use outside test', async () => {
    const { opts, p, calls } = fixture();
    for (const input of [
      { limit: 0 },
      { limit: 51 },
      { limit: 1, afterGameId: 'bad' },
      { limit: 1, tenantId: uid() },
    ]) {
      await expect(runOpenCancellations(opts, p, input)).rejects.toThrow();
    }
    await expect(
      runOpenCancellations({ ...opts, environment: 'production' as 'ci' }, p, { limit: 1 }),
    ).rejects.toThrow('OPEN_SEATS_TEST_ONLY');
    await expect(
      runOpenCancellations(opts, { ...p, actorId: uid() }, { limit: 1 }),
    ).rejects.toThrow('FORBIDDEN');
    delete opts.authorizeCancellation;
    await expect(runOpenCancellations(opts, p, { limit: 1 })).rejects.toThrow('FORBIDDEN');
    expect(calls).toHaveLength(0);
  });
  it('guards the original deadline, authorized decline and actual start', () => {
    const f = fixture();
    f.sell(1);
    f.sell(2);
    const get = () => outcome(f.tx, f as unknown as Loaded);
    f.tx.now = close - 1;
    expect(get()).toBe('waiting');
    f.tx.now = close;
    expect(get()).toBe('waiting');
    f.r.declinedOffer = true;
    expect(get()).toBe('cancelled');
    f.r.declinedOffer = false;
    f.tx.now = expiry - 1;
    expect(get()).toBe('waiting');
    f.tx.now = expiry;
    expect(get()).toBe('cancelled');
    f.tx.now = f.b.startsAt.getTime();
    expect(get()).toBe('review');
  });
  it('never cancels a complete roster or retries an uncertain accepted top-up', () => {
    const x = fixture();
    for (let i = 1; i <= 4; i++) x.sell(i);
    x.tx.now = expiry;
    expect(outcome(x.tx, x as unknown as Loaded)).toBe('complete');
    const f = fixture();
    f.sell(1);
    f.tx.now = close;
    const o = f.topup().begin();
    f.observe(o, 'unknown');
    f.tx.now = expiry;
    expect(outcome(f.tx, f as unknown as Loaded)).toBe('review');
    f.observe(o, 'captured');
    expect(o.detached).toBe('late');
    expect(outcome(f.tx, f as unknown as Loaded)).toBe('review');
    const q = fixture();
    q.sell(1);
    q.sell(2);
    q.sell(3);
    q.seat(4).begin();
    q.tx.now = expiry;
    expect(outcome(q.tx, q as unknown as Loaded)).toBe('review');
  });
  it('surfaces only the late top-up in review without issuing a cancellation or refund', async () => {
    const f = fixture();
    f.sell(1);
    f.sell(2);
    f.tx.now = close;
    const topup = f.topup().begin();
    f.observe(topup, 'unknown');
    f.tx.now = expiry;
    const check = () => runOpenCancellations(f.opts, f.p, { limit: 1 });
    expect((await check()).cases[0]?.obligations).toEqual([]);
    f.observe(topup, 'captured');
    const before = structuredClone(f.tx.book);
    const report = await check();
    expect(report.cases[0]).toMatchObject({
      status: 'review',
      changed: false,
      requiresReview: true,
      obligations: [
        { orderId: topup.payment.orderId, attemptId: topup.payment.attemptId, task: 'prepayment' },
      ],
    });
    expect(await check()).toEqual(report);
    expect(f.tx.book).toEqual(before);
    expect(f.calls.some((c) => /insert into|update games/i.test(c.sql))).toBe(false);
    expect(JSON.stringify(report)).not.toContain(topup.payerId);
    f.opts.authorizeCancellation = () => Promise.resolve(false);
    await expect(check()).rejects.toThrow('FORBIDDEN');
  });
  it('checks individual grants again before returning the completed page', async () => {
    const f = fixture();
    f.sell(1);
    f.tx.now = close;
    let calls = 0;
    f.opts.authorizeCancellation = () => Promise.resolve(++calls <= 2);
    await expect(runOpenCancellations(f.opts, f.p, { limit: 1 })).rejects.toThrow('FORBIDDEN');
    expect(calls).toBe(3);
  });
  it('follows definitive decline and protects a converted court', () => {
    for (const result of ['captured', 'declined'] as const) {
      const f = fixture();
      f.sell(1);
      f.tx.now = close;
      const o = f.topup().begin();
      f.observe(o, result);
      expect(outcome(f.tx, f as unknown as Loaded)).toBe(
        result === 'captured' ? 'complete' : 'cancelled',
      );
    }
  });
  it('bounds a page, persists the three original obligations, locks the court and emits one masked event', async () => {
    const f = fixture();
    const a = f.sell(1),
      b = f.sell(2),
      c = f.seat(3).begin();
    f.observe(c, 'unknown');
    f.tx.now = expiry;
    f.ids.push(uid());
    const cursor = uid();
    const report = await runOpenCancellations(f.opts, f.p, { limit: 1, afterGameId: cursor });
    expect(report.nextAfterGameId).toBe(f.gameId);
    expect(report.cases).toEqual([
      {
        gameId: f.gameId,
        status: 'cancelled',
        requiresReview: true,
        changed: true,
        rosterVersion: 5,
        obligations: [a, b, c].map((o) => ({
          orderId: o.payment.orderId,
          attemptId: o.payment.attemptId,
          task: o === c ? 'reconcile_payment' : 'prepayment',
        })),
      },
    ]);
    expect(f.calls.find((c) => c.sql.includes('order by r.game_id limit'))?.args.slice(2)).toEqual([
      cursor,
      new Date(expiry),
      2,
    ]);
    const writes = (q: string) => f.calls.filter((c) => c.sql.includes(q));
    expect(writes("set state='review'")).toHaveLength(1);
    expect(writes("lifecycle_state='CANCELLED',revision")).toHaveLength(1);
    expect(writes("set state='released'")).toHaveLength(0);
    expect(writes('update games.open_attempts').map((c) => c.args[5])).toEqual([
      'cancel',
      'cancel',
      'cancel',
    ]);
    expect(writes('insert into games.sale_commands')).toHaveLength(1);
    expect(writes('insert into audit.audit_log')).toHaveLength(1);
    const outbox = writes('insert into audit.outbox_events');
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.args[4]).toMatchObject({
      operation: 'open.cancelUnderfilled',
      requiresReview: true,
    });
    for (const o of [a, b, c]) expect(JSON.stringify(outbox)).not.toContain(o.payment.orderId);
    expect(f.calls.at(-1)?.sql).toBe('commit');
  });
  it('rolls back even after staging the outbox if the scoped grant is revoked', async () => {
    const f = fixture();
    f.sell(1);
    f.tx.now = expiry;
    let checks = 0;
    f.opts.authorizeCancellation = () => Promise.resolve(++checks === 1);
    await expect(runOpenCancellations(f.opts, f.p, { limit: 1 })).rejects.toThrow('FORBIDDEN');
    expect(f.calls.some((c) => c.sql.includes('insert into audit.outbox_events'))).toBe(true);
    expect(f.calls.at(-1)?.sql).toBe('rollback');
  });
  it('returns current work from a cancelled game without writing it again', async () => {
    const f = fixture();
    f.sell(1);
    f.tx.now = expiry;
    f.cancelled();
    const result = await runOpenCancellations(f.opts, f.p, { limit: 1 });
    expect(result).toMatchObject({
      nextAfterGameId: null,
      cases: [{ changed: false, status: 'cancelled', obligations: [{ task: 'prepayment' }] }],
    });
    expect(f.calls.some((c) => /insert into|update games|delete from/i.test(c.sql))).toBe(false);
  });
  it('rejects a late observation for another original attempt in the same game', async () => {
    const f = fixture();
    f.sell(1);
    const b = f.seat(2).begin();
    const c = f.seat(3).begin();
    f.tx.now = expiry;
    f.cancelled();
    await expect(
      observeOpenSeat(f.opts, f.p, f.gameId, b.payment.orderId, uid(), (order) =>
        Promise.resolve({
          order: { ...order, orderId: c.payment.orderId, attemptId: c.payment.attemptId },
          bankId: uid(),
          paymentStatus: 'captured',
          revision: 1,
          requiresReconciliation: false,
        }),
      ),
    ).rejects.toThrow();
    expect(f.calls.at(-1)?.sql).toBe('rollback');
    expect(f.calls.some((q) => q.sql.includes('update games.open_attempts'))).toBe(false);
  });
  it.each(['captured', 'declined'] as const)(
    'handles a late %s without assigning the seat',
    async (status) => {
      const f = fixture();
      f.sell(1);
      const c = f.seat(2).begin();
      f.observe(c, 'unknown');
      f.tx.now = expiry;
      f.cancelled();
      const result = await observeOpenSeat(
        f.opts,
        f.p,
        f.gameId,
        c.payment.orderId,
        uid(),
        (order) =>
          Promise.resolve({
            order,
            bankId: c.bankId,
            paymentStatus: status,
            revision: 2,
            requiresReconciliation: false,
          }),
      );
      expect(result).toMatchObject({ cancelled: true, changed: true, paymentStatus: status });
      expect(f.calls.find((c) => c.sql.includes('update games.open_attempts'))?.args[5]).toBe(
        status === 'captured' ? 'late' : 'cancel',
      );
      expect(
        f.calls.find((c) => c.sql.includes('insert into games.open_applications'))?.args[6],
      ).toBe(status === 'captured' ? 'pending' : 'expired');
      expect(f.calls.find((c) => c.sql.includes('update games.open_rosters'))?.args[3]).toBe(
        'cancelled',
      );
      expect(
        f.calls.some(
          (c) =>
            c.sql.includes('update games.games') || c.sql.includes('update games.sale_bookings'),
        ),
      ).toBe(false);
    },
  );
  it('checks cancellation authority before reading a refund for an earlier departure', async () => {
    const f = fixture();
    f.sell(1);
    const seat = f.seat(2);
    const o = seat.begin();
    f.observe(o);
    leaveShare(f.tx, seat.who, o.payment.orderId, f.tx.book.rosterVersion);
    f.tx.now = expiry;
    f.cancelled();
    expect(o.detached).toBe('leave');
    const read = vi.fn(() => Promise.reject(new Error('unexpected journal read')));
    const opts = { ...f.opts, authorizeCancellation: () => Promise.resolve(false) };
    await expect(
      refundOpenSeat(opts, f.p, f.gameId, o.payment.orderId, uid(), read),
    ).rejects.toThrow('FORBIDDEN');
    expect(read).not.toHaveBeenCalled();
    expect(f.calls.some((q) => q.sql.includes('for update of r,g'))).toBe(false);
  });
  it('links one verified refund only to the authorized original, rejecting a missing grant, another payer or the wrong receipt', async () => {
    const f = fixture();
    const a = f.sell(1);
    f.tx.now = expiry;
    f.cancelled();
    const copy = structuredClone(f.tx.book);
    const o = copy.orders[0]!;
    const prepayment = receipt(o);
    o.advanceId = prepayment.documentId;
    const refund = reserve({ ...f.tx, book: copy }, o);
    const original = { prepayment, refund, receipt: receipt(o, 'refund') };
    const read = vi.fn(() => Promise.resolve(original));
    const record = (fn: typeof read | (() => Promise<typeof original>) = read, opts = f.opts) =>
      refundOpenSeat(opts, f.p, f.gameId, a.payment.orderId, uid(), fn);
    await expect(
      record(read, { ...f.opts, authorizeCancellation: () => Promise.resolve(false) }),
    ).rejects.toThrow('FORBIDDEN');
    expect(read).not.toHaveBeenCalled();
    await expect(
      record(() =>
        Promise.resolve({ ...original, receipt: { ...original.receipt, payerId: uid() } }),
      ),
    ).rejects.toThrow();
    await expect(
      record(() => Promise.resolve({ ...original, receipt: prepayment })),
    ).rejects.toThrow();
    await expect(
      record(() => Promise.resolve({ ...original, refund: { ...refund, attemptId: uid() } })),
    ).rejects.toThrow();
    const key = uid();
    const confirm = (orderId = a.payment.orderId, opts = f.opts) =>
      refundOpenSeat(opts, f.p, f.gameId, orderId, key, read);
    const result = await confirm();
    expect(result).toMatchObject({
      cancelled: true,
      requiresReview: false,
      paymentStatus: 'refunded',
    });
    f.replay();
    await expect(confirm()).resolves.toEqual(result);
    await expect(confirm(uid())).rejects.toThrow();
    await expect(
      confirm(a.payment.orderId, {
        ...f.opts,
        authorizeCancellation: () => Promise.resolve(false),
      }),
    ).rejects.toThrow('FORBIDDEN');
    expect(read).toHaveBeenCalledTimes(1);
    expect(
      f.calls.filter((c) => c.sql.includes('insert into games.open_share_documents')),
    ).toHaveLength(2);
  });
});

describe('SC-11 accepted invitation with a pending attempt', () => {
  function beginWithDeadline(f: ReturnType<typeof fixture>, deadline: number) {
    const { source, who, key, body } = f.seat(2);
    const attempt = startShare(f.tx, who, key, body, () => ({
      ...source,
      gate: { ...source.gate, holdExpiresAt: new Date(deadline).toISOString() },
    }));
    return findOrder(f.tx.book, attempt.orderId);
  }
  function lateFixture(quoteFirst = false) {
    const f = fixture();
    f.sell(1);
    const invite = f.tx.now + 300000;
    const quote = invite + (quoteFirst ? -10000 : 10000);
    const deadline = Math.min(invite, quote);
    const o = beginWithDeadline(f, deadline);
    f.tx.now = invite + 500;
    f.observe(o, 'captured');
    expect(o.detached).toBe('late');
    f.accepts.push({ inviteUntil: new Date(invite).toISOString(), quoteUntil: new Date(quote) });
    const copy = structuredClone(f.tx.book);
    const target = copy.orders[1]!;
    const prepayment = receipt(target);
    target.advanceId = prepayment.documentId;
    const refund = reserve({ ...f.tx, book: copy }, target);
    const source = {
      prepayment,
      refund,
      receipt: receipt(target, 'refund'),
      capture: {
        attemptId: o.payment.attemptId,
        bankId: o.bankId!,
        revision: o.paymentRevision,
        capturedAt: new Date(deadline).toISOString(),
      },
    };
    const read = vi.fn(() => Promise.resolve(source));
    const options = {
      ...f.opts,
      authorizeLateInviteRefund: (w: typeof f.p, g: string, id: string) =>
        Promise.resolve(w.actorId === f.p.actorId && g === f.gameId && id === o.payment.orderId),
    };
    const finish = (opts: OpenOptions = options, key = uid()) =>
      refundLateInvite(opts, f.p, f.gameId, o.payment.orderId, key, read);
    return { ...f, source, options, read, deadline, finish, o };
  }
  it('does not expire an invitation with a payment attempt, or convert an unknown bank status into a sale', async () => {
    const f = fixture();
    f.sell(1);
    const o = f.seat(2).begin();
    f.tx.now = close;
    const deadline = await expireOpenInvites(f.opts, f.p, f.gameId, uid());
    expect(deadline).toMatchObject({ changed: false, expired: 0 });
    const observed = await observeOpenSeat(
      f.opts,
      f.p,
      f.gameId,
      o.payment.orderId,
      uid(),
      (order) =>
        Promise.resolve({
          order,
          revision: 1,
          bankId: uid(),
          paymentStatus: 'unknown' as const,
          requiresReconciliation: true,
        }),
    );
    expect(observed).toMatchObject({ paymentStatus: 'pending', requiresReview: true });
    expect(f.calls.some((c) => c.sql.includes('insert into games.open_applications'))).toBe(false);
  });
  it('keeps a late capture pending, detached and signalled without assigning the seat', async () => {
    const f = fixture();
    f.sell(1);
    const t = f.tx.now + 300000;
    const o = beginWithDeadline(f, t);
    f.tx.now = t;
    const observed = await observeOpenSeat(
      f.opts,
      f.p,
      f.gameId,
      o.payment.orderId,
      uid(),
      (order) =>
        Promise.resolve({
          order,
          revision: 1,
          bankId: uid(),
          paymentStatus: 'captured' as const,
          requiresReconciliation: false,
        }),
    );
    expect(observed).toMatchObject({ paymentStatus: 'captured', requiresReview: true });
    expect(
      f.calls.find((c) => c.sql.includes('insert into games.open_applications'))?.args[6],
    ).toBe('pending');
    expect(f.calls.find((c) => c.sql.includes('update games.open_attempts'))?.args[5]).toBe('late');
    expect(
      f.calls.find((c) => c.sql.includes('insert into audit.outbox_events'))?.args[4],
    ).toMatchObject({ requiresReview: true });
  });
  it.each([true, false])(
    'requires confirmed capture at or after payment expiry, quote first %s',
    async (earlier) => {
      const f = lateFixture(earlier);
      const key = uid();
      const res = await f.finish(f.options, key);
      expect(res).toMatchObject({
        paymentStatus: 'refunded',
        requiresReview: false,
        changed: true,
      });
      expect(
        f.calls.find((c) => c.sql.includes('insert into games.open_applications'))?.args[6],
      ).toBe('left');
      expect(
        f.calls.filter((c) => c.sql.includes('insert into games.open_share_documents')),
      ).toHaveLength(2);
      expect(
        f.calls.some(
          (c) =>
            c.sql.includes('update games.sale_bookings') || c.sql.includes('update games.games'),
        ),
      ).toBe(false);
      f.replay();
      await expect(f.finish(f.options, key)).resolves.toEqual(res);
      await expect(f.finish(f.opts, key)).rejects.toThrow('FORBIDDEN');
      expect(f.read).toHaveBeenCalledTimes(1);
    },
  );
  it('requires a separate decision and rechecks before commit', async () => {
    const f = lateFixture();
    await expect(f.finish(f.opts)).rejects.toThrow('FORBIDDEN');
    expect(f.read).not.toHaveBeenCalled();
    const revoke = {
      ...f.opts,
      authorizeLateInviteRefund: () =>
        Promise.resolve(!f.calls.some((c) => c.sql.includes('insert into audit.outbox_events'))),
    };
    await expect(f.finish(revoke)).rejects.toThrow('FORBIDDEN');
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.calls.at(-1)?.sql).toBe('rollback');
  });
  it('rejects stale facts, on-time payment observed late, duplicate journals, unrelated claims and partial returns', async () => {
    for (const mutate of [
      (f: ReturnType<typeof lateFixture>) =>
        (f.source.capture.capturedAt = new Date(f.deadline - 1).toISOString()),
      (f: ReturnType<typeof lateFixture>) =>
        (f.source.capture.capturedAt = new Date(f.tx.now + 1).toISOString()),
      (f: ReturnType<typeof lateFixture>) => (f.source.capture.attemptId = uid()),
      (f: ReturnType<typeof lateFixture>) => (f.source.capture.bankId = uid()),
      (f: ReturnType<typeof lateFixture>) => f.source.capture.revision++,
      (f: ReturnType<typeof lateFixture>) => (f.accepts.length = 0),
      (f: ReturnType<typeof lateFixture>) => f.accepts.push(f.accepts[0]!),
      (f: ReturnType<typeof lateFixture>) => (f.accepts[0]!.quoteUntil = new Date(f.deadline - 1)),
      (f: ReturnType<typeof lateFixture>) => f.source.refund.amountMinor--,
      (f: ReturnType<typeof lateFixture>) => (f.source.receipt.payerId = uid()),
      (f: ReturnType<typeof lateFixture>) => (f.source.receipt.kind = 'prepayment'),
      (f: ReturnType<typeof lateFixture>) => f.cancelled(),
    ]) {
      const f = lateFixture();
      mutate(f);
      await expect(f.finish()).rejects.toThrow();
      expect(
        f.calls.some(
          (c) =>
            c.sql.includes('insert into games.open_applications') ||
            c.sql.includes('update games.open_attempts'),
        ),
      ).toBe(false);
    }
  });
});

describe('late organizer top-up settlement', () => {
  function lateTopUp(paid = 2) {
    const f = fixture();
    for (let i = 1; i <= paid; i++) f.sell(i);
    f.tx.now = close;
    const o = f.topup().begin();
    f.observe(o, 'unknown');
    f.tx.now = expiry + 1;
    f.observe(o, 'captured');
    f.r.revision = f.tx.book.rosterVersion;
    f.accepts.push({ inviteUntil: '', quoteUntil: new Date(expiry) });
    const book = structuredClone(f.tx.book);
    const target = findOrder(book, o.payment.orderId);
    const prepayment = receipt(target);
    target.advanceId = prepayment.documentId;
    const refund = reserve({ ...f.tx, book }, target);
    const source = {
      prepayment,
      refund,
      receipt: receipt(target, 'refund'),
      capture: {
        attemptId: o.payment.attemptId,
        bankId: o.bankId!,
        revision: o.paymentRevision,
        capturedAt: new Date(expiry).toISOString(),
      },
    };
    const read = vi.fn(() => Promise.resolve(source));
    const opts: OpenOptions = {
      ...f.opts,
      authorizeLateTopUpRefund: (w, g, id) =>
        Promise.resolve(w.actorId === f.p.actorId && g === f.gameId && id === o.payment.orderId),
    };
    const finish = (key = uid()) =>
      recordLateTopUpRefund(opts, f.p, f.gameId, o.payment.orderId, key, read);
    return { ...f, opts, o, source, finish, read };
  }
  it.each([1, 2, 3])(
    'records both documents once and leaves the court fenced with %i paid players',
    async (paid) => {
      const f = lateTopUp(paid);
      const key = uid();
      const res = await f.finish(key);
      expect(res).toMatchObject({
        changed: true,
        requiresReview: true,
        paymentStatus: 'refunded',
        orderId: f.o.payment.orderId,
      });
      expect(
        f.calls.filter((c) => c.sql.includes('insert into games.open_share_documents')),
      ).toHaveLength(2);
      expect(f.calls.filter((c) => c.sql.includes('insert into games.sale_commands'))).toHaveLength(
        1,
      );
      expect(
        f.calls.some((c) =>
          /^(update|delete from|insert into) games\.(open_applications|sale_bookings|games)\b/i.test(
            c.sql.trim(),
          ),
        ),
      ).toBe(false);
      f.replay();
      expect(await f.finish(key)).toEqual(res);
      expect(f.read).toHaveBeenCalledTimes(1);
      delete f.opts.authorizeLateTopUpRefund;
      await expect(f.finish(key)).rejects.toThrow();
      expect(f.read).toHaveBeenCalledTimes(1);
    },
  );
  it('requires a separate decision and rejects a different order type before journal access', async () => {
    const f = lateTopUp();
    const { opts, read, p, gameId, o } = f;
    delete opts.authorizeLateTopUpRefund;
    await expect(f.finish()).rejects.toThrow();
    opts.authorizeLateInviteRefund = () => Promise.resolve(true);
    await expect(
      refundLateInvite(opts, p, gameId, o.payment.orderId, uid(), read),
    ).rejects.toThrow();
    await expect(refundOpenSeat(opts, p, gameId, o.payment.orderId, uid(), read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it('keeps the original in review for missing, stale or partial evidence', async () => {
    type F = ReturnType<typeof lateTopUp>;
    const changes: ((f: F) => unknown)[] = [
      (f) => (f.o.paymentStatus = 'pending'),
      (f) => (f.o.detached = null),
      (f) => (f.source.capture.capturedAt = new Date(expiry - 1).toISOString()),
      (f) => (f.source.capture.capturedAt = new Date(expiry + 2).toISOString()),
      (f) => f.source.capture.revision++,
      (f) => (f.source.capture.attemptId = uid()),
      (f) => (f.source.capture.bankId = uid()),
      (f) => f.source.refund.amountMinor--,
      (f) => (f.source.refund.verifiedBy = f.source.refund.recordedBy),
      (f) => (f.source.refund.orderId = uid()),
      (f) => (f.source.receipt.payerId = uid()),
      (f) => (f.source.receipt.refundId = uid()),
      (f) => (f.source.receipt.documentId = f.source.prepayment.documentId),
      (f) => (f.accepts.length = 0),
      (f) => f.accepts.push(f.accepts[0]!),
      (f) => (f.r.topupUntil = new Date(expiry + 1)),
      (f) => f.cancelled(),
      (f) =>
        f.read.mockImplementationOnce(() => {
          f.opts.authorizeLateTopUpRefund = () => Promise.resolve(false);
          return Promise.resolve(f.source);
        }),
    ];
    for (const change of changes) {
      const f = lateTopUp();
      change(f);
      await expect(f.finish()).rejects.toThrow();
      expect(f.calls.some((c) => /^(update|delete|insert) /i.test(c.sql.trim()))).toBe(false);
    }
  });
});
