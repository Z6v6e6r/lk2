import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import type {
  CorrectionBinding,
  CorrectionJournal,
  CorrectionProof,
  FiscalContext,
  FiscalScope,
} from '../../../../packages/database/src/game-fiscal-repository.js';
import { prepareReceipt, uuid, type FiscalRegistry } from './fiscal-adapter.js';

// Only reads of independently attested, locally held test records. No callbacks
// from clients, fiscal submit capability, network access or money movement.
export interface CorrectionRecords {
  readonly environment: 'test';
  allows(scope: FiscalScope): boolean;
  kkt(binding: CorrectionBinding): unknown;
  ofd(binding: CorrectionBinding): unknown;
  finance(binding: CorrectionBinding): unknown;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('FISCAL_CORRECTION_INVALID');
}
const n = z.int().positive().max(2147483647);
const receipt = z.strictObject({
  correctionId: uuid,
  proofId: uuid,
  shift: n,
  number: n,
  accepted: z.literal(true),
});
const finance = z.strictObject({
  correctionId: uuid,
  kktProofId: uuid,
  ofdProofId: uuid,
  approvalId: uuid,
  approvedBy: uuid,
  approved: z.literal(true),
});
const proofSchema = finance.omit({ approved: true }).extend({ shift: n, number: n });

function validateProof(binding: CorrectionBinding, value: unknown, actorId: string) {
  const found = proofSchema.safeParse(value);
  check(found.success);
  const proof = found.data;
  const ids = [
    proof.correctionId,
    proof.kktProofId,
    proof.ofdProofId,
    proof.approvalId,
    proof.approvedBy,
  ];
  const excluded = new Set<unknown>([...Object.values(binding), actorId]);
  check(new Set(ids).size === ids.length && !ids.some((id) => excluded.has(id)));
  return proof;
}

export function correctionBinding(
  registry: FiscalRegistry,
  scope: FiscalScope,
  ctx: FiscalContext,
): CorrectionBinding {
  const { correction: c, document: d, prepayment: p, attendanceRevision: revision } = ctx;
  check(
    c &&
      p &&
      p.kind === 'prepayment' &&
      !p.refundId &&
      p.jobId &&
      p.originalId &&
      p.journal?.proofId &&
      d.state === 'issued' &&
      d.kind === 'settlement' &&
      d.originalId &&
      d.journal?.proofId &&
      ctx.serviceStatus === 'not_provided' &&
      revision &&
      revision > 1 &&
      n.safeParse(revision).success &&
      ctx.refundedMinor === 0 &&
      ctx.reservedMinor === 0 &&
      ctx.confirmedRefunds === 0 &&
      !ctx.refund &&
      ctx.settlement?.documentId === d.documentId,
  );
  const caseId = c.journal?.binding.caseId ?? randomUUID();
  check(
    [
      caseId,
      c.evidenceId,
      c.recordedBy,
      p.documentId,
      p.originalId,
      p.jobId,
      p.journal.proofId,
      d.documentId,
      d.originalId,
      d.jobId,
      d.journal.proofId,
    ].every((v) => uuid.safeParse(v).success),
  );
  check(
    p.documentId !== d.documentId &&
      p.originalId !== d.originalId &&
      p.jobId !== d.jobId &&
      p.journal.proofId !== d.journal.proofId,
  );
  const pre = prepareReceipt(scope, { ...ctx, document: p }, registry);
  const settle = prepareReceipt(scope, ctx, registry);
  check(
    pre.digest === p.journal.intentDigest &&
      settle.digest === d.journal.intentDigest &&
      settle.receipt.originalId === p.originalId &&
      pre.receipt.delivery.version === ctx.contactVersion &&
      settle.receipt.advanceOffsetMinor === pre.receipt.electronicMinor,
  );
  const {
    sellerId,
    merchantId,
    cashboxId,
    ofdId,
    registerId,
    sellerProfileId,
    sellerProfileVersion,
  } = settle.receipt;
  const binding: CorrectionBinding = Object.freeze({
    caseId,
    tenantId: ctx.tenantId,
    stationId: scope.stationId,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    merchantId,
    cashboxId,
    registerId,
    ofdId,
    orderId: ctx.orderId,
    attemptId: ctx.attemptId,
    amountMinor: ctx.amountMinor,
    currency: 'RUB',
    evidenceId: c.evidenceId,
    recordedBy: c.recordedBy,
    serviceRevision: revision,
    prepaymentDocumentId: p.documentId,
    prepaymentOriginalId: p.originalId,
    prepaymentProofId: p.journal.proofId,
    settlementDocumentId: d.documentId,
    settlementOriginalId: d.originalId,
    settlementProofId: d.journal.proofId,
  });
  if (c.journal) {
    check(isDeepStrictEqual(c.journal.binding, binding));
    if (c.journal.state === 'closed') validateProof(binding, c.journal.proof, scope.actorId);
    else check(c.journal.state === 'open' && c.journal.proof === null);
  }
  return binding;
}

function bound(raw: unknown, b: CorrectionBinding) {
  check(raw && typeof raw === 'object' && !Array.isArray(raw));
  const values = { ...raw } as Record<string, unknown>;
  for (const [key, value] of Object.entries(b)) {
    check(values[key] === value);
    delete values[key];
  }
  return values;
}

function readProof(
  records: CorrectionRecords,
  b: CorrectionBinding,
  actorId: string,
): CorrectionProof | null {
  try {
    const k = receipt.parse(bound(records.kkt(b), b));
    const o = receipt.parse(bound(records.ofd(b), b));
    check(k.correctionId === o.correctionId && k.shift === o.shift && k.number === o.number);
    const f = finance.parse(bound(records.finance(b), b));
    check(
      f.correctionId === k.correctionId && f.kktProofId === k.proofId && f.ofdProofId === o.proofId,
    );
    return validateProof(
      b,
      {
        correctionId: f.correctionId,
        shift: k.shift,
        number: k.number,
        kktProofId: k.proofId,
        ofdProofId: o.proofId,
        approvalId: f.approvalId,
        approvedBy: f.approvedBy,
      },
      actorId,
    );
  } catch {
    return null;
  }
}

export type ReviewChange = {
  result: { state: 'open' | 'closed'; caseId: string; changed: boolean };
  correction?: CorrectionJournal;
};
export function reviewCorrection(
  ctx: FiscalContext,
  scope: FiscalScope,
  registry: FiscalRegistry,
  records?: CorrectionRecords,
): ReviewChange {
  const binding = correctionBinding(registry, scope, ctx);
  const { caseId } = binding;
  const previous = ctx.correction?.journal;
  if (!previous)
    return {
      correction: { binding, state: 'open', proof: null },
      result: { state: 'open', caseId, changed: true },
    };
  if (previous.state === 'closed') return { result: { state: 'closed', caseId, changed: false } };
  const proof = records ? readProof(records, binding, scope.actorId) : null;
  if (!proof) return { result: { state: 'open', caseId, changed: false } };
  return {
    correction: { binding, state: 'closed', proof },
    result: { state: 'closed', caseId, changed: true },
  };
}
