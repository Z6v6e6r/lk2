import { randomUUID as uuid } from 'node:crypto';
import { command, requireSale, type Actor } from '../local-orders/order.js';
import {
  declineOffer,
  findOrder,
  inspectGame,
  leaveShare,
  type LockedBook,
  type PersonalOrder,
} from '../share-settlement/ledger.js';
import type { Mutation } from './contract.js';
import { active, charge, openLedger, proof, state, storedStatus, view } from './book.js';
import type { Application, Loaded, Store } from './store.js';

export function changeSeat(s: Loaded, seat: number) {
  s.r.seatVersions[seat - 1] = s.r.seatVersions[seat - 1]! + 1;
}
export async function saveOrder(db: Store, tx: LockedBook, o: PersonalOrder) {
  const { orderId } = o.payment;
  const documents = tx.book.documents.filter((d) => d.orderId === orderId);
  await db.one(
    `update games.open_share_orders set state=$3,revision=revision+1 where tenant_id=$1 and id=$2 and game_id=$4`,
    [db.tenant, orderId, storedStatus(o), tx.book.terms.gameId],
  );
  await db.one(
    // Preserve the original invitation deadline across observations and reconciliation.
    `update games.open_attempts set snapshot=snapshot || $3::jsonb,bank_id=$4,payment_revision=$5,detached=$6 where tenant_id=$1 and order_id=$2 and attempt_id=$7`,
    [
      db.tenant,
      orderId,
      { order: o, offerId: tx.book.offerId, documents },
      o.bankId,
      o.paymentRevision,
      o.detached,
      o.payment.attemptId,
    ],
  );
}
function fresh(playerId: string, seat: number | null): Application {
  return {
    id: uuid(),
    playerId,
    seat,
    revision: 1,
    state: seat === null ? 'queued' : 'pending',
    position: null,
    expiresAt: null,
    coveredBy: null,
  };
}
async function advanceQueue(db: Store, s: Loaded, a: Application) {
  requireSale(a.state === 'queued' && a.position);
  for (const other of s.apps.filter((o) => o.state === 'queued' && o.position! > a.position!)) {
    await db.app(s.r, { ...other, position: other.position! - 1, revision: other.revision + 1 });
  }
}
async function leave(db: Store, s: Loaded, tx: LockedBook, actor: Actor, applicationId: string) {
  const { r, apps } = s;
  const a = apps.find((x) => x.id === applicationId && x.playerId === actor.actorId && active(x));
  requireSale(a, 'FORBIDDEN');
  if (a.state === 'paid') {
    const order = tx.book.orders.find(
      (o) => o.assignment.kind === 'seat' && o.assignment.applicationId === a.id,
    );
    requireSale(order && !order.detached);
    leaveShare(tx, actor, order.payment.orderId, r.revision);
    // A departure is a request. The claim is fenced until the original settlement owner
    // has supplied both the verified refund and separate documents.
    await saveOrder(db, tx, order);
    await db.app(r, { ...a, state: 'pending', revision: a.revision + 1 });
  } else {
    requireSale(
      a.state === 'queued' || a.state === 'invited' || a.state === 'held',
      'SALE_PAYMENT_UNRESOLVED',
    );
    requireSale(
      !tx.book.orders.some(
        (o) =>
          o.assignment.kind === 'seat' &&
          o.assignment.applicationId === a.id &&
          o.paymentStatus !== 'declined',
      ),
    );
    await db.app(r, {
      ...a,
      state: 'left',
      position: null,
      expiresAt: null,
      revision: a.revision + 1,
    });
    if (a.state === 'queued') await advanceQueue(db, s, a);
  }
  if (a.seat) changeSeat(s, a.seat);
}

