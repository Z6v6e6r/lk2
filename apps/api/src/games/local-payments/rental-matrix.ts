import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import {
  gameSaleId as id,
  gameSaleTimestamp as time,
  gameSaleVersion as version,
} from './seller-profile.js';
import {
  inspectRentalSeller,
  type RentalSellerRegistry,
  type RentalSellerSnapshot,
  type RentalSellerTarget,
} from './seller-readiness.js';

const scope = z.strictObject({
  environment: z.literal('test'),
  operation: z.literal('rental_seller.read'),
  actorId: id,
  grantId: id,
  expiresAt: time,
  tenantId: id,
  stationId: id,
  sellerId: id,
  sellerProfileId: id,
  sellerProfileVersion: version,
  serviceId: id,
  serviceVersion: version,
  startsAt: time,
  endsAt: time,
  day: z.iso.date(),
});
type Scope = Readonly<z.infer<typeof scope>>;

/** Server-owned grant and independent, already verified offline register. No browser input. */
export interface RentalMatrixReview {
  readonly actorId: string;
  readonly grantId: string;
  readonly expiresAt: string;
  allows(scope: Scope): boolean;
  /** A single current revision, omitting withdrawn or unverified records. */
  read(scope: Scope): unknown;
}

const owners = {
  role: 'legal',
  contract: 'legal',
  offer: 'legal',
  merchant: 'finance',
  tariff: 'finance',
  issuer: 'fiscal',
  cashbox: 'fiscal',
  ofd: 'fiscal',
  refundAdvance: 'reconciliation',
  refundSettled: 'reconciliation',
  statement: 'reconciliation',
} as const;
type Row = keyof typeof owners;
const keys = Object.keys(owners) as Row[];
const register = z.strictObject({
  environment: z.literal('test'),
  complete: z.literal(true),
  nextCursor: z.null(),
  contractId: id,
  records: z.partialRecord(z.enum(keys), z.unknown()),
});
const proof = z.strictObject({
  evidenceId: id,
  verifiedBy: id,
  owner: z.enum(['legal', 'finance', 'fiscal', 'reconciliation']),
  reviewedAt: time,
  validFrom: time,
  validUntil: time,
  binding: z.unknown(),
  fact: z.unknown(),
});

type Verdict = 'MATCHED' | 'UNKNOWN' | 'CONFLICT';
const fixed = { environment: 'test', live: 'UNKNOWN', salesEnabled: false } as const;
const denied = Object.freeze({ ...fixed, state: 'DENIED', rows: null } as const);

