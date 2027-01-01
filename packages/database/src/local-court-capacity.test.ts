import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { GameOrderRepository } from './game-order-repository.js';
import { describe, expect, it } from 'vitest';
import examples from '../../api-contracts/src/fixtures/game-sales-v1.json';
import {
  publishCourtSchedule,
  holdCourt,
  changeCourtHold,
  validateCourtPublication,
  type CourtScope,
} from './local-court-capacity.js';

const tenantId = randomUUID(),
  actorId = randomUUID(),
  stationId = randomUUID(),
  courtId = randomUUID();
const day = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
const at = (hhmm: string) => day + 'T' + hhmm + ':00+03:00';
const interval = (from: string, to: string) => ({ startsAt: at(from), endsAt: at(to) });
const scope: CourtScope = {
  tenantId,
  actorId,
  stationId,
  courtId,
  mappingVersion: 1,
  correlationId: randomUUID(),
  grant: 'game_sales.schedule.write',
  validUntil: at('20:00'),
  holdSeconds: 300,
  bufferMinutes: 0,
  exclusions: [],
  covered: { poolVersion: 1, ...interval('17:00', '22:00') },
  environment: 'test',
};
const staff: CourtScope = { ...scope, grant: 'game_sales.schedule.hold' };
const customer: CourtScope = { ...scope, grant: 'customer' };
const worker: CourtScope = { ...scope, grant: 'capacity_worker' };
const a = interval('18:00', '19:30'),
  b = interval('19:00', '20:00'),
  c = interval('19:30', '20:30');
const earlier = interval('17:00', '18:00'),
  later = interval('20:00', '21:00');
const schedule = validateCourtPublication(scope, {
  ...examples.schedule,
  stationId,
  courtId,
  slots: [earlier, a, b, c, later, interval('21:00', '22:00')].map((v) => ({
    ...examples.schedule.slots[0]!,
    ...v,
  })),
});
const request = (range: typeof a) => ({ stationId, courtId, poolVersion: 1, ...range });
const publisher: CourtScope = { ...scope, approvedSchedule: schedule };
describe('court command boundary', () => {
  it('refuses missing server approval and client-side rate or service changes', async () => {
    const unused = {} as Pool;
    await expect(publishCourtSchedule(unused, scope, randomUUID(), schedule)).rejects.toThrow(
      'SALE_VERSION_CONFLICT',
    );
    for (const delta of [
      { serviceId: randomUUID() },
      { slots: schedule.slots.map((v) => ({ ...v, amountMinor: 1 })) },
    ]) {
      await expect(
        publishCourtSchedule(unused, publisher, randomUUID(), { ...schedule, ...delta }),
      ).rejects.toThrow('SALE_VERSION_CONFLICT');
    }
  });
  it('permits alternatives in the schedule but never a duplicate start', () => {
    expect(validateCourtPublication(scope, schedule).slots.length).toBe(6);
    expect(() =>
      validateCourtPublication(scope, {
        ...schedule,
        slots: [schedule.slots[0], schedule.slots[0]],
      }),
    ).toThrow('INVALID_COMMAND');
  });
  it.each([
    { courtId: randomUUID() },
    { stationId: randomUUID() },
    { mode: 'VIVA' },
    { actorId },
    { poolVersion: 0 },
  ])('prevents a client routing override %j', (delta) => {
    expect(() => validateCourtPublication(scope, { ...schedule, ...delta })).toThrow();
  });
  it.each([
    { amountMinor: 0 },
    { currency: 'USD' },
    { startsAt: '2030-02-31T18:00:00Z' },
    { startsAt: day + 'T18:00:00' },
    { startsAt: at('19:00') },
  ])('refuses bad prices or time %j', (delta) => {
    expect(() =>
      validateCourtPublication(scope, { ...schedule, slots: [{ ...schedule.slots[0], ...delta }] }),
    ).toThrow();
  });
  it('rejects stale grants and forged actor fields before getting a connection', async () => {
    const unused = {} as Pool;
    await expect(
      holdCourt(unused, { ...staff, validUntil: '2010-01-01T00:00:00Z' }, randomUUID(), request(a)),
    ).rejects.toThrow('FORBIDDEN');
    await expect(
      holdCourt(unused, customer, randomUUID(), { quoteId: randomUUID(), payerId: actorId }),
    ).rejects.toThrow('INVALID_COMMAND');
    await expect(
      holdCourt(unused, staff, randomUUID(), { ...request(a), stationId: randomUUID() }),
    ).rejects.toThrow('FORBIDDEN');
    await expect(holdCourt(unused, staff, 'x', request(a))).rejects.toThrow('INVALID_COMMAND');
  });
});