async function apply(db: Store, s: Loaded, tx: LockedBook, actor: Actor, key: string, c: Mutation) {
  const { r, b, apps } = s;
  const current = state(tx, s);
  if (c.op === 'create') {
    requireSale(
      b.organizerId === actor.actorId &&
        b.quoteId === c.body.quoteId &&
        b.state === 'held' &&
        tx.now < b.holdExpiresAt.getTime(),
    );
    return charge(db, s, tx, actor, key, c.body, fresh(actor.actorId, 1));
  }
  requireSale(c.body.expectedVersion === r.revision);
  requireSale(!tx.book.cancelled);
  if (c.op === 'leave') return leave(db, s, tx, actor, c.body.applicationId);
  requireSale(b.state === 'confirmed' && r.scheduled);
  if (c.op === 'acceptTopUp' || c.op === 'declineTopUp') {
    requireSale(b.organizerId === actor.actorId, 'FORBIDDEN');
    requireSale(current === 'topup');
    if (c.op === 'acceptTopUp') return charge(db, s, tx, actor, key, c.body, null);
    const d = inspectGame(tx.book, tx.now);
    requireSale(d.state === 'offer' && d.offer.offerId === c.body.offerId);
    declineOffer(tx, actor, d.offer);
    return;
  }
  requireSale(
    tx.now < r.closesAt.getTime() && (current === 'recruiting' || current === 'confirmed'),
  );
  const queue = apps.filter((a) => a.state === 'queued');
  const vacant = (seat: number) => !apps.some((a) => active(a) && a.seat === seat);
  if (c.op === 'invite') {
    const a = queue[0];
    requireSale(
      current === 'recruiting' &&
        a?.position === 1 &&
        a.id === c.body.applicationId &&
        vacant(c.body.seat),
    );
    await proof(db, s, tx);
    const now = await db.now();
    requireSale(now < r.closesAt.getTime());
    const expiresAt = new Date(Math.min(now + 300_000, r.closesAt.getTime()));
    await db.app(r, {
      ...a,
      state: 'invited',
      position: null,
      seat: c.body.seat,
      revision: a.revision + 1,
      expiresAt,
    });
    changeSeat(s, c.body.seat);
    return advanceQueue(db, s, a);
  }
  if (c.op === 'acceptInvite') {
    const a = apps.find((x) => x.id === c.body.applicationId && x.playerId === actor.actorId);
    requireSale(
      current === 'recruiting' &&
        a?.state === 'invited' &&
        a.seat &&
        a.expiresAt &&
        tx.now < a.expiresAt.getTime(),
    );
    changeSeat(s, a.seat);
    return charge(db, s, tx, actor, key, c.body, { ...a, revision: a.revision + 1 });
  }
  requireSale(!apps.some((a) => active(a) && a.playerId === actor.actorId));
  if (c.body.action === 'queue') {
    requireSale(queue.length > 0 || ![1, 2, 3, 4].some(vacant));
    await proof(db, s, tx);
    return db.app(r, { ...fresh(actor.actorId, null), position: queue.length + 1 });
  }
  requireSale(current === 'recruiting' && !queue.length && vacant(c.body.seat));
  changeSeat(s, c.body.seat);
  return charge(db, s, tx, actor, key, c.body, fresh(actor.actorId, c.body.seat));
}
export async function execute(db: Store, c: Mutation, key: string, correlationId: string) {
  const isDesk = c.op === 'invite';
  if (!isDesk) await db.active();
  const receipt = command('open.' + c.op, key, [JSON.stringify(c)]);
  const original = await db.prior(receipt);
  if (original) return original;
  const b = await db.lock(c.op === 'create' ? { holdId: c.body.holdId } : c);
  const gameId = c.op === 'create' ? uuid() : c.gameId;
  if (c.op === 'create') {
    requireSale(
      b.organizerId === db.actor.actorId && b.quoteId === c.body.quoteId && b.state === 'held',
    );
    await db.create(b, gameId);
  }
  const s = await db.load(gameId, b);
  const tx = openLedger(db, s, await db.now());
  const actor: Actor = {
    actorId: db.actor.actorId,
    tenantId: db.tenant,
    correlationId,
    audience: 'user',
  };
  await apply(db, s, tx, actor, key, c);
  if (c.op !== 'create') await db.bump(s.r, state(tx, s));
  const saved = await db.load(gameId, b);
  // The refusal receipt is inserted immediately after constructing this first response.
  if (c.op === 'declineTopUp') saved.r.declinedOffer = true;
  const result = view(db, saved, openLedger(db, saved, tx.now), isDesk);
  await db.record(
    receipt,
    gameId,
    saved.r.revision,
    result,
    correlationId,
    c.op === 'invite' ? c.body : undefined,
  );
  if (c.op === 'acceptTopUp') {
    // The voluntary conversion is not accepted until its receipt and outbox
    // have been staged. A delay there cannot extend the organizer's offer.
    const topup = tx.book.orders.find((o) => o.assignment.kind === 'topup');
    requireSale(topup && topup.paymentStatus === 'pending' && topup.payerId === actor.actorId);
    const latest = await proof(db, s, tx);
    const now = await db.now();
    requireSale(
      now < s.r.topupUntil.getTime() && now < Date.parse(topup.expiresAt),
      'SALE_HOLD_EXPIRED',
    );
    requireSale(now < Date.parse(latest.validUntil), 'SALE_PROTECTION_UNVERIFIED');
  }
  return result;
}
export async function readRoster(db: Store, gameId: string, desk: boolean, orderId?: string) {
  if (!desk) await db.active();
  const b = await db.lock({ gameId });
  const s = await db.load(gameId, b);
  const tx = openLedger(db, s, await db.now());
  requireSale(
    desk ||
      b.organizerId === db.actor.actorId ||
      (s.r.state !== 'draft' && b.state === 'confirmed' && s.r.scheduled) ||
      (tx.book.cancelled && s.orders.some((o) => o.payerId === db.actor.actorId)),
    'FORBIDDEN',
  );
  const result = view(db, s, tx, desk);
  if (orderId) {
    requireSale(
      'myOrders' in result && findOrder(tx.book, orderId).payerId === db.actor.actorId,
      'FORBIDDEN',
    );
    const order = result.myOrders.find((o) => o.orderId === orderId);
    requireSale(order, 'FORBIDDEN');
    return order;
  }
  return result;
}
