import { z } from 'zod';
import { uuid } from './fiscal-adapter.js';
import type { Guard, PilotCycleScope } from './pilot-cycle.js';

const version = z.int().positive().max(2147483647);
const tariff = z.strictObject({
  environment: z.literal('test'),
  tenantId: uuid,
  stationId: uuid,
  sellerId: uuid,
  sellerProfileId: uuid,
  sellerProfileVersion: version,
  acquiringRouteId: uuid,
  merchantId: uuid,
  currency: z.literal('RUB'),
  tariffId: uuid,
  revision: version,
  approvalId: uuid,
  validFrom: z.iso.date(),
  validUntil: z.iso.date(),
  rateBps: z.int().min(0).max(10_000),
  rounding: z.enum(['floor', 'half_up', 'half_even']),
  refundPolicy: z.enum(['retain_original', 'reprice_net']),
});
const register = z.strictObject({
  complete: z.literal(true),
  nextCursor: z.null(),
  tariffs: z.array(tariff).min(1).max(128),
});

export type FeeTariff = Readonly<z.infer<typeof tariff>>;
// A separate server-side test registry. The attestation must cover the whole
// revision and its applicability on the service day, including revocation.
export interface LocalFeeSource {
  readonly environment: 'test';
  read(scope: PilotCycleScope, signal: AbortSignal): Promise<unknown>;
  approved(scope: PilotCycleScope, candidate: FeeTariff): boolean;
}

function calculate(base: bigint, t: FeeTariff) {
  const scaled = base * BigInt(t.rateBps);
  const whole = scaled / 10_000n;
  const residue = scaled % 10_000n;
  if (t.rounding === 'floor' || residue < 5_000n) return whole;
  if (residue === 5_000n && t.rounding === 'half_even' && whole % 2n === 0n) return whole;
  return whole + 1n;
}

export async function matchesFee(
  scope: PilotCycleScope,
  guard: Guard,
  source: LocalFeeSource,
  orders: Iterable<{ amountMinor: number; refundedMinor: number }>,
  feeMinor: number,
  payoutMinor: number,
) {
  guard.assertCurrent();
  if (source.environment !== 'test') return false;
  const data = register.safeParse(await source.read(scope, guard.signal));
  guard.assertCurrent();
  if (!data.success || source.environment !== 'test') return false;
  // Only a complete, unambiguous series for the exact original profile is accepted.
  const revisions = new Set<string>();
  const approvals = new Set<string>();
  let applicable: FeeTariff | undefined;
  let previousEnd: string | undefined;
  for (const t of data.data.tariffs.sort((a, b) => a.validFrom.localeCompare(b.validFrom))) {
    const key = t.tariffId + '/' + t.revision;
    if (
      t.tenantId !== scope.tenantId ||
      t.stationId !== scope.stationId ||
      t.sellerId !== scope.sellerId ||
      t.sellerProfileId !== scope.sellerProfileId ||
      t.sellerProfileVersion !== scope.sellerProfileVersion ||
      t.acquiringRouteId !== scope.acquiringRouteId ||
      t.merchantId !== scope.merchantId ||
      t.validFrom >= t.validUntil ||
      (previousEnd && t.validFrom < previousEnd) ||
      t.tariffId === t.approvalId ||
      revisions.has(key) ||
      approvals.has(t.approvalId)
    )
      return false;
    previousEnd = t.validUntil;
    revisions.add(key);
    approvals.add(t.approvalId);
    if (t.validFrom <= scope.day && scope.day < t.validUntil) applicable = Object.freeze(t);
  }
  if (!applicable || source.approved(scope, applicable) !== true) return false;
  guard.assertCurrent();
  let commission = 0n;
  let net = 0n;
  for (const o of orders) {
    const captured = BigInt(o.amountMinor);
    const remaining = captured - BigInt(o.refundedMinor);
    // L08 has one captured attempt per order. All L15 returns for it have
    // already been checked. Never round a day total or each refund separately.
    commission += calculate(
      applicable.refundPolicy === 'retain_original' ? captured : remaining,
      applicable,
    );
    net += remaining;
  }
  return commission === BigInt(feeMinor) && net - commission === BigInt(payoutMinor);
}
