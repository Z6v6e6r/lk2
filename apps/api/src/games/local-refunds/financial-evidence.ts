import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { id, requireSale } from '../local-orders/order.js';
import { gameSaleVersion, type TestSettlementRoute } from '../local-payments/seller-profile.js';

export const minor = z.int().positive().max(10_000_000);
const source = z.strictObject({
  tenantId: id,
  stationId: id,
  orderId: id,
  attemptId: id,
  bankId: id,
  refundId: id,
  sellerId: id,
  merchantId: id,
  acquiringRouteId: id,
  sellerProfileId: id,
  sellerProfileVersion: gameSaleVersion,
  amountMinor: minor,
  currency: z.literal('RUB'),
  capturedMinor: minor,
  refundedBeforeMinor: z.int().nonnegative().max(10_000_000),
});
export type RefundSource = z.infer<typeof source>;
const record = z
  .strictObject({
    source,
    kind: z.literal('manual_record'),
    operatorId: id,
    evidenceId: id,
    outcome: z.enum(['submitted', 'unknown']),
    bankRefundId: id.nullable(),
  })
  .refine((v) => v.outcome === 'unknown' || v.bankRefundId !== null);
const statement = z.strictObject({
  source,
  kind: z.literal('independent_bank_statement'),
  evidenceId: id,
  verifiedBy: id,
  recordedEvidenceId: id,
  bankRefundId: id,
  outcome: z.literal('refunded'),
  totalRefundedMinor: minor,
  chargeback: z.literal(false),
});
export const evidenceDigest = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');

// Synthetic test vault only. The caller authenticates each evidence source.
// The operator cannot send transaction fields in the API body. There is no
// transfer method, provider URL, credential lookup or implicit live fallback.
export interface FinancialEvidencePort {
  readonly route: TestSettlementRoute;
  recorded(evidenceId: string): unknown;
  readStatement(evidenceId: string, signal: AbortSignal): Promise<unknown>;
}

export function manualRecord(
  port: FinancialEvidencePort,
  original: RefundSource,
  operatorId: string,
  evidenceId: string,
) {
  const match = record.safeParse(port.recorded(evidenceId));
  requireSale(
    match.success &&
      match.data.operatorId === operatorId &&
      match.data.evidenceId === evidenceId &&
      isDeepStrictEqual(match.data.source, original),
    'SALE_PAYMENT_UNRESOLVED',
  );
  return match.data;
}
export type Verification = {
  record: z.infer<typeof record>;
  verifiedBy: string;
  evidenceId: string;
};
export async function independentStatement(port: FinancialEvidencePort, expected: Verification) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await Promise.race([
      port.readStatement(expected.evidenceId, controller.signal),
      new Promise<null>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(null), { once: true }),
      ),
    ]);
    const result = statement.safeParse(response);
    if (!result.success) return null;
    const s = result.data,
      original = expected.record;
    if (
      s.evidenceId !== expected.evidenceId ||
      s.verifiedBy !== expected.verifiedBy ||
      s.verifiedBy === original.operatorId ||
      s.recordedEvidenceId !== original.evidenceId ||
      s.evidenceId === original.evidenceId ||
      !isDeepStrictEqual(s.source, original.source) ||
      (original.bankRefundId !== null && original.bankRefundId !== s.bankRefundId) ||
      s.totalRefundedMinor !== original.source.refundedBeforeMinor + original.source.amountMinor ||
      s.totalRefundedMinor > original.source.capturedMinor
    )
      return null;
    return s.bankRefundId;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
