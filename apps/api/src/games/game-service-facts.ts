import { createHash, randomUUID } from 'node:crypto';
import type { AdminApiComponents } from '@phub/api-contracts';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  FactConflict,
  withGameFacts,
  type FactCommand,
  type GameFactsTx,
  type LockedSale,
  type ServiceRecord,
} from '../../../../packages/database/src/game-service-repository.js';

export const factId = z
  .uuid()
  .refine((v) => /^[1-8]$/.test(v[14] ?? ''))
  .toLowerCase();
export const factVersion = z.int().positive().max(2147483647);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
const base = {
  tenantId: factId,
  actorId: factId,
  stationId: factId,
  courtId: factId,
  correlationId: key,
};
const actorSchema = z.discriminatedUnion('audience', [
  z.strictObject({ ...base, audience: z.literal('user') }),
  z.strictObject({ ...base, audience: z.literal('admin'), participantId: factId }),
]);
export type ServiceActor = Readonly<z.infer<typeof actorSchema>>;
export type DeskActor = Extract<ServiceActor, { audience: 'admin' }>;
export interface FactServices {
  pool: Pool;
  // Bound by the host to a verified L07 session, tenant, station and resource.
  // C05 supplies no participant in the request: the trusted host binds exactly one.
  allows(
    actor: ServiceActor,
    orderId: string,
    grant: 'attendance' | 'correction' | 'organizer',
  ): boolean;
}
export interface AttendanceServices extends FactServices {
  // Owner-signed, expiring, single-use authorization for this exact transition.
  approved(
    actor: DeskActor,
    change: Readonly<Omit<ServiceRecord, 'recordedAt' | 'version'> & { expectedVersion: number }>,
  ): boolean;
}
type Code =
  | 'INVALID_COMMAND'
  | 'FORBIDDEN'
  | 'SALE_VERSION_CONFLICT'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'SALE_PAYMENT_UNRESOLVED'
  | 'SALE_SLOT_UNAVAILABLE';
export class GameFactError extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
export function requireFact(ok: unknown, code: Code = 'SALE_VERSION_CONFLICT'): asserts ok {
  if (!ok) throw new GameFactError(code);
}
export function readFact<T>(schema: z.ZodType<T>, raw: unknown, code: Code = 'INVALID_COMMAND'): T {
  const result = schema.safeParse(raw);
  requireFact(result.success, code);
  return result.data;
}

const visit = z.enum(['not_marked', 'present', 'absent']);
const service = z.enum(['not_provided', 'provided']);
const fields = {
  attendanceStatus: visit,
  serviceStatus: service.optional(),
  expectedVersion: factVersion,
};
const request = z.discriminatedUnion('reason', [
  z.strictObject({ ...fields, reason: z.literal('initial') }),
  z.strictObject({ ...fields, reason: z.literal('correction'), correctionEvidenceId: factId }),
]);
const timestamp = z.iso.datetime({ precision: 6 });
const entry = z.strictObject({
  version: factVersion,
  orderId: factId,
  bookingId: factId,
  participantId: factId,
  actorId: factId,
  recordedAt: timestamp,
  axis: z.enum(['attendance', 'service']),
  attendanceStatus: visit,
  serviceStatus: service,
  correctionEvidenceId: factId.nullable(),
});
type Visit = ServiceRecord['attendanceStatus'];
type Service = ServiceRecord['serviceStatus'];
function axis(before: Visit, current: Service, after: Visit, next: Service) {
  requireFact((before !== after) !== (current !== next));
  return before === after ? 'service' : 'attendance';
}

