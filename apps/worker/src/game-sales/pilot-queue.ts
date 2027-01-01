import { isDeepStrictEqual } from 'node:util';
import { queryOne, withTenantTransaction } from '@phub/database';
import type { Pool, PoolClient } from 'pg';
import { verifiedPilotConfirmation, type PilotRecovery } from '../game-sale-pilot-recovery.js';
import {
  runGameSalePilotCycle,
  type PilotCycle,
  type PilotCycleScope,
  type PilotProgress,
  type PilotProgressJob,
} from './pilot-cycle.js';
import { readSource, type Source, type Work } from './pilot-queue-source.js';

type Guard = Parameters<PilotProgress['claim']>[2];
type Booking = Parameters<PilotRecovery['readCapture']>[0];
type Job = PilotProgressJob | Booking;
type Lease = { leaseId: string; delivery: number; until: Date };
type Decision =
  Parameters<PilotProgress['recordIfCurrent']>[2] | { disposition: 'applied'; proofId: null };

// Owners must use this transaction for their idempotent L11/L12 writes.
// No new provider or broker calls are made while the row is locked.
export interface QueueOwners {
  readOriginal: PilotProgress['readOriginal'];
  confirmOnce(db: PoolClient, job: Booking): Promise<unknown>;
  projectOnce(db: PoolClient, ...args: Parameters<PilotRecovery['projectOnce']>): Promise<boolean>;
}
function envelope(s: PilotCycleScope, kind: Work, row: Source, lease: Lease) {
  const {
    tenantId,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    acquiringRouteId,
    environment,
  } = s;
  const { eventId, attemptId, orderId, orderVersion, amountMinor, refundId, refundVersion, state } =
    row;
  const { delivery, leaseId } = lease;
  const item = {
    tenantId,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    acquiringRouteId,
    environment,
    schemaVersion: 1,
    eventId,
    attemptId,
    orderId,
    orderVersion,
    amountMinor,
    currency: 'RUB',
    delivery,
    leaseId,
  };
  if (kind === 'booking')
    return {
      ...item,
      bookingId: row.bookingId,
      payerId: row.payerId,
      gameId: row.gameId,
      intervalId: row.intervalId,
    };
  return {
    ...item,
    kind,
    refundId,
    refundVersion,
    state,
    stationId: s.stationId,
    merchantId: s.merchantId,
    leaseUntil: lease.until.toISOString(),
  };
}

export async function audit(
  db: PoolClient,
  s: PilotCycleScope,
  kind: Work,
  id: string,
  delivery: number,
  state: string,
) {
  await db.query(
    `insert into audit.audit_log
 (tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,$2,'gameSaleDelivery','game_sale_delivery',$3,'success',$4,$5)`,
    [s.tenantId, s.actorId, id, s.correlationId, { kind, delivery, state }],
  );
}

export function transaction<T>(
  pool: Pool,
  s: PilotCycleScope,
  guard: Guard,
  work: (db: PoolClient) => Promise<T>,
) {
  guard.assertCurrent();
  return withTenantTransaction(pool, s.tenantId, async (db) => {
    guard.assertCurrent();
    await db.query("set local lock_timeout='800ms'");
    await db.query("set local statement_timeout='2s'");
    guard.assertCurrent();
    const result = await work(db);
    guard.assertCurrent();
    return result;
  });
}

export function claim(
  pool: Pool,
  s: PilotCycleScope,
  kind: Work,
  guard: Guard,
  localOwners = false,
) {
  return transaction(pool, s, guard, async (db) => {
    // Re-read under a fresh statement snapshot after acquiring the order lock.
    const candidate = await readSource(db, s, kind, undefined, localOwners);
    if (!candidate) return null;
    const source = await readSource(db, s, kind, candidate.eventId, localOwners);
    if (!source || !isDeepStrictEqual(candidate, source)) return null;
    guard.assertCurrent();
    const lease = await queryOne<Lease>(
      db,
      `
    insert into games.sale_delivery as d
     (tenant_id,event_id,kind,order_id,attempt_id,refund_id,order_revision,
       lease_id,grant_id,actor_id,delivery,available_at,state)
    select $1,$2,$3,$4,$5,$6,$7,gen_random_uuid(),$8,$9,$11,
     least(clock_timestamp()+interval '15 seconds',$10::timestamptz),'leased'
     where clock_timestamp()<$10::timestamptz
    on conflict (tenant_id,event_id) do update set
     lease_id=excluded.lease_id,grant_id=excluded.grant_id,actor_id=excluded.actor_id,
     order_revision=excluded.order_revision,delivery=d.delivery+1,available_at=excluded.available_at,state='leased'
    where d.kind=excluded.kind and d.order_id=excluded.order_id and d.attempt_id=excluded.attempt_id
     and d.refund_id is not distinct from excluded.refund_id and d.available_at<=clock_timestamp()
     and d.state in ('leased','deferred')
    returning lease_id "leaseId",delivery,available_at until`,
      [
        s.tenantId,
        source.eventId,
        kind,
        source.orderId,
        source.attemptId,
        source.refundId,
        source.orderVersion,
        s.grantId,
        s.actorId,
        s.expiresAt,
        (source.priorDelivery ?? 0) + 1,
      ],
    );
    if (!lease) return null;
    await audit(db, s, kind, source.eventId, lease.delivery, 'leased');
    return { job: envelope(s, kind, source, lease), source, until: lease.until };
  });
}

