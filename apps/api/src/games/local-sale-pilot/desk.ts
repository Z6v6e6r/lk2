import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AdminApiComponents } from '@phub/api-contracts';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  GameRefundRepository,
  type GameRefundTransaction,
} from '../../../../../packages/database/src/game-refund-repository.js';
import type { CancellationDecision } from '../game-cancellation.js';
import { pinned, requireSale } from '../local-orders/order.js';
import {
  holdCourt,
  publishCourtSchedule,
  LocalCourtError,
  type CourtScope,
} from '../../../../../packages/database/src/local-court-capacity.js';
import {
  recordGameSaleAttendance,
  factId,
  factVersion as version,
  GameFactError,
  type AttendanceServices,
} from '../game-service-facts.js';
import { GameSalePaymentError } from '../local-payments/seller-profile.js';
import {
  executeGameRefund,
  listGameSaleRefunds,
  type RefundServices,
} from '../local-refunds/refunds.js';
import { keySchema, order } from './sale.js';

type Schemas = AdminApiComponents['schemas'];
const id = z
  .string()
  .refine((value) => value === value.toLowerCase())
  .pipe(factId);
const dateTime = z.iso.datetime({ offset: true }).refine((v) => Number.isFinite(Date.parse(v)));
const fields = { tenantId: id, actorId: id, sessionId: id };
const subjectSchema = z.strictObject(fields);
type Subject = Readonly<z.infer<typeof subjectSchema>>;
const station = { stationId: id, tenantId: id, environment: z.literal('test') };
const actorFields = {
  cupActorId: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
    .refine((v) => v !== 'anonymous' && !z.uuid().safeParse(v).success),
  actorId: id,
  identityRevision: version,
  active: z.literal(true),
};
const authority = z.strictObject({
  ...fields,
  ...station,
  ...actorFields,
  contractVersion: z.literal(1),
  revision: version,
  cupStationKey: z.string().trim().min(1).max(128),
  grants: z.array(z.string().min(1)).max(128).readonly(),
  expiresAt: dateTime,
});
type Grant = Readonly<z.infer<typeof authority>>;
const link = z.strictObject({
  ...station,
  ...actorFields,
  version: z.literal(1),
  expiresAt: z.iso.datetime({ precision: 3 }),
});
type Link = Readonly<z.infer<typeof link>>;
type Station = Readonly<Pick<Grant, 'tenantId' | 'stationId' | 'environment'>>;
const selector = z.strictObject({
  ...fields,
  ...station,
  identityRevision: version,
  orderId: id,
  courtId: id,
  participantId: id,
  validUntil: dateTime,
});
const paging = z.strictObject({ cursor: id.optional() });
const shiftQuery = paging.extend({ stationId: id, day: z.iso.date() });
const snapshot = z.strictObject({
  ...fields,
  ...station,
  identityRevision: version,
  snapshotId: id,
  day: z.iso.date(),
  asOf: dateTime,
});
const page = z.strictObject({
  stationId: id,
  day: z.iso.date(),
  asOf: dateTime,
  nextCursor: id.nullable(),
  orders: z.array(order).max(250),
  differences: z
    .array(
      z.strictObject({
        differenceId: id,
        orderId: id,
        assigneeRole: z.enum(['finance', 'operations']),
        dueAt: dateTime,
        blockNewSale: z.boolean(),
        reason: z.enum([
          'CAPTURE_WITHOUT_CONFIRMED_SLOT',
          'UNKNOWN_ATTEMPT',
          'RECEIPT_OVERDUE',
          'REFUND_UNVERIFIED',
          'PAYOUT_MISMATCH',
          'PROTECTION_LOST',
        ]),
      }),
    )
    .max(250),
});
const shift = z.strictObject({ snapshot, cursor: id.nullable(), page });
type ScheduleGrant = 'game_sales.schedule.write' | 'game_sales.schedule.hold';
type RefundAction = 'request' | 'decide' | 'record' | 'verify' | 'read';
type Permission =
  | ScheduleGrant
  | 'game_sales.shift.read'
  | 'game_sales.attendance.write'
  | 'game_sales.attendance.correct'
  | `game_sales.refund.${RefundAction}`;

