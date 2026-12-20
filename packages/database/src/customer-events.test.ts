import { createCustomerPurchaseObserver } from './customer-purchase.js';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenantTransaction } from './connection.js';
import {
  createCustomerEventWriter,
  hashCustomerEvent,
  listCustomerEvents,
  customerEventFilters,
  createCustomerDisplay,
  createCustomerIncidentBinder,
  listCustomerIncidents,
  listStationDiagnostics,
  recordCustomerGap,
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

it('limits diagnostics to a typed query and rejects client-supplied identity on display', async () => {
  for (const query of [
    { from: at, to: at },
    { to: '2026-02-31T12:00:00Z' },
    { message: 'private' },
    { channel: 'ALL' },
    { code: 'free text' },
    { eventId: 'other' },
  ])
    expect(customerEventFilters.safeParse(query).success).toBe(false);
  expect(
    customerEventFilters.safeParse({ from: '2026-12-20T10:00:00Z', to: '2026-12-20T10:00:01.123Z' })
      .success,
  ).toBe(true);
  const pool = new Pool();
  try {
    const display = createCustomerDisplay(pool, {
      tenant,
      station,
      actorId: actor,
      customerId: requester,
      sessionId: randomUUID(),
      stillCurrent: () => Promise.resolve(false),
    });
    const signal = { receiptId: randomUUID(), templateCode: 'BOOKED', locale: 'ru-RU' };
    await expect(display.confirm({ ...signal, ...{ customerId: payer } })).rejects.toThrow(
      'CUSTOMER_DISPLAY_DENIED',
    );
    await expect(display.confirm(signal)).rejects.toThrow('CUSTOMER_DISPLAY_DENIED');
    await expect(
      recordCustomerGap(pool, { ...scope, channel: 'IOS', category: 'OTHER' }),
    ).rejects.toThrow('CUSTOMER_GAP_INVALID');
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
  // Grants and DROP OWNED change the same PostgreSQL catalog rows across these suites.
  const admin = new Pool({ ...config, max: 1, idleTimeoutMillis: 0 });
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
    await admin.query("select pg_advisory_lock(hashtextextended('customer-test-roles-v1',0))");
    await admin.query(
      `create role ${role} login password '${password}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit`,
    );
    await admin.query(`grant usage on schema identity,integration,audit,support,commerce to ${role};
 grant select(tenant_id,id,actor_user_id,originating_session_id,dispatch_started_at,updated_at,state) on commerce.monthly_purchase_attempts to ${role};
    grant select (tenant_id,id,owner_user_id,internal_only) on support.tickets to ${role};
    grant select,insert on integration.customer_display_grants,integration.customer_displays,
      integration.customer_incident_links,integration.customer_diagnostic_gaps to ${role};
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
  it('recovers payment from dispatch, binds display to the original live session and never replays the charge', async () => {
    const operationId = randomUUID(),
      sessionId = randomUUID(),
      mappingId = randomUUID();
    const site = randomUUID();
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,state,user_id,proof_id) values($1,$2,$3,'LINKED',$4,gen_random_uuid())",
      [tenant, site, owner.sourceId, requester],
    );
    const service = createCustomerPurchaseObserver(pool, { tenant, station: site });
    const identity = {
      tenantId: tenant,
      userId: requester,
      channel: 'IOS' as const,
      sessionId,
      stillCurrent: () => Promise.resolve(true),
    };
    await admin.query(
      "insert into identity.refresh_sessions(tenant_id,id,user_id,family_id,token_hash,expires_at) values($1,$2,$3,gen_random_uuid(),$4,now()+interval '1 hour')",
      [tenant, sessionId, requester, randomUUID().replaceAll('-', '').repeat(2)],
    );
    await admin.query(
      "insert into integration.external_entity_map(id,tenant_id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at) values($1,$2,'VIVA','viva_profile',$3,$4,'synced',now())",
      [mappingId, tenant, requester, randomUUID()],
    );
    await admin.query(
      `insert into commerce.monthly_purchase_attempts(tenant_id,id,actor_user_id,originating_session_id,key_sha256,offer_id,provider_client_id,provider_mapping_id,state,quote,quote_expires_at,dispatch_started_at,consent,consent_hash)
 values($1,$2,$3,$4,$5,'862670f6-a476-4a18-aecb-9e27661fbad3','synthetic',$6,'UNKNOWN','{}',now(),now(),'{}',$5)`,
      [tenant, operationId, requester, sessionId, 'sha256:' + '1'.repeat(64), mappingId],
    );
    await expect(
      service.issue({ ...identity, sessionId: randomUUID() }, operationId),
    ).rejects.toThrow('DENIED');
    expect(
      await service.observe(
        { ...identity, stillCurrent: () => Promise.resolve(false) },
        operationId,
      ),
    ).toBeUndefined();
    expect(await service.observe(identity, operationId)).toBeUndefined();
    await admin.query(
      'insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,$5,$6)',
      [tenant, site, owner.sourceId, operationId, 'LOGIN_ACTOR', requester],
    );
    await expect(service.issue(identity, operationId)).rejects.toThrow('DENIED');
    await admin.query(
      "update commerce.monthly_purchase_attempts set state='PAID',updated_at=now(),receipt='{}' where tenant_id=$1 and id=$2",
      [tenant, operationId],
    );
    const receipt = await service.issue(identity, operationId);
    const signal = { receiptId: receipt.receiptId, templateCode: 'PAID', locale: 'ru-RU' };
    await expect(service.confirm({ ...identity, sessionId: randomUUID() }, signal)).rejects.toThrow(
      'DENIED',
    );
    expect(await service.confirm(identity, signal)).toMatchObject({ replayed: false });
    expect(await service.confirm(identity, signal)).toMatchObject({ replayed: true });
    expect(await service.issue(identity, operationId)).toEqual(receipt);
    expect(
      (
        await admin.query(
          'select code from integration.customer_events where tenant_id=$1 and operation_id=$2 order by ordinal',
          [tenant, operationId],
        )
      ).rows,
    ).toEqual([{ code: 'STARTED' }, { code: 'OUTCOME_UNKNOWN' }, { code: 'PAID' }]);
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
  const filtered = (filters: unknown, user: string = requester, after?: string) =>
    withTenantTransaction(pool, tenant, (c) =>
      listCustomerEvents(c, tenant, station, user, after, filters),
    );
  const incidents = (user: string = requester) =>
    withTenantTransaction(pool, tenant, (c) => listCustomerIncidents(c, tenant, station, user));
  const diagnostics = () =>
    withTenantTransaction(pool, tenant, (c) => listStationDiagnostics(c, tenant, station));

  it('distinguishes a server decision from one display and rejects session, customer, locale, receipt, scope and grant substitutions', async () => {
    const now = new Date(Date.now() - 10000).toISOString();
    const event = {
      ...attempt(),
      eventType: 'DECISION',
      code: 'BOOKED',
      occurredAt: now,
      receivedAt: now,
    };
    await write(event);
    const context = {
      tenant,
      station,
      actorId: actor,
      customerId: requester,
      sessionId: randomUUID(),
      stillCurrent: () => Promise.resolve(true),
    };
    const create = (changes: Partial<typeof context> = {}) =>
      createCustomerDisplay(pool, { ...context, ...changes });
    const service = create();
    const request = {
      decisionId: event.eventId,
      operationId: event.operationId,
      requestId: event.requestId,
      locale: 'ru-RU' as const,
    };
    const grant = await service.issue(request);
    expect(await service.issue(request)).toEqual(grant);
    expect(grant.templateCode).toBe('BOOKED');
    const signal = {
      receiptId: grant.receiptId,
      templateCode: grant.templateCode,
      locale: grant.locale,
    };
    for (const change of [
      { operationId: other },
      { requestId: other },
      { decisionId: other },
      { locale: 'en-US' as const },
    ])
      await expect(service.issue({ ...request, ...change })).rejects.toThrow(
        'CUSTOMER_DISPLAY_DENIED',
      );
    for (const change of [
      { sessionId: other },
      { customerId: payer },
      { actorId: player },
      { station: other },
      { tenant: other },
    ])
      await expect(create(change).confirm(signal)).rejects.toThrow('CUSTOMER_DISPLAY_DENIED');
    for (const change of [{ receiptId: other }, { templateCode: 'PAID' }, { locale: 'en-US' }])
      await expect(service.confirm({ ...signal, ...change })).rejects.toThrow(
        'CUSTOMER_DISPLAY_DENIED',
      );
    let checks = 0;
    await expect(
      create({ stillCurrent: () => Promise.resolve(++checks === 1) }).confirm(signal),
    ).rejects.toThrow('CUSTOMER_DISPLAY_DENIED');
    const query = { operationId: event.operationId };
    expect((await filtered(query)).items).toEqual([
      expect.objectContaining({ shown: false, eventType: 'DECISION' }),
    ]);
    const both = await Promise.all([service.confirm(signal), service.confirm(signal)]);
    expect(both.map((x) => x.replayed).sort()).toEqual([false, true]);
    expect(both[0].id).toBe(both[1].id);
    await expect(write({ ...attempt(), eventId: both[0].id })).rejects.toThrow(
      'CUSTOMER_EVENT_CONFLICT',
    );
    const page = await filtered(query);
    expect(page.items).toEqual([
      expect.objectContaining({
        id: both[0].id,
        shown: true,
        eventType: 'SHOWN',
        decisionId: event.eventId,
        locale: 'ru-RU',
      }),
      expect.objectContaining({ id: event.eventId, shown: true, eventType: 'DECISION' }),
    ]);
    const visible = JSON.stringify(page);
    for (const secret of [grant.receiptId, context.sessionId, context.actorId])
      expect(visible).not.toContain(secret);
    expect((await filtered({ eventId: both[0].id })).items).toEqual([page.items[0]]);
    expect((await filtered(query, payer)).items).toEqual([]);
    expect((await incidents()).coverage.shown).toBeGreaterThan(0);
    expect((await pool.query('select 1 from integration.customer_display_grants')).rows).toEqual(
      [],
    );
    await admin.query(
      "update integration.customer_display_grants set issued_at=now()-interval '16 minutes', expires_at=now()-interval '1 minute' where tenant_id=$1 and receipt_id=$2",
      [tenant, grant.receiptId],
    );
    await expect(service.confirm(signal)).rejects.toThrow('CUSTOMER_DISPLAY_DENIED');
  });
  it('orders attempts by event time, keeps receipt status on its own decision and attributes retries by request', async () => {
    const start = Date.now() - 60000;
    const time = (n: number) => new Date(start + n * 1000).toISOString();
    const first = { ...attempt(), occurredAt: time(1), receivedAt: time(6) };
    const { operationId } = first;
    const retry = { ...attempt(), operationId, occurredAt: time(3), receivedAt: time(3) };
    const original = {
      ...attempt(),
      operationId,
      requestId: first.requestId,
      occurredAt: time(2),
      receivedAt: time(7),
      eventType: 'DECISION',
      code: 'SLOT_TAKEN',
    };
    const correction = {
      ...attempt(),
      operationId,
      requestId: retry.requestId,
      occurredAt: time(4),
      receivedAt: time(4),
      eventType: 'DECISION',
      code: 'BOOKED',
      objectVersion: 2,
    };
    for (const step of [retry, correction, first, original]) await write(step);
    const display = createCustomerDisplay(pool, {
      tenant,
      station,
      actorId: actor,
      customerId: requester,
      sessionId: randomUUID(),
      stillCurrent: () => Promise.resolve(true),
    });
    const show = async (event: typeof original) => {
      const grant = await display.issue({
        decisionId: event.eventId,
        operationId,
        requestId: event.requestId,
        locale: 'ru-RU',
      });
      return display.confirm({
        receiptId: grant.receiptId,
        templateCode: grant.templateCode,
        locale: grant.locale,
      });
    };
    const previous = await show(original);
    const page = (await filtered({ operationId })).items;
    expect(page).toEqual([
      expect.objectContaining({ id: previous.id, decisionId: original.eventId, retry: false }),
      expect.objectContaining({
        id: correction.eventId,
        retry: true,
        shown: false,
        correction: true,
      }),
      expect.objectContaining({ id: retry.eventId, retry: true }),
      expect.objectContaining({ id: original.eventId, retry: false, shown: true, late: true }),
      expect.objectContaining({ id: first.eventId, retry: false, late: true }),
    ]);
    const latest = await show(correction);
    expect((await filtered({ eventId: latest.id })).items[0]).toMatchObject({
      retry: true,
      decisionId: correction.eventId,
    });
    expect((await filtered({ eventId: correction.eventId })).items[0]).toMatchObject({
      retry: true,
      shown: true,
      correction: true,
    });
    const same = randomUUID();
    const pair = [
      { ...attempt(), operationId: same },
      { ...attempt(), operationId: same },
    ].sort((a, b) => a.eventId.localeCompare(b.eventId));
    for (const step of pair.reverse()) await write(step);
    expect((await filtered({ operationId: same })).items.map((item) => item.retry)).toEqual([
      true,
      false,
    ]);
  });
  it('groups retries and an out-of-order correction, isolates contact-free support links and computes coverage', async () => {
    const start = Date.now() - 40000;
    const time = (n: number) => new Date(start + n * 1000).toISOString();
    const operationId = randomUUID();
    const ticketId = randomUUID(),
      foreignTicket = randomUUID();
    await admin.query(
      "insert into support.tickets(tenant_id,id,owner_user_id,subject,category) values ($1,$2,$3,'synthetic-a','TECHNICAL'),($1,$4,$5,'synthetic-b','TECHNICAL')",
      [tenant, ticketId, requester, foreignTicket, payer],
    );
    const before = await diagnostics();
    const event = (n: number) => ({
      ...attempt(),
      operationId,
      occurredAt: time(n),
      receivedAt: time(n),
    });
    for (let n = 0; n < 4; n++) {
      const step = event(2 * n);
      await write(step);
      const failure = {
        ...event(2 * n + 1),
        eventType: 'FAILURE',
        code: 'TECHNICAL',
        requestId: step.requestId,
      };
      if (n === 0)
        await expect(write({ ...failure, ticketId: foreignTicket })).rejects.toThrow(
          'CUSTOMER_EVENT_UNBOUND',
        );
      await write(n === 0 ? { ...failure, ticketId } : failure);
    }
    const result = { ...event(11), eventType: 'DECISION', objectVersion: 2, code: 'BOOKED' };
    await write(result);
    const previous = {
      ...event(9),
      eventType: 'DECISION',
      code: 'SLOT_TAKEN',
      receivedAt: time(12),
    };
    await write(previous);
    const steps = await filtered({
      operationId,
      objectType: 'BOOKING',
      channel: 'LK2_WEB',
      from: time(0),
      to: time(12),
    });
    expect(steps.items.length).toBe(10);
    expect(steps.items[0]).toMatchObject({ id: result.eventId, correction: true });
    expect(steps.items[1]).toMatchObject({ id: previous.eventId, late: true });
    expect(steps.items.filter((x) => x.eventType === 'ATTEMPT' && x.retry)).toHaveLength(3);
    expect((await filtered({ operationId, code: 'TECHNICAL', to: time(7) })).items).toHaveLength(3);
    expect((await filtered({ operationId, channel: 'IOS' })).items).toEqual([]);
    const anchor = (await read(requester)).next;
    if (anchor)
      await expect(filtered({ operationId }, requester, anchor)).rejects.toThrow(
        'CUSTOMER_EVENT_CURSOR_INVALID',
      );
    const bind = createCustomerIncidentBinder(pool, {
      tenant,
      station,
      customerId: requester,
      stillCurrent: () => Promise.resolve(true),
    });
    await expect(bind({ eventId: previous.eventId, ticketId: foreignTicket })).rejects.toThrow(
      'CUSTOMER_INCIDENT_DENIED',
    );
    await expect(bind({ eventId: result.eventId, ticketId })).rejects.toThrow(
      'CUSTOMER_INCIDENT_DENIED',
    );
    const link = { eventId: previous.eventId, ticketId };
    expect((await bind(link)).replayed).toBe(false);
    expect((await bind(link)).replayed).toBe(true);
    const report = await incidents();
    expect(report.items.filter((x) => x.operationId === operationId)).toEqual([
      expect.objectContaining({
        attempts: 4,
        recovered: true,
        ticketId,
        category: 'CONFLICT',
        owner: 'OPERATIONS',
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain('synthetic-a');
    expect((await incidents(payer)).items).toEqual([]);
    const after = await diagnostics();
    expect(after.technicalOperations).toBe(before.technicalOperations + 1);
    expect(after.attempts).toBe(before.attempts + 4);
    expect(after.missingDisplay).toBe(before.missingDisplay + 2);
    expect(after.recovered).toBe(before.recovered + 1);
    expect(after.affectedCustomers).toBeGreaterThan(0);
  });
  it('deduplicates anonymous telemetry and isolates station aggregates from clients', async () => {
    const input = {
      ...scope,
      sourceEventId: randomUUID(),
      channel: 'IOS',
      appVersion: '1.2.3',
      category: 'UNBOUND',
    };
    expect((await recordCustomerGap(pool, input)).replayed).toBe(false);
    expect((await recordCustomerGap(pool, input)).replayed).toBe(true);
    await expect(recordCustomerGap(pool, { ...input, category: 'DROPPED' })).rejects.toThrow(
      'CUSTOMER_GAP_CONFLICT',
    );
    const stats = await diagnostics();
    expect(stats.items).toEqual([
      { channel: 'IOS', source: 'LK2_API', appVersion: '1.2.3', category: 'UNBOUND', count: 1 },
    ]);
    expect(JSON.stringify(stats)).not.toContain(requester);
    expect(JSON.stringify(await incidents())).not.toContain('UNBOUND');
    expect(
      (await withTenantTransaction(pool, tenant, (c) => listStationDiagnostics(c, tenant, other)))
        .items,
    ).toEqual([]);
  });
});
