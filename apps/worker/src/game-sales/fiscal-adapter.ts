import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import type {
  FiscalContext,
  FiscalDocument,
  FiscalScope,
} from '../../../../packages/database/src/game-fiscal-repository.js';

export const uuid = z
  .uuid()
  .refine((value) => /^[1-8]$/.test(value[14] ?? '') && value === value.toLowerCase());
const version = z.int().positive().max(2147483647);
const amount = z.int().positive().max(10_000_000);
const issuer = z.enum(['bank', 'direct']);
const profile = z.strictObject({
  tenantId: uuid,
  stationId: uuid,
  sellerProfileId: uuid,
  sellerProfileVersion: version,
  serviceId: uuid,
  serviceVersion: version,
  sellerId: uuid,
  sellerKind: z.enum(['legal_entity', 'individual_entrepreneur']),
  environment: z.literal('test'),
  channel: z.literal('lk2_web'),
  state: z.literal('published'),
  validFrom: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
  fiscalIssuer: issuer,
  acquiringRouteId: uuid,
  fiscalRouteId: uuid,
  fiscalPolicyVersion: version,
});
const seller = z.strictObject({ profile, merchantId: uuid, cashboxId: uuid });
const snapshot = z.object({
  order: z.object({
    orderId: uuid,
    tenantId: uuid,
    stationId: uuid,
    serviceId: uuid,
    serviceVersion: version,
    amountMinor: amount,
    currency: z.literal('RUB'),
    saleScope: z.literal('NEW_SALE_PREBLOCKED'),
    seller,
  }),
  contactVersion: version,
  priceVersion: version,
});
// Only confirmed synthetic profiles are accepted. Codes and online settlement
// details are supplied by the versioned registry, never inferred from a gift.
const policySchema = z.strictObject({
  seller,
  approvalId: uuid,
  bankIssues: z.boolean(),
  directIssues: z.boolean(),
  ofdId: uuid,
  registerId: uuid,
  serviceName: z.string().trim().min(1).max(128),
  online: z.literal(true),
  settlementAddress: z.string().regex(/^https:\/\/[a-z0-9.-]+\.invalid(?:\/[a-z0-9-]+)*$/),
  ffd: z.enum(['1.05', '1.1', '1.2']),
  taxSystemCode: z.int().nonnegative().max(99),
  vatCode: z.int().nonnegative().max(99),
  prepayment: uuid,
  settlement: uuid.nullable(),
  refundAdvance: uuid.nullable(),
  refundSettled: uuid.nullable(),
  protectionSeconds: z.int().min(1).max(604800),
});
export type FiscalPolicy = z.infer<typeof policySchema>;
type Binding = z.infer<typeof seller>;
export interface FiscalRegistry {
  // Server-only lookup and independent attestation of the exact approved revision,
  // merchant/register tax identity, issuer flags, current contract and item template.
  lookup(binding: Readonly<Binding>): unknown;
  approved(policy: Readonly<FiscalPolicy>): boolean;
}

// PostgreSQL jsonb timestamps may use +00:00 where the registry uses Z.
// Match L08 precision. Date.parse alone would silently truncate microseconds.
function comparableSeller(binding: Binding) {
  const { validFrom, validUntil } = binding.profile;
  const from = Date.parse(validFrom);
  const until = Date.parse(validUntil);
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(until) ||
    from >= until ||
    /\.\d{4,}/.test(validFrom) ||
    /\.\d{4,}/.test(validUntil)
  )
    throw new Error('FISCAL_TEMPLATE_BLOCKED');
  return { ...binding, profile: { ...binding.profile, validFrom: from, validUntil: until } };
}

export function checkPolicy(registry: FiscalRegistry, binding: Binding) {
  const stored = seller.parse(binding);
  const candidate = policySchema.safeParse(registry.lookup(structuredClone(stored)));
  if (!candidate.success) throw new Error('FISCAL_TEMPLATE_BLOCKED');
  const policy = candidate.data;
  if (
    !isDeepStrictEqual(comparableSeller(stored), comparableSeller(policy.seller)) ||
    policy.bankIssues === policy.directIssues ||
    policy.directIssues !== (stored.profile.fiscalIssuer === 'direct') ||
    registry.approved(structuredClone(policy)) !== true
  )
    throw new Error('FISCAL_TEMPLATE_BLOCKED');
  return policy;
}

