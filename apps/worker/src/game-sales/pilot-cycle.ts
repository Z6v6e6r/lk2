import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Pool } from 'pg';
import { inspectStatement, type LocalStatementReader } from './statement-review.js';

import { recoverPilotSale, type PilotRecovery } from '../game-sale-pilot-recovery.js';
import { reconcileGameSales, type GameSalesReviewOwner } from '../game-sales-reconciliation.js';
import { uuid } from './fiscal-adapter.js';
import { runGameReceiptBatch, type FiscalServices } from './fiscal-worker.js';

const version = z.int().positive().max(2147483647);
const time = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{4,}/.test(value));
const merchant = {
  environment: z.literal('test'),
  tenantId: uuid,
  stationId: uuid,
  sellerId: uuid,
  sellerProfileId: uuid,
  sellerProfileVersion: version,
  merchantId: uuid,
  acquiringRouteId: uuid,
};
const authority = z.strictObject({
  ...merchant,
  actorId: uuid,
  correlationId: uuid,
  settlementRequired: z.boolean(),
  grantId: uuid,
  day: z.iso.date(),
  expiresAt: time,
});
export type PilotCycleScope = Readonly<z.infer<typeof authority>>;
const base = {
  ...merchant,
  schemaVersion: z.literal(1),
  orderId: uuid,
  attemptId: uuid,
  orderVersion: version,
  amountMinor: version.max(10_000_000),
  currency: z.literal('RUB'),
  eventId: uuid,
  leaseId: uuid,
  leaseUntil: time,
  delivery: version,
};
const jobSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('payment'),
    state: z.enum(['registering', 'registered', 'registration_unknown', 'authorized', 'unknown']),
    refundId: z.null(),
    refundVersion: z.null(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('refund'),
    state: z.enum(['pending', 'unknown']),
    refundId: uuid,
    refundVersion: version,
  }),
]);
export type PilotProgressJob = Readonly<z.infer<typeof jobSchema>>;
type Kind = PilotProgressJob['kind'];
const observation = z.discriminatedUnion('outcome', [
  z.strictObject({ job: jobSchema, outcome: z.literal('verified'), proofId: uuid }),
  z.strictObject({ job: jobSchema, outcome: z.enum(['pending', 'unknown']), proofId: z.null() }),
]);
type Decision = Readonly<
  | { disposition: 'observed'; proofId: string }
  | { disposition: 'deferred' | 'review'; proofId: null }
>;
export type Guard = Readonly<{ signal: AbortSignal; assertCurrent(): void }>;

// An owner claims only existing work under this exact grant. It rechecks the
// guard *inside* the transaction and locks the original L08/L15 rows. Only
// observed/review close a tenant + event. A deferred result consumes this lease
// alone: reject a duplicate lease and requeue the same event with a new lease
// and incremented delivery. Each new decision checks the live lease and versions.
// An observation prompts reconciliation; it never replaces L15's verifier.
export interface PilotProgress {
  claim(scope: PilotCycleScope, kind: Kind, guard: Guard): Promise<unknown>;
  readOriginal(scope: PilotCycleScope, job: PilotProgressJob, guard: Guard): Promise<unknown>;
  recordIfCurrent(
    scope: PilotCycleScope,
    job: PilotProgressJob,
    decision: Decision,
    guard: Guard,
  ): Promise<'applied' | 'duplicate' | 'stale'>;
}
type Role = Kind | 'booking' | 'fiscal' | 'review';
// The L17 adapter must filter its durable claim by the current owner before
// acquiring a lease. Every write owner must recheck guard.assertCurrent()
// under its transaction lock immediately before committing.
type ScopedRecovery = Pick<PilotRecovery, 'environment' | 'readCapture'> & {
  claim(scope: PilotCycleScope, guard: Guard): Promise<unknown>;
  confirmOnce(
    ...args: [...Parameters<PilotRecovery['confirmOnce']>, guard: Guard]
  ): Promise<unknown>;
  projectOnce(
    ...args: [...Parameters<PilotRecovery['projectOnce']>, guard: Guard]
  ): Promise<boolean>;
  finish(...args: [...Parameters<PilotRecovery['finish']>, guard: Guard]): Promise<boolean>;
};
export interface PilotCycle {
  readonly config: { readonly APP_ENV: string; readonly VIVA_MODE: string };
  readonly newSalesEnabled: boolean;
  readonly scope: PilotCycleScope;
  allows(scope: PilotCycleScope, role: Role): boolean;
  readonly progress: PilotProgress;
  readonly recovery: ScopedRecovery;
  readonly fiscal: FiscalServices;
  readonly review: GameSalesReviewOwner;
}

