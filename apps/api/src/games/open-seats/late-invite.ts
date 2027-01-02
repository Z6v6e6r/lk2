import { z } from 'zod';
import { id, requireSale } from '../local-orders/order.js';
import type { PersonalOrder, LockedBook } from '../share-settlement/ledger.js';
import type { Store, Loaded } from './store.js';

export const capture = z.strictObject({
  attemptId: id,
  bankId: id,
  revision: z.int().positive(),
  capturedAt: z.iso.datetime({ offset: true }),
});
export type LateCapture = z.input<typeof capture>;

// A delayed observation alone cannot establish that the bank captured after expiry.
// Require a verified capture timestamp and the exact invitation acceptance under lock.
export async function assertLateInvite(
  db: Store,
  s: Loaded,
  tx: LockedBook,
  o: PersonalOrder,
  evidence: LateCapture,
) {
  const a = o.assignment;
  const fact = capture.parse(evidence);
  const captured = Date.parse(fact.capturedAt);
  const deadline = Date.parse(o.expiresAt);
  requireSale(
    !tx.book.cancelled &&
      s.r.scheduled &&
      s.b.state === 'confirmed' &&
      a.kind === 'seat' &&
      a.participantId === o.payerId &&
      o.payerId !== s.b.organizerId &&
      o.paymentStatus === 'captured' &&
      o.detached === 'late' &&
      !o.refund &&
      fact.attemptId === o.payment.attemptId &&
      fact.bankId === o.bankId &&
      fact.revision === o.paymentRevision &&
      captured >= deadline &&
      captured <= tx.now &&
      deadline <= s.r.closesAt.getTime(),
  );
  const found = await db.db.query<{ inviteUntil: string; quoteUntil: Date }>(
    `
 select t.snapshot->>'acceptedInviteUntil' "inviteUntil",q.expires_at "quoteUntil"
 from games.open_share_orders o
 join games.games g on g.tenant_id=o.tenant_id and g.id=o.game_id and g.station_id=$3
 join games.open_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.payer_id=o.payer_id
 join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.offer_id and q.payer_id=o.payer_id
 join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.game_id
  and c.operation='open.acceptInvite' and c.actor_id=o.payer_id and c.aggregate_version=o.roster_version+1
 where o.tenant_id=$1 and o.game_id=$2 and o.id=$4 and o.payer_id=$5 and o.application_id=$6 and o.seat=$7
 and t.attempt_id=$8 and t.bank_id=$9 and t.payment_revision=$10 and t.detached='late'
 and q.interval_id=$11 and o.state='captured' and o.kind='seat'
 and t.snapshot->>'acceptedInviteUntil' is not null
 for share of t,q`,
    [
      db.tenant,
      s.r.gameId,
      db.actor.stationId,
      o.payment.orderId,
      o.payerId,
      a.applicationId,
      a.seat,
      fact.attemptId,
      fact.bankId,
      fact.revision,
      s.b.intervalId,
    ],
  );
  const row = found.rows[0];
  requireSale(
    row &&
      found.rows.length === 1 &&
      deadline ===
        Math.min(Date.parse(row.inviteUntil), row.quoteUntil.getTime(), s.r.closesAt.getTime()),
  );
}
