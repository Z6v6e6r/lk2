import { randomUUID } from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenantTransaction } from './connection.js';
import {
  createCustomerEventWriter,
  hashCustomerEvent,
  listCustomerEvents,
} from './customer-events.js';

const tenant = randomUUID(),
  station = randomUUID(),
  requester = randomUUID();
const other = randomUUID(),
  actor = randomUUID(),
  player = randomUUID(),
  payer = randomUUID();
const objectId = randomUUID(),
  paymentId = randomUUID();
const owner = { role: 'REQUESTER', sourceId: randomUUID(), customerId: requester };
const member = { role: 'PLAYER', sourceId: randomUUID(), customerId: player };
const buyer = { role: 'PAYER', sourceId: randomUUID(), customerId: payer };
const scope = { tenant, station, source: 'LK2_API' as const };
const at = '2026-12-20T10:00:00.000Z';
function attempt() {
  return {
    schemaVersion: 1,
    eventId: randomUUID(),
    source: scope.source,
    sourceEventId: randomUUID(),
    tenantId: tenant,
    stationId: station,
    actorId: actor,
    customerId: requester,
    operationId: randomUUID(),
    requestId: randomUUID(),
    objectId,
    objectType: 'BOOKING',
    objectVersion: 1,
    occurredAt: at,
    receivedAt: at,
    channel: 'LK2_WEB',
    appVersion: '1.2.3',
    eventType: 'ATTEMPT',
    code: 'STARTED',
    subjects: [owner],
  };
}
it('accepts a canonical participant set and rejects arbitrary data, ambiguous roles and invalid transitions', () => {
  const e = { ...attempt(), subjects: [owner, member] };
  expect(hashCustomerEvent(e)).toEqual(hashCustomerEvent({ ...e, subjects: [member, owner] }));
  for (const change of [
    { message: 'free text' },
    { subjects: [{ ...owner, email: 'private' }] },
    { subjects: [member] },
    { subjects: [owner, owner] },
    { customerId: player },
    { source: 'OTHER' },
    { objectVersion: 0 },
    { code: 'PAID', eventType: 'DECISION' },
    { eventType: 'SHOWN' },
    { appVersion: 'private' },
    { occurredAt: '2026-02-31T12:00:00.000Z' },
    { receivedAt: '2026-12-19T10:00:00.000Z' },
  ]) {
    expect(() => hashCustomerEvent({ ...e, ...change })).toThrow('CUSTOMER_EVENT_INVALID');
  }
});
it('rejects wrong scope and untrusted digests before connecting', async () => {
  const e = attempt();
  const pool = new Pool();
  try {
    const write = createCustomerEventWriter(pool, {
      ...scope,
      authorize: (digest) => Promise.resolve(digest === hashCustomerEvent(e)),
    });
    for (const change of [
      { tenantId: other },
      { stationId: other },
      { source: 'WORKER' },
      { actorId: player },
    ])
      await expect(write({ ...e, ...change })).rejects.toThrow('CUSTOMER_EVENT_DENIED');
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
describe.skipIf(!config)('customer timeline with a disposable PostgreSQL role', () => {
  const admin = new Pool(config);
  const role = 'customer_events_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  let pool: Pool;
  const write = (data: unknown) =>
    createCustomerEventWriter(pool, {
      ...scope,
      authorize: (digest) => Promise.resolve(digest === hashCustomerEvent(data)),
    })(data);
  const read = (user: string, after?: string, site: string = station) =>
    withTenantTransaction(pool, tenant, (c) => listCustomerEvents(c, tenant, site, user, after));
  beforeAll(async () => {
    await admin.query(
      `create role ${role} login password '${password}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit`,
    );
    await admin.query(`grant usage on schema identity,integration,audit to ${role};
    grant select on identity.users,integration.customer_links,integration.customer_facts to ${role};
    grant select,insert on integration.customer_events,integration.customer_event_subjects to ${role};
    grant insert on audit.audit_log to ${role}`);
    pool = new Pool({ ...config, user: role, password });
    await admin.query(
      "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test'),($3,$4,'other')",
      [tenant, 'test-' + tenant, other, 'test-' + other],
    );
    for (const user of [requester, actor, player, payer])
      await admin.query('insert into identity.users(tenant_id,id) values ($1,$2)', [tenant, user]);
    for (const s of [owner, member, buyer]) {
      await admin.query(
        "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'LUNDA','demo','GUEST',$3)",
        [tenant, s.sourceId, randomUUID()],
      );
      await admin.query(
        "insert into integration.customer_links(tenant_id,station_id,source_id,state,user_id,proof_id) values ($1,$2,$3,'LINKED',$4,$5)",
        [tenant, station, s.sourceId, s.customerId, randomUUID()],
      );
      for (const object of [objectId, paymentId])
        await admin.query(
          'insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,$5,$6)',
          [tenant, station, s.sourceId, object, s === owner ? 'LOGIN_ACTOR' : s.role, s.customerId],
        );
    }
  });
  afterAll(async () => {
    await pool?.end();
    await admin.query(`drop owned by ${role}`);
    await admin.query(`drop role ${role}`);
    await admin.end();
  });
  it('rechecks authority under lock and rolls back an event missing a verified participant', async () => {
    let checks = 0;
    const event = attempt();
    let pendingChecks = 0;
    await expect(
      createCustomerEventWriter(pool, {
        ...scope,
        authorize: () =>
          ++pendingChecks === 1 ? Promise.resolve(true) : new Promise<boolean>(() => {}),
      })(event),
    ).rejects.toThrow('CUSTOMER_EVENT_DENIED');
    await expect(
      createCustomerEventWriter(pool, {
        ...scope,
        authorize: () => Promise.resolve(++checks === 1),
      })(event),
    ).rejects.toThrow('CUSTOMER_EVENT_DENIED');
    await expect(
      write({ ...event, subjects: [owner, { ...member, customerId: payer }] }),
    ).rejects.toThrow('CUSTOMER_EVENT_UNBOUND');
    expect(
      (
        await admin.query(
          'select 1 from integration.customer_events where tenant_id=$1 and id=$2',
          [tenant, event.eventId],
        )
      ).rows,
    ).toEqual([]);
  });
  it('deduplicates concurrent deliveries, keeps two attempts and one decision, isolates each role and hides revoked or contradictory facts', async () => {
    const subjects = [owner, member, buyer];
    const start = { ...attempt(), subjects };
    const operationId = start.operationId;
    const retry = { ...attempt(), operationId, subjects };
    const result = {
      ...attempt(),
      operationId,
      subjects,
      requestId: retry.requestId,
      eventType: 'DECISION',
      code: 'BOOKED',
    };
    const payment = {
      ...attempt(),
      subjects,
      objectId: paymentId,
      objectType: 'PAYMENT',
      eventType: 'DECISION',
      code: 'PAID',
    };
    const duplicate = await Promise.all([write(start), write(start)]);
    expect(duplicate.map((x) => x.replayed).sort()).toEqual([false, true]);
    expect(await write({ ...start, receivedAt: '2026-12-21T10:00:00.000Z' })).toEqual({
      id: start.eventId,
      replayed: true,
    });
    await write(retry);
    await write(result);
    await write(payment);
    for (const invalid of [
      { ...start, actorId: player },
      { ...attempt(), operationId, subjects: [owner] },
      { ...attempt(), operationId, subjects, requestId: start.requestId },
      { ...result, eventId: randomUUID(), sourceEventId: randomUUID(), code: 'CANCELLED' },
    ])
      await expect(write(invalid)).rejects.toThrow('CUSTOMER_EVENT_CONFLICT');
    const seen = (await read(requester)).items.filter((x) => x.operationId === operationId);
    expect(seen.map((x) => x.code).sort()).toEqual(['BOOKED', 'STARTED', 'STARTED']);
    expect((await read(player)).items).toEqual([
      expect.objectContaining({
        code: 'BOOKED',
        channel: 'HIDDEN',
        operationId: null,
        participant: 'PLAYER',
      }),
    ]);
    expect((await read(payer)).items).toEqual([
      expect.objectContaining({
        code: 'PAID',
        channel: 'HIDDEN',
        operationId: null,
        participant: 'PAYER',
      }),
    ]);
    expect((await read(requester, undefined, other)).items).toEqual([]);
    expect((await read(actor)).items).toEqual([]);
    expect((await pool.query('select 1 from integration.customer_events')).rows).toEqual([]);
    const outside = await withTenantTransaction(pool, other, (c) =>
      listCustomerEvents(c, tenant, station, requester),
    );
    expect(outside.items).toEqual([]);
    await admin.query(
      "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2 and source_id=$3",
      [tenant, station, member.sourceId],
    );
    await admin.query(
      "insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,'PAYER',$5)",
      [tenant, station, buyer.sourceId, paymentId, player],
    );
    expect((await read(player)).items).toEqual([]);
    expect((await read(payer)).items).toEqual([]);
    await expect(write({ ...attempt(), subjects })).rejects.toThrow('CUSTOMER_EVENT_UNBOUND');
  });
  it('paginates identical timestamps without duplicates and only sees later inserts on refresh', async () => {
    const time = '2026-12-22T00:00:00.000Z';
    const rows = Array.from({ length: 52 }, () => ({
      ...attempt(),
      occurredAt: time,
      receivedAt: time,
    }));
    for (const row of rows) await write(row);
    const first = await read(requester);
    expect(first.items).toHaveLength(50);
    if (!first.next) throw new Error('MISSING_CURSOR');
    await expect(read(payer, first.next)).rejects.toThrow('CUSTOMER_EVENT_CURSOR_INVALID');
    await expect(read(requester, first.next, other)).rejects.toThrow(
      'CUSTOMER_EVENT_CURSOR_INVALID',
    );
    await expect(read(requester, 'bad')).rejects.toThrow('CUSTOMER_EVENT_CURSOR_INVALID');
    const late = { ...attempt(), occurredAt: '2026-12-21T00:00:00.000Z', receivedAt: time };
    await write(late);
    const last = await read(requester, first.next);
    expect(last.next).toBeNull();
    expect(
      [...first.items, ...last.items].filter((x) => x.occurredAt === time).map((x) => x.id),
    ).toEqual(
      rows
        .map((x) => x.eventId)
        .sort()
        .reverse(),
    );
    expect(last.items.map((x) => x.id)).not.toContain(late.eventId);
    const refresh = await read(requester);
    expect((await read(requester, refresh.next ?? undefined)).items.map((x) => x.id)).toContain(
      late.eventId,
    );
    const extra = { ...owner, sourceId: randomUUID() };
    await admin.query(
      "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'LUNDA','demo','GUEST',$3)",
      [tenant, extra.sourceId, randomUUID()],
    );
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,state,user_id,proof_id) values ($1,$2,$3,'LINKED',$4,$5)",
      [tenant, station, extra.sourceId, requester, randomUUID()],
    );
    await admin.query(
      "insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values ($1,$2,$3,$4,'LOGIN_ACTOR',$5)",
      [tenant, station, extra.sourceId, objectId, requester],
    );
    await write({ ...attempt(), subjects: [extra] });
    const anchored = await read(requester);
    await admin.query(
      "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2 and source_id=$3",
      [tenant, station, extra.sourceId],
    );
    await expect(read(requester, anchored.next ?? undefined)).rejects.toThrow(
      'CUSTOMER_EVENT_CURSOR_INVALID',
    );
    expect((await read(requester)).items).toHaveLength(50);
  }, 20000);
});