export type PilotOptions = Omit<PilotCycle, 'progress' | 'recovery'>;
function local(options: PilotOptions) {
  return (
    (options.config.APP_ENV === 'local' || options.config.APP_ENV === 'ci') &&
    options.config.VIVA_MODE === 'mock' &&
    typeof options.newSalesEnabled === 'boolean'
  );
}
class Denied extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Denied();
}
function matches(
  scope: PilotCycleScope,
  job: Pick<
    PilotProgressJob,
    | 'environment'
    | 'tenantId'
    | 'sellerId'
    | 'sellerProfileId'
    | 'sellerProfileVersion'
    | 'acquiringRouteId'
  >,
) {
  return (
    job.environment === scope.environment &&
    job.tenantId === scope.tenantId &&
    job.sellerId === scope.sellerId &&
    job.sellerProfileId === scope.sellerProfileId &&
    job.sellerProfileVersion === scope.sellerProfileVersion &&
    job.acquiringRouteId === scope.acquiringRouteId
  );
}

// A stalled reader cannot monopolize the tick. Even if its promise resolves
// late, all subsequent steps see an aborted guard. Delayed commits are fenced
// by the durable owner; a new tick may only read the original operation.
async function step<T>(
  options: PilotOptions,
  scope: PilotCycleScope,
  role: Role,
  work: (guard: Guard) => Promise<T>,
) {
  const controller = new AbortController();
  const budget = role === 'fiscal' ? 17000 : 5000;
  const deadline = Math.min(Date.parse(scope.expiresAt), Date.now() + budget);
  const guard = Object.freeze({
    signal: controller.signal,
    assertCurrent() {
      check(
        !controller.signal.aborted &&
          local(options) &&
          Date.now() < deadline &&
          options.allows(scope, role) === true,
      );
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    guard.assertCurrent();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Denied());
      }, deadline - Date.now());
    });
    const result = await Promise.race([work(guard), timeout]);
    guard.assertCurrent();
    return result;
  } catch (error) {
    if (controller.signal.aborted && Date.now() < Date.parse(scope.expiresAt))
      return 'timeout' as const;
    return error instanceof Denied ? ('denied' as const) : ('retry' as const);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Separate bounded read after the shift. A missing statement never authorizes
// a financial transition or a second call to any owner.
export async function reviewLocalStatement(
  options: PilotOptions,
  pool: Pool,
  reader: LocalStatementReader,
) {
  const parsed = authority.safeParse(options.scope);
  if (
    !parsed.success ||
    !local(options) ||
    Date.parse(parsed.data.expiresAt) <= Date.now() ||
    reader.environment !== 'test'
  )
    return { state: 'denied' as const };
  const scope = Object.freeze(parsed.data);
  const result = await step(options, scope, 'review', (guard) =>
    inspectStatement(pool, scope, reader, guard),
  );
  if (result === 'denied') return { state: 'denied' as const };
  return typeof result === 'string' ? { state: 'unknown' as const, review: true as const } : result;
}

async function resume(port: PilotProgress, s: PilotCycleScope, kind: Kind, guard: Guard) {
  const raw = await port.claim(s, kind, guard);
  guard.assertCurrent();
  if (raw === null) return 'empty';
  const parsed = jobSchema.safeParse(raw);
  if (!parsed.success) return 'invalid';
  const job = Object.freeze(parsed.data);
  check(
    job.kind === kind &&
      matches(s, job) &&
      job.stationId === s.stationId &&
      job.merchantId === s.merchantId,
  );
  const lease = Object.freeze({
    signal: guard.signal,
    assertCurrent() {
      guard.assertCurrent();
      check(Date.now() < Date.parse(job.leaseUntil));
    },
  });
  lease.assertCurrent();
  // A repeatedly timed-out reader must not keep an item at the head forever.
  let decision: Decision = { disposition: 'review', proofId: null };
  if (job.delivery <= 8) {
    const proof = observation.safeParse(await port.readOriginal(s, job, lease));
    lease.assertCurrent();
    if (!proof.success || !isDeepStrictEqual(proof.data.job, job)) return 'invalid';
    decision =
      proof.data.outcome === 'verified'
        ? { disposition: 'observed', proofId: proof.data.proofId }
        : { disposition: job.delivery >= 8 ? 'review' : 'deferred', proofId: null };
  }
  lease.assertCurrent();
  const saved = await port.recordIfCurrent(s, job, Object.freeze(decision), lease);
  return saved === 'applied' ? decision.disposition : saved === 'duplicate' ? 'duplicate' : 'lost';
}

async function booking(port: ScopedRecovery, s: PilotCycleScope, guard: Guard) {
  check(port.environment === 'test');
  return recoverPilotSale({
    environment: 'test',
    claim() {
      guard.assertCurrent();
      return port.claim(s, guard);
    },
    readCapture(job) {
      guard.assertCurrent();
      check(matches(s, job));
      return port.readCapture(job);
    },
    confirmOnce(job) {
      guard.assertCurrent();
      check(matches(s, job));
      return port.confirmOnce(job, guard);
    },
    projectOnce(row, job) {
      guard.assertCurrent();
      check(matches(s, job));
      return port.projectOnce(row, job, guard);
    },
    finish(job, outcome) {
      guard.assertCurrent();
      check(matches(s, job));
      return port.finish(job, outcome, guard);
    },
  });
}
const fiscalOwner = z.object({
  order: z.object({
    tenantId: uuid,
    stationId: uuid,
    seller: z.object({ merchantId: uuid, profile: z.object(merchant).omit({ merchantId: true }) }),
  }),
});
async function fiscal(services: FiscalServices, s: PilotCycleScope, guard: Guard) {
  const {
    tenantId,
    actorId,
    stationId,
    sellerProfileId,
    sellerProfileVersion,
    merchantId,
    settlementRequired,
    correlationId,
  } = s;
  const scope = Object.freeze({
    tenantId,
    actorId,
    stationId,
    sellerProfileId,
    sellerProfileVersion,
    merchantId,
    settlementRequired,
    correlationId,
  });
  function authorize() {
    guard.assertCurrent();
    check(services.allows(scope) === true);
  }
  // L13 owns the intent journal, so an interrupted submit can only be followed
  // by a status read. Recheck while the order is locked and before each mock call.
  return runGameReceiptBatch(
    {
      allows() {
        authorize();
        return true;
      },
      registry: services.registry,
      store: {
        async pending() {
          authorize();
          const rows = await services.store.pending(scope, 1);
          authorize();
          check(rows.length <= 1);
          return rows;
        },
        transact(_scope, target, transition) {
          authorize();
          return services.store.transact(scope, target, (ctx) => {
            authorize();
            const source = fiscalOwner.safeParse(ctx.snapshot);
            check(
              source.success &&
                ctx.tenantId === tenantId &&
                source.data.order.tenantId === tenantId &&
                source.data.order.stationId === stationId &&
                source.data.order.seller.merchantId === merchantId &&
                source.data.order.seller.profile.stationId === stationId &&
                matches(s, source.data.order.seller.profile),
            );
            const change = transition(ctx);
            authorize();
            return change;
          });
        },
      },
      emulator: {
        submit(...args) {
          authorize();
          return services.emulator.submit(...args);
        },
        status(...args) {
          authorize();
          return services.emulator.status(...args);
        },
        original(...args) {
          authorize();
          return services.emulator.original(...args);
        },
        ofd(...args) {
          authorize();
          return services.emulator.ofd(...args);
        },
      },
    },
    scope,
    1,
  );
}

async function review(port: GameSalesReviewOwner, s: PilotCycleScope, guard: Guard) {
  const expected = z.object({
    tenantId: z.literal(s.tenantId),
    stationId: z.literal(s.stationId),
    sellerId: z.literal(s.sellerId),
    grantId: z.literal(s.grantId),
    day: z.literal(s.day),
    environment: z.literal('test'),
  });
  return reconcileGameSales({
    async current() {
      guard.assertCurrent();
      const current = await port.current();
      guard.assertCurrent();
      return expected.safeParse(current).success ? current : null;
    },
    read(scope) {
      guard.assertCurrent();
      check(Date.parse(scope.expiresAt) > Date.now());
      return port.read(scope);
    },
    firstSeen(scope, ...args) {
      guard.assertCurrent();
      check(Date.parse(scope.expiresAt) > Date.now());
      return port.firstSeen(scope, ...args);
    },
    putIfCurrent(scope, ...args) {
      guard.assertCurrent();
      check(Date.parse(scope.expiresAt) > Date.now());
      return port.putIfCurrent(scope, ...args);
    },
  });
}

// Explicit synthetic tick, no main registration, timer loop or payment write
// client. Closing admissions leaves the five original-owner queues available.
// Only finite counters and fixed outcomes are returned, never payloads or IDs.
export function runGameSalePilotCycle(options: PilotCycle) {
  return runPilotSteps(options, {
    payment: (s, g) => resume(options.progress, s, 'payment', g),
    booking: (s, g) => booking(options.recovery, s, g),
    refund: (s, g) => resume(options.progress, s, 'refund', g),
  });
}

type Step<T> = (scope: PilotCycleScope, guard: Guard) => Promise<T>;
export async function runPilotSteps<P, B, R>(
  options: PilotOptions,
  steps: { payment: Step<P>; booking: Step<B>; refund: Step<R> },
) {
  const parsed = authority.safeParse(options.scope);
  if (!parsed.success || !local(options) || Date.parse(parsed.data.expiresAt) <= Date.now())
    return { state: 'denied' as const };
  const scope = Object.freeze(parsed.data);
  const newSalesEnabled = options.newSalesEnabled === true;
  const payment = await step(options, scope, 'payment', (g) => steps.payment(scope, g));
  const game = await step(options, scope, 'booking', (g) => steps.booking(scope, g));
  const receipts = await step(options, scope, 'fiscal', (g) => fiscal(options.fiscal, scope, g));
  const refund = await step(options, scope, 'refund', (g) => steps.refund(scope, g));
  const reconciliation = await step(options, scope, 'review', (g) =>
    review(options.review, scope, g),
  );
  return {
    state: 'complete' as const,
    newSalesEnabled,
    payment,
    booking: game,
    receipts,
    refund,
    reconciliation,
  };
}
