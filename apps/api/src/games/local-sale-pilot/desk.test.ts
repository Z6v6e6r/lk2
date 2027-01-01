import { randomUUID as uid } from 'node:crypto';
import { PadlHubApiClient, createGameSalesDeskClient } from '@phub/api-sdk';
import { loadConfig } from '@phub/config';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import f from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { buildApp } from '../../app.js';
import type { AuthService } from '../../auth/auth-service.js';
import { prepareDeskCancellation, type SaleDesk } from './desk.js';
import { GameRefundRepository } from '../../../../../packages/database/src/game-refund-repository.js';
import { order } from './sale.js';

const {
  tenantId,
  stationId,
  sellerId,
  sellerProfileId,
  sellerProfileVersion,
  acquiringRouteId,
  serviceId,
  serviceVersion,
} = f.profile;
const { orderId, bookingId, gameId, courtId, amountMinor, startsAt, endsAt } = f.paid;
const { attemptId } = f.attempt;
const actorId = 'aaaaaaaa-0000-4000-8000-000000000001',
  sessionId = uid(),
  participantId = uid(),
  payerId = uid(),
  merchantId = uid(),
  cashboxId = uid(),
  bankId = uid();
const now = '2030-01-16T15:15:00.000Z',
  expiresAt = '2030-01-16T15:20:00.000Z',
  day = '2030-01-16';
const config = loadConfig({
  APP_ENV: 'ci',
  VIVA_MODE: 'mock',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: uid(),
  JWT_REFRESH_SECRET: uid(),
});
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
const grants = [
  'shift.read',
  'attendance.write',
  'attendance.correct',
  'refund.read',
  'refund.request',
  'refund.decide',
  'refund.record',
  'refund.verify',
  'schedule.write',
  'schedule.hold',
].map((g) => 'game_sales.' + g);
const identity = {
  tenantId,
  actorId,
  sessionId,
  stationId,
  environment: 'test' as const,
  identityRevision: 1,
};
const binding = {
  tenantId,
  actorId,
  stationId,
  environment: 'test' as const,
  identityRevision: 1,
  cupActorId: 'cup-demo',
  active: true as const,
  expiresAt,
};
const link = { ...binding, version: 1 as const };
const selection = { ...identity, orderId, participantId, courtId, validUntil: expiresAt };
const account = { tenantId, sellerId, environment: 'test' as const, inn: '0'.repeat(10) };
const attendance = { expectedVersion: 3, reason: 'initial', attendanceStatus: 'present' } as const;
const request = {
  expectedVersion: 3,
  reason: 'service_adjustment',
  currency: 'RUB',
  amountMinor: 200000,
} as const;
const deskPath = '/admin/api/v1/sandbox/game-sales';
const shifts = '/shifts?stationId=' + stationId + '&day=' + day;
const refunds = '/orders/' + orderId + '/refunds';
const visits = '/orders/' + orderId + '/attendance';
const rows = (...values: unknown[]) => ({ rows: structuredClone(values), rowCount: values.length });
type Receipt = { aggregateId: string; version: number; payloadDigest: string; outcome: unknown };
type Refund = {
  refundId: string;
  state: string;
  requestedBy: string;
  decidedBy?: string;
  amountMinor: number;
  orderId: string;
  attemptId: string;
  version: number;
};