function disposable() {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.APP_ENV !== 'ci' ||
    !process.env.DATABASE_URL
  )
    return;
  const url = new URL(process.env.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.username !== 'phub' ||
    url.pathname !== '/phub' ||
    url.port !== '5432' ||
    url.search
  )
    throw Error('COURT_TEST_REQUIRES_DISPOSABLE_CI');
  return url.toString();
}
const dbUrl = disposable();
describe.skipIf(!dbUrl)('disposable PostgreSQL 16 capacity', () => {
  it('serializes competing desks and customers, protects pending money, persists one receipt and allows adjacency', async () => {
    const left = new Pool({ connectionString: dbUrl, max: 1 }),
      right = new Pool({ connectionString: dbUrl, max: 1 });
    try {
      await left.query(
        "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test')",
        [tenantId, 'test-' + tenantId],
      );
      await left.query('insert into identity.users(tenant_id,id) values($1,$2)', [
        tenantId,
        actorId,
      ]);
      await left.query(
        `insert into locations.profiles(tenant_id,id,slug,title,timezone,publication_status,created_by,updated_by,published_at)
 values ($1,$2,'test','test','Europe/Moscow','PUBLISHED',$3,$3,now())`,
        [tenantId, stationId, actorId],
      );
      const key = randomUUID();
      const receipt = await publishCourtSchedule(left, publisher, key, schedule);
      expect(await publishCourtSchedule(right, publisher, key, schedule)).toEqual(receipt);
      await expect(publishCourtSchedule(left, publisher, randomUUID(), schedule)).rejects.toThrow(
        'SALE_VERSION_CONFLICT',
      );
      await expect(holdCourt(left, staff, randomUUID(), request(a))).rejects.toThrow(
        'SALE_PROTECTION_UNVERIFIED',
      );
      await left.query(
        `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
 select tenant_id,id,1,gen_random_uuid(),'PREBLOCKED','VERIFIED',now(),now()+interval '5 minutes' from games.sale_intervals where tenant_id=$1`,
        [tenantId],
      );
      // A newer but invalid revision must veto the previous valid row. Use a
      // separate slot and check the same revision through the payment journal.
      const last = interval('21:00', '22:00');
      const actor = { tenantId, actorId, correlationId: randomUUID() };
      const orders = new GameOrderRepository(left);
      const appendProof = async (startsAt: string, revision: number, duration: string) => {
        const result = await left.query<{ interval_id: string }>(
          `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
           select tenant_id,id,$3,gen_random_uuid(),'PREBLOCKED','VERIFIED',now(),
             case when $4::text='infinity' then 'infinity'::timestamptz else now()+($4::text)::interval end
           from games.sale_intervals where tenant_id=$1 and starts_at=$2 returning interval_id`,
          [tenantId, startsAt, revision, duration],
        );
        expect(result.rowCount).toBe(1);
        return result.rows[0]!.interval_id;
      };
      let revision = 1;
      for (const duration of ['300.000001 seconds', '15 minutes', 'infinity']) {
        const ref = await appendProof(last.startsAt, ++revision, duration);
        const { proof } = await orders.run(actor, (tx) => tx.coverage(ref));
        expect(proof).toMatchObject({ revision, state: 'UNKNOWN' });
        await expect(holdCourt(right, staff, randomUUID(), request(last))).rejects.toThrow(
          'SALE_PROTECTION_UNVERIFIED',
        );
      }
      const refreshed = await appendProof(last.startsAt, ++revision, '300 seconds');
      const { proof } = await orders.run(actor, (tx) => tx.coverage(refreshed));
      expect(proof).toMatchObject({ revision, state: 'VERIFIED' });
      const profileId = randomUUID(),
        quoteId = randomUUID();
      await left.query(
        `insert into games.sale_profiles(tenant_id,profile_id,profile_version,station_id,seller_id,seller_kind,service_id,service_version,environment,channel,valid_from,valid_until,acquiring_route_id,fiscal_route_id,fiscal_issuer,fiscal_policy_version)
 values($1,$2,1,$3,gen_random_uuid(),'legal_entity',$4,$5,'test','lk2_web',now()-interval '1 day',now()+interval '20 days',gen_random_uuid(),gen_random_uuid(),'direct',1)`,
        [tenantId, profileId, stationId, schedule.serviceId, schedule.serviceVersion],
      );
      await left.query(
        `insert into games.sale_quotes(tenant_id,id,payer_id,interval_id,protection_revision,station_id,service_id,service_version,profile_id,profile_version,amount_minor,currency,terms_version,expires_at)
 select tenant_id,$2,$3,id,1,station_id,service_id,service_version,$4,1,amount_minor,'RUB',1,now()+interval '3 minutes' from games.sale_intervals where tenant_id=$1 and starts_at=$5`,
        [tenantId, quoteId, actorId, profileId, a.startsAt],
      );
      await expect(
        holdCourt(right, { ...customer, actorId: randomUUID() }, randomUUID(), { quoteId }),
      ).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
      await expect(
        holdCourt(right, { ...staff, exclusions: [b] }, randomUUID(), request(a)),
      ).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
      // Exercise the real materialization and the last authorisation check on
      // the same connection. No part of the uncommitted hold may survive.
      const probe = await left.query<{ intervalId: string; evidenceId: string; sellerId: string }>(
        `
        select i.id "intervalId", p.evidence_id "evidenceId", f.seller_id "sellerId"
        from games.sale_intervals i join games.sale_protection p on i.tenant_id=p.tenant_id and i.id=p.interval_id
        join games.sale_profiles f on f.tenant_id=i.tenant_id and f.profile_id=$2
        where i.tenant_id=$1 and i.starts_at=$3`,
        [tenantId, profileId, a.startsAt],
      );
      let written = false;
      const afterOutbox = (inject: (client: PoolClient) => void | Promise<void>) =>
        ({
          async connect() {
            const client = await left.connect();
            return {
              release: () => client.release(),
              async query(sql: string, params: unknown[]) {
                const response = await client.query(sql, params);
                if (sql.includes('insert into audit.outbox_events')) await inject(client);
                return response;
              },
            };
          },
        }) as unknown as Pool;
      const intercepted = afterOutbox(() => {
        written = true;
      });
      const staleId = randomUUID();
      await expect(
        holdCourt(
          intercepted,
          customer,
          randomUUID(),
          { quoteId: staleId },
          {
            ...a,
            ...probe.rows[0]!,
            proofRevision: 1,
            sellerProfileId: profileId,
            sellerProfileVersion: 1,
            serviceId: schedule.serviceId,
            serviceVersion: schedule.serviceVersion,
            termsVersion: 1,
            priceVersion: schedule.slots[0]!.priceVersion,
            amountMinor: schedule.slots[0]!.amountMinor,
            expiresAt: new Date(Date.now() + 90000).toISOString(),
            assertCurrent() {
              if (written) throw Error('REVOKED_AT_OUTBOX');
            },
          },
        ),
      ).rejects.toThrow('REVOKED_AT_OUTBOX');
      expect(written).toBe(true);
      expect(
        (
          await right.query(
            `
        select 1 from games.sale_quotes where tenant_id=$1 and id=$2
        union all select 1 from games.sale_bookings where tenant_id=$1
        union all select 1 from games.sale_commands where tenant_id=$1 and operation='holdQuotedSlot'
        union all select 1 from audit.outbox_events where tenant_id=$1 and event_type='hold.created'
        union all select 1 from audit.audit_log where tenant_id=$1 and action='holdQuotedSlot'`,
            [tenantId, staleId],
          )
        ).rowCount,
      ).toBe(0);
      // Verify this even when the customer wins the race below.
      const probeRange = interval('21:00', '22:00');
      // Even if the desk requests fifteen minutes, proof refresh and retries
      // must not move the original hold deadline. Simulate expiry at the last
      // ledger write on this transaction only, without sleeps or clock skew.
      const deskKey = randomUUID();
      const longDesk = { ...staff, holdSeconds: 900 };
      const expireAtOutbox = afterOutbox(async (db) => {
        const expired = await db.query(
          'update games.sale_bookings set expires_at=clock_timestamp() where tenant_id=$1 and interval_id=$2',
          [tenantId, refreshed],
        );
        expect(expired.rowCount).toBe(1);
      });
      await expect(
        holdCourt(expireAtOutbox, longDesk, deskKey, request(probeRange)),
      ).rejects.toThrow('SALE_HOLD_EXPIRED');
      const held = await holdCourt(left, longDesk, deskKey, request(probeRange));
      expect(held.expiresAt).toBe(proof!.validUntil.toISOString());
      await appendProof(last.startsAt, ++revision, '300 seconds');
      expect(await holdCourt(right, longDesk, deskKey, request(probeRange))).toEqual(held);
      const confirmBody = { holdId: held.holdId, expectedVersion: 1, decision: 'confirm' };
      const confirmKey = randomUUID();
      await expect(
        changeCourtHold(expireAtOutbox, worker, confirmKey, confirmBody),
      ).rejects.toThrow('SALE_HOLD_EXPIRED');
      const staleAtOutbox = afterOutbox(async (db) => {
        await db.query(
          `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
           values ($1,$2,$3,gen_random_uuid(),'PREBLOCKED','VERIFIED',now()-interval '2 minutes',now()-interval '1 minute')`,
          [tenantId, refreshed, revision + 1],
        );
      });
      await expect(changeCourtHold(staleAtOutbox, worker, confirmKey, confirmBody)).rejects.toThrow(
        'SALE_HOLD_EXPIRED',
      );
      // Wait on a real proof lock past a short hold deadline. If the
      // booking scan checked its clock before locking p, this would commit.
      const blocker = await right.connect();
      try {
        await blocker.query('begin');
        const locked = await blocker.query(
          'select 1 from games.sale_protection where tenant_id=$1 and interval_id=$2 and revision=$3 for update',
          [tenantId, refreshed, revision],
        );
        expect(locked.rowCount).toBe(1);
        let shortened = false;
        const waiting = afterOutbox(async (db) => {
          const result = await db.query(
            "update games.sale_bookings set expires_at=clock_timestamp()+interval '600 milliseconds' where tenant_id=$1 and interval_id=$2",
            [tenantId, refreshed],
          );
          shortened = result.rowCount === 1;
        });
        const attempt = Promise.allSettled([
          changeCourtHold(waiting, worker, confirmKey, confirmBody),
        ]);
        let blocked = false;
        for (let n = 0; n < 100 && !blocked; n++) {
          const result = await blocker.query(
            'select 1 from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))',
          );
          blocked = shortened && result.rowCount === 1;
          if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (blocked) await blocker.query('select pg_sleep(0.7)');
        await blocker.query('commit');
        expect(await attempt).toMatchObject([
          { status: 'rejected', reason: { code: 'SALE_HOLD_EXPIRED' } },
        ]);
        expect(blocked).toBe(true);
      } finally {
        await blocker.query('rollback');
        blocker.release();
      }
      const unchanged = await right.query(
        `select b.state,b.revision,b.expires_at,
          (select count(*)::int from games.sale_commands c where c.tenant_id=b.tenant_id and c.aggregate_id=b.id) as commands,
          (select count(*)::int from audit.outbox_events e where e.tenant_id=b.tenant_id and e.aggregate_id=b.id) as events
         from games.sale_bookings b where b.tenant_id=$1 and b.interval_id=$2`,
        [tenantId, refreshed],
      );
      expect(unchanged.rows).toEqual([
        {
          state: 'held',
          revision: 1,
          expires_at: new Date(held.expiresAt),
          commands: 1,
          events: 1,
        },
      ]);
      await changeCourtHold(left, worker, randomUUID(), {
        holdId: held.holdId,
        expectedVersion: 1,
        decision: 'release',
      });
      await expect(holdCourt(right, staff, randomUUID(), request(probeRange))).rejects.toThrow(
        'SALE_PROTECTION_UNVERIFIED',
      );
      await expect(
        holdCourt(right, { ...staff, bufferMinutes: 1 }, randomUUID(), request(later)),
      ).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
      const ck = randomUUID(),
        dk = randomUUID();
      const race = await Promise.allSettled([
        holdCourt(left, customer, ck, { quoteId }),
        holdCourt(right, staff, dk, request(b)),
      ]);
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(race.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { code: 'SALE_SLOT_UNAVAILABLE' },
      });
      const winner = race.find((r) => r.status === 'fulfilled');
      if (!winner || winner.status !== 'fulfilled') throw Error('NO_WINNER');
      const customerWon = race[0].status === 'fulfilled';
      const again = customerWon
        ? await holdCourt(right, customer, ck, { quoteId })
        : await holdCourt(left, staff, dk, request(b));
      expect(again).toEqual(winner.value);
      if (!customerWon) {
        await expect(holdCourt(left, staff, dk, request(c))).rejects.toThrow(
          'IDEMPOTENCY_KEY_REUSED',
        );
        await changeCourtHold(left, worker, randomUUID(), {
          holdId: again.holdId,
          expectedVersion: 1,
          decision: 'release',
        });
      }
      const unaffected = randomUUID();
      if (!customerWon) {
        await expect(holdCourt(left, customer, ck, { quoteId })).rejects.toThrow(
          'SALE_PROTECTION_UNVERIFIED',
        );
        await expect(holdCourt(left, staff, randomUUID(), request(c))).rejects.toThrow(
          'SALE_PROTECTION_UNVERIFIED',
        );
        await left.query(
          `insert into games.sale_quotes(tenant_id,id,payer_id,interval_id,protection_revision,station_id,service_id,service_version,profile_id,profile_version,amount_minor,currency,terms_version,expires_at)
           select tenant_id,$2,$3,id,1,station_id,service_id,service_version,$4,1,amount_minor,'RUB',1,now()+interval '3 minutes' from games.sale_intervals where tenant_id=$1 and starts_at=$5`,
          [tenantId, unaffected, actorId, profileId, earlier.startsAt],
        );
      }
      const first = customerWon
        ? again
        : await holdCourt(left, customer, randomUUID(), { quoteId: unaffected });
      await expect(
        publishCourtSchedule(
          right,
          { ...scope, approvedSchedule: { ...schedule, expectedVersion: 1, poolVersion: 2 } },
          randomUUID(),
          {
            ...schedule,
            expectedVersion: 1,
            poolVersion: 2,
          },
        ),
      ).rejects.toThrow('SALE_SLOT_UNAVAILABLE');
      const adjacent = await holdCourt(
        right,
        staff,
        randomUUID(),
        request(customerWon ? c : later),
      );
      await expect(
        changeCourtHold(right, worker, randomUUID(), {
          holdId: first.holdId,
          expectedVersion: 1,
          decision: 'confirm',
        }),
      ).rejects.toThrow('FORBIDDEN');
      const adjacentStart = (customerWon ? c : later).startsAt;
      await appendProof(adjacentStart, 2, '300.000001 seconds');
      await expect(
        changeCourtHold(right, worker, randomUUID(), {
          holdId: adjacent.holdId,
          expectedVersion: 1,
          decision: 'confirm',
        }),
      ).rejects.toThrow('SALE_HOLD_EXPIRED');
      await appendProof(adjacentStart, 3, '300 seconds');
      await expect(
        changeCourtHold(right, worker, randomUUID(), {
          holdId: adjacent.holdId,
          expectedVersion: 1,
          decision: 'confirm',
        }),
      ).resolves.toMatchObject({ state: 'confirmed' });
      await left.query(
        "update games.sale_bookings set state='payment_pending',expires_at=now()-interval '1 minute' where tenant_id=$1 and hold_id=$2",
        [tenantId, first.holdId],
      );
      await expect(
        changeCourtHold(right, worker, randomUUID(), {
          holdId: first.holdId,
          expectedVersion: 1,
          decision: 'expire',
        }),
      ).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
      const rows = await left.query(
        "select id from games.sale_bookings where tenant_id=$1 and state<>'released'",
        [tenantId],
      );
      expect(rows.rowCount).toBe(2);
      const effects = await left.query(
        `select c.id from games.sale_commands c join audit.outbox_events e on e.id=c.event_id and e.tenant_id=c.tenant_id
 join audit.audit_log l on l.id=c.id and l.tenant_id=c.tenant_id where c.tenant_id=$1 and c.operation='holdQuotedSlot'`,
        [tenantId],
      );
      expect(effects.rowCount).toBe(1);
      // Hold back a revocation with its FK lock. The competing request must
      // actually be blocked before commit, so this also detects a missing fence.
      const client = await left.connect();
      try {
        await client.query('begin');
        await client.query(
          `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
 select tenant_id,id,2,gen_random_uuid(),'PREBLOCKED','LOST',now(),now()+interval '5 minutes'
 from games.sale_intervals where tenant_id=$1 and starts_at=$2`,
          [tenantId, b.startsAt],
        );
        const raceResult = Promise.allSettled([holdCourt(right, staff, randomUUID(), request(b))]);
        let waited = false;
        for (let attempt = 0; attempt < 80 && !waited; attempt++) {
          const waiting = await client.query(
            'select 1 from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))',
          );
          waited = waiting.rowCount === 1;
          if (!waited) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await client.query('commit');
        expect(await raceResult).toMatchObject([
          { status: 'rejected', reason: { code: 'SALE_PROTECTION_UNVERIFIED' } },
        ]);
        expect(waited).toBe(true);
      } finally {
        await client.query('rollback');
        client.release();
      }
    } finally {
      await Promise.all([left.end(), right.end()]);
    }
  }, 30000);
});
