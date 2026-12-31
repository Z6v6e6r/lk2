import { createHash } from 'node:crypto';
import { queryOne } from '@phub/database';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  reviewLocalStatement,
  runPilotSteps,
  type Guard,
  type PilotOptions,
  type PilotCycleScope,
} from './pilot-cycle.js';
import { audit, claim, transaction } from './pilot-queue.js';
import type { Work } from './pilot-queue-source.js';
import { supervise } from './pilot-worker.js';
import { TariffStatementReader, type LocalStatementReader } from './statement-review.js';
import type { LocalFeeSource } from './fee-review.js';

export { reviewLocalStatement };
export type { LocalStatementReader } from './statement-review.js';
export type { LocalFeeSource, FeeTariff } from './fee-review.js';

export function reviewLocalStatementWithTariff(
  options: PilotOptions,
  pool: Pool,
  reader: LocalStatementReader,
  source: LocalFeeSource | null,
) {
  return reviewLocalStatement(options, pool, new TariffStatementReader(reader, source));
}

type Key = Readonly<{ tenantId: string; orderId: string; attemptId: string }>;
type Target = Key & Readonly<{ refundId: string; amountMinor: number; refundVersion: number }>;
type Instruction = Readonly<
  {
    key: string;
    refundId: string;
  } & (
    | { action: 'verify'; body: { expectedVersion: number; evidenceId: string } }
    | { action: 'close'; body: { expectedVersion: number } }
  )
>;

// Only the test composition root supplies L08/L11/L15. Each owner must check
// guard.assertCurrent() in its own authorization hook, including after I/O.
// No register, capture, claim, record or refund submission method is exposed.
export interface LocalSaleOwners {
  reconcilePayment(key: Key, guard: Guard): Promise<unknown>;
  confirmGame(
    actor: Readonly<{
      tenantId: string;
      actorId: string;
      stationId: string;
      courtId: string;
      correlationId: string;
      audience: 'worker';
    }>,
    key: string,
    command: Readonly<{
      action: 'confirm';
      holdId: string;
      gameId: string;
      orderId: string;
      expectedGameVersion: 1;
      expectedOrderVersion: number;
    }>,
    guard: Guard,
  ): Promise<unknown>;
  refundEvidence?(target: Target, guard: Guard): Promise<string | null>;
  verifyRefund?(command: Instruction, guard: Guard): Promise<unknown>;
}
type Lease = NonNullable<Awaited<ReturnType<typeof claim>>>;
type Status = 'observed' | 'closed' | 'applied' | 'review' | 'deferred';
type Result = { status: Status; proofId: string | null };
const digest = (key: string) => createHash('sha256').update(key).digest('hex');
const id = z.uuid();
const review: Result = { status: 'review', proofId: null };
const wait: Result = { status: 'deferred', proofId: null };

