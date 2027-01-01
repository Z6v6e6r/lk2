import { z } from 'zod';

import type {
  FiscalContext,
  FiscalDocument,
  FiscalScope,
  FiscalState,
  FiscalTarget,
  GameFiscalStore,
} from '../../../../packages/database/src/game-fiscal-repository.js';

import {
  inspectReceipt,
  prepareReceipt,
  sourceChanged,
  uuid,
  type FiscalRegistry,
  type FiscalTestPort,
  type Observation,
} from './fiscal-adapter.js';
import {
  reviewCorrection,
  type CorrectionRecords,
  type ReviewChange,
} from './fiscal-correction.js';

export interface FiscalServices {
  store: GameFiscalStore;
  registry: FiscalRegistry;
  emulator: FiscalTestPort;
  corrections?: CorrectionRecords;
  // Trusted worker identity and station/profile authorization. No HTTP entry.
  allows(scope: FiscalScope): boolean;
}
const scopeSchema = z.strictObject({
  tenantId: uuid,
  actorId: uuid,
  stationId: uuid,
  sellerProfileId: uuid,
  sellerProfileVersion: z.int().positive().max(2147483647),
  settlementRequired: z.boolean(),
  merchantId: uuid,
  correlationId: uuid,
});
const targetSchema = z
  .strictObject({
    orderId: uuid,
    kind: z.enum(['prepayment', 'settlement', 'refund']),
    refundId: uuid.nullable(),
  })
  .refine((t) => (t.kind === 'refund') === (t.refundId !== null));
function assertWorker(services: FiscalServices, scope: FiscalScope) {
  if (!scopeSchema.safeParse(scope).success || services.allows(scope) !== true)
    throw new Error('FISCAL_FORBIDDEN');
}
const iso = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();
type Saved = FiscalState & Pick<FiscalDocument, 'jobId' | 'originalId'>;
type Claim = {
  intent: ReturnType<typeof prepareReceipt>;
  doc: FiscalDocument;
  revision: number;
  dispatch: boolean;
};
type Result = { state: FiscalState['state']; review: boolean };
const view = (d: FiscalDocument): Result => ({
  state: d.state,
  review: d.journal?.review ?? false,
});

function read(ctx: FiscalContext, scope: FiscalScope, target: FiscalTarget) {
  const d = ctx.document;
  if (
    ctx.tenantId !== scope.tenantId ||
    ctx.orderId !== target.orderId ||
    d.refundId !== target.refundId ||
    d.kind !== target.kind ||
    !uuid.safeParse(d.documentId).success ||
    (d.jobId !== null && !uuid.safeParse(d.jobId).success) ||
    (d.originalId !== null && !uuid.safeParse(d.originalId).success) ||
    (d.state === 'issued' &&
      (!d.jobId || !d.originalId || !uuid.safeParse(d.journal?.proofId).success)) ||
    (d.journal &&
      (d.journal.state !== d.state ||
        !Number.isSafeInteger(d.journal.revision) ||
        d.journal.revision <= 0 ||
        !Number.isFinite(Date.parse(d.journal.checkAfter)) ||
        !Number.isFinite(Date.parse(d.journal.deadline)))) ||
    (!d.journal && (d.state !== 'pending' || d.jobId || d.originalId))
  )
    throw new Error('FISCAL_JOURNAL_INVALID');
  return d;
}
function blocked(ctx: FiscalContext): Saved {
  const { document: d, now } = ctx;
  const previous = d.journal;
  const started = now.toISOString();
  return {
    revision: (previous?.revision ?? 0) + 1,
    state: 'failed',
    owner: 'finance',
    review: true,
    intentDigest: previous?.intentDigest ?? null,
    proofId: null,
    reason: previous?.intentDigest ? 'source_changed' : 'template_blocked',
    startedAt: previous?.startedAt ?? started,
    deadline: previous?.deadline ?? started,
    checkAfter: iso(now, 300_000),
    jobId: d.jobId,
    originalId: d.originalId,
  };
}
function outcome(prior: FiscalState, observation: Observation, now: Date): Saved {
  const { result, jobId, originalId, proofId } = observation;
  const overdue = now.getTime() >= Date.parse(prior.deadline);
  const review = result !== 'issued' && (prior.review || overdue || result === 'failed');
  const reason =
    result === 'issued'
      ? 'issued'
      : result === 'failed'
        ? 'provider_rejected'
        : overdue
          ? 'overdue'
          : result === 'queued'
            ? 'queued'
            : 'unverified';
  return {
    ...prior,
    revision: prior.revision + 1,
    reason,
    review,
    proofId,
    jobId,
    originalId,
    state: result === 'queued' ? (overdue ? 'unknown' : 'pending') : result,
    checkAfter: iso(now, review ? 300_000 : 15_000),
  };
}

