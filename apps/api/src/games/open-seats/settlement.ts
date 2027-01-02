import { randomUUID as uuid } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { queryOne } from '../../../../../packages/database/src/connection.js';
import type { RefundRow } from '../../../../../packages/database/src/game-refund-repository.js';
import { command, id, requireSale, type Actor } from '../local-orders/order.js';
import type { AlfaAttempt, PaymentOrder } from '../local-payments/game-payment.js';
import {
  findOrder,
  observePayment,
  type LockedBook,
  type PersonalOrder,
} from '../share-settlement/ledger.js';
import {
  unfinished,
  reserveRefund,
  recordRefund,
  recordReceipt,
  type ShareReceipt,
} from '../share-settlement/obligations.js';
import { openLedger, protection, state, storedStatus } from './book.js';
import { assertCancellation } from './cancellations.js';
import { assertLateTopUp, settledTopUp } from './late-topup.js';
import { assertLateInvite, type LateCapture } from './late-invite.js';
import { changeSeat, saveOrder } from './commands.js';
import { principal, type OpenOptions, type Principal } from './contract.js';
import { inStore, type Loaded, type Store } from './store.js';

type RefundObservation = { prepayment: ShareReceipt; refund: RefundRow; receipt: ShareReceipt };
type LateObservation = RefundObservation & { capture: LateCapture };
type Work =
  | {
      op: 'lateInviteRefund' | 'lateTopUpRefund';
      orderId: string;
      read: (order: PersonalOrder) => Promise<LateObservation>;
    }
  | { op: 'expireInvites' }
  | { op: 'observe'; orderId: string; read: (payment: PaymentOrder) => Promise<AlfaAttempt> }
  | { op: 'refund'; orderId: string; read: (order: PersonalOrder) => Promise<RefundObservation> };

