import { randomUUID as uid } from 'node:crypto';
import { Pool } from 'pg';
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { withTenantTransaction } from '@phub/database';
import { runPostgresGameSalePilotCycle, type QueueOwners } from './pilot-queue.js';
import type { PilotCycle, PilotCycleScope } from './pilot-cycle.js';

function ciOnly() {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.APP_ENV !== 'ci' ||
    !process.env.DATABASE_URL
  )
    return;
  const u = new URL(process.env.DATABASE_URL);
  if (
    !['postgresql:', 'postgres:'].includes(u.protocol) ||
    !['127.0.0.1', 'localhost'].includes(u.hostname) ||
    u.port !== '5432' ||
    u.pathname !== '/phub' ||
    u.username !== 'phub' ||
    u.search ||
    u.hash
  )
    throw Error('DISPOSABLE_CI_ONLY');
  return u.toString();
}
const connectionString = ciOnly();

describe.skipIf(!connectionString)('pilot delivery on disposable PostgreSQL 16', () => {
  const pool = new Pool({ connectionString });
  const tenantId = uid(),
    actorId = uid(),
    stationId = uid(),
    courtId = uid(),
    sellerId = uid(),
    sellerProfileId = uid(),
    acquiringRouteId = uid(),
    merchantId = uid(),
    serviceId = uid(),
    intervalId = uid(),
    quoteId = uid(),
    bookingId = uid(),
    gameId = uid(),
    orderId = uid(),
    contactId = uid(),
    attemptId = uid(),
    refundId = uid(),
    proofId = uid();
  const scope: PilotCycleScope = {
    tenantId,
    actorId,
    stationId,
    sellerId,
    sellerProfileId,
    sellerProfileVersion: 1,
    acquiringRouteId,
    merchantId,
    grantId: uid(),
    correlationId: uid(),
    environment: 'test',
    day: '2031-02-01',
    settlementRequired: true,
    expiresAt: new Date(Date.now() + 300000).toISOString(),
  };
  const options: Omit<PilotCycle, 'recovery' | 'progress'> = {
    config: { APP_ENV: 'ci', VIVA_MODE: 'mock' },
    newSalesEnabled: false,
    scope,
    allows: (_s, r) => r === 'payment' || r === 'booking' || r === 'refund',
    fiscal: {} as PilotCycle['fiscal'],
    review: {} as PilotCycle['review'],
  };
  let calls = 0;
  const owners: QueueOwners = {
    readOriginal(_s, job) {
      calls++;
      return Promise.resolve({ job, outcome: 'verified', proofId });
    },
    confirmOnce: (_db, job) =>
      Promise.resolve({
        tenantId,
        payerId: actorId,
        orderId,
        gameId,
        bookingId,
        intervalId,
        eventId: job.eventId,
        attemptId,
        amountMinor: 800000,
        paymentStatus: 'captured',
        bookingStatus: 'confirmed',
        orderVersion: job.orderVersion,
        gameVersion: 1,
        gameState: 'SCHEDULED',
      }),
    projectOnce: () => Promise.resolve(true),
  };
  const tick = (custom: Partial<QueueOwners> = {}, s = scope) =>
    runPostgresGameSalePilotCycle({ ...options, scope: s }, pool, { ...owners, ...custom });
  function receipt(
    resource: string,
    resourceId: string,
    aggregate: string,
    revision: number,
    data: unknown,
  ) {
    return withTenantTransaction(pool, tenantId, async (db) => {
      const id = uid(),
        event = uid(),
        operation = resource === 'order' ? 'createGameOrder' : 'testObservation';
      await db.query(
        `insert into games.sale_commands(tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
   values ($1,$2,$3,$4,replace($2::uuid::text,'-','')||replace($2::uuid::text,'-',''),repeat('a',64),$5,$6,$7)`,
        [tenantId, id, actorId, operation, aggregate, revision, event],
      );
      await db.query(
        `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
   values ($1,$2,$3,$4,$5,$6,'success',$7,$8)`,
        [tenantId, id, actorId, operation, 'game_sale_' + resource, resourceId, uid(), data],
      );
      return event;
    });
  }
  let payment: string;
  beforeAll(async () => {
    await pool.query(
      'insert into identity.tenants (id,tenant_key,display_name) values ($1,$2,$3)',
      [tenantId, 'pilot-' + tenantId, 'Queue fixture'],
    );
    await withTenantTransaction(pool, tenantId, async (db) => {
      await db.query("insert into identity.users(tenant_id,id,status) values($1,$2,'ACTIVE')", [
        tenantId,
        actorId,
      ]);
      await db.query(
        `insert into locations.profiles(tenant_id,id,slug,title,publication_status,created_by,updated_by,published_at)
    values ($1,$2,'court-test','Test court','PUBLISHED',$3,$3,now())`,
        [tenantId, stationId, actorId],
      );
      await db.query(
        `insert into profile.contacts(tenant_id,id,user_id,type,normalized_value,source_kind,created_by_actor_id,updated_by_actor_id)
    values ($1,$2,$3,'EMAIL','queue@example.invalid','LOCAL',$3,$3)`,
        [tenantId, contactId, actorId],
      );
      await db.query("insert into games.sale_resources values($1,$2,$3,'Europe/Moscow',1,true)", [
        tenantId,
        courtId,
        stationId,
      ]);
      await db.query(
        `insert into games.sale_profiles values($1,$2,1,$3,$4,'legal_entity',$5,1,'test','lk2_web',
    '2030-01-01','2032-01-01',$6,gen_random_uuid(),'direct',1,null)`,
        [tenantId, sellerProfileId, stationId, sellerId, serviceId, acquiringRouteId],
      );
      await db.query(
        `insert into games.sale_intervals values($1,$2,$3,$4,$5,1,gen_random_uuid(),gen_random_uuid(),1,1,1,800000,
    '2031-01-31 22:00Z','2031-01-31 23:30Z',null)`,
        [tenantId, intervalId, stationId, courtId, serviceId],
      );
      await db.query(
        `insert into games.sale_protection values($1,$2,1,gen_random_uuid(),'PREBLOCKED','VERIFIED',now(),now()+interval '2 minutes')`,
        [tenantId, intervalId],
      );
      await db.query(
        `insert into games.sale_quotes values($1,$2,$3,$4,1,$5,$6,1,$7,1,800000,'RUB',1,now()+interval '1 minute')`,
        [tenantId, quoteId, actorId, intervalId, stationId, serviceId, sellerProfileId],
      );
      await db.query(
        `insert into games.sale_bookings select tenant_id,$2,gen_random_uuid(),id,court_id,'customer',$3,$4,
     starts_at,ends_at,ends_at,now(),1,'unknown' from games.sale_intervals where tenant_id=$1 and id=$5`,
        [tenantId, bookingId, quoteId, actorId, intervalId],
      );
      await db.query(
        `insert into games.games
      (tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,court_id,booking_id,
       starts_at,ends_at,timezone,capacity,waitlist_enabled,payment_mode,sport_code)
    values($1,$2,$3,'Test','PRIVATE','PRIVATE','DRAFT',$4,$5,$6,
    '2031-01-31 22:00Z','2031-01-31 23:30Z','Europe/Moscow',4,false,'ORGANIZER_PAYS','PADEL')`,
        [tenantId, gameId, actorId, stationId, courtId, bookingId],
      );
      await db.query('insert into games.sale_orders values($1,$2,$3,$4,$5,$6,$7,800000,0,0,0,2)', [
        tenantId,
        orderId,
        gameId,
        bookingId,
        quoteId,
        actorId,
        contactId,
      ]);
      await db.query("insert into games.sale_attempts values($1,$2,$3,800000,$2,'unknown')", [
        tenantId,
        attemptId,
        orderId,
      ]);
    });
    const profile = {
      tenantId,
      stationId,
      sellerId,
      sellerProfileId,
      sellerProfileVersion: 1,
      acquiringRouteId,
      environment: 'test',
    };
    await receipt('order', orderId, orderId, 1, {
      bookingId,
      gameId,
      order: {
        tenantId,
        stationId,
        courtId,
        orderId,
        amountMinor: 800000,
        currency: 'RUB',
        saleScope: 'NEW_SALE_PREBLOCKED',
        seller: { profile, merchantId },
      },
    });
    payment = await receipt('attempt', attemptId, orderId, 2, {
      attemptId,
      paymentStatus: 'unknown',
      review: false,
    });
  });
  afterAll(() => pool.end());
  async function due(event: string) {
    await withTenantTransaction(pool, tenantId, (db) =>
      db.query(
        "update games.sale_delivery set available_at=now()-interval '1 second' where tenant_id=$1 and event_id=$2",
        [tenantId, event],
      ),
    );
  }
  const read = (event: string) =>
    withTenantTransaction(
      pool,
      tenantId,
      async (db) =>
        (
          await db.query<{ state: string; delivery: number; proof: string | null }>(
            'select state,delivery,proof_id proof from games.sale_delivery where tenant_id=$1 and event_id=$2',
            [tenantId, event],
          )
        ).rows[0],
    );
  it('keeps the original source across two workers, lease takeover, recovery and refund review', async () => {
    for (const change of [
      { tenantId: uid() },
      { stationId: uid() },
      { sellerId: uid() },
      { merchantId: uid() },
      { acquiringRouteId: uid() },
      { sellerProfileVersion: 2 },
      { day: '2031-01-31' },
    ])
      expect(await tick({}, { ...scope, ...change })).toMatchObject({ payment: 'empty' });
    expect(await read(payment)).toBeUndefined();
    expect(
      await tick({
        readOriginal: async (_s, job) => {
          expect(await tick()).toMatchObject({ payment: 'empty' });
          await due(job.eventId);
          expect(
            await tick({
              readOriginal: (_scope, second) =>
                Promise.resolve({ job: second, outcome: 'pending', proofId: null }),
            }),
          ).toMatchObject({ payment: 'deferred' });
          return { job, outcome: 'verified', proofId };
        },
      }),
    ).toMatchObject({ payment: 'lost' });
    expect(await read(payment)).toEqual({ state: 'deferred', delivery: 2, proof: null });
    expect(await tick()).toMatchObject({ payment: 'empty' });
    await due(payment);
    const both = await Promise.all([tick(), tick()]);
    expect(both).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ payment: 'observed' }),
        expect.objectContaining({ payment: 'empty' }),
      ]),
    );
    expect(calls).toBe(1);
    expect(await read(payment)).toEqual({ state: 'observed', delivery: 3, proof: proofId });
    await withTenantTransaction(pool, tenantId, async (db) => {
      await db.query("update games.sale_attempts set state='captured' where tenant_id=$1", [
        tenantId,
      ]);
      await db.query("update games.sale_bookings set state='confirmed' where tenant_id=$1", [
        tenantId,
      ]);
      await db.query(
        'update games.sale_orders set captured_minor=amount_minor,revision=3 where tenant_id=$1',
        [tenantId],
      );
    });
    const capture = await receipt('attempt', attemptId, orderId, 3, {
      attemptId,
      paymentStatus: 'captured',
      review: false,
    });
    expect(await tick({ projectOnce: () => Promise.reject(Error('INTERRUPTED')) })).toMatchObject({
      booking: 'deferred',
    });
    await due(capture);
    expect(
      await tick({
        projectOnce: async (db) => {
          await db.query(
            "insert into audit.audit_log(tenant_id,action,resource_type,result,correlation_id) values ($1,'partialProject','fixture','failed',$2)",
            [tenantId, uid()],
          );
          return false;
        },
      }),
    ).toMatchObject({ booking: 'deferred' });
    expect(
      await withTenantTransaction(
        pool,
        tenantId,
        async (db) =>
          (
            await db.query(
              "select 1 from audit.audit_log where tenant_id=$1 and action='partialProject'",
              [tenantId],
            )
          ).rowCount,
      ),
    ).toBe(0);
    await due(capture);
    expect(await tick()).toMatchObject({ booking: 'applied' });
    expect(await read(capture)).toEqual({ state: 'applied', delivery: 3, proof: null });
    await withTenantTransaction(pool, tenantId, async (db) => {
      await db.query(
        'update games.sale_orders set refund_reserved_minor=10000,revision=4 where tenant_id=$1',
        [tenantId],
      );
      await db.query(
        `insert into games.sale_refunds(tenant_id,id,order_id,attempt_id,amount_minor,requested_by,reason,decided_by,state)
     values ($1,$2,$3,$4,10000,$5,'cancellation',gen_random_uuid(),'unknown')`,
        [tenantId, refundId, orderId, attemptId, actorId],
      );
    });
    const refund = await receipt('refund', refundId, refundId, 1, {
      bankStatus: 'unknown',
      refund: { orderId, refundId, amountMinor: 10000 },
    });
    expect(
      await tick({
        readOriginal: async (_s, job) => {
          await withTenantTransaction(pool, tenantId, (db) =>
            db.query('update games.sale_orders set revision=5 where tenant_id=$1', [tenantId]),
          );
          return { job, outcome: 'verified', proofId };
        },
      }),
    ).toMatchObject({ booking: 'empty', refund: 'lost' });
    expect(await read(refund)).toEqual({ state: 'leased', delivery: 1, proof: null });
    await due(refund);
    expect(await tick()).toMatchObject({ refund: 'observed' });
    expect(await read(refund)).toEqual({ state: 'observed', delivery: 2, proof: proofId });
    expect(await tick()).toMatchObject({ payment: 'empty', refund: 'empty', booking: 'empty' });
  }, 15000);
});
