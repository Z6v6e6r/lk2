import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { createProfileCountersRepository } from './profile-counters-repository.js';

function ciDatabase() {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.APP_ENV !== 'ci' ||
    !process.env.DATABASE_URL
  )
    return undefined;
  const url = new URL(process.env.DATABASE_URL);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.username !== 'phub' ||
    url.port !== '5432' ||
    url.pathname !== '/phub' ||
    url.search ||
    url.hash
  )
    throw new Error('PROFILE_COUNTERS_DISPOSABLE_CI_DATABASE_REQUIRED');
  return url.toString();
}
const adminUrl = ciDatabase();
const suite = adminUrl ? describe : describe.skip;

suite('profile counters on the existing disposable CI database', () => {
  it('uses the owner snapshot, refreshes without a Home row and protects partial and private data', async () => {
    const db = new Pool({ connectionString: adminUrl, max: 2 });
    const client = await db.connect();
    const tenant = randomUUID(),
      other = randomUUID(),
      owner = randomUUID(),
      friend = randomUUID();
    // Repository commits become savepoints inside this test's rollback-only fixture.
    const pool = {
      connect: () =>
        Promise.resolve({
          query: (sql: string, params?: unknown[]) => {
            const statements: Record<string, string> = {
              begin: 'savepoint op',
              commit: 'release savepoint op',
              rollback: 'rollback to savepoint op',
            };
            return client.query(statements[sql] ?? sql, params);
          },
          release: () => undefined,
        }),
    } as unknown as Pool;
    const local = createProfileCountersRepository(pool, 'local');
    const legacy = createProfileCountersRepository(pool, 'legacy');
    const get = () => local.get(tenant, owner);
    const due = () =>
      client.query(
        "update profile.player_counters set calculated_at=now()-interval '2 minutes' where tenant_id=$1 and user_id=$2",
        [tenant, owner],
      );
    try {
      await client.query('begin');
      await client.query("select set_config('app.tenant_id',$1,true)", [tenant]);
      await client.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test')",
        [tenant, 'test-' + tenant.slice(0, 8)],
      );
      await client.query('insert into identity.users(tenant_id,id) values ($1,$2),($1,$3)', [
        tenant,
        owner,
        friend,
      ]);
      await client.query(
        `insert into identity.refresh_sessions(tenant_id,user_id,family_id,token_hash,expires_at)
       values ($1,$2,gen_random_uuid(),$3,now()+interval '1 day')`,
        [tenant, owner, randomBytes(32).toString('hex')],
      );
      expect(await get()).toEqual({
        games: null,
        tournaments: null,
        historyComplete: false,
        friends: 0,
        communities: 0,
      });
      expect(await local.get(other, owner)).toBeUndefined();
      await client.query(
        `insert into integration.user_activity_history_sync_state
       (tenant_id,user_id,coverage_status,last_success_at,stale_at,source_revision)
       values($1,$2,'COMPLETE',now()-interval '2 days',now()-interval '1 day','fixture')`,
        [tenant, owner],
      );
      expect(await local.refreshBatch(tenant)).toBe(1);
      expect(await local.refreshBatch(tenant)).toBe(0);
      expect(await get()).toEqual({
        games: 0,
        tournaments: 0,
        historyComplete: true,
        friends: 0,
        communities: 0,
      });
      await client.query(
        `insert into games.games
         (tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,starts_at,ends_at,timezone,capacity,payment_mode,result_state,created_at,started_at,finished_at)
         select $1,gen_random_uuid(),$2,'test','FRIENDLY','PUBLIC','FINISHED',gen_random_uuid(),now()-interval '2 hours',now()-interval '1 hour','Europe/Moscow',4,'NO_PAYMENT',result,now()-interval '3 hours',now()-interval '2 hours',now()-interval '1 hour'
         from (values ('CONFIRMED'),('PENDING_CONFIRMATION')) t(result)`,
        [tenant, owner],
      );
      await client.query(
        `insert into games.participations(tenant_id,user_id,game_id,role)
         select tenant_id,$2,id,'ORGANIZER' from games.games where tenant_id=$1`,
        [tenant, owner],
      );
      await due();
      expect(await local.refreshBatch(tenant)).toBe(1);
      expect(await get()).toMatchObject({ games: 1, historyComplete: false });
      await client.query(
        `insert into profile.friendships(tenant_id,left_user_id,right_user_id,created_by)
         values($1,least($2::uuid,$3::uuid),greatest($2::uuid,$3::uuid),$2)`,
        [tenant, owner, friend],
      );
      await client.query(
        `with clubs as (insert into communities.communities(tenant_id,title,created_by)
       values ($1,'active',$2),($1,'waiting',$2) returning id,title)
       insert into communities.memberships(tenant_id,community_id,user_id,status,joined_at,requested_at)
         select $1,id,$2,case when title='active' then 'ACTIVE' else 'PENDING' end,now(),now() from clubs`,
        [tenant, owner],
      );
      await client.query(
        `insert into booking.activity_history_projection
        (tenant_id,user_id,id,kind,status,occurred_at,starts_at,title,tournament_id,source_revision,synced_at)
        select $1,$2,gen_random_uuid(),kind,status,now(),now(),'test',event_id,'fixture',now() from
        (values ('TOURNAMENT','COMPLETED',$3::uuid),('TOURNAMENT','COMPLETED',$3::uuid),
        ('TOURNAMENT','COMPLETED',gen_random_uuid()),('TOURNAMENT','CANCELLED',gen_random_uuid()),
        ('GAME','COMPLETED',null),('GAME','CANCELLED',null),('TRAINING','COMPLETED',null)) t(kind,status,event_id)`,
        [tenant, owner, randomUUID()],
      );
      expect(await get()).toMatchObject({ friends: 0, communities: 0 });
      await due();
      await legacy.observeLegacy(tenant, owner, 12, '2026-09-02T00:00:00Z');
      await legacy.observeLegacy(tenant, owner, 0, '2026-09-01T00:00:00Z');
      expect(await local.refreshBatch(tenant)).toBe(1);
      // A provider-only item may duplicate the local roster. Count it once as a lower bound.
      expect(await get()).toMatchObject({ games: 1, tournaments: 2, historyComplete: false });
      await client.query(
        `update booking.activity_history_projection h set game_id=g.id
        from games.games g where h.tenant_id=$1 and h.user_id=$2 and h.kind='GAME' and h.status='COMPLETED'
          and g.tenant_id=h.tenant_id and g.result_state='CONFIRMED'`,
        [tenant, owner],
      );
      await due();
      expect(await local.refreshBatch(tenant)).toBe(1);
      expect(await get()).toEqual({
        games: 1,
        tournaments: 2,
        friends: 1,
        communities: 1,
        historyComplete: true,
      });
      expect(await legacy.get(tenant, owner)).toMatchObject({ communities: 12, friends: 1 });
      await client.query(
        "update booking.activity_history_projection set status='CANCELLED' where tenant_id=$1 and user_id=$2 and kind='TOURNAMENT'",
        [tenant, owner],
      );
      await due();
      expect(await local.refreshBatch(tenant)).toBe(1);
      expect(await get()).toMatchObject({ tournaments: 0 });
      // This transaction still owns its advisory lock. A second connection skips the batch.
      const contender = await db.query<{ acquired: boolean }>(
        'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as acquired',
        ['profile-counters:' + tenant],
      );
      expect(contender.rows[0]?.acquired).toBe(false);
      expect(await createProfileCountersRepository(db, 'local').refreshBatch(tenant)).toBe(0);
      const role = 'test_profile_' + randomUUID().replaceAll('-', '');
      await client.query(
        `create role ${role} nologin; grant usage on schema profile to ${role}; grant select on profile.player_counters to ${role}; set local role ${role}`,
      );
      const visible = async (id: string) => {
        await client.query("select set_config('app.tenant_id',$1,true)", [id]);
        return (
          await client.query('select user_id from profile.player_counters where user_id=$1', [
            owner,
          ])
        ).rowCount;
      };
      expect(await visible(tenant)).toBe(1);
      expect(await visible(other)).toBe(0);
    } finally {
      await client.query('rollback');
      client.release();
      await db.end();
    }
  });
});
