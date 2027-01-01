import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';

import { inspectRentalMatrix, type RentalMatrixReview } from './rental-matrix.js';
import { profileSchema, type TestSettlementRoute } from './seller-profile.js';
import type { RentalSellerSnapshot } from './seller-readiness.js';

const uid = (): string => randomUUID();
const now = Date.parse('2030-01-15T12:00:00+03:00');
const hidden = { environment: 'test', live: 'UNKNOWN', salesEnabled: false, rows: null } as const;

function setup() {
  const p = profileSchema.parse(fixture.profile);
  const {
    tenantId,
    stationId,
    serviceId,
    serviceVersion,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    acquiringRouteId,
    validFrom,
    validUntil,
  } = p;
  const { startsAt, endsAt } = fixture.protection;
  const day = '2030-01-16';
  const merchantId = uid(),
    cashboxId = uid();
  const seller = { profile: p, merchantId, cashboxId };
  const target = { tenantId, stationId, serviceId, serviceVersion, startsAt, endsAt, day, seller };
  const account = { tenantId, sellerId, environment: 'test', inn: '0'.repeat(10) } as const;
  const route: TestSettlementRoute = {
    seller: account,
    matchesPublishedInn: (_, value) => value === account.inn,
    acquiring: {
      ...account,
      routeId: acquiringRouteId,
      merchantId,
      bank: 'alfa',
      issuesReceipts: false,
    },
    fiscal: {
      ...account,
      routeId: p.fiscalRouteId,
      cashboxId,
      policyVersion: p.fiscalPolicyVersion,
      directIssuance: true,
    },
  };
  const ids = { approvalId: uid(), registerId: uid(), ofdId: uid() };
  const { approvalId, registerId, ofdId } = ids;
  const merchantProof = uid(),
    registerProof = uid(),
    ofdProof = uid();
  const receipts = {
    ...ids,
    originalPrepayment: uid(),
    originalSettlement: uid(),
    refundAdvance: uid(),
    refundSettled: uid(),
  };
  const input: RentalSellerSnapshot = {
    complete: true,
    nextCursor: null,
    seller,
    approval: {
      ...ids,
      category: 'court_rental',
      acquiring: 'alfa',
      issuer: 'cloudkassir',
      merchantProof,
      registerProof,
      ofdProof,
      validFrom,
      validUntil,
    },
    tariff: {
      environment: 'test',
      tenantId,
      stationId,
      sellerId,
      sellerProfileId,
      sellerProfileVersion,
      acquiringRouteId,
      merchantId,
      currency: 'RUB',
      tariffId: uid(),
      revision: 1,
      approvalId: uid(),
      validFrom: day,
      validUntil: '2030-01-17',
      rateBps: 100,
      rounding: 'half_up',
      refundPolicy: 'reprice_net',
    },
    receipts,
  };
  const original = structuredClone(input);
  const registry = {
    heads: [seller],
    route,
    approved: vi.fn((candidate: RentalSellerSnapshot) => isDeepStrictEqual(candidate, original)),
  };
  const actorId = uid(),
    grantId = uid(),
    contractId = uid();
  const binding = {
    contractId,
    tenantId,
    stationId,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    serviceId,
    serviceVersion,
    approvalId,
  };
  const proof = <T>(owner: string, fact: T) => ({
    evidenceId: uid(),
    verifiedBy: uid(),
    owner,
    reviewedAt: validFrom,
    validFrom,
    validUntil,
    binding: { ...binding },
    fact,
  });
  const fiscal = { merchantId, cashboxId, registerId, ofdId };
  const records = {
    role: proof('legal', { role: 'seller', payeeId: sellerId, kind: p.sellerKind }),
    contract: proof('legal', { channel: 'lk2_web', category: 'court_rental', durationMinutes: 90 }),
    offer: proof('legal', {
      channel: 'lk2_web',
      category: 'court_rental',
      acquiring: 'alfa',
      issuer: 'cloudkassir',
    }),
    merchant: proof('finance', { merchantId, bank: 'alfa', acquiringRouteId, merchantProof }),
    tariff: proof('finance', structuredClone(input.tariff)),
    issuer: proof('fiscal', {
      issuer: 'cloudkassir',
      bankIssues: false,
      vivaIssues: false,
      directIssues: true,
    }),
    cashbox: proof('fiscal', {
      cashboxId,
      registerId,
      registerProof,
      fiscalRouteId: p.fiscalRouteId,
      fiscalPolicyVersion: p.fiscalPolicyVersion,
    }),
    ofd: proof('fiscal', { registerId, ofdId, ofdProof }),
    refundAdvance: proof('reconciliation', {
      ...fiscal,
      original: receipts.originalPrepayment,
      refund: receipts.refundAdvance,
    }),
    refundSettled: proof('reconciliation', {
      ...fiscal,
      original: receipts.originalSettlement,
      refund: receipts.refundSettled,
    }),
    statement: proof('reconciliation', {
      merchantId,
      tariffId: input.tariff.tariffId,
      revision: 1,
      day,
      parts: ['capture', 'commission', 'payout', 'refund'],
    }),
  };
  const packet = { environment: 'test', complete: true, nextCursor: null, contractId, records };
  const allowed = {
    actorId,
    grantId,
    expiresAt: validUntil,
    operation: 'rental_seller.read',
    environment: 'test',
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
  };
  const review = {
    actorId,
    grantId,
    expiresAt: validUntil,
    allows: vi.fn<RentalMatrixReview['allows']>((s) => isDeepStrictEqual(s, allowed)),
    read: vi.fn<RentalMatrixReview['read']>(() => packet),
  };
  const run = () => inspectRentalMatrix(target, registry, input, review, now);
  return { run, target, registry, input, review, packet, records };
}

