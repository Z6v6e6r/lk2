import { settledTopUp } from './late-topup.js';
import { randomUUID as uuid } from 'node:crypto';
import { z } from 'zod';
import { command, id, requireSale, type Actor } from '../local-orders/order.js';
import { cancelShares, inspectGame, type LockedBook } from '../share-settlement/ledger.js';
import { unfinished } from '../share-settlement/obligations.js';
import { active, openLedger } from './book.js';
import { changeSeat, saveOrder } from './commands.js';
import { checkMode, principal, type OpenOptions, type Principal } from './contract.js';
import { inStore, type Loaded, type Store } from './store.js';

const page = z.strictObject({
  limit: z.int().min(1).max(50),
  afterGameId: id.optional(),
});

export async function assertCancellation(options: OpenOptions, worker: Principal, gameId: string) {
  requireSale((await options.authorizeCancellation?.(worker, gameId)) === true, 'FORBIDDEN');
}

// The list is only a hint. Re-evaluate the exact D06 book and deadlines under D07 locks.
export function outcome(tx: LockedBook, s: Loaded) {
  if (tx.book.cancelled) return 'cancelled';
  if (!s.r.scheduled || s.b.state !== 'confirmed' || tx.now >= s.b.startsAt.getTime())
    return 'review';
  if (tx.now < s.r.closesAt.getTime()) return 'waiting';
  const decision = inspectGame(tx.book, tx.now).state;
  if (decision === 'whole_court' || decision === 'complete') return 'complete';
  // A consent already taken with an uncertain bank result is not an expired offer.
  // Never cancel when outstanding claims might make up the whole game.
  const possible = tx.book.orders.filter((o) => !o.detached && o.paymentStatus !== 'declined');
  if (
    tx.book.orders.some(
      (o) =>
        o.assignment.kind === 'topup' && o.paymentStatus !== 'declined' && !settledTopUp(tx, o),
    ) ||
    possible.length >= 4
  )
    return 'review';
  if (s.r.declinedOffer || decision === 'cancel_and_refund') return 'cancelled';
  if (decision === 'reconcile' && tx.now >= s.r.topupUntil.getTime()) return 'cancelled';
  return 'waiting';
}

async function cancel(db: Store, s: Loaded, tx: LockedBook, actor: Actor) {
  const { r, b } = s;
  requireSale(
    tx.book.orders.some(
      (o) =>
        o.assignment.kind === 'seat' &&
        !o.detached &&
        o.paymentStatus === 'captured' &&
        o.payerId === b.organizerId,
    ),
  );
  const affected = tx.book.orders.filter((o) => !o.detached && o.paymentStatus !== 'declined');
  cancelShares(tx, actor, r.revision);
  for (const o of affected) {
    const a = o.assignment;
    requireSale(a.kind === 'seat');
    const app = s.apps.find((row) => row.id === a.applicationId);
    requireSale(
      app &&
        app.playerId === o.payerId &&
        app.seat === a.seat &&
        app.state === (o.paymentStatus === 'captured' ? 'paid' : 'pending'),
    );
    await saveOrder(db, tx, o);
    // Retain every original seat claim until its own attempt and documents settle.
    if (app.state === 'paid') {
      await db.app(r, { ...app, state: 'pending', revision: app.revision + 1 });
      changeSeat(s, a.seat);
    }
  }
  for (const a of s.apps.filter(active)) {
    if (a.state !== 'queued' && a.state !== 'held' && a.state !== 'invited') continue;
    requireSale(
      !tx.book.orders.some(
        (o) => o.assignment.kind === 'seat' && o.assignment.applicationId === a.id,
      ),
    );
    await db.app(r, {
      ...a,
      state: 'expired',
      expiresAt: null,
      position: null,
      revision: a.revision + 1,
    });
    if (a.seat) changeSeat(s, a.seat);
  }
  // The physical fence stays occupied even after all refunds. Releasing it has a separate owner.
  await db.one(
    `update games.sale_bookings set state='review',revision=revision+1
    where tenant_id=$1 and id=$2 and state='confirmed'`,
    [db.tenant, b.bookingId],
  );
  await db.one(
    `update games.games set lifecycle_state='CANCELLED',revision=revision+1,
    updated_at=clock_timestamp(),cancelled_at=clock_timestamp(),cancellation_reason_code='OTHER'
    where tenant_id=$1 and id=$2 and booking_id=$3 and lifecycle_state='SCHEDULED'`,
    [db.tenant, r.gameId, b.bookingId],
  );
  await db.bump(r, 'cancelled');
}