// Owners commit independently. Only the canonical order, attempt and command
// journal can acknowledge that transition. The callback result alone is not
// evidence. Re-read all links before consuming the ORIGINAL lease.
async function paymentProof(
  db: PoolClient,
  s: PilotCycleScope,
  { source: r }: Lease,
  status: string,
) {
  return queryOne<{ proofId: string }>(
    db,
    `
    select c.event_id "proofId" from games.sale_orders o
    join games.sale_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.id=$3
    join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id
      and c.aggregate_version=o.revision and c.operation='observeGameSaleAttempt' and c.actor_id=$7
    join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
      and a.resource_type='game_sale_attempt' and a.resource_id=t.id and a.result='success'
    where o.tenant_id=$1 and o.id=$2 and o.revision=$4 and o.amount_minor=$5 and t.amount_minor=o.amount_minor
      and t.merchant_reference=t.id and t.state=$6 and a.new_value->>'paymentStatus'=t.state
      and a.new_value->>'attemptId'=t.id::text and
       ((t.state='captured' and o.captured_minor=o.amount_minor)
        or (t.state='declined' and o.captured_minor=0 and a.new_value->>'finalDeclineEvidence' is not null))
    for update of o,t`,
    [s.tenantId, r.orderId, r.attemptId, r.orderVersion + 1, r.amountMinor, status, s.actorId],
  );
}
async function gameProof(db: PoolClient, s: PilotCycleScope, { source: r }: Lease) {
  return queryOne(
    db,
    `
    select g.id from games.sale_orders o
    join games.sale_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.id=$3
    join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id and b.id=$5
    join games.games g on g.tenant_id=o.tenant_id and g.id=o.game_id and g.id=$6 and g.booking_id=b.id
    join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=g.id
      and c.aggregate_version=g.revision and c.operation='localGame.confirm' and c.key_digest=$7 and c.actor_id=$8
    join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
      and a.resource_type='local_game' and a.resource_id=g.id and a.result='success'
    where o.tenant_id=$1 and o.id=$2 and o.revision=$4 and t.state='captured'
      and o.captured_minor=o.amount_minor and o.refunded_minor=0 and o.refund_reserved_minor=0
      and b.state='confirmed' and g.lifecycle_state='SCHEDULED' and g.revision=2
      and a.new_value @> jsonb_build_object('gameId',g.id,'version',2,'state','SCHEDULED')
    for update of o,t,b,g`,
    [
      s.tenantId,
      r.orderId,
      r.attemptId,
      r.orderVersion,
      r.bookingId,
      r.gameId,
      digest(r.eventId),
      s.actorId,
    ],
  );
}
async function refundProof(
  db: PoolClient,
  s: PilotCycleScope,
  { source: r }: Lease,
  evidence: string | null,
) {
  return queryOne<{ proofId: string }>(
    db,
    `
    select c.event_id "proofId" from games.sale_orders o
    join games.sale_refunds f on f.tenant_id=o.tenant_id and f.order_id=o.id and f.id=$3
    join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=f.id
      and c.aggregate_version=f.revision and c.operation=$7 and c.key_digest=$8
    join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
      and a.resource_type='game_sale_refund' and a.resource_id=f.id and a.result='success'
    where o.tenant_id=$1 and o.id=$2 and f.attempt_id=$4 and f.revision=$5 and f.amount_minor=$6
      and f.state='confirmed' and a.new_value->>'bankStatus'='confirmed'
      and f.verified_by<>f.recorded_by and f.verified_evidence_id<>f.recorded_evidence_id
      and ($9::uuid is null or (f.verified_evidence_id=$9 and c.actor_id=f.verified_by))
      and o.revision=$10
    for update of o,f`,
    [
      s.tenantId,
      r.orderId,
      r.refundId,
      r.attemptId,
      (r.refundVersion ?? 0) + 1,
      r.amountMinor,
      evidence ? 'verifyGameSaleRefund' : 'closeGameSaleRefund',
      digest(r.eventId),
      evidence,
      // Closing only increments the refund revision, not the order's balance version.
      evidence ? r.orderVersion + 1 : r.orderVersion,
    ],
  );
}

type Readback = (db: PoolClient) => Promise<Result>;
async function execute(
  owners: LocalSaleOwners,
  s: PilotCycleScope,
  kind: Work,
  lease: Lease,
  guard: Guard,
): Promise<Readback> {
  const { job, source: r } = lease;
  const { tenantId, actorId, stationId, correlationId } = s;
  const {
    orderId,
    attemptId,
    eventId,
    holdId,
    courtId,
    gameId,
    refundId,
    refundVersion,
    amountMinor,
  } = r;
  guard.assertCurrent();
  if (job.delivery > 8) return () => Promise.resolve(review);
  if (kind === 'payment') {
    const res = z
      .object({
        attemptId: z.literal(attemptId),
        orderId: z.literal(orderId),
        paymentStatus: z.string(),
        requiresReconciliation: z.boolean(),
      })
      .safeParse(
        await owners.reconcilePayment(Object.freeze({ tenantId, orderId, attemptId }), guard),
      );
    if (!res.success) return () => Promise.resolve(review);
    const { paymentStatus, requiresReconciliation } = res.data;
    if (requiresReconciliation || !['captured', 'declined'].includes(paymentStatus))
      return () => Promise.resolve(wait);
    return async (db) => {
      const proof = await paymentProof(db, s, lease, paymentStatus);
      return proof ? { status: 'observed', proofId: proof.proofId } : review;
    };
  }
  if (kind === 'booking') {
    if (r.safeCapture !== true || r.state !== 'captured') return () => Promise.resolve(review);
    const result = await owners.confirmGame(
      Object.freeze({ tenantId, actorId, stationId, courtId, correlationId, audience: 'worker' }),
      eventId,
      Object.freeze({
        action: 'confirm',
        holdId,
        gameId,
        orderId,
        expectedGameVersion: 1,
        expectedOrderVersion: r.orderVersion,
      }),
      guard,
    );
    if (
      !z
        .strictObject({
          gameId: z.literal(gameId),
          state: z.literal('SCHEDULED'),
          version: z.literal(2),
        })
        .safeParse(result).success
    )
      return () => Promise.resolve(review);
    return async (db) =>
      (await gameProof(db, s, lease)) ? { status: 'applied', proofId: null } : review;
  }
  if (!refundId || !refundVersion || !owners.verifyRefund) return () => Promise.resolve(wait);
  const close = r.state === 'confirmed';
  const proof = close
    ? null
    : await owners.refundEvidence?.(
        Object.freeze({ tenantId, orderId, attemptId, refundId, amountMinor, refundVersion }),
        guard,
      );
  guard.assertCurrent();
  if (!close && !id.safeParse(proof).success) return () => Promise.resolve(wait);
  const body = { expectedVersion: refundVersion };
  const command: Instruction = close
    ? { action: 'close', refundId, key: eventId, body }
    : { action: 'verify', refundId, key: eventId, body: { ...body, evidenceId: id.parse(proof) } };
  const outcome = z
    .object({
      manualPermit: z.literal(false),
      refund: z.object({
        refundId: z.literal(refundId),
        orderId: z.literal(orderId),
        version: z.literal(refundVersion + 1),
        amountMinor: z.literal(amountMinor),
        currency: z.literal('RUB'),
        status: z.enum(['confirmed', 'pending', 'unknown']),
      }),
    })
    .safeParse(await owners.verifyRefund(command, guard));
  if (!outcome.success) return () => Promise.resolve(review);
  if (outcome.data.refund.status === 'unknown') return () => Promise.resolve(wait);
  if (outcome.data.refund.status !== (close ? 'confirmed' : 'pending'))
    return () => Promise.resolve(review);
  return async (db) => {
    const verified = await refundProof(db, s, lease, proof ?? null);
    return verified ? { status: close ? 'closed' : 'observed', proofId: verified.proofId } : review;
  };
}