describe('offline rental seller review', () => {
  it('only publishes eleven test verdicts without any source data or live authority', () => {
    const { run, records, review } = setup();
    expect(Object.keys(records)).toHaveLength(11);
    expect(run()).toStrictEqual({
      ...hidden,
      state: 'MATCHED',
      rows: Object.fromEntries(Object.keys(records).map((key) => [key, 'MATCHED'])),
    });
    expect(review.read).toHaveBeenCalledOnce();
  });

  it.each(['stationId', 'serviceId', 'tenantId'] as const)(
    'checks independent %s grant before either source',
    (key) => {
      const { run, target, review, registry } = setup();
      target[key] = uid();
      expect(run()).toStrictEqual({ ...hidden, state: 'DENIED' });
      expect(registry.approved).not.toHaveBeenCalled();
      expect(review.read).not.toHaveBeenCalled();
    },
  );

  it('denies expired, revoked and unavailable authorization without releasing prior results', () => {
    const { run, review } = setup();
    review.allows.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(run().state).toBe('DENIED');
    expect(review.read).not.toHaveBeenCalled();
    review.allows.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(run()).toStrictEqual({ ...hidden, state: 'DENIED' });
    review.allows.mockImplementationOnce(() => {
      throw Error('private');
    });
    expect(run().state).toBe('DENIED');
    review.expiresAt = new Date(now).toISOString();
    review.allows.mockReturnValue(true);
    expect(run().state).toBe('DENIED');
  });

  it('requires the approved original snapshot, regardless of dossier presence', () => {
    const { run, registry, input, review } = setup();
    registry.approved.mockReturnValueOnce(false);
    expect(run().state).toBe('UNKNOWN');
    input.approval.ofdProof = uid();
    expect(run().state).toBe('UNKNOWN');
    expect(review.read).not.toHaveBeenCalled();
  });

  it('preserves unknown for missing, paginated, invalid or unavailable evidence', () => {
    const { run, review, packet } = setup();
    for (const result of [
      null,
      {},
      { ...packet, environment: 'live' },
      { ...packet, complete: false },
      { ...packet, nextCursor: 'more' },
    ]) {
      review.read.mockReturnValueOnce(result);
      expect(run()).toStrictEqual({ ...hidden, state: 'UNKNOWN' });
    }
    review.read.mockImplementationOnce(() => {
      throw Error('private');
    });
    expect(run()).toStrictEqual({ ...hidden, state: 'UNKNOWN' });
  });

  it('retains the independent results when just one check is missing', () => {
    const { run, review, packet, records } = setup();
    for (const key of Object.keys(records)) {
      review.read.mockReturnValueOnce({ ...packet, records: { ...records, [key]: null } });
      const result = run();
      expect(result.state).toBe('UNKNOWN');
      expect(result.rows).toMatchObject({ [key]: 'UNKNOWN' });
      expect(Object.values(result.rows ?? {}).filter((state) => state === 'MATCHED')).toHaveLength(
        10,
      );
    }
  });

  it('rejects a wrong seller role, different duration or offer, and reused proof', () => {
    const { run, records } = setup();
    records.role.fact.payeeId = uid();
    records.contract.fact.durationMinutes = 60;
    records.offer.fact.acquiring = 'other';
    records.merchant.evidenceId = records.ofd.evidenceId.toUpperCase();
    expect(run().rows).toMatchObject({
      role: 'CONFLICT',
      contract: 'CONFLICT',
      offer: 'CONFLICT',
      merchant: 'CONFLICT',
      ofd: 'CONFLICT',
    });
  });

  it('separates the evidence of a check from the record that was checked', () => {
    const { run, records, input } = setup();
    records.refundAdvance.evidenceId = input.receipts.originalPrepayment;
    records.tariff.evidenceId = input.tariff.approvalId;
    expect(run().rows).toMatchObject({ refundAdvance: 'CONFLICT', tariff: 'CONFLICT' });
  });

  it('does not pool evidence across contracts, sellers, scopes or reviewers', () => {
    const { run, records, review } = setup();
    records.role.verifiedBy = review.actorId.toUpperCase();
    records.contract.binding.contractId = uid();
    records.tariff.binding.sellerProfileVersion++;
    records.issuer.owner = 'finance';
    records.cashbox.binding.stationId = uid();
    records.ofd.binding.serviceVersion++;
    expect(run().rows).toMatchObject({
      role: 'CONFLICT',
      contract: 'CONFLICT',
      tariff: 'CONFLICT',
      issuer: 'CONFLICT',
      cashbox: 'CONFLICT',
      ofd: 'CONFLICT',
    });
  });

  it('fails closed on a second fiscal sender and altered route or tariff evidence', () => {
    const { run, records } = setup();
    records.issuer.fact.vivaIssues = true;
    records.merchant.fact.merchantId = uid();
    records.tariff.fact.rateBps++;
    records.cashbox.fact.registerId = uid();
    records.ofd.fact.ofdProof = uid();
    expect(run().rows).toMatchObject({
      issuer: 'CONFLICT',
      merchant: 'CONFLICT',
      tariff: 'CONFLICT',
      cashbox: 'CONFLICT',
      ofd: 'CONFLICT',
    });
  });

  it('requires both originals, corresponding refund evidence and the complete statement', () => {
    const { run, input, records } = setup();
    records.refundAdvance.fact.refund = input.receipts.refundSettled;
    records.refundSettled.fact.original = input.receipts.originalPrepayment;
    records.statement.fact.parts.pop();
    const result = run();
    expect(result.state).toBe('CONFLICT');
    expect(result.rows).toMatchObject({
      refundAdvance: 'CONFLICT',
      refundSettled: 'CONFLICT',
      statement: 'CONFLICT',
    });
  });

  it('treats a future observation and an uncovered slot end as unknown', () => {
    const { run, target, records } = setup();
    records.role.reviewedAt = new Date(now + 1).toISOString();
    records.issuer.validFrom = new Date(now + 1).toISOString();
    records.cashbox.validUntil = new Date(Date.parse(target.endsAt) - 1).toISOString();
    records.ofd.validUntil = target.endsAt;
    expect(run().rows).toMatchObject({
      role: 'UNKNOWN',
      issuer: 'UNKNOWN',
      cashbox: 'UNKNOWN',
      ofd: 'MATCHED',
    });
  });
});