class LostLease extends Error {}
class InvalidConfirmation extends Error {}
type Locked = { state: string; proofId: string | null; active: boolean } & Lease;
async function withLease<T>(
  pool: Pool,
  s: PilotCycleScope,
  job: Job,
  guard: Guard,
  action: (db: PoolClient, row: Source) => Promise<T>,
  decision?: Decision,
) {
  const kind = 'kind' in job ? job.kind : 'booking';
  return transaction(pool, s, guard, async (db) => {
    const args = [
      s.tenantId,
      job.eventId,
      job.leaseId,
      s.grantId,
      s.actorId,
      job.orderVersion,
      job.orderId,
      job.attemptId,
      kind,
      'refundId' in job ? job.refundId : null,
      job.delivery,
    ];
    const row = await readSource(db, s, kind, job.eventId);
    if (!row) throw new LostLease();
    const lease = await queryOne<Locked>(
      db,
      `
    select lease_id "leaseId",delivery,available_at until,state,proof_id "proofId",
     available_at>clock_timestamp() active from games.sale_delivery
    where tenant_id=$1 and event_id=$2 and lease_id=$3 and grant_id=$4 and actor_id=$5 and order_revision=$6
     and order_id=$7 and attempt_id=$8 and kind=$9 and refund_id is not distinct from $10::uuid and delivery=$11
    for update`,
      args,
    );
    if (!lease) throw new LostLease();
    if (lease.state !== 'leased') {
      // Replaying the same ack consumes no further work. A deferred lease
      // cannot acknowledge the next delivery, even with the same event id.
      if (decision && lease.state === decision.disposition && lease.proofId === decision.proofId)
        return { state: 'duplicate' as const };
      throw new LostLease();
    }
    if (!lease.active || !isDeepStrictEqual(envelope(s, kind, row, lease), job))
      throw new LostLease();
    guard.assertCurrent();
    const value = await action(db, row);
    if (decision) {
      await audit(db, s, kind, job.eventId, lease.delivery, decision.disposition);
      const saved = await db.query(
        `
      update games.sale_delivery set state=$4,proof_id=$5,
       available_at=case when $4='deferred' then clock_timestamp()+make_interval(secs=>least(300,5*(1<<least(6,delivery-1))))
         else available_at end
      where tenant_id=$1 and event_id=$2 and lease_id=$3 and state='leased' and available_at>clock_timestamp()`,
        [s.tenantId, job.eventId, job.leaseId, decision.disposition, decision.proofId],
      );
      if (saved.rowCount !== 1) throw new LostLease();
    } else {
      const check = await db.query(
        `select 1 from games.sale_delivery
        where tenant_id=$1 and event_id=$2 and lease_id=$3 and state='leased' and available_at>clock_timestamp()`,
        [s.tenantId, job.eventId, job.leaseId],
      );
      if (check.rowCount !== 1) throw new LostLease();
    }
    return { state: 'applied' as const, value };
  });
}

async function finish(pool: Pool, s: PilotCycleScope, job: Job, guard: Guard, decision: Decision) {
  try {
    return (await withLease(pool, s, job, guard, () => Promise.resolve(undefined), decision)).state;
  } catch (error) {
    if (error instanceof LostLease) return 'stale' as const;
    throw error;
  }
}

export function runPostgresGameSalePilotCycle(
  options: Omit<PilotCycle, 'progress' | 'recovery'>,
  pool: Pool,
  owners: QueueOwners,
) {
  // Keep the scope validated by the cycle. No handler can supply a booking
  // or select a tenant. Each tick owns exactly one booking context.
  let booking: { scope: PilotCycleScope; guard: Guard } | undefined;
  async function locked<T>(job: Booking, work: (db: PoolClient, row: Source) => Promise<T>) {
    if (!booking) throw new LostLease();
    const result = await withLease(pool, booking.scope, job, booking.guard, work);
    if (result.state !== 'applied') throw new LostLease();
    return result.value;
  }
  return runGameSalePilotCycle({
    ...options,
    progress: {
      claim: async (s, kind, g) => (await claim(pool, s, kind, g))?.job ?? null,
      readOriginal: (s, job, g) => owners.readOriginal(s, job, g),
      recordIfCurrent: (s, job, d, g) => finish(pool, s, job, g, d),
    },
    recovery: {
      environment: 'test',
      claim(scope, guard) {
        booking = { scope, guard };
        return claim(pool, scope, 'booking', guard).then((r) => r?.job ?? null);
      },
      readCapture(job) {
        return locked(job, (_db, row) => {
          const { leaseId, delivery, ...source } = job;
          return Promise.resolve({
            ...source,
            status: 'captured',
            verified: row.safeCapture === true && delivery <= 8 && !!leaseId,
          });
        });
      },
      async confirmOnce(job) {
        try {
          return await locked(job, async (db, row) => {
            if (!row.safeCapture) throw new LostLease();
            const result = verifiedPilotConfirmation(job, await owners.confirmOnce(db, job));
            if (!result) throw new InvalidConfirmation();
            return result;
          });
        } catch (error) {
          // A malformed owner response is reviewed only after rolling back.
          if (error instanceof InvalidConfirmation) return null;
          throw error;
        }
      },
      projectOnce(confirmed, job) {
        return locked(job, async (db, row) => {
          if (!row.safeCapture || (await owners.projectOnce(db, confirmed, job)) !== true)
            throw new LostLease();
          return true;
        });
      },
      async finish(job, disposition, g) {
        if (!booking) return false;
        return (
          (await finish(pool, booking.scope, job, g, { disposition, proofId: null })) !== 'stale'
        );
      },
    },
  });
}