// Full command history, one independent attendance axis per guest and one
// service axis for the whole order. Reject a missing or divergent projection.
export function gameServiceHistory(s: LockedSale) {
  requireFact(
    [s.startsAt, s.endsAt, s.now].every((v) => timestamp.safeParse(v).success) &&
      s.endsAt > s.startsAt,
  );
  const visits = new Map<string, Visit>();
  const evidence = new Set<string>();
  let current: Service = 'not_provided';
  let revision = 0;
  let previous = s.startsAt;
  let count = 0;
  const records = s.history.map((raw) => {
    const f = readFact(entry, raw, 'SALE_VERSION_CONFLICT');
    requireFact(
      f.orderId === s.orderId &&
        f.bookingId === s.bookingId &&
        f.version > revision &&
        f.version <= s.version &&
        f.recordedAt >= previous &&
        f.recordedAt <= s.now,
    );
    const kind = axis(
      visits.get(f.participantId) ?? 'not_marked',
      current,
      f.attendanceStatus,
      f.serviceStatus,
    );
    const correct = kind === 'attendance' ? visits.has(f.participantId) : count > 0;
    requireFact(f.axis === kind && correct === (f.correctionEvidenceId !== null));
    if (f.correctionEvidenceId) {
      requireFact(!evidence.has(f.correctionEvidenceId));
      evidence.add(f.correctionEvidenceId);
    }
    if (kind === 'service') {
      const projected = s.projection[count++];
      requireFact(
        f.recordedAt >= s.endsAt &&
          projected?.revision === count &&
          projected.actorId === f.actorId &&
          projected.serviceStatus === f.serviceStatus &&
          projected.correctionEvidenceId === f.correctionEvidenceId,
      );
      current = f.serviceStatus;
    } else visits.set(f.participantId, f.attendanceStatus);
    previous = f.recordedAt;
    revision = f.version;
    return f;
  });
  requireFact(count === s.projection.length);
  return { visits, current, records };
}

// C05 consumes a single participant's view. A court-level transition never
// copies a different guest's attendance into the selected guest's history.
export function participantHistory(s: LockedSale, participantId: string) {
  requireFact(
    s.members.some((m) => m.participantId === participantId),
    'FORBIDDEN',
  );
  let attendanceStatus: Visit = 'not_marked';
  return gameServiceHistory(s)
    .records.filter((f) => f.axis === 'service' || f.participantId === participantId)
    .map((f) => {
      if (f.axis === 'attendance') attendanceStatus = f.attendanceStatus;
      return {
        actorId: f.actorId,
        version: f.version,
        source: 'lk2' as const,
        recordedAt: f.recordedAt,
        attendanceStatus,
        serviceStatus: f.serviceStatus,
        ...(f.correctionEvidenceId
          ? {
              correctionEvidenceId: f.correctionEvidenceId,
              explanation:
                f.axis === 'attendance'
                  ? ('attendance_error' as const)
                  : ('service_error' as const),
            }
          : {}),
      };
    });
}
type Replay = NonNullable<Awaited<ReturnType<GameFactsTx['receipt']>>>;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export async function applyFact<T>(
  services: FactServices,
  context: ServiceActor,
  order: string,
  requestKey: string,
  operation: FactCommand['operation'],
  body: { expectedVersion: number; reason: string },
  replay: (r: Replay, s: LockedSale, actor: ServiceActor) => T,
  change: (tx: GameFactsTx, s: LockedSale, actor: ServiceActor, cmd: FactCommand) => Promise<T>,
) {
  const actor = Object.freeze(readFact(actorSchema, context));
  const orderId = readFact(factId, order);
  const attendance = operation === 'recordGameSaleAttendance';
  requireFact(actor.audience === (attendance ? 'admin' : 'user'), 'FORBIDDEN');
  const verify = () =>
    requireFact(
      services.allows(actor, orderId, attendance ? 'attendance' : 'organizer') === true &&
        (body.reason !== 'correction' || services.allows(actor, orderId, 'correction') === true),
      'FORBIDDEN',
    );
  const cmd = {
    operation,
    keyDigest: digest(readFact(key, requestKey)),
    payloadDigest: digest(
      JSON.stringify([
        actor.stationId,
        actor.courtId,
        actor.audience,
        actor.audience === 'admin' ? actor.participantId : null,
        orderId,
        body,
      ]),
    ),
  };
  try {
    verify();
    return await withGameFacts(services.pool, actor, async (tx) => {
      const prior = await tx.receipt(cmd);
      const s = await tx.lock(orderId);
      requireFact(
        s &&
          s.orderId === orderId &&
          s.members.length <= 4 &&
          s.members.some((m) => m.role === 'ORGANIZER' && m.userId === s.payerId) &&
          (actor.audience === 'admin'
            ? s.members.some((m) => m.participantId === actor.participantId)
            : actor.actorId === s.payerId),
        'FORBIDDEN',
      );
      verify();
      if (prior) {
        requireFact(
          prior.digest === cmd.payloadDigest && prior.orderId === orderId,
          'IDEMPOTENCY_KEY_REUSED',
        );
        requireFact(prior.version === body.expectedVersion + 1 && prior.version <= s.version);
        return replay(prior, s, actor);
      }
      // A disputed cancellation is not a cancellation of the game. Keep
      // recording facts on a still active, paid booking, never on a released one.
      requireFact(
        (attendance || s.cancellation === false) &&
          s.version === body.expectedVersion &&
          s.version < 2147483647,
      );
      const outcome = await change(tx, s, actor, cmd);
      verify();
      return outcome;
    });
  } catch (e) {
    if (e instanceof GameFactError) throw e;
    throw new GameFactError(
      e instanceof FactConflict ? 'SALE_VERSION_CONFLICT' : 'SALE_SLOT_UNAVAILABLE',
    );
  }
}