function verified(doc: FiscalDocument | null) {
  return (
    !!doc &&
    doc.state === 'issued' &&
    doc.journal?.state === 'issued' &&
    !doc.journal.review &&
    uuid.safeParse(doc.originalId).success &&
    uuid.safeParse(doc.journal.proofId).success
  );
}
// An obligation blocked before its first intent is not a settlement. Treat
// inconsistent or ambiguous journal entries conservatively as a possible issue.
function settlementStarted(doc: FiscalDocument | null) {
  if (!doc) return false;
  const entry = doc.journal;
  return !(
    doc.state === 'failed' &&
    entry?.state === 'failed' &&
    entry.reason === 'template_blocked' &&
    entry.intentDigest === null &&
    entry.proofId === null &&
    doc.jobId === null &&
    doc.originalId === null
  );
}
// A correction can block first issue, but it cannot erase a previous submission.
// The immutable intent digest still has to match on every status read.
export function sourceChanged(ctx: FiscalContext, contactVersion: number) {
  return (
    ctx.contactVersion !== contactVersion ||
    (ctx.document.kind === 'settlement' &&
      (ctx.serviceStatus !== 'provided' ||
        !version.safeParse(ctx.attendanceRevision).success ||
        ctx.refundedMinor !== 0 ||
        ctx.reservedMinor !== 0 ||
        ctx.confirmedRefunds !== 0))
  );
}
export function prepareReceipt(scope: FiscalScope, ctx: FiscalContext, registry: FiscalRegistry) {
  const { order, priceVersion, contactVersion } = snapshot.parse(ctx.snapshot);
  const { seller: binding } = order;
  const p = binding.profile;
  const d = ctx.document;
  if (
    scope.tenantId !== ctx.tenantId ||
    scope.tenantId !== order.tenantId ||
    scope.tenantId !== p.tenantId ||
    order.orderId !== ctx.orderId ||
    scope.stationId !== p.stationId ||
    scope.stationId !== order.stationId ||
    scope.sellerProfileId !== p.sellerProfileId ||
    scope.sellerProfileVersion !== p.sellerProfileVersion ||
    scope.merchantId !== binding.merchantId ||
    p.serviceId !== order.serviceId ||
    p.serviceVersion !== order.serviceVersion ||
    order.amountMinor !== ctx.amountMinor ||
    ctx.capturedMinor !== ctx.amountMinor ||
    (!d.journal?.intentDigest && sourceChanged(ctx, contactVersion)) ||
    ![ctx.attemptId, ctx.payerId, ctx.contactId, d.documentId].every(
      (value) => uuid.safeParse(value).success,
    )
  )
    throw new Error('FISCAL_SOURCE_CHANGED');
  const policy = checkPolicy(registry, binding);
  if (scope.settlementRequired !== (policy.settlement !== null))
    throw new Error('FISCAL_TEMPLATE_BLOCKED');
  let amountMinor = order.amountMinor;
  let template = policy.prepayment;
  let originalId: string | null = null;
  const refundOfSettlement = d.kind === 'refund' && settlementStarted(ctx.settlement);
  if (d.kind !== 'prepayment') {
    if (!verified(ctx.prepayment)) throw new Error('FISCAL_SOURCE_CHANGED');
    originalId = ctx.prepayment?.originalId ?? null;
    if (d.kind === 'settlement') {
      if (!policy.settlement) throw new Error('FISCAL_SOURCE_CHANGED');
      template = policy.settlement;
    } else {
      const f = ctx.refund;
      if (
        !f ||
        f.refundId !== d.refundId ||
        f.attemptId !== ctx.attemptId ||
        !uuid.safeParse(f.proofId).success ||
        !amount.safeParse(f.amountMinor).success ||
        f.amountMinor > ctx.refundedMinor ||
        ctx.refundedMinor > ctx.capturedMinor ||
        ctx.confirmedRefunds !== ctx.refundedMinor
      )
        throw new Error('FISCAL_SOURCE_CHANGED');
      amountMinor = f.amountMinor;
      if (refundOfSettlement && !verified(ctx.settlement)) throw new Error('FISCAL_SOURCE_CHANGED');
      if (refundOfSettlement) originalId = ctx.settlement?.originalId ?? null;
      const refundTemplate = refundOfSettlement ? policy.refundSettled : policy.refundAdvance;
      if (!refundTemplate) throw new Error('FISCAL_TEMPLATE_BLOCKED');
      template = refundTemplate;
    }
  }
  const settled = d.kind === 'settlement';
  const receipt = {
    reference: d.documentId,
    orderId: order.orderId,
    attemptId: ctx.attemptId,
    refundId: d.refundId,
    originalId,
    kind: d.kind,
    issuer: p.fiscalIssuer,
    sellerId: p.sellerId,
    merchantId: binding.merchantId,
    cashboxId: binding.cashboxId,
    sellerProfileId: p.sellerProfileId,
    sellerProfileVersion: p.sellerProfileVersion,
    routeId: p.fiscalRouteId,
    policyVersion: p.fiscalPolicyVersion,
    approvalId: policy.approvalId,
    template,
    registerId: policy.registerId,
    ofdId: policy.ofdId,
    online: policy.online,
    settlementAddress: policy.settlementAddress,
    ffd: policy.ffd,
    taxSystemCode: policy.taxSystemCode,
    // A sealed reference, no e-mail, phone, INN or raw provider payload enters the journal.
    delivery: { contactId: ctx.contactId, version: contactVersion },
    operation: d.kind === 'refund' ? 'income_return' : 'income',
    line: {
      label: policy.serviceName,
      serviceId: p.serviceId,
      serviceVersion: p.serviceVersion,
      priceVersion,
      subject: 'service',
      quantity: 1,
      unitMinor: amountMinor,
      totalMinor: amountMinor,
      vatCode: policy.vatCode,
      method: settled || refundOfSettlement ? 'full_settlement' : 'full_prepayment',
    },
    amountMinor,
    currency: order.currency,
    electronicMinor: settled ? 0 : amountMinor,
    advanceOffsetMinor: settled ? amountMinor : 0,
  } as const;
  return {
    receipt,
    protectionSeconds: policy.protectionSeconds,
    digest: createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
  };
}
type Intent = ReturnType<typeof prepareReceipt>;
export type GameReceipt = Intent['receipt'];
export interface FiscalTestPort {
  // Injected emulator only. A bank-owned receipt never goes through submit.
  submit(receipt: GameReceipt, signal: AbortSignal): Promise<unknown>;
  status(
    key: Pick<
      GameReceipt,
      'reference' | 'attemptId' | 'kind' | 'refundId' | 'merchantId' | 'cashboxId'
    >,
    jobId: string | null,
    signal: AbortSignal,
  ): Promise<unknown>;
  original(originalId: string, signal: AbortSignal): Promise<unknown>;
  ofd(originalId: string, signal: AbortSignal): Promise<unknown>;
}
const reference = z.strictObject({ reference: uuid, jobId: uuid });
const status = z.discriminatedUnion('state', [
  reference.extend({ state: z.literal('queued') }),
  reference.extend({ state: z.literal('failed') }),
  reference.extend({ state: z.literal('ready'), originalId: uuid }),
]);
const original = z.strictObject({
  jobId: uuid,
  originalId: uuid,
  receipt: z.unknown(),
  registerId: uuid,
  shift: version,
  number: version,
  proofId: uuid,
});
const confirmation = z.strictObject({
  originalId: uuid,
  ofdId: uuid,
  registerId: uuid,
  shift: version,
  number: version,
  proofId: uuid,
  accepted: z.literal(true),
});
async function bounded(operation: (signal: AbortSignal) => Promise<unknown>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(null);
        }, 5000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