function compare(s: Scope, snapshot: RentalSellerSnapshot, packet: unknown, nowMs: number) {
  const { seller, approval: a, tariff: t, receipts: r } = snapshot;
  const { profile: p, merchantId, cashboxId } = seller;
  const { contractId, records } = register.parse(packet);
  const binding = {
    contractId,
    tenantId: p.tenantId,
    stationId: p.stationId,
    sellerId: p.sellerId,
    sellerProfileId: p.sellerProfileId,
    sellerProfileVersion: p.sellerProfileVersion,
    serviceId: p.serviceId,
    serviceVersion: p.serviceVersion,
    approvalId: a.approvalId,
  };
  const fiscal = { merchantId, cashboxId, registerId: a.registerId, ofdId: a.ofdId };
  const facts: Record<Row, unknown> = {
    role: { role: 'seller', payeeId: p.sellerId, kind: p.sellerKind },
    contract: {
      channel: p.channel,
      category: a.category,
      durationMinutes: (Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000,
    },
    offer: { channel: p.channel, category: a.category, acquiring: a.acquiring, issuer: a.issuer },
    merchant: {
      merchantId,
      bank: a.acquiring,
      acquiringRouteId: p.acquiringRouteId,
      merchantProof: a.merchantProof,
    },
    tariff: t,
    issuer: { issuer: a.issuer, bankIssues: false, vivaIssues: false, directIssues: true },
    cashbox: {
      cashboxId,
      registerId: a.registerId,
      registerProof: a.registerProof,
      fiscalRouteId: p.fiscalRouteId,
      fiscalPolicyVersion: p.fiscalPolicyVersion,
    },
    ofd: { registerId: a.registerId, ofdId: a.ofdId, ofdProof: a.ofdProof },
    refundAdvance: { ...fiscal, original: r.originalPrepayment, refund: r.refundAdvance },
    refundSettled: { ...fiscal, original: r.originalSettlement, refund: r.refundSettled },
    statement: {
      merchantId,
      tariffId: t.tariffId,
      revision: t.revision,
      day: s.day,
      parts: ['capture', 'commission', 'payout', 'refund'],
    },
  };
  const rows = {} as Record<Row, Verdict>;
  // Referencing the candidate receipt itself is not independent verification of it.
  const sourceIds = new Set(
    [
      contractId,
      a.approvalId,
      a.merchantProof,
      a.registerProof,
      a.ofdProof,
      t.approvalId,
      t.tariffId,
      r.originalPrepayment,
      r.originalSettlement,
      r.refundAdvance,
      r.refundSettled,
    ].map((value) => value.toLowerCase()),
  );
  const seen = new Map<string, Row>();
  const end = Date.parse(s.endsAt);
  for (const key of keys) {
    const parsed = proof.safeParse(records[key]);
    if (!parsed.success) {
      rows[key] = 'UNKNOWN';
      continue;
    }
    const row = parsed.data;
    const evidence = row.evidenceId.toLowerCase();
    const previous = seen.get(evidence);
    if (previous) {
      rows[previous] = rows[key] = 'CONFLICT';
      continue;
    }
    seen.set(evidence, key);
    if (
      sourceIds.has(evidence) ||
      row.verifiedBy.toLowerCase() === s.actorId.toLowerCase() ||
      row.owner !== owners[key] ||
      !isDeepStrictEqual(row.binding, binding) ||
      !isDeepStrictEqual(row.fact, facts[key])
    ) {
      rows[key] = 'CONFLICT';
    } else if (
      Date.parse(row.reviewedAt) > nowMs ||
      Date.parse(row.validFrom) > nowMs ||
      Date.parse(row.validUntil) < end
    ) {
      rows[key] = 'UNKNOWN';
    } else rows[key] = 'MATCHED';
  }
  const status = Object.values(rows);
  const state: Verdict = status.includes('CONFLICT')
    ? 'CONFLICT'
    : status.includes('UNKNOWN')
      ? 'UNKNOWN'
      : 'MATCHED';
  return { ...fixed, state, rows };
}

/** Test-only cross-check. Source gaps never yield a grant or evidence about live payments. */
export function inspectRentalMatrix(
  expected: RentalSellerTarget,
  registry: RentalSellerRegistry,
  input: unknown,
  review: RentalMatrixReview,
  nowMs: number,
) {
  const unknown = { ...fixed, state: 'UNKNOWN', rows: null } as const;
  try {
    const target = structuredClone(expected);
    const { tenantId, stationId, serviceId, serviceVersion, startsAt, endsAt, day } = target;
    const { sellerId, sellerProfileId, sellerProfileVersion } = target.seller.profile;
    const s = Object.freeze(
      scope.parse({
        environment: 'test',
        operation: 'rental_seller.read',
        actorId: review.actorId,
        grantId: review.grantId,
        expiresAt: review.expiresAt,
        tenantId,
        stationId,
        sellerId,
        sellerProfileId,
        sellerProfileVersion,
        serviceId,
        serviceVersion,
        startsAt,
        endsAt,
        day,
      }),
    );
    if (
      !Number.isSafeInteger(nowMs) ||
      nowMs >= Date.parse(s.expiresAt) ||
      review.allows(s) !== true
    )
      return denied;

    // Consume only the isolated snapshot that passed the earlier profile and route checks.
    let approved: RentalSellerSnapshot | undefined;
    const result = inspectRentalSeller(
      target,
      {
        heads: registry.heads,
        route: registry.route,
        approved(candidate) {
          if (registry.approved(candidate) !== true) return false;
          approved = candidate;
          return true;
        },
      },
      input,
      nowMs,
    );
    if (review.allows(s) !== true) return denied;
    if (result.state !== 'matched' || !approved) return unknown;
    let matrix;
    try {
      matrix = compare(s, approved, structuredClone(review.read(s)), nowMs);
    } catch {
      matrix = unknown;
    }
    return review.allows(s) === true ? matrix : denied;
  } catch {
    return denied;
  }
}
