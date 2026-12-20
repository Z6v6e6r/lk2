import { randomUUID } from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reconcileCustomerObject } from './customer-reconcile.js';

const tenant = randomUUID(),
  station = randomUUID(),
  player = randomUUID(),
  actor = randomUUID();
const run = (pool: Pool, objectId: string) =>
  reconcileCustomerObject(pool, {
    tenant,
    station,
    objectId,
    stillCurrent: () => Promise.resolve(true),
  });

it('requires current reconciliation authority before acquiring a connection', async () => {
  const pool = new Pool();
  try {
    await expect(
      reconcileCustomerObject(pool, {
        tenant,
        station,
        objectId: randomUUID(),
        stillCurrent: () => Promise.resolve(false),
      }),
    ).rejects.toThrow('CUSTOMER_RECONCILE_DENIED');
    expect(pool.totalCount).toBe(0);
  } finally {
    await pool.end();
  }
});

function disposable(): PoolConfig | undefined {
  const socket = process.env.CUSTOMER_TEST_SOCKET;
  if (socket) {
    if (
      !/^\/tmp\/cl01-[a-z0-9]+-sock$/.test(socket) ||
      process.env.CUSTOMER_TEST_ACK !== 'disposable-cl01'
    )
      throw new Error('ISOLATED_DATABASE_REQUIRED');
    return { host: socket, port: 55437, user: 'cl01', database: 'postgres' };
  }
  if (
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.APP_ENV === 'ci' &&
    process.env.DATABASE_URL
  ) {
    const url = new URL(process.env.DATABASE_URL);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '5432' ||
      url.pathname !== '/phub' ||
      url.username !== 'phub' ||
      url.search
    )
      throw new Error('CI_DATABASE_REQUIRED');
    return {
      host: url.hostname,
      port: 5432,
      database: 'phub',
      user: 'phub',
      password: url.password,
    };
  }
  return undefined;
}