type Reply = AdminApiComponents['schemas']['GameSaleAttendance'];
function reply(f: ServiceRecord): Reply {
  const { bookingId, version, attendanceStatus, serviceStatus } = f;
  return { bookingId, version, attendanceStatus, serviceStatus };
}
export async function recordGameSaleAttendance(
  services: AttendanceServices,
  context: DeskActor,
  orderId: string,
  requestKey: string,
  raw: unknown,
) {
  const body = readFact(request, raw);
  const correction = body.reason === 'correction' ? body.correctionEvidenceId : null;
  return applyFact(
    services,
    context,
    orderId,
    requestKey,
    'recordGameSaleAttendance',
    body,
    (prior, s, actor) => {
      const f = readFact(entry, prior.result, 'SALE_VERSION_CONFLICT');
      requireFact(
        actor.audience === 'admin' &&
          f.participantId === actor.participantId &&
          f.actorId === actor.actorId &&
          f.bookingId === s.bookingId &&
          f.orderId === s.orderId &&
          f.version === prior.version &&
          f.correctionEvidenceId === correction &&
          f.attendanceStatus === body.attendanceStatus &&
          (!body.serviceStatus || f.serviceStatus === body.serviceStatus),
      );
      return reply(f);
    },
    async (tx, s, actor, cmd) => {
      requireFact(actor.audience === 'admin', 'FORBIDDEN');
      requireFact(s.settled && s.refundedMinor < s.capturedMinor, 'SALE_PAYMENT_UNRESOLVED');
      const { visits, current } = gameServiceHistory(s);
      requireFact(
        ['SCHEDULED', 'IN_PROGRESS', 'FINISHED'].includes(s.gameState) &&
          ['confirmed', 'completed'].includes(s.bookingState) &&
          s.now >= s.startsAt,
      );
      const { participantId, actorId } = actor;
      const serviceStatus = body.serviceStatus ?? current;
      const kind = axis(
        visits.get(participantId) ?? 'not_marked',
        current,
        body.attendanceStatus,
        serviceStatus,
      );
      requireFact(
        (kind === 'attendance' ? visits.has(participantId) : s.projection.length > 0) ===
          (correction !== null),
      );
      if (kind === 'service') requireFact(s.now >= s.endsAt);
      const values = {
        orderId: s.orderId,
        bookingId: s.bookingId,
        actorId,
        participantId,
        attendanceStatus: body.attendanceStatus,
        serviceStatus,
        axis: kind,
        correctionEvidenceId: correction,
      } as const;
      if (correction) {
        await tx.claimEvidence(correction);
        requireFact(
          services.approved(actor, Object.freeze({ ...values, expectedVersion: s.version })) ===
            true,
          'FORBIDDEN',
        );
      }
      const fact = { ...values, version: s.version + 1, recordedAt: s.now };
      if (kind === 'service') await tx.projectService(s, fact);
      await tx.record(s, cmd, randomUUID(), fact, 'attendance.recorded', correction !== null);
      return reply(fact);
    },
  );
}