export type Observation = {
  result: 'queued' | 'failed' | 'unknown' | 'issued';
  jobId: string | null;
  originalId: string | null;
  proofId: string | null;
};
export async function inspectReceipt(
  port: FiscalTestPort,
  intent: Intent,
  doc: FiscalDocument,
  dispatch: boolean,
): Promise<Observation> {
  const { receipt } = intent;
  const unknown: Observation = {
    result: 'unknown',
    jobId: doc.jobId,
    originalId: doc.originalId,
    proofId: null,
  };
  if (dispatch) {
    if (
      receipt.issuer !== 'direct' ||
      doc.jobId ||
      doc.originalId ||
      (doc.journal &&
        (doc.journal.intentDigest !== null || doc.journal.reason !== 'template_blocked'))
    )
      throw new Error('FISCAL_DUPLICATE');
    const ack = reference.safeParse(
      await bounded((signal) => port.submit(structuredClone(receipt), signal)),
    );
    if (!ack.success || ack.data.reference !== receipt.reference) return unknown;
    return { ...unknown, result: 'queued', jobId: ack.data.jobId };
  }
  // The bank can locate an automatic receipt by the original attempt even
  // when its fiscal job ID was never returned to the worker.
  const { reference: documentId, attemptId, kind, refundId, merchantId, cashboxId } = receipt;
  const lookup = status.safeParse(
    await bounded((signal) =>
      port.status(
        { reference: documentId, attemptId, kind, refundId, merchantId, cashboxId },
        doc.jobId,
        signal,
      ),
    ),
  );
  if (
    !lookup.success ||
    lookup.data.reference !== receipt.reference ||
    (doc.jobId && doc.jobId !== lookup.data.jobId)
  )
    return unknown;
  const state = lookup.data;
  const link = { ...unknown, jobId: state.jobId };
  if (state.state !== 'ready') return { ...link, result: state.state };
  if (doc.originalId && state.originalId !== doc.originalId) return unknown;
  const record = original.safeParse(
    await bounded((signal) => port.original(state.originalId, signal)),
  );
  if (
    !record.success ||
    record.data.jobId !== state.jobId ||
    record.data.originalId !== state.originalId ||
    record.data.registerId !== receipt.registerId ||
    !isDeepStrictEqual(record.data.receipt, receipt)
  )
    return link;
  const { proofId, number, shift } = record.data;
  const expected = {
    originalId: state.originalId,
    ofdId: receipt.ofdId,
    registerId: receipt.registerId,
    number,
    shift,
    proofId,
    accepted: true,
  };
  const proof = confirmation.safeParse(
    await bounded((signal) => port.ofd(state.originalId, signal)),
  );
  const checked = { ...link, originalId: state.originalId };
  return proof.success && isDeepStrictEqual(proof.data, expected)
    ? { ...checked, result: 'issued', proofId }
    : checked;
}
