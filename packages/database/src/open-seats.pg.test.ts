import { randomUUID as uid } from 'node:crypto';
import { Pool } from 'pg';
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { withTenantTransaction } from './connection.js';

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

describe.skipIf(!connectionString)('D02 extended game seats on disposable PostgreSQL 16', () => {
  const pool = new Pool({ connectionString });
  const tenantId = uid(),
    actorId = uid(),
    stationId = uid(),
    courtId = uid(),
    sellerId = uid(),
    sellerProfileId = uid(),
    acquiringRouteId = uid(),
    guestId = uid(),
    lateId = uid(),
    otherTenant = uid(),
    serviceId = uid(),
    intervalId = uid(),
    quoteId = uid(),
    bookingId = uid(),
    gameId = uid(),
    orderId = uid(),
    contactId = uid(),
    applicationId = uid(),
    topupId = uid();

  beforeAll(async () => {
    await pool.query(
      'insert into identity.tenants (id,tenant_key,display_name) values ($1,$2,$3)',
      [tenantId, 'pilot-' + tenantId, 'Open seat fixture'],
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
    values ($1,$2,$3,'EMAIL','synthetic-seat@example.invalid','LOCAL',$3,$3)`,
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
        `insert into games.sale_intervals values($1,$2,$3,$4,$5,1,gen_random_uuid(),gen_random_uuid(),1,1,1,10001,
    '2031-01-31 22:00Z','2031-01-31 23:30Z',null)`,
        [tenantId, intervalId, stationId, courtId, serviceId],
      );
      await db.query(
        `insert into games.sale_protection values($1,$2,1,gen_random_uuid(),'PREBLOCKED','VERIFIED',now(),now()+interval '2 minutes')`,
        [tenantId, intervalId],
      );
      await db.query(
        `insert into games.sale_quotes values($1,$2,$3,$4,1,$5,$6,1,$7,1,10001,'RUB',1,now()+interval '1 minute')`,
        [tenantId, quoteId, actorId, intervalId, stationId, serviceId, sellerProfileId],
      );
      await db.query(
        `insert into games.sale_bookings select tenant_id,$2,gen_random_uuid(),id,court_id,'customer',$3,$4,
     starts_at,ends_at,ends_at,now(),1,'confirmed' from games.sale_intervals where tenant_id=$1 and id=$5`,
        [tenantId, bookingId, quoteId, actorId, intervalId],
      );
      await db.query(
        `insert into games.games
      (tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,court_id,booking_id,
       starts_at,ends_at,timezone,capacity,waitlist_enabled,payment_mode,sport_code)
    values($1,$2,$3,'Test','PRIVATE','PRIVATE','DRAFT',$4,$5,$6,
    '2031-01-31 22:00Z','2031-01-31 23:30Z','Europe/Moscow',4,false,'SPLIT','PADEL')`,
        [tenantId, gameId, actorId, stationId, courtId, bookingId],
      );

      await db.query(
        "insert into identity.tenants (id,tenant_key,display_name) values ($1,$2,'Control tenant')",
        [otherTenant, 'other-' + otherTenant],
      );
      await db.query(
        "insert into identity.users(tenant_id,id,status) values($1,$2,'ACTIVE'),($1,$3,'ACTIVE')",
        [tenantId, guestId, lateId],
      );
      await db.query(
        `insert into games.open_rosters
   (tenant_id,game_id,booking_id,organizer_id,quote_id,starts_at,closes_at,topup_until,revision,state)
   values ($1,$2,$3,$4,$5,'2031-01-31 22:00Z','2031-01-31 20:00Z','2031-01-31 20:15Z',1,'recruiting')`,
        [tenantId, gameId, bookingId, actorId, quoteId],
      );
      await db.query(
        `insert into games.open_applications(tenant_id,game_id,id,player_id,seat,revision,state,closes_at)
 values ($1,$2,$3,$4,1,1,'paid','2031-01-31 20:00Z')`,
        [tenantId, gameId, applicationId, actorId],
      );
      await db.query(
        `insert into games.open_share_orders
 (tenant_id,game_id,id,kind,payer_id,application_id,seat,offer_id,receipt_contact_id,roster_version,terms_version,price_version,amount_minor,state,revision)
 values ($1,$2,$3,'seat',$4,$5,1,gen_random_uuid(),$6,1,1,1,2501,'captured',1)`,
        [tenantId, gameId, orderId, actorId, applicationId, contactId],
      );
      await db.query(
        `insert into games.open_share_documents values ($1,gen_random_uuid(),$2,$3,'prepayment')`,
        [tenantId, orderId, actorId],
      );
    });
  });
  afterAll(() => pool.end());
  const reserve = (player: string, seat: number, tenant = tenantId) =>
    withTenantTransaction(pool, tenant, (db) =>
      db.query(
        `insert into games.open_applications(tenant_id,game_id,id,player_id,seat,revision,state,closes_at)
 values ($1,$2,gen_random_uuid(),$3,$4,1,'pending','2031-01-31 20:00Z')`,
        [tenant, gameId, player, seat],
      ),
    );
  it('protects the last place against two simultaneous players, duplicate players, and tenant or deadline drift', async () => {
    const result = await Promise.allSettled([reserve(guestId, 2), reserve(lateId, 2)]);
    expect(result.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(result.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: '23505' },
    });
    await expect(reserve(actorId, 3)).rejects.toMatchObject({ code: '23505' });
    await expect(reserve(actorId, 5)).rejects.toMatchObject({ code: '23514' });
    await expect(reserve(actorId, 3, otherTenant)).rejects.toMatchObject({ code: '23503' });
    await expect(
      withTenantTransaction(pool, tenantId, (db) =>
        db.query(
          `update games.open_applications set state='invited',expires_at=closes_at+interval '1 second' where tenant_id=$1 and game_id=$2 and seat=2`,
          [tenantId, gameId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('binds personal orders and documents to one payer, even using a non-owner role with a shared pool', async () => {
    await expect(
      withTenantTransaction(pool, tenantId, (db) =>
        db.query(
          "insert into games.open_share_documents values ($1,gen_random_uuid(),$2,$3,'settlement')",
          [tenantId, orderId, guestId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    const observer = 'd02_' + uid().replaceAll('-', '');
    const db = await pool.connect();
    try {
      await db.query('begin');
      // No persistent role or grants: always roll back this synthetic CI transaction.
      await db.query(`create role ${observer} nologin nosuperuser nobypassrls noinherit;
   grant usage on schema games to ${observer};
   grant select on games.open_rosters,games.open_share_documents to ${observer};
   set local role ${observer}`);
      const visible = async (tenant: string, actor: string) => {
        await db.query(
          "select set_config('app.tenant_id',$1,true),set_config('app.open_payer_id',$2,true)",
          [tenant, actor],
        );
        return (
          await db.query('select 1 from games.open_share_documents where order_id=$1', [orderId])
        ).rowCount;
      };
      expect(await visible(tenantId, '')).toBe(0);
      expect(await visible(tenantId, guestId)).toBe(0);
      expect(await visible(otherTenant, actorId)).toBe(0);
      expect(
        (await db.query('select 1 from games.open_rosters where game_id=$1', [gameId])).rowCount,
      ).toBe(0);
      expect(await visible(tenantId, actorId)).toBe(1);
      expect(
        (await db.query('select 1 from games.open_rosters where game_id=$1', [gameId])).rowCount,
      ).toBe(1);
    } finally {
      try {
        await db.query('rollback');
      } finally {
        db.release();
      }
    }
  });
  it('does not turn covered positions into new participants, another tenant order or a resale', async () => {
    const cover = (owner: string, occupied: number[]) =>
      withTenantTransaction(pool, tenantId, async (db) => {
        await db.query(
          `insert into games.open_share_orders
 (tenant_id,game_id,id,kind,payer_id,offer_id,receipt_contact_id,topup_seats,roster_version,terms_version,price_version,amount_minor,state,revision)
 values ($1,$2,$3,'topup',$4,gen_random_uuid(),$5,array[3,4]::smallint[],1,1,1,5000,'captured',1)`,
          [tenantId, gameId, topupId, owner, contactId],
        );
        for (const seat of occupied)
          await db.query(
            `insert into games.open_applications(tenant_id,game_id,id,seat,revision,state,closes_at,covered_by)
 values ($1,$2,gen_random_uuid(),$3,1,'covered','2031-01-31 20:00Z',$4)`,
            [tenantId, gameId, seat, topupId],
          );
      });
    await expect(cover(guestId, [3, 4])).rejects.toMatchObject({ code: '23503' });
    await expect(cover(actorId, [3])).rejects.toMatchObject({ code: '23514' });
    await cover(actorId, [3, 4]);
    await expect(reserve(lateId, 4)).rejects.toMatchObject({ code: '23505' });
    await expect(
      withTenantTransaction(pool, tenantId, (db) =>
        db.query(
          'delete from games.open_applications where tenant_id=$1 and covered_by=$2 and seat=4',
          [tenantId, topupId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('deduplicates competing command receipts and preserves the payload fingerprint', async () => {
    const digest = uid().replaceAll('-', '').repeat(2);
    const register = (payload: string) =>
      withTenantTransaction(pool, tenantId, (db) =>
        db.query(
          `insert into games.sale_commands(tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
 values ($1,gen_random_uuid(),$2,'applyForOpenSeat',$3,$4,$5,1,gen_random_uuid())
 on conflict(tenant_id,actor_id,operation,key_digest) do nothing returning event_id`,
          [tenantId, actorId, digest, payload, gameId],
        ),
      );
    const ids = await Promise.all([register('a'.repeat(64)), register('a'.repeat(64))]);
    expect(ids.map((i) => i.rowCount).sort()).toEqual([0, 1]);
    expect((await register('b'.repeat(64))).rowCount).toBe(0);
    const receipt = await withTenantTransaction(pool, tenantId, (db) =>
      db.query(
        'select payload_digest from games.sale_commands where tenant_id=$1 and key_digest=$2',
        [tenantId, digest],
      ),
    );
    expect(receipt.rows).toEqual([{ payload_digest: 'a'.repeat(64) }]);
  });
});