export async function recordObservation(
  db: Store,
  s: Loaded,
  tx: LockedBook,
  actor: Actor,
  o: PersonalOrder,
  source: AlfaAttempt,
) {
  requireSale(isDeepStrictEqual(o.payment, source.order));
  const before = structuredClone(o);
  observePayment(tx, actor, source);
  if (isDeepStrictEqual(before, o)) return false;
  const a = o.assignment;
  if (tx.book.cancelled && o.paymentStatus === 'captured') {
    // Capture is a real liability but never reactivates a cancelled game or a participant.
    requireSale(o.detached === 'cancel');
    o.detached = 'late';
  }
  if (!o.detached && o.paymentStatus === 'captured') {
    const current = await protection(db, s);
    const expectedBooking =
      a.kind === 'seat' && o.payerId === s.b.organizerId ? 'payment_pending' : 'confirmed';
    if (!current || current.now >= Date.parse(o.expiresAt) || s.b.state !== expectedBooking)
      o.detached = 'late';
  }
  if (a.kind === 'seat' && o.paymentStatus !== 'pending') {
    const entry = s.apps.find((x) => x.id === a.applicationId);
    requireSale(
      entry?.state === 'pending' && entry.playerId === o.payerId && entry.seat === a.seat,
    );
    if (!o.detached && o.paymentStatus === 'captured') {
      if (o.payerId === s.b.organizerId) {
        await db.one(
          `update games.sale_bookings set state='confirmed',revision=revision+1 where tenant_id=$1 and id=$2 and state='payment_pending'`,
          [db.tenant, s.b.bookingId],
        );
        await db.one(
          `update games.games set lifecycle_state='SCHEDULED',revision=revision+1 where tenant_id=$1 and id=$2 and lifecycle_state='DRAFT'`,
          [db.tenant, s.r.gameId],
        );
      } else requireSale(s.b.state === 'confirmed');
    }
    if (
      s.b.state === 'payment_pending' &&
      o.payerId === s.b.organizerId &&
      (o.detached === 'late' || o.paymentStatus === 'declined')
    ) {
      // Only a separate cancellation owner can release the protected physical interval.
      await db.one(
        `update games.sale_bookings set state='review',revision=revision+1 where tenant_id=$1 and id=$2 and state='payment_pending'`,
        [db.tenant, s.b.bookingId],
      );
    }
    const status = o.paymentStatus === 'declined' ? 'expired' : o.detached ? 'pending' : 'paid';
    await db.app(s.r, { ...entry, state: status, revision: entry.revision + 1 });
    changeSeat(s, a.seat);
  } else if (a.kind === 'topup' && o.paymentStatus === 'declined') {
    const result = await db.db.query(
      "delete from games.open_applications where tenant_id=$1 and game_id=$2 and covered_by=$3 and state='covered'",
      [db.tenant, s.r.gameId, o.payment.orderId],
    );
    requireSale(result.rowCount === a.offer.seats.length);
    for (const seat of a.offer.seats) changeSeat(s, seat);
  }
  await saveOrder(db, tx, o);
  return true;
}
async function refund(
  db: Store,
  s: Loaded,
  tx: LockedBook,
  actor: Actor,
  o: PersonalOrder,
  source: RefundObservation,
  late?: LateCapture,
  topUp = false,
) {
  if (topUp) {
    requireSale(late);
    await assertLateTopUp(db, s, tx, o, late);
  } else if (late !== undefined) await assertLateInvite(db, s, tx, o, late);
  const a = o.assignment;
  requireSale(
    (topUp ? a.kind === 'topup' : a.kind === 'seat') &&
      (late !== undefined ||
        o.detached === 'leave' ||
        (tx.book.cancelled && (o.detached === 'cancel' || o.detached === 'late'))) &&
      !o.refund?.documentId &&
      source.prepayment.kind === 'prepayment' &&
      source.receipt.kind === 'refund' &&
      source.refund.reason === 'cancellation' &&
      o.payment.amountMinor === source.refund.amountMinor,
  );
  const amt = o.payment.amountMinor;
  recordReceipt(tx, actor, o.payment, o.contactId, amt, source.prepayment);
  reserveRefund(tx, actor, source.refund);
  recordRefund(tx, actor, o.payment, source.refund);
  recordReceipt(tx, actor, o.payment, o.contactId, amt, source.receipt);
  requireSale(o.advanceId && o.refund?.documentId && o.refund.bankConfirmed);

  await db.db.query("select set_config('app.open_payer_id',$1,true)", [o.payerId]);
  for (const [doc, kind] of [
    [o.advanceId, 'prepayment'],
    [o.refund.documentId, 'refund'],
  ]) {
    await db.one(
      `insert into games.open_share_documents(tenant_id,id,order_id,payer_id,kind) values($1,$2,$3,$4,$5)`,
      [db.tenant, doc, o.payment.orderId, o.payerId, kind],
    );
  }
  await saveOrder(db, tx, o);
  if (topUp) {
    requireSale(settledTopUp(tx, o));
    return;
  }
  requireSale(a.kind === 'seat');
  const entry = s.apps.find((x) => x.id === a.applicationId);
  requireSale(entry?.state === 'pending' && entry.playerId === o.payerId && entry.seat === a.seat);
  await db.app(s.r, { ...entry, state: 'left', revision: entry.revision + 1 });
  changeSeat(s, a.seat);
}
async function reconcile(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  key: string,
  work: Work,
) {
  const p = principal.parse(worker);
  const authorize = async () => {
    requireSale((await options.authorizeWorker(p)) === true, 'FORBIDDEN');
    if (work.op === 'lateTopUpRefund')
      requireSale(
        (await options.authorizeLateTopUpRefund?.(p, id.parse(gameId), id.parse(work.orderId))) ===
          true,
        'FORBIDDEN',
      );
    if (work.op === 'lateInviteRefund')
      requireSale(
        (await options.authorizeLateInviteRefund?.(p, id.parse(gameId), id.parse(work.orderId))) ===
          true,
        'FORBIDDEN',
      );
  };
  await authorize();
  const orderId = work.op === 'expireInvites' ? null : id.parse(work.orderId);
  const cmd = command('open.' + work.op, key, [id.parse(gameId), orderId ?? '']);
  // Read the original trusted test journal outside the DB lock. Re-lock and check
  // the exact evidence against the current owner and revision before recording it.
  const requireRefundGrant = async (result: object) => {
    if (work.op === 'refund' && 'cancelled' in result && result.cancelled === true)
      await assertCancellation(options, p, gameId);
  };
  const original = orderId
    ? await inStore(options, p, async (db) => {
        const prior = await db.prior(cmd);
        if (prior) return { prior };
        const row = await queryOne<{ snapshot: { order: PersonalOrder }; cancelled: boolean }>(
          db.db,
          `
 select t.snapshot, (g.lifecycle_state='CANCELLED' or exists (
   select 1 from games.open_rosters r
   where r.tenant_id=o.tenant_id and r.game_id=o.game_id and r.state='cancelled'
 )) cancelled
 from games.open_attempts t
 join games.open_share_orders o on o.tenant_id=t.tenant_id and o.id=t.order_id
 join games.games g on g.tenant_id=o.tenant_id and g.id=o.game_id
 where o.tenant_id=$1 and o.game_id=$2 and o.id=$3 and g.station_id=$4`,
          [p.tenantId, gameId, orderId, p.stationId],
        );
        requireSale(
          row &&
            row.snapshot.order.payment.orderId === orderId &&
            row.snapshot.order.payment.tenantId === p.tenantId,
          'FORBIDDEN',
        );
        return { order: row.snapshot.order, cancelled: row.cancelled };
      })
    : null;
  if (original?.prior) {
    await requireRefundGrant(original.prior);
    await authorize();
    return original.prior;
  }
  const payment =
    work.op === 'observe' && original?.order
      ? await work.read(structuredClone(original.order.payment))
      : null;
  if (work.op === 'refund') requireSale(original?.order?.assignment.kind === 'seat');
  // D06 keeps the original departure reason even if the whole game is later cancelled.
  if (
    work.op === 'refund' &&
    original?.order &&
    (original.cancelled !== false || original.order.detached !== 'leave')
  )
    await assertCancellation(options, p, gameId);
  const delayed = work.op === 'lateInviteRefund' || work.op === 'lateTopUpRefund';
  if (delayed) {
    requireSale(
      original?.order?.assignment.kind === (work.op === 'lateTopUpRefund' ? 'topup' : 'seat') &&
        original?.cancelled === false &&
        original.order?.detached === 'late' &&
        original.order.paymentStatus === 'captured' &&
        !original.order.refund,
    );
    await authorize();
  }
  const late = delayed && original?.order ? await work.read(structuredClone(original.order)) : null;
  const documents =
    work.op === 'refund' && original?.order
      ? await work.read(structuredClone(original.order))
      : late;
  return inStore(options, p, async (db) => {
    const prior = await db.prior(cmd);
    await authorize();
    if (prior) {
      await requireRefundGrant(prior);
      return prior;
    }
    const b = await db.lock({ gameId });
    const s = await db.load(gameId, b);
    const tx = openLedger(db, s, await db.now());
    const actor: Actor = {
      actorId: p.actorId,
      tenantId: p.tenantId,
      correlationId: uuid(),
      audience: 'internal',
    };
    let changed: boolean;
    let count = 0;
    const order = orderId ? findOrder(tx.book, orderId) : null;
    if (work.op === 'expireInvites') {
      for (const a of s.apps) {
        if (a.state !== 'invited' || !a.expiresAt || a.expiresAt.getTime() > tx.now) continue;
        requireSale(
          a.seat &&
            !tx.book.orders.some(
              (o) => o.assignment.kind === 'seat' && o.assignment.applicationId === a.id,
            ),
        );
        await db.app(s.r, { ...a, state: 'expired', expiresAt: null, revision: a.revision + 1 });
        changeSeat(s, a.seat);
        count++;
      }
      changed = count > 0;
    } else if (order && payment) {
      changed = await recordObservation(db, s, tx, actor, order, payment);
    } else if (order && documents) {
      const capture = late?.capture;
      if (delayed) requireSale(capture && !tx.book.cancelled);
      if (tx.book.cancelled) await assertCancellation(options, p, gameId);
      await refund(db, s, tx, actor, order, documents, capture, work.op === 'lateTopUpRefund');
      changed = true;
    } else throw Error('MISSING_JOURNAL_OBSERVATION');
    if (changed) {
      const status = state(tx, s);
      await db.bump(s.r, status);
    }
    const result = {
      gameId,
      rosterVersion: s.r.revision + Number(changed),
      changed,
      requiresReview: tx.book.cancelled
        ? unfinished(tx, actor).length > 0
        : state(tx, s) === 'reconciling',
      ...(tx.book.cancelled ? { cancelled: true } : {}),
      ...(order ? { orderId, paymentStatus: storedStatus(order) } : { expired: count }),
    };
    if (changed) await db.record(cmd, gameId, result.rosterVersion, result, actor.correlationId);
    await requireRefundGrant(result);
    await authorize();
    return result;
  });
}
export function observeOpenSeat(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  orderId: string,
  key: string,
  read: (payment: PaymentOrder) => Promise<AlfaAttempt>,
) {
  return reconcile(options, worker, gameId, key, { op: 'observe', orderId, read });
}
export function expireOpenInvites(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  key: string,
) {
  return reconcile(options, worker, gameId, key, { op: 'expireInvites' });
}
export function refundOpenSeat(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  orderId: string,
  key: string,
  read: (order: PersonalOrder) => Promise<RefundObservation>,
) {
  return reconcile(options, worker, gameId, key, { op: 'refund', orderId, read });
}

export function refundLateInvite(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  orderId: string,
  key: string,
  read: (order: PersonalOrder) => Promise<LateObservation>,
) {
  return reconcile(options, worker, gameId, key, { op: 'lateInviteRefund', orderId, read });
}

// Records already verified facts only. No charge, refund request or automatic cancellation.
export function recordLateTopUpRefund(
  options: OpenOptions,
  worker: Principal,
  gameId: string,
  orderId: string,
  key: string,
  read: (order: PersonalOrder) => Promise<LateObservation>,
) {
  return reconcile(options, worker, gameId, key, { op: 'lateTopUpRefund', orderId, read });
}