async function processOne(options: OpenOptions, p: Principal, gameId: string) {
  const authorize = async () => {
    requireSale((await options.authorizeWorker(p)) === true, 'FORBIDDEN');
    await assertCancellation(options, p, gameId);
  };
  await authorize();
  return inStore(options, p, async (db) => {
    const cmd = command('open.cancelUnderfilled', 'underfill.' + gameId, [p.stationId, gameId]);
    const prior = await db.prior(cmd);
    const b = await db.lock({ gameId });
    const s = await db.load(gameId, b);
    const tx = openLedger(db, s, await db.now());
    const actor: Actor = {
      actorId: p.actorId,
      tenantId: p.tenantId,
      correlationId: uuid(),
      audience: 'internal',
    };
    const status = outcome(tx, s);
    requireSale(!prior || tx.book.cancelled);
    const changed = status === 'cancelled' && !tx.book.cancelled;
    if (changed) await cancel(db, s, tx, actor);
    // A captured but detached top-up is a separate liability. Show only its
    // original document task in review. This grants no refund or cancellation.
    const obligations =
      status === 'cancelled'
        ? unfinished(tx, actor)
        : status === 'review'
          ? unfinished(tx, actor).filter((task) =>
              tx.book.orders.some(
                (o) =>
                  o.assignment.kind === 'topup' &&
                  o.paymentStatus === 'captured' &&
                  o.detached === 'late' &&
                  !o.refund?.documentId &&
                  o.payment.orderId === task.orderId &&
                  o.payment.attemptId === task.attemptId,
              ),
            )
          : [];
    const result = {
      gameId,
      status,
      changed,
      rosterVersion: s.r.revision + Number(changed),
      requiresReview: status === 'review' || obligations.length > 0,
    };
    // Keep payer and attempt IDs out of the outbox and aggregate cancellation receipt.
    if (changed) await db.record(cmd, gameId, result.rosterVersion, result, actor.correlationId);
    await authorize();
    return { ...result, obligations };
  });
}

// Keyset paging, one short transaction per game. An interrupted page can restart at the
// last completed cursor. Return current tasks, never replay a stale list of refund decisions.
export async function runOpenCancellations(
  options: OpenOptions,
  worker: Principal,
  input: z.input<typeof page>,
) {
  checkMode(options);
  const p = principal.parse(worker);
  const { limit, afterGameId } = page.parse(input);
  requireSale(
    typeof options.authorizeCancellation === 'function' &&
      (await options.authorizeWorker(p)) === true,
    'FORBIDDEN',
  );
  const ids = await inStore(options, p, async (db) => {
    const now = new Date(await db.now());
    const rows = await db.db.query<{ gameId: string }>(
      `
      select r.game_id "gameId" from games.open_rosters r
      join games.games g on g.tenant_id=r.tenant_id and g.id=r.game_id and g.booking_id=r.booking_id
      join games.sale_quotes q on q.tenant_id=r.tenant_id and q.id=r.quote_id
      join games.sale_profiles p on p.tenant_id=r.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
      where r.tenant_id=$1 and g.station_id=$2 and q.station_id=$2 and p.environment='test'
        and g.payment_mode='SPLIT' and ($3::uuid is null or r.game_id>$3)
        and (
          (r.state='cancelled' and g.lifecycle_state='CANCELLED' and exists(
            select 1 from games.open_share_orders o where o.tenant_id=r.tenant_id and o.game_id=r.game_id
              and o.state in ('pending','unknown','captured')))
          or (g.lifecycle_state='SCHEDULED' and r.state in ('recruiting','topup','reconciling')
            and r.closes_at <= $4 and (
              r.topup_until <= $4
              or exists(select 1 from games.sale_commands c where c.tenant_id=r.tenant_id and c.aggregate_id=r.game_id
                and c.actor_id=r.organizer_id and c.operation='open.declineTopUp')
              or exists(select 1 from games.open_share_orders o where o.tenant_id=r.tenant_id and o.game_id=r.game_id
                and o.kind='topup' and o.state='declined')
              or exists(select 1 from games.open_share_orders o
                join games.open_attempts a on a.tenant_id=o.tenant_id and a.order_id=o.id and a.payer_id=o.payer_id
                where o.tenant_id=r.tenant_id and o.game_id=r.game_id and o.kind='topup'
                  and o.state='captured' and a.detached='late')
            ))
        )
        order by r.game_id limit $5`,
      [p.tenantId, p.stationId, afterGameId ?? null, now, limit + 1],
    );
    return rows.rows.map((row) => id.parse(row.gameId));
  });
  const cases = [];
  for (const gameId of ids.slice(0, limit)) cases.push(await processOne(options, p, gameId));
  // Processing later games must not expose an earlier case after its grant was revoked.
  await Promise.all(cases.map((item) => assertCancellation(options, p, item.gameId)));
  requireSale((await options.authorizeWorker(p)) === true, 'FORBIDDEN');
  return { cases, nextAfterGameId: ids.length > limit ? ids[limit - 1]! : null };
}