async function deliver(
  pool: Pool,
  owners: LocalSaleOwners,
  s: PilotCycleScope,
  kind: Work,
  guard: Guard,
) {
  const lease = await claim(pool, s, kind, guard, true);
  if (!lease) return 'empty' as const;
  const { job, source, until } = lease;
  const current = Object.freeze({
    signal: guard.signal,
    assertCurrent() {
      guard.assertCurrent();
      if (!(Date.now() < until.getTime())) throw new Error('LEASE_EXPIRED');
    },
  });
  let readback: Readback;
  try {
    readback = await execute(owners, s, kind, lease, current);
  } catch {
    readback = () => Promise.resolve(wait);
  }
  current.assertCurrent();
  return transaction(pool, s, current, async (db) => {
    const result = await readback(db);
    const status = result.status === 'deferred' && job.delivery >= 8 ? 'review' : result.status;
    const saved = await db.query(
      `
      update games.sale_delivery set state=$4,proof_id=$5,
       available_at=case when $4='deferred' then clock_timestamp()+make_interval(secs=>least(300,5*(1<<least(6,delivery-1))))
           else available_at end
       where tenant_id=$1 and event_id=$2 and lease_id=$3 and state='leased' and available_at>clock_timestamp()
        and grant_id=$6 and actor_id=$7 and order_revision=$8 and order_id=$9 and attempt_id=$10
        and refund_id is not distinct from $11::uuid and kind=$12 and delivery=$13`,
      [
        s.tenantId,
        job.eventId,
        job.leaseId,
        status === 'closed' ? 'observed' : status,
        result.proofId,
        s.grantId,
        s.actorId,
        job.orderVersion,
        job.orderId,
        job.attemptId,
        source.refundId,
        kind,
        job.delivery,
      ],
    );
    if (saved.rowCount !== 1) return 'lost' as const;
    await audit(db, s, kind, job.eventId, job.delivery, status);
    return status;
  });
}

export function runLocalSaleCycle(options: PilotOptions, pool: Pool, owners: LocalSaleOwners) {
  return runPilotSteps(options, {
    payment: (s, g) => deliver(pool, owners, s, 'payment', g),
    booking: (s, g) => deliver(pool, owners, s, 'booking', g),
    refund: (s, g) => deliver(pool, owners, s, 'refund', g),
  });
}

export function runLocalSaleWorker(
  [options, pool, owners]: Parameters<typeof runLocalSaleCycle>,
  signal: AbortSignal,
  report: (result: Awaited<ReturnType<typeof runLocalSaleCycle>>) => void,
  intervalMs = 1000,
) {
  return supervise(options, signal, report, intervalMs, (bound) =>
    runLocalSaleCycle(bound, pool, owners),
  );
}