// First commit a durable intent. Expiry of the lease or provider's duplicate
// protection permits a lookup only. A timeout never authorizes another POST.
export async function processGameReceipt(
  services: FiscalServices,
  scope: FiscalScope,
  target: FiscalTarget,
): Promise<Result> {
  assertWorker(services, scope);
  const task = targetSchema.parse(target);
  if (task.kind === 'settlement' && !scope.settlementRequired)
    throw new Error('FISCAL_TEMPLATE_BLOCKED');
  const claim = await services.store.transact<Claim | Result>(scope, task, (ctx) => {
    const d = read(ctx, scope, task);
    const prior = d.journal;
    if (d.state === 'issued' && d.kind === 'settlement' && ctx.serviceStatus !== 'provided') {
      if (!ctx.correction) return { result: { state: 'issued', review: true } };
      const previous = ctx.correction.journal?.binding;
      if (previous && ctx.attendanceRevision && previous.serviceRevision < ctx.attendanceRevision) {
        assertWorker(services, scope);
        return { result: { state: 'issued', review: true }, alert: true };
      }
      const { result, correction } = reviewCorrection(ctx, scope, services.registry);
      assertWorker(services, scope);
      return {
        result: { state: 'issued', review: result.state !== 'closed' },
        ...(correction ? { correction } : {}),
      };
    }
    if (d.state === 'issued' || (prior && Date.parse(prior.checkAfter) > ctx.now.getTime()))
      return { result: view(d) };
    let intent;
    try {
      intent = prepareReceipt(scope, ctx, services.registry);
    } catch {
      return { save: blocked(ctx), result: { state: 'failed', review: true } };
    }
    if (prior?.intentDigest && prior.intentDigest !== intent.digest)
      return { save: blocked(ctx), result: { state: 'failed', review: true } };
    const first = !prior?.intentDigest;
    const dispatch = first && intent.receipt.issuer === 'direct';
    if (first && (d.jobId || d.originalId || (prior && prior.reason !== 'template_blocked')))
      throw new Error('FISCAL_JOURNAL_INVALID');
    const save: Saved = {
      intentDigest: intent.digest,
      revision: (prior?.revision ?? 0) + 1,
      state: 'unknown',
      owner: 'finance',
      reason: 'checking',
      startedAt: prior?.startedAt ?? ctx.now.toISOString(),
      deadline: first ? iso(ctx.now, intent.protectionSeconds * 1000) : prior.deadline,
      checkAfter: iso(ctx.now, 30_000),
      review: prior?.review ?? false,
      proofId: null,
      jobId: d.jobId,
      originalId: d.originalId,
    };
    return { save, result: { doc: d, revision: save.revision, intent, dispatch } };
  });
  if (!('intent' in claim)) return claim;
  const observed = await inspectReceipt(services.emulator, claim.intent, claim.doc, claim.dispatch);
  assertWorker(services, scope);
  return services.store.transact(scope, task, (ctx) => {
    const d = read(ctx, scope, task);
    const prior = d.journal;
    if (
      !prior ||
      prior.revision !== claim.revision ||
      d.documentId !== claim.doc.documentId ||
      prior.intentDigest !== claim.intent.digest
    )
      return { result: view(d) };
    const observedState = outcome(prior, observed, ctx.now);
    const save = sourceChanged(ctx, claim.intent.receipt.delivery.version)
      ? { ...observedState, review: true, reason: 'source_changed' as const }
      : observedState;
    return { save, result: { state: save.state, review: save.review } };
  });
}

// A financial reviewer supplies separately authorized reads. The ordinary
// receipt batch may open a case but can never infer closure from an issued bill.
export async function reconcileGameCorrection(
  services: FiscalServices,
  scope: FiscalScope,
  orderId: string,
): Promise<ReviewChange['result']> {
  const records = services.corrections;
  const authorize = () => {
    assertWorker(services, scope);
    if (
      !scope.settlementRequired ||
      records?.environment !== 'test' ||
      records.allows(scope) !== true
    )
      throw new Error('FISCAL_CORRECTION_FORBIDDEN');
  };
  authorize();
  const target = targetSchema.parse({ orderId, kind: 'settlement', refundId: null });
  return services.store.transact(scope, target, (ctx) => {
    authorize();
    read(ctx, scope, target);
    const change = reviewCorrection(ctx, scope, services.registry, records);
    authorize();
    return change;
  });
}

export async function runGameReceiptBatch(
  services: FiscalServices,
  scope: FiscalScope,
  limit = 20,
) {
  assertWorker(services, scope);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new Error('FISCAL_LIMIT_INVALID');
  const rows = await services.store.pending(scope, limit);
  const counts = { issued: 0, unresolved: 0, review: 0, errors: 0 };
  for (const target of rows) {
    try {
      const result = await processGameReceipt(services, scope, target);
      if (result.review) counts.review++;
      else if (result.state === 'issued') counts.issued++;
      else counts.unresolved++;
    } catch {
      counts.errors++;
    }
  }
  return counts;
}