const config = disposable();
describe.skipIf(!config)('local reconciliation using a disposable PostgreSQL role', () => {
  // Grants and DROP OWNED change the same PostgreSQL catalog rows across these suites.
  const admin = new Pool({ ...config, max: 1, idleTimeoutMillis: 0 });
  const role = 'customer_reconcile_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  let pool: Pool;
  beforeAll(async () => {
    await admin.query("select pg_advisory_lock(hashtextextended('customer-test-roles-v1',0))");
    await admin.query(
      `create role ${role} login password '${password}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit`,
    );
    await admin.query(`grant usage on schema identity,integration,audit,profile,support,notifications to ${role};
      grant select on integration.customer_card_current,identity.users,integration.customer_links,integration.customer_facts,integration.customer_displays,
        profile.level_history,notifications.booking_notification_projection_fences to ${role};
      grant select(tenant_id,id,owner_user_id,version,status,created_at,updated_at,internal_only) on support.tickets to ${role};
      grant select(tenant_id,booking_id,lifecycle_revision,lifecycle_event_type,source_event_id,starts_at)
        on notifications.booking_reminder_schedules to ${role};
      grant select,insert on integration.customer_card_facts,integration.customer_events,
        integration.customer_event_subjects,integration.customer_diagnostic_gaps to ${role};
      grant insert on audit.audit_log to ${role}`);
    pool = new Pool({ ...config, user: role, password });
    await admin.query(
      "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test')",
      [tenant, 'test-' + tenant],
    );
    await admin.query('insert into identity.users(tenant_id,id) values ($1,$2),($1,$3)', [
      tenant,
      player,
      actor,
    ]);
  });
  afterAll(async () => {
    await pool?.end();
    await admin.query(`drop owned by ${role}`);
    await admin.query(`drop role ${role}`);
    await admin.end();
  });
  const bind = async (objectId: string, participant: 'PLAYER' | 'LOGIN_ACTOR', userId: string) => {
    const source = randomUUID();
    await admin.query(
      "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','test','PROFILE',$3)",
      [tenant, source, randomUUID()],
    );
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,state,user_id,proof_id) values ($1,$2,$3,'LINKED',$4,gen_random_uuid())",
      [tenant, station, source, userId],
    );
    await admin.query(
      'insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values ($1,$2,$3,$4,$5,$6)',
      [tenant, station, source, objectId, participant, userId],
    );
  };
  it('projects only owned levels and public tickets, without ticket payloads, and safely repeats', async () => {
    const level = randomUUID(),
      ticket = randomUUID(),
      internal = randomUUID(),
      wrong = randomUUID();
    await admin.query(
      "insert into profile.level_history(tenant_id,id,user_id,level_label,changed_at) values ($1,$2,$3,'C+',now())",
      [tenant, level, player],
    );
    await admin.query(
      `insert into support.tickets(tenant_id,id,owner_user_id,subject,category,internal_only)
      values ($1,$2,$3,'synthetic-hidden','OTHER',false),($1,$4,$3,'synthetic-internal','OTHER',true),
      ($1,$5,$6,'synthetic-foreign','OTHER',false)`,
      [tenant, ticket, actor, internal, wrong, player],
    );
    await bind(level, 'PLAYER', player);
    for (const id of [ticket, internal, wrong]) await bind(id, 'LOGIN_ACTOR', actor);
    for (const id of [level, ticket]) {
      expect(await run(pool, id)).toEqual({ cards: 1, events: 0, gaps: 0, replayed: 0 });
      expect(await run(pool, id)).toEqual({ cards: 0, events: 0, gaps: 0, replayed: 1 });
    }
    expect(await run(pool, internal)).toEqual({ cards: 0, events: 0, gaps: 0, replayed: 0 });
    expect(await run(pool, wrong)).toEqual({ cards: 0, events: 0, gaps: 1, replayed: 0 });
    const rows = await admin.query(
      'select kind,user_id,level_label,status from integration.customer_card_facts where tenant_id=$1 order by kind',
      [tenant],
    );
    expect(rows.rows).toEqual([
      { kind: 'LEVEL', user_id: player, level_label: 'C+', status: 'RECORDED' },
      { kind: 'TICKET', user_id: actor, level_label: null, status: 'OPEN' },
    ]);
  });
  it('requires matching lifecycle revisions and exact actors, ignores recipients and preserves retries across reminder updates', async () => {
    const id = randomUUID();
    await bind(id, 'PLAYER', player);
    await admin.query(
      `insert into notifications.booking_notification_projection_fences
      (tenant_id,booking_id,lifecycle_revision,lifecycle_event_type,lifecycle_fingerprint)
      values ($1,$2,2,'booking.confirmed.v1',repeat('a',64))`,
      [tenant, id],
    );
    await admin.query(
      `insert into notifications.booking_reminder_schedules
      (tenant_id,booking_id,reminder_kind,lifecycle_revision,lifecycle_event_type,source_event_id,source_correlation_id,
      service_title,starts_at,timezone,location_name,due_at)
      values ($1,$2,'HOURS_2',1,'booking.confirmed.v1',$3,'synthetic','private',
       now()+interval '1 day','Europe/Moscow','private',now()+interval '22 hours'),
       ($1,$2,'HOURS_24',2,'booking.confirmed.v1',$3,'synthetic','private',
       now()+interval '1 day','Europe/Moscow','private',now())`,
      [tenant, id, randomUUID()],
    );
    await admin.query(
      `insert into notifications.booking_reminder_recipients
      (tenant_id,booking_id,reminder_kind,recipient_position,user_id)
      values ($1,$2,'HOURS_2',1,$3)`,
      [tenant, id, actor],
    );
    expect(await run(pool, id)).toEqual({ cards: 0, events: 0, gaps: 1, replayed: 0 });
    await admin.query(
      'update notifications.booking_reminder_schedules set lifecycle_revision=2 where tenant_id=$1 and booking_id=$2',
      [tenant, id],
    );
    expect(await run(pool, id)).toEqual({ cards: 1, events: 0, gaps: 1, replayed: 0 });
    expect(await run(pool, id)).toEqual({ cards: 0, events: 0, gaps: 0, replayed: 2 });
    await bind(id, 'LOGIN_ACTOR', actor);
    expect(await run(pool, id)).toEqual({ cards: 0, events: 1, gaps: 0, replayed: 1 });
    await admin.query(
      'update notifications.booking_notification_projection_fences set updated_at=clock_timestamp() where tenant_id=$1 and booking_id=$2',
      [tenant, id],
    );
    expect(await run(pool, id)).toEqual({ cards: 0, events: 0, gaps: 0, replayed: 2 });
    await admin.query(
      "update notifications.booking_notification_projection_fences set lifecycle_revision=3,lifecycle_event_type='booking.cancelled.v1',updated_at=now() where tenant_id=$1 and booking_id=$2",
      [tenant, id],
    );
    await admin.query(
      "update notifications.booking_reminder_schedules set lifecycle_revision=3,lifecycle_event_type='booking.cancelled.v1',source_event_id=$3 where tenant_id=$1 and booking_id=$2",
      [tenant, id, randomUUID()],
    );
    expect(await run(pool, id)).toEqual({ cards: 1, events: 1, gaps: 0, replayed: 0 });
    expect(await run(pool, id)).toEqual({ cards: 0, events: 0, gaps: 0, replayed: 2 });
    const cards = await admin.query(
      'select kind,user_id,status from integration.customer_card_facts where tenant_id=$1 and object_id=$2 order by revision',
      [tenant, id],
    );
    expect(cards.rows).toEqual(
      ['CONFIRMED', 'CANCELLED'].map((status) => ({ kind: 'BOOKING', user_id: player, status })),
    );
    const events = await admin.query(
      'select requester_id,code,source from integration.customer_events where tenant_id=$1 and object_id=$2 order by object_version',
      [tenant, id],
    );
    expect(events.rows).toEqual(
      ['BOOKED', 'CANCELLED'].map((code) => ({ requester_id: actor, code, source: 'WORKER' })),
    );
  });
});