// The real L06/L14/L15 SQL dispatches over an isolated transaction double.
function journal() {
  let committed = {
    version: 3,
    reserved: 0,
    refunds: [] as Refund[],
    events: [] as string[],
    receipt: new Map<string, Receipt>(),
  };
  const flags = {
    onOutbox: () => {},
    wrongStation: false,
    expired: false,
    decision: null as unknown,
  };
  const log: string[] = [];
  const connect = vi.fn(() => {
    const draft = structuredClone(committed);
    let commandKey = '';
    return Promise.resolve({
      release() {},
      query(raw: string, args: unknown[] = []) {
        const sql = raw.replace(/\s+/g, ' ').trim();
        log.push(sql);
        if (sql === 'commit') {
          committed = draft;
          return rows();
        }
        if (
          sql === 'rollback' ||
          sql === 'begin' ||
          sql.includes('pg_advisory') ||
          sql.startsWith('set local') ||
          sql.includes('set_config')
        )
          return rows();
        if (sql.startsWith('select to_char')) return rows({ now: '2030-01-16T15:15:00.000000Z' });
        if (args[0] !== tenantId) throw Error('wrong tenant');
        if (sql.startsWith('select c.payload_digest')) return rows();
        if (sql.startsWith('select a.new_value decision'))
          return flags.decision ? rows({ decision: flags.decision }) : rows();
        if (sql.startsWith('select c.aggregate_id')) {
          const result = draft.receipt.get(args.slice(1).join('/'));
          return result ? rows(result) : rows();
        }
        if (sql.startsWith('select order_id'))
          return draft.refunds.some((v) => v.refundId === args[1]) ? rows({ orderId }) : rows();
        if (sql.startsWith('select o.id')) {
          if (args[1] !== orderId) return rows();
          if (args.length > 2 && (args[2] !== stationId || args[3] !== courtId)) return rows();
          const station = flags.wrongStation ? uid() : stationId;
          return rows({
            orderId,
            payerId,
            bookingId,
            gameId,
            version: draft.version,
            amountMinor,
            capturedMinor: amountMinor,
            refundedMinor: 0,
            reservedMinor: draft.reserved,
            snapshot: {
              order: {
                tenantId,
                stationId: station,
                orderId,
                courtId,
                serviceId,
                serviceVersion,
                amountMinor,
                currency: 'RUB',
                startsAt,
                endsAt,
                poolVersion: 1,
                mappingVersion: 1,
                saleScope: 'NEW_SALE_PREBLOCKED',
                seller: { profile: { ...f.profile, stationId: station }, merchantId, cashboxId },
              },
              bookingId,
              gameId,
              priceVersion: 2,
              termsVersion: 1,
              contactVersion: 1,
            },
          });
        }
        if (sql.startsWith('select t.state')) return rows({ state: 'captured', valid: true });
        if (sql.startsWith('select b.state'))
          return rows({
            bookingState: 'confirmed',
            gameState: 'SCHEDULED',
            startsAt: '2030-01-16T15:00:00.000000Z',
            endsAt: '2030-01-16T16:30:00.000000Z',
          });
        if (sql.startsWith('select id "participantId"'))
          return rows({ participantId, role: 'ORGANIZER', userId: payerId });
        if (sql.startsWith('select coalesce'))
          return rows({ clear: true, cancellation: false, receiptPending: false, revision: 0 });
        if (
          sql.startsWith('select a.new_value') ||
          sql.startsWith('select revision') ||
          sql.startsWith('select d.id')
        )
          return rows();
        if (sql.startsWith('select t.id'))
          return rows({
            attemptId,
            bankId,
            amountMinor,
            state: 'captured',
            observation: { attemptId, paymentStatus: 'captured', finalDeclineEvidence: null },
          });
        if (sql.startsWith('select o.refunded_minor'))
          return rows({
            refundedMinor: 0,
            reservedMinor: draft.reserved,
            stationId,
            sellerId,
            serviceId,
            serviceVersion,
            profileId: sellerProfileId,
            profileVersion: sellerProfileVersion,
            routeId: acquiringRouteId,
          });
        if (sql.startsWith('select f.id')) return rows(...draft.refunds);
        if (sql.startsWith('select id from locations.profiles')) return rows({ id: stationId });
        if (sql.startsWith('select court_id from games.sale_resources'))
          return rows({ court_id: courtId });
        if (sql.startsWith('with locked_hold as materialized')) {
          const saved = draft.receipt.get(commandKey);
          if (!saved || saved.aggregateId !== args[1] || !draft.events.includes('hold.created'))
            throw Error('hold not recorded before final check');
          return flags.expired ? rows() : rows({});
        }
        if (sql.startsWith('select 1 from games.sale_bookings')) return rows();
        if (
          sql.startsWith('insert into games.sale_resources') ||
          sql.startsWith('update games.sale_intervals') ||
          sql.startsWith('insert into games.sale_intervals')
        )
          return rows({});
        if (
          sql.startsWith('select r.court_id') ||
          sql.startsWith('select i.id from games.sale_intervals')
        )
          return rows({ id: uid() });
        if (sql.startsWith('select i.id,i.starts_at'))
          return rows({
            id: uid(),
            starts_at: new Date(startsAt),
            ends_at: new Date(endsAt),
            pool_version: 1,
            expires_at: new Date(expiresAt),
          });
        if (sql.startsWith('insert into games.sale_bookings')) {
          if (args[4] !== 'desk' || args[5] !== null || args[6] !== null) throw Error('not desk');
        } else if (sql.startsWith('insert into games.sale_refunds')) {
          draft.refunds.push({
            refundId: String(args[1]),
            orderId,
            attemptId,
            requestedBy: String(args[5]),
            state: 'requested',
            amountMinor: Number(args[4]),
            version: 1,
          });
        } else if (sql.startsWith('update games.sale_refunds')) {
          const item = draft.refunds.find(
            (r) => r.refundId === args[1] && r.version === args[5] && r.state === args[12],
          );
          if (!item) return rows();
          item.state = String(args[6]);
          item.decidedBy = String(args[7]);
          item.version++;
        } else if (sql.startsWith('update games.sale_orders')) {
          draft.version++;
          draft.reserved += Number(args[3] ?? 0);
        } else if (sql.startsWith('insert into games.sale_commands')) {
          commandKey = args.slice(2, 5).join('/');
          draft.receipt.set(commandKey, {
            aggregateId: String(args[6]),
            payloadDigest: String(args[5]),
            version: Number(args[7]),
            outcome: null,
          });
        } else if (sql.startsWith('insert into audit.audit_log')) {
          draft.receipt.get(commandKey)!.outcome = args[6];
        } else if (sql.startsWith('insert into audit.outbox_events')) {
          draft.events.push(String(args[2]));
          flags.onOutbox();
        } else throw Error('unexpected query ' + sql);
        return rows({});
      },
    });
  });
  const pool = {
    connect,
    query: (sql: string) => {
      if (!sql.includes('identity.tenants')) throw Error('not a tenant read');
      return Promise.resolve(rows({ id: tenantId }));
    },
  } as unknown as Pool;
  return { pool, connect, log, flags, read: () => committed };
}
async function setup(env: typeof config.APP_ENV = 'ci') {
  const db = journal();
  const scope = {
    ...binding,
    sessionId,
    revision: 1,
    contractVersion: 1 as const,
    cupStationKey: 'station-test',
    grants: [...grants],
  };
  const snapshot = { ...identity, snapshotId: uid(), day, asOf: now };
  const page = {
    snapshot,
    cursor: null as string | null,
    page: {
      day,
      asOf: now,
      stationId,
      nextCursor: null as string | null,
      orders: [order.parse(f.paid)],
      differences: [
        { ...f.difference, assigneeRole: 'finance' as const, reason: 'REFUND_UNVERIFIED' as const },
      ],
    },
  };
  const shift = vi.fn<SaleDesk['shift']>(() => Promise.resolve(page));
  const evidence = vi.fn<SaleDesk['evidence']>(() => ({
    recorded: () => null,
    readStatement: () => Promise.resolve(null),
    route: {
      seller: account,
      matchesPublishedInn: () => true,
      acquiring: {
        ...account,
        merchantId,
        routeId: acquiringRouteId,
        bank: 'alfa',
        issuesReceipts: false,
      },
      fiscal: {
        ...account,
        cashboxId,
        routeId: f.profile.fiscalRouteId,
        policyVersion: f.profile.fiscalPolicyVersion,
        directIssuance: true,
      },
    },
  }));
  const schedule = {
    ...f.schedule,
    mode: 'PREBLOCKED' as const,
    slots: f.schedule.slots.map((slot) => ({ ...slot, currency: 'RUB' as const })),
  };
  const flags = { active: true };
  const port: SaleDesk = {
    environment: 'test',
    pool: db.pool,
    current: () => (flags.active ? scope : null),
    byCup: () => [link],
    byLk2: () => [link],
    shift,
    cursor: () => null,
    participant: () => selection,
    approved: () => false,
    evidence,
    capacity: (_s, _court, grant) => ({
      tenantId,
      actorId,
      stationId,
      courtId,
      mappingVersion: 1,
      approvedSchedule: schedule,
      grant,
      validUntil: expiresAt,
      holdSeconds: 60,
      bufferMinutes: 0,
      exclusions: [],
      covered: { startsAt, endsAt, poolVersion: 1 },
      environment: 'test',
    }),
  };
  const authService = {
    isAccessSessionActive: () => Promise.resolve(flags.active),
  } as unknown as AuthService;
  const app = await buildApp({
    config: { ...config, APP_ENV: env },
    logger: createLogger('desk-test', 'silent'),
    pool: db.pool,
    authService,
    gameSaleDesk: port,
  });
  apps.push(app);
  const token = (
    permissions: string[] = grants,
    roles: string[] = ['admin'],
    audience = config.JWT_ADMIN_AUDIENCE,
    subject: string = actorId,
    session: string = sessionId,
  ) =>
    new SignJWT({ tenants: [tenantId], roles, permissions, sid: session })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(subject)
      .setIssuer(config.JWT_ISSUER)
      .setAudience(audience)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
  const valid = await token();
  const send = (path: string, body?: object, key?: string, jwt = valid, platform = 'cup-admin') =>
    app.inject({
      method: body ? 'POST' : 'GET',
      url: deskPath + path,
      headers: {
        authorization: 'Bearer ' + jwt,
        'x-app-platform': platform,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
  const sdk = createGameSalesDeskClient(
    new PadlHubApiClient({
      baseUrl: 'https://test.invalid',
      tenantKey: 'sandbox',
      platform: 'cup-admin',
      appVersion: 'test',
      initialAccessToken: valid,
      fetchImplementation: async (input, init) => {
        const req = new Request(input, init),
          url = new URL(req.url);
        expect(url.origin).toBe('https://test.invalid');
        const reply = await app.inject({
          method: req.method === 'GET' ? 'GET' : 'POST',
          url: url.pathname + url.search,
          headers: Object.fromEntries(req.headers.entries()),
          ...(req.body ? { payload: await req.text() } : {}),
        });
        expect(reply.headers['cache-control']).toContain('no-store');
        return new Response(reply.body, {
          status: reply.statusCode,
          headers: { 'content-type': 'application/json' },
        });
      },
    }),
  );
  return { db, flags, port, scope, snapshot, page, sdk, send, token, shift, evidence, schedule };
}
describe('L18 CUP desk with verified admin sessions', () => {
  it('serves only L01 through the admin SDK and binds a cursor to an actor and immutable snapshot', async () => {
    const h = await setup();
    const cursor = uid();
    const snap = structuredClone(h.snapshot);
    h.port.cursor = (_s, c) => (c === cursor ? snap : null);
    h.page.page.nextCursor = cursor;
    const view = await h.sdk.shift(stationId, day);
    expect(view).toStrictEqual(h.page.page);
    expect(JSON.stringify(view)).not.toContain(actorId);
    h.page.cursor = cursor;
    h.page.page.nextCursor = null;
    expect(await h.sdk.shift(stationId, day, cursor)).toStrictEqual(h.page.page);
    h.snapshot.snapshotId = uid();
    expect((await h.send(shifts + '&cursor=' + cursor)).statusCode).toBe(403);
    snap.actorId = uid();
    expect((await h.send(shifts + '&cursor=' + cursor)).statusCode).toBe(403);
    expect(h.shift).toHaveBeenCalledTimes(3);
  });
  it('rejects forged fields, unrelated differences, out-of-day orders, duplicates and extra personal fields', async () => {
    const h = await setup();
    for (const value of [
      { ...h.page.page, orders: [{ ...f.paid, phone: 'private' }] },
      { ...h.page.page, orders: [{ ...f.paid, stationId: uid() }] },
      { ...h.page.page, differences: [{ ...f.difference, orderId: uid() }] },
      { ...h.page.page, orders: [f.paid, f.paid] },
      { ...h.page.page, orders: [{ ...f.paid, startsAt: '2030-01-15T20:59:59Z' }] },
      { ...h.page.page, orders: [{ ...f.paid, amountMinor: 0 }] },
    ]) {
      h.shift.mockResolvedValueOnce({ ...h.page, page: value } as typeof h.page);
      const response = await h.send(shifts);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private');
    }
    expect((await h.send(shifts + '&actorId=' + uid())).statusCode).toBe(400);
    expect((await h.send(shifts.replace(stationId, uid()))).statusCode).toBe(403);
    expect(h.shift).toHaveBeenCalledTimes(6);
  });
  it('requires an active, individually mapped admin JWT, exact permissions, CUP platform and one live station role', async () => {
    const h = await setup();
    for (const [jwt, status] of [
      [await h.token(grants, ['admin'], config.JWT_AUDIENCE), 401],
      [await h.token(['*']), 403],
      [await h.token(grants, ['client']), 403],
      [await h.token(grants, ['admin'], config.JWT_ADMIN_AUDIENCE, uid()), 403],
      ['shared-operator', 401],
    ] as const)
      expect((await h.send(shifts, undefined, undefined, jwt)).statusCode).toBe(status);
    expect((await h.send(shifts, undefined, undefined, undefined, 'web')).statusCode).toBe(403);
    h.flags.active = false;
    expect((await h.send(shifts)).statusCode).toBe(401);
    h.flags.active = true;
    for (const change of [
      { actorId: uid() },
      { sessionId: uid() },
      { tenantId: uid() },
      { stationId: uid() },
      { identityRevision: 2 },
      { expiresAt: now },
      { grants: ['*'] },
    ]) {
      h.port.current = () => ({ ...h.scope, ...change });
      expect((await h.send(shifts)).statusCode).toBe(403);
    }
    h.port.current = () => h.scope;
    for (const links of [
      [],
      [link, link],
      [{ ...link, actorId: uid() }],
      [{ ...link, expiresAt: now }],
    ]) {
      h.port.byLk2 = () => links;
      expect((await h.send(shifts)).statusCode).toBe(403);
    }
    expect(h.shift).not.toHaveBeenCalled();
  });
  it('blocks a revoked admin session before commit even with unchanged role grants', async () => {
    const h = await setup();
    h.db.flags.onOutbox = () => {
      h.flags.active = false;
    };
    expect((await h.send(refunds, request, uid())).statusCode).toBe(403);
    expect(h.db.log.at(-1)).toBe('rollback');
    expect(h.db.read().events).toEqual([]);
    expect(h.db.read().reserved).toBe(0);
    h.flags.active = true;
    h.port.byLk2 = () => [{ ...link, actorId: actorId.toUpperCase() }];
    expect((await h.send(shifts)).statusCode).toBe(403);
    expect(h.shift).not.toHaveBeenCalled();
  });
  it('rechecks the actor after an awaited shift read', async () => {
    const h = await setup();
    h.shift.mockImplementationOnce(() => {
      h.scope.revision++;
      return Promise.resolve(h.page);
    });
    const reply = await h.send(shifts);
    expect(reply.statusCode).toBe(403);
    expect(reply.body).not.toContain(orderId);
  });
  it('keeps the integration absent outside local and ci', async () => {
    const h = await setup('staging');
    expect((await h.send(shifts)).statusCode).toBe(404);
    expect(h.shift).not.toHaveBeenCalled();
  });
  it('uses the server participant in L14, rejects impersonation and requires a distinct correction grant', async () => {
    const h = await setup();
    expect((await h.send(visits, { ...attendance, participantId: uid() }, uid())).statusCode).toBe(
      400,
    );
    expect((await h.send(visits, attendance)).statusCode).toBe(400);
    h.scope.grants = grants.filter((g) => g !== 'game_sales.attendance.correct');
    expect(
      (
        await h.send(
          visits,
          { ...attendance, reason: 'correction', correctionEvidenceId: uid() },
          uid(),
        )
      ).statusCode,
    ).toBe(403);
    expect(h.db.connect).not.toHaveBeenCalled();
    const reply = await h.sdk.attendance(orderId, attendance, uid());
    expect(reply).toEqual({
      bookingId,
      version: 4,
      attendanceStatus: 'present',
      serviceStatus: 'not_provided',
    });
    expect(h.db.read().events).toEqual(['attendance.recorded']);
    h.port.participant = () => ({ ...selection, actorId: uid() });
    expect((await h.send(visits, attendance, uid())).statusCode).toBe(403);
    expect(h.db.connect).toHaveBeenCalledOnce();
  });
  it('reserves the original L15 balance once on replay, isolates the station and enforces independent approval', async () => {
    const h = await setup();
    const key = uid();
    const result = await h.sdk.refund(orderId, request, key);
    expect(result.refundId).toBe(h.db.read().refunds[0]?.refundId);
    expect(result).toEqual({
      orderId,
      refundId: result.refundId,
      amountMinor: 200000,
      currency: 'RUB',
      version: 1,
      status: 'requested',
    });
    expect(await h.sdk.refund(orderId, request, key)).toEqual(result);
    expect(await h.sdk.refunds(orderId)).toEqual({ refunds: [result], nextCursor: null });
    expect(h.db.read().events).toEqual(['refund.updated', 'refund.requested']);
    expect(h.db.read().reserved).toBe(200000);
    const changed = await h.send(refunds, { ...request, amountMinor: 1 }, key);
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    const over = await h.send(
      refunds,
      { ...request, expectedVersion: 4, amountMinor: 700000 },
      uid(),
    );
    expect(over.json()).toMatchObject({ code: 'SALE_REFUND_LIMIT' });
    const self = await h.send(
      '/refunds/' + result.refundId + '/decisions',
      { decision: 'approve', expectedVersion: 1 },
      uid(),
    );
    expect(self.json()).toMatchObject({ code: 'SALE_SEPARATION_REQUIRED' });
    h.db.flags.wrongStation = true;
    expect((await h.send(refunds)).statusCode).toBe(403);
    h.db.flags.wrongStation = false;
    h.scope.grants = grants.filter((g) => g !== 'game_sales.refund.request');
    expect((await h.send(refunds, request, key)).statusCode).toBe(403);
    expect(h.db.read().reserved).toBe(200000);
  });
  it('never exposes a manual permit, internal claim/close routes or caller-controlled evidence', async () => {
    const h = await setup();
    const prefix = '/refunds/' + uid();
    for (const action of ['claim', 'close']) {
      expect((await h.send(prefix + '/' + action, { expectedVersion: 1 }, uid())).statusCode).toBe(
        404,
      );
    }
    for (const action of ['verification', 'evidence']) {
      const response = await h.send(
        prefix + '/' + action,
        { expectedVersion: 1, evidenceId: uid(), operatorId: uid() },
        uid(),
      );
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('manualPermit');
      const permissions = grants.filter(
        (p) => p !== 'game_sales.refund.' + (action === 'verification' ? 'verify' : 'record'),
      );
      const denied = await h.send(
        prefix + '/' + action,
        { expectedVersion: 1, evidenceId: uid() },
        uid(),
        await h.token(permissions),
      );
      expect(denied.statusCode).toBe(403);
    }
    expect((await h.send(refunds, { ...request, action: 'claim' }, uid())).statusCode).toBe(400);
    expect((await h.send(refunds, { ...request, merchantId }, uid())).statusCode).toBe(400);
    expect(h.db.connect).not.toHaveBeenCalled();
  });
  it('prepares only the exact L14 cancellation from the owner journal, never substituting a caller key', async () => {
    const h = await setup();
    const repo = new GameRefundRepository(h.db.pool);
    const body = { ...request, reason: 'cancellation' as const };
    const prepare = () =>
      repo.run({ tenantId, actorId, correlationId: uid() }, (tx) =>
        prepareDeskCancellation(tx, identity, orderId, body),
      );
    const source = {
      tenantId,
      stationId,
      serviceId,
      serviceVersion,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
      priceVersion: 2,
      termsVersion: 1,
    };
    const confirmed = {
      decisionId: uid(),
      orderId,
      bookingId,
      gameId,
      version: 3,
      reason: 'customer_request',
      outcome: 'cancelled',
      release: 'released',
      source,
      refund: body,
    };
    for (const invalid of [
      null,
      { ...confirmed, orderId: uid() },
      { ...confirmed, version: 4 },
      { ...confirmed, source: { ...source, sellerId: uid() } },
      { ...confirmed, refund: { ...body, amountMinor: 1 } },
      { ...confirmed, outcome: 'review', refund: null },
    ]) {
      h.db.flags.decision = invalid;
      await expect(prepare()).rejects.toMatchObject({ code: 'SALE_VERSION_CONFLICT' });
    }
    h.db.flags.decision = confirmed;
    const command = await prepare();
    expect(command.key).toBe(confirmed.decisionId);
    expect(h.db.read().events).toEqual([]);
    expect((await h.send(refunds, command.body, uid())).statusCode).toBe(409);
    const receipt = await h.sdk.refund(command.orderId, command.body, command.key);
    expect(JSON.stringify(receipt)).not.toContain(confirmed.decisionId);
    const replay = await prepare();
    expect(await h.sdk.refund(replay.orderId, replay.body, replay.key)).toEqual(receipt);
    expect(h.db.read().reserved).toBe(body.amountMinor);
    expect(h.db.read().events).toEqual(['refund.updated', 'refund.requested']);
  });
  it('rolls back a refund when authority expires just before commit', async () => {
    const h = await setup();
    h.db.flags.onOutbox = () => {
      if (h.db.log.filter((q) => q.startsWith('insert into audit.outbox_events')).length === 2)
        vi.setSystemTime(new Date(expiresAt));
    };
    const response = await h.send(refunds, request, uid());
    expect(response.statusCode).toBe(401);
    expect(h.db.log.at(-1)).toBe('rollback');
    expect(h.db.read()).toMatchObject({ version: 3, reserved: 0, refunds: [], events: [] });
  });
  it('accepts a separate verified operator decision without exposing approval as a bank fact', async () => {
    const h = await setup();
    const refund = await h.sdk.refund(orderId, request, uid());
    const reviewer = uid();
    const reviewerSession = uid();
    const second = { ...link, actorId: reviewer, cupActorId: 'cup-second' };
    h.port.current = () => ({
      ...h.scope,
      actorId: reviewer,
      sessionId: reviewerSession,
      cupActorId: second.cupActorId,
    });
    h.port.byCup = () => [second];
    h.port.byLk2 = () => [second];
    const jwt = await h.token(
      grants,
      ['admin'],
      config.JWT_ADMIN_AUDIENCE,
      reviewer,
      reviewerSession,
    );
    const reply = await h.send(
      '/refunds/' + refund.refundId + '/decisions',
      { decision: 'approve', expectedVersion: 1 },
      uid(),
      jwt,
    );
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toStrictEqual({ ...refund, version: 2, status: 'approved' });
    expect(h.db.read().refunds[0]?.decidedBy).toBe(reviewer);
    expect(h.evidence.mock.calls.at(-1)).toMatchObject([
      { tenantId, stationId, sessionId: reviewerSession, actorId: reviewer },
      { refundId: refund.refundId },
    ]);
    expect(h.db.read().reserved).toBe(request.amountMinor);
  });
  it('publishes the trusted schedule and aborts a hold when the owner withdraws the binding under lock', async () => {
    vi.setSystemTime(new Date('2030-01-16T14:59:30Z'));
    const h = await setup();
    const receipt = await h.sdk.publish(h.schedule, uid());
    expect(receipt).toMatchObject({ stationId, courtId, version: 1 });
    h.db.flags.onOutbox = () => {
      h.port.capacity = () => null;
    };
    const rejected = await h.send(
      '/holds',
      { stationId, courtId, startsAt, endsAt, poolVersion: 1 },
      uid(),
    );
    expect(rejected.statusCode).toBe(403);
    expect(h.db.log.at(-1)).toBe('rollback');
    expect(h.db.read().events).toEqual(['internal.capacity.schedule_published']);
  });
  it('rolls back the desk receipt and event when the deadline passes at the outbox', async () => {
    vi.setSystemTime(new Date('2030-01-16T14:59:30Z'));
    const h = await setup();
    h.db.flags.onOutbox = () => {
      h.db.flags.expired = true;
    };
    const input = { stationId, courtId, startsAt, endsAt, poolVersion: 1 };
    const response = await h.send('/holds', input, uid());
    expect(response.json()).toMatchObject({ code: 'SALE_HOLD_EXPIRED' });
    expect(h.db.log.at(-1)).toBe('rollback');
    expect(h.db.read().events).toEqual([]);
    expect(h.db.read().receipt.size).toBe(0);
  });
  it('uses the real L06 desk path without a payable quote and rejects a substituted published price', async () => {
    vi.setSystemTime(new Date('2030-01-16T14:59:30Z'));
    const h = await setup();
    const input = { stationId, courtId, startsAt, endsAt, poolVersion: 1 };
    const receipt = await h.sdk.hold(input, uid());
    expect(receipt.holdId).not.toBe(receipt.quoteId);
    expect(h.db.read().events).toEqual(['hold.created']);
    const changed = await h.send(
      '/schedules',
      { ...h.schedule, slots: [{ ...h.schedule.slots[0], amountMinor: 1 }] },
      uid(),
    );
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toMatchObject({ code: 'SALE_VERSION_CONFLICT' });
    h.port.capacity = () => null;
    expect((await h.send('/holds', input, uid())).statusCode).toBe(403);
    expect(h.db.connect).toHaveBeenCalledOnce();
  });
});