// A test-only hosting boundary. current() resolves the live authenticated
// admin session and effective CUP permissions for one pre-approved station.
// Neither the browser nor the shared CUP proxy selects a principal or role.
// The directory indexes return all current matches, as in C06/C08.
export interface SaleDesk {
  readonly environment: 'test';
  readonly pool: Pool;
  current(subject: Subject): Grant | null;
  byCup(scope: Station, cupActorId: string): readonly Link[];
  byLk2(scope: Station, actorId: string): readonly Link[];
  shift(
    scope: Grant,
    input: Readonly<z.infer<typeof shiftQuery>>,
  ): Promise<{
    snapshot: z.infer<typeof snapshot>;
    cursor: string | null;
    page: Schemas['GameSaleShift'];
  }>;
  cursor(scope: Grant, cursor: string): z.infer<typeof snapshot> | null;
  // Exactly one server-selected participant from C05, never a body field.
  participant(scope: Grant, orderId: string): z.infer<typeof selector> | null;
  approved: AttendanceServices['approved'];
  evidence(
    scope: Grant,
    target: Readonly<{ orderId: string } | { refundId: string }>,
  ): RefundServices['evidence'];
  // L03 supplies the immutable schedule, exclusions and protection scope.
  // Return null when admissions are off, including on the commit recheck.
  capacity(
    scope: Grant,
    courtId: string,
    permission: ScheduleGrant,
  ): Omit<CourtScope, 'correlationId'> | null;
}
type Options = {
  port: SaleDesk;
  audience: { JWT_ADMIN_AUDIENCE: string; JWT_AUDIENCE: string };
  handlers: preHandlerHookHandler[];
};
const claims = z.object({
  aud: z.string().min(1),
  sub: id,
  sid: id,
  exp: z.int().positive(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  tenants: z.array(id),
});
class Rejected extends Error {
  constructor(readonly status: 400 | 401 | 403 | 503) {
    super();
  }
}
function requireDesk(condition: unknown, status: 400 | 401 | 403 | 503 = 403): asserts condition {
  if (!condition) throw new Rejected(status);
}
function input<T>(schema: z.ZodType<T>, raw: unknown): T {
  const request = schema.safeParse(raw);
  requireDesk(request.success, 400);
  return request.data;
}
function access(r: FastifyRequest, { port, audience }: Options, needed: readonly Permission[]) {
  const identity = claims.safeParse(r.padlHubClaims);
  requireDesk(
    identity.success &&
      !r.cupAdminDelegated &&
      audience.JWT_AUDIENCE &&
      identity.data.aud === audience.JWT_ADMIN_AUDIENCE &&
      identity.data.aud !== audience.JWT_AUDIENCE,
    401,
  );
  const { sub, sid, tenants, exp, roles, permissions } = identity.data;
  const subject = Object.freeze(
    subjectSchema.parse({ tenantId: r.tenantId, actorId: sub, sessionId: sid }),
  );
  requireDesk(
    r.headers['x-app-platform'] === 'cup-admin' &&
      tenants.includes(subject.tenantId) &&
      roles.includes('admin') &&
      needed.every((p) => permissions.includes(p)),
  );
  const current = () => {
    requireDesk(Date.now() / 1000 < exp, 401);
    const config = r.server.config;
    requireDesk(
      port.environment === 'test' &&
        (config.APP_ENV === 'local' || config.APP_ENV === 'ci') &&
        config.VIVA_MODE === 'mock',
    );
    const resolved = authority.safeParse(port.current(subject));
    requireDesk(resolved.success);
    const grant = Object.freeze(resolved.data);
    requireDesk(
      grant.actorId === sub &&
        grant.sessionId === sid &&
        grant.tenantId === subject.tenantId &&
        needed.every((permission) => grant.grants.includes(permission)),
    );
    const { tenantId, stationId, environment, cupActorId, identityRevision } = grant;
    const at = Object.freeze({ tenantId, stationId, environment });
    const forward = z.array(link).length(1).safeParse(port.byCup(at, cupActorId));
    const reverse = z.array(link).length(1).safeParse(port.byLk2(at, sub));
    requireDesk(
      forward.success && reverse.success && isDeepStrictEqual(forward.data, reverse.data),
    );
    const bound = forward.data[0];
    requireDesk(
      bound &&
        bound.actorId === sub &&
        bound.cupActorId === cupActorId &&
        bound.tenantId === tenantId &&
        bound.stationId === stationId &&
        bound.identityRevision === identityRevision &&
        Date.parse(bound.expiresAt) > Date.now() &&
        Date.parse(grant.expiresAt) > Date.now() &&
        Date.now() / 1000 < exp,
    );
    return { grant, bound };
  };
  const initial = current();
  return {
    scope: initial.grant,
    check: () => {
      requireDesk(isDeepStrictEqual(current(), initial));
    },
  };
}
type Access = ReturnType<typeof access>;

// L06/L14/L15 use withTenantTransaction. Check the same grant after lock waits
// and immediately before COMMIT, without patching shared pg connections.
// Rollback and release remain available after revocation.
function checkedPool(pool: Pool, check: () => void): Pool {
  return new Proxy(pool, {
    get(target, key) {
      if (key !== 'connect') return Reflect.get(target, key) as unknown;
      return async () => {
        check();
        const client = await target.connect();
        return new Proxy(client, {
          get(db, property) {
            if (property === 'release') return () => db.release();
            if (property !== 'query') return Reflect.get(db, property) as unknown;
            return (sql: string, params?: unknown[]) => {
              if (sql !== 'rollback') check();
              return db.query(sql, params);
            };
          },
        });
      };
    },
  });
}
async function readShift(
  port: SaleDesk,
  auth: Access,
  raw: unknown,
): Promise<Schemas['GameSaleShift']> {
  const query = Object.freeze(input(shiftQuery, raw));
  const { scope: s, check } = auth;
  requireDesk(query.stationId === s.stationId);
  const same = (ref: z.infer<typeof snapshot>) =>
    ref.tenantId === s.tenantId &&
    ref.stationId === s.stationId &&
    ref.actorId === s.actorId &&
    ref.sessionId === s.sessionId &&
    ref.identityRevision === s.identityRevision &&
    ref.day === query.day;
  const pinned = query.cursor ? snapshot.safeParse(port.cursor(s, query.cursor)) : null;
  requireDesk(!pinned || (pinned.success && same(pinned.data)));
  check();
  const result = shift.parse(await port.shift(s, query));
  check();
  const { page: view, snapshot: ref } = result;
  requireDesk(
    same(ref) &&
      view.stationId === s.stationId &&
      view.day === query.day &&
      view.asOf === ref.asOf &&
      result.cursor === (query.cursor ?? null) &&
      (!pinned || isDeepStrictEqual(pinned.data, ref)),
  );
  if (view.nextCursor)
    requireDesk(
      view.nextCursor !== query.cursor &&
        isDeepStrictEqual(snapshot.parse(port.cursor(s, view.nextCursor)), ref),
      503,
    );
  const orders = new Set(view.orders.map((o) => o.orderId));
  requireDesk(
    Date.parse(view.asOf) <= Date.now() &&
      orders.size === view.orders.length &&
      new Set(view.orders.map((o) => o.bookingId)).size === orders.size &&
      new Set(view.differences.map((d) => d.differenceId)).size === view.differences.length &&
      view.orders.every(
        (o) =>
          o.stationId === s.stationId &&
          Date.parse(o.updatedAt) <= Date.parse(view.asOf) &&
          Date.parse(o.startsAt) < Date.parse(o.endsAt) &&
          new Date(Date.parse(o.startsAt) + 3 * 3600000).toISOString().slice(0, 10) === view.day,
      ) &&
      view.differences.every((d) => orders.has(d.orderId)),
    503,
  );
  return view;
}
const refundRequest = z.strictObject({
  expectedVersion: version,
  amountMinor: z.int().positive().max(10000000),
  currency: z.literal('RUB'),
  reason: z.enum(['overpayment', 'cancellation', 'service_adjustment']),
});
// Internal, preparation only. A trusted C04 deliverOnce owner must keep its
// original command key, verify the live operator and bind the outgoing key to
// this decision in its own existing journal. No HTTP caller can request a key.
// The same L15 handler checks the obligation again under the write lock.
export async function prepareDeskCancellation(
  tx: GameRefundTransaction,
  station: Station,
  orderId: string,
  requested: Schemas['GameSaleRefundRequest'],
) {
  const body = refundRequest.safeParse(requested);
  requireSale(
    station.environment === 'test' &&
      id.safeParse(orderId).success &&
      body.success &&
      body.data.reason === 'cancellation',
  );
  const row = await tx.orders.lockOrder(orderId);
  requireSale(row && row.orderId === orderId && row.version >= body.data.expectedVersion);
  const { order: source, priceVersion, termsVersion } = pinned(row);
  const { tenantId, stationId, serviceId, serviceVersion } = source;
  const { sellerId, sellerProfileId, sellerProfileVersion } = source.seller.profile;
  requireSale(
    tenantId === station.tenantId &&
      stationId === station.stationId &&
      source.seller.profile.tenantId === tenantId &&
      source.seller.profile.stationId === stationId,
    'FORBIDDEN',
  );
  const saved = await tx.cancellation(orderId, body.data.expectedVersion);
  const receipt = z.object({ decisionId: id }).safeParse(saved);
  requireSale(receipt.success);
  const expected: CancellationDecision = {
    decisionId: receipt.data.decisionId,
    orderId,
    bookingId: row.bookingId,
    gameId: row.gameId,
    version: body.data.expectedVersion,
    reason: 'customer_request',
    outcome: 'cancelled',
    release: 'released',
    source: {
      tenantId,
      stationId,
      serviceId,
      serviceVersion,
      termsVersion,
      priceVersion,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
    },
    refund: { ...body.data, reason: 'cancellation' },
  };
  requireSale(isDeepStrictEqual(saved, expected));
  return Object.freeze({
    action: 'request' as const,
    orderId,
    key: expected.decisionId,
    body: Object.freeze(body.data),
  });
}
const decision = z.strictObject({
  expectedVersion: version,
  decision: z.enum(['approve', 'reject']),
});
const evidence = z.strictObject({ expectedVersion: version, evidenceId: id });
const refundResult = z.strictObject({
  refundId: id,
  orderId: id,
  version,
  amountMinor: z.int().positive().max(10000000),
  currency: z.literal('RUB'),
  status: z.enum(['requested', 'approved', 'pending', 'unknown', 'confirmed', 'rejected']),
});
const orderPath = z.object({ orderId: id });
const refundPath = z.object({ refundId: id });
async function refund(
  port: SaleDesk,
  auth: Access,
  action: RefundAction,
  r: FastifyRequest,
  key: string,
) {
  const { scope: s, check } = auth;
  const target = Object.freeze(
    action === 'read' || action === 'request'
      ? input(orderPath, r.params)
      : input(refundPath, r.params),
  );
  const body =
    action === 'read'
      ? input(paging, r.query)
      : action === 'request'
        ? input(refundRequest, r.body)
        : action === 'decide'
          ? input(decision, r.body)
          : input(evidence, r.body);
  const proof = port.evidence(s, target);
  const services: RefundServices = {
    store: new GameRefundRepository(checkedPool(port.pool, check)),
    evidence: {
      route: proof.route,
      recorded(value) {
        check();
        return proof.recorded(value);
      },
      readStatement(value, signal) {
        check();
        return proof.readStatement(value, signal);
      },
    },
    allows(a, p, station) {
      check();
      return (
        a.tenantId === s.tenantId &&
        a.actorId === s.actorId &&
        station === s.stationId &&
        p === `game_sales.refund.${action}`
      );
    },
  };
  // L15's internal correlation is a UUID. The public envelope keeps the
  // validated HTTP correlation even when a client supplies a non-UUID key.
  const actor = {
    tenantId: s.tenantId,
    actorId: s.actorId,
    audience: 'admin' as const,
    correlationId: id.safeParse(r.id).data ?? randomUUID(),
  };
  if (action === 'read') {
    requireDesk('orderId' in target);
    const cursor = 'cursor' in body ? body.cursor : undefined;
    const result = await listGameSaleRefunds(services, actor, target.orderId, cursor);
    const list = z
      .strictObject({ refunds: z.array(refundResult).max(100), nextCursor: id.nullable() })
      .parse(result);
    requireDesk(
      list.refunds.every((x) => x.orderId === target.orderId) &&
        new Set(list.refunds.map((x) => x.refundId)).size === list.refunds.length,
      503,
    );
    return list;
  }
  const result = await executeGameRefund(services, actor, { ...target, action, key, body });
  requireDesk(!result.manualPermit, 503);
  const view = refundResult.parse(result.refund);
  requireDesk(
    'orderId' in target ? view.orderId === target.orderId : view.refundId === target.refundId,
    503,
  );
  return view;
}
async function attendance(port: SaleDesk, auth: Access, r: FastifyRequest, key: string) {
  const { scope: s, check } = auth;
  const { orderId } = input(orderPath, r.params);
  const source = selector.safeParse(port.participant(s, orderId));
  requireDesk(source.success);
  const bound = source.data;
  const current = () => {
    check();
    requireDesk(
      bound.orderId === orderId &&
        bound.tenantId === s.tenantId &&
        bound.actorId === s.actorId &&
        bound.sessionId === s.sessionId &&
        bound.identityRevision === s.identityRevision &&
        bound.stationId === s.stationId &&
        Date.parse(bound.validUntil) > Date.now() &&
        isDeepStrictEqual(bound, port.participant(s, orderId)),
    );
  };
  current();
  const actor = {
    audience: 'admin' as const,
    actorId: s.actorId,
    tenantId: s.tenantId,
    stationId: s.stationId,
    courtId: bound.courtId,
    participantId: bound.participantId,
    correlationId: r.id,
  };
  return recordGameSaleAttendance(
    {
      pool: checkedPool(port.pool, current),
      allows(a, order, grant) {
        current();
        return (
          isDeepStrictEqual(actor, a) &&
          order === orderId &&
          (grant === 'attendance' ||
            (grant === 'correction' && s.grants.includes('game_sales.attendance.correct')))
        );
      },
      approved(a, change) {
        current();
        return port.approved(a, change) === true;
      },
    },
    actor,
    orderId,
    key,
    r.body,
  );
}
async function capacity(
  port: SaleDesk,
  auth: Access,
  p: ScheduleGrant,
  r: FastifyRequest,
  key: string,
) {
  const { scope: s, check } = auth;
  const { stationId, courtId } = input(z.object({ stationId: id, courtId: id }), r.body);
  requireDesk(stationId === s.stationId);
  const resolved = structuredClone(port.capacity(s, courtId, p));
  requireDesk(
    resolved &&
      resolved.environment === 'test' &&
      resolved.grant === p &&
      resolved.actorId === s.actorId &&
      resolved.tenantId === s.tenantId &&
      resolved.stationId === s.stationId &&
      resolved.courtId === courtId,
  );
  const current = () => {
    check();
    requireDesk(
      Date.parse(resolved.validUntil) > Date.now() &&
        isDeepStrictEqual(resolved, port.capacity(s, courtId, p)),
    );
  };
  current();
  const pool = checkedPool(port.pool, current);
  const target = { ...resolved, correlationId: r.id };
  return p === 'game_sales.schedule.write'
    ? publishCourtSchedule(pool, target, key, r.body)
    : holdCourt(pool, target, key, r.body);
}
const empty = z.strictObject({});
export function registerSaleDesk(app: FastifyInstance, options: Options) {
  const { port } = options;
  const root = '/admin/api/v1/:tenantKey/game-sales';
  function mount(
    method: 'GET' | 'POST',
    path: string,
    needed: Permission[],
    run: (a: Access, r: FastifyRequest, k: string) => Promise<unknown>,
  ) {
    app.route({
      method,
      url: root + path,
      preHandler: options.handlers,
      onRequest: async (_req, reply) => {
        reply.header('Cache-Control', 'private, no-store');
      },
      async handler(r, reply) {
        try {
          const permissions = [...needed];
          if (
            path.endsWith('/attendance') &&
            z.object({ reason: z.literal('correction') }).safeParse(r.body).success
          )
            permissions.push('game_sales.attendance.correct');
          const auth = access(r, options, permissions);
          const key = method === 'POST' ? input(keySchema, r.headers['idempotency-key']) : '';
          if (method === 'POST') input(empty, r.query);
          const result = await run(auth, r, key);
          auth.check();
          return result;
        } catch (e) {
          const domain =
            e instanceof LocalCourtError ||
            e instanceof GameFactError ||
            e instanceof GameSalePaymentError
              ? e.code
              : null;
          const status =
            e instanceof Rejected
              ? e.status
              : domain === 'FORBIDDEN'
                ? 403
                : domain === 'INVALID_COMMAND'
                  ? 400
                  : domain && domain !== 'INVALID_PROFILE'
                    ? 409
                    : 503;
          const code =
            status === 409
              ? domain
              : status === 403
                ? 'GAME_PERMISSION_REQUIRED'
                : status === 401
                  ? 'AUTH_REQUIRED'
                  : status === 400
                    ? 'INVALID_REQUEST'
                    : 'GAME_ACCESS_UNAVAILABLE';
          return reply.code(status).send({
            code,
            message: 'Проверьте доступ и состояние операции в ЦУП.',
            correlationId: r.id,
          });
        }
      },
    });
  }
  mount('GET', '/shifts', ['game_sales.shift.read'], (a, r) => readShift(port, a, r.query));
  mount(
    'POST',
    '/orders/:orderId/attendance',
    ['game_sales.shift.read', 'game_sales.attendance.write'],
    (a, r, k) => attendance(port, a, r, k),
  );
  mount('POST', '/schedules', ['game_sales.schedule.write'], (a, r, k) =>
    capacity(port, a, 'game_sales.schedule.write', r, k),
  );
  mount('POST', '/holds', ['game_sales.schedule.hold'], (a, r, k) =>
    capacity(port, a, 'game_sales.schedule.hold', r, k),
  );
  const registerRefund = (path: string, action: RefundAction) => {
    const required: Permission[] = ['game_sales.shift.read', 'game_sales.refund.read'];
    if (action !== 'read') required.push(`game_sales.refund.${action}`);
    mount(action === 'read' ? 'GET' : 'POST', path, required, (a, r, k) =>
      refund(port, a, action, r, k),
    );
  };
  registerRefund('/orders/:orderId/refunds', 'read');
  registerRefund('/orders/:orderId/refunds', 'request');
  registerRefund('/refunds/:refundId/decisions', 'decide');
  registerRefund('/refunds/:refundId/evidence', 'record');
  registerRefund('/refunds/:refundId/verification', 'verify');
}
