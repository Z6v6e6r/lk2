import { z } from 'zod';

// Internal review thresholds in minutes, not provider deadlines or authority
// to move money. The duty roster must approve them before the worker is wired.
const rules = {
  CAPTURE_WITHOUT_CONFIRMED_SLOT: ['finance', 0, 5, true],
  UNKNOWN_ATTEMPT: ['finance', 5, 10, true],
  RECEIPT_OVERDUE: ['finance', 15, 15, false],
  REFUND_UNVERIFIED: ['finance', 30, 30, false],
  PAYOUT_MISMATCH: ['finance', 0, 60, false],
  PROTECTION_LOST: ['operations', 0, 5, true],
  SOURCE_MISSING: ['operations', 0, 15, true],
  SERVICE_UNKNOWN: ['operations', 15, 30, false],
  DEBT_OPEN: ['finance', 0, 60, false],
  PAYMENT_ABANDONED: ['operations', 0, 15, false],
} as const;
type Reason = keyof typeof rules;
const id = z.uuid().transform((value) => value.toLowerCase());
const date = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{3}\d*[1-9]/.test(value));
const source = z.object({ tenantId: id, stationId: id, sellerId: id, day: z.iso.date() });
const authority = source.extend({
  grantId: id,
  permission: z.literal('game_sales.reconcile'),
  environment: z.enum(['production', 'test']),
  active: z.literal(true),
  expiresAt: date,
});
const reason = z.enum([...(Object.keys(rules) as [Reason, ...Reason[]]), 'PAYOUT_PENDING']);
const batch = z.object({
  grantId: id,
  environment: authority.shape.environment,
  report: source.extend({
    version: z.literal(1),
    asOf: date,
    ageSeconds: z.int().nonnegative(),
    complete: z.boolean(),
    rows: z
      .array(
        z.object({
          orderId: id,
          stationId: id,
          sellerId: id,
          orderVersion: z.int().positive().max(2147483647),
          reasons: z.array(reason),
        }),
      )
      .max(5000),
  }),
});
type Scope = z.infer<typeof authority>;
export interface GameSalesSignal {
  orderId: string | null;
  orderVersion: number | null;
  reason: Reason;
  assigneeRole: 'finance' | 'operations';
  firstSeenAt: string;
  dueAt: string;
  blockNewSale: boolean;
}

// Trusted, local, read-model-only port. The owner returns the original persisted
// start of this unresolved episode, not notification delivery time. Commit once
// by (tenant, station, seller, environment, order or missing day, reason, firstSeenAt)
// and recheck grant and revision atomically. No balance, provider or outbox API.
export interface GameSalesReviewOwner {
  current(): Promise<unknown>;
  read(scope: Readonly<Scope>): Promise<unknown>;
  firstSeen(scope: Readonly<Scope>, orderId: string | null, reason: Reason): Promise<unknown>;
  putIfCurrent(
    scope: Readonly<Scope>,
    asOf: string,
    signals: readonly GameSalesSignal[],
  ): Promise<'saved' | 'duplicate' | 'stale'>;
}

export async function reconcileGameSales(
  owner: GameSalesReviewOwner,
  clock: () => number = Date.now,
) {
  try {
    const current = async () => {
      const result = authority.safeParse(await owner.current());
      return result.success && Date.parse(result.data.expiresAt) > clock() ? result.data : null;
    };
    const grant = await current();
    if (!grant) return 'denied';
    const scope = Object.freeze(grant);
    const started = clock();
    const { report, grantId, environment } = batch.parse(await owner.read(scope));
    const at = Date.parse(report.asOf);
    if (
      grantId !== scope.grantId ||
      environment !== scope.environment ||
      report.tenantId !== scope.tenantId ||
      report.stationId !== scope.stationId ||
      report.sellerId !== scope.sellerId ||
      report.day !== scope.day
    )
      return 'denied';
    if (at > clock()) return 'retry';
    const ids = new Set<string>();
    const signals: GameSalesSignal[] = [];
    async function append(orderId: string | null, orderVersion: number | null, code: Reason) {
      const firstSeenAt = date.parse(await owner.firstSeen(scope, orderId, code));
      const first = Date.parse(firstSeenAt);
      if (first > clock()) throw new Error('REVIEW_CLOCK_INVALID');
      const [assigneeRole, threshold, response, blockNewSale] = rules[code];
      if (clock() < first + threshold * 60000) return;
      signals.push({
        orderId,
        orderVersion,
        firstSeenAt,
        reason: code,
        assigneeRole,
        dueAt: new Date(first + (threshold + response) * 60000).toISOString(),
        blockNewSale,
      });
    }
    for (const row of report.rows) {
      if (
        row.stationId !== scope.stationId ||
        row.sellerId !== scope.sellerId ||
        ids.has(row.orderId)
      )
        return 'denied';
      ids.add(row.orderId);
    }
    const freshUntil = Math.min(at, started - report.ageSeconds * 1000) + 900000;
    const stale = clock() > freshUntil;
    if (
      !report.complete ||
      !report.rows.length ||
      stale ||
      report.rows.some((row) => row.reasons.includes('SOURCE_MISSING'))
    ) {
      await append(null, null, 'SOURCE_MISSING');
    }
    for (const row of report.rows) {
      if (stale) break;
      for (const code of new Set(row.reasons)) {
        // Pending within its expected day is visible in the report only.
        if (code !== 'PAYOUT_PENDING' && code !== 'SOURCE_MISSING')
          await append(row.orderId, row.orderVersion, code);
      }
    }
    if (!signals.length) return 'idle';
    if (
      JSON.stringify(await current()) !== JSON.stringify(scope) ||
      Date.parse(scope.expiresAt) <= clock()
    )
      return 'denied';
    if (!stale && clock() > freshUntil) return 'retry';
    const result = await owner.putIfCurrent(scope, report.asOf, signals);
    return result === 'saved' || result === 'duplicate' ? result : 'retry';
  } catch {
    return 'retry';
  }
}
