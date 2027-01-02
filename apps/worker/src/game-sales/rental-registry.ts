import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { uuid, type FiscalPolicy, type FiscalRegistry } from './fiscal-adapter.js';

const identity = z.string().regex(/^(?:[0-9]{10}|[0-9]{12})$/);
const approval = z.strictObject({
  policy: z.unknown(),
  category: z.literal('court_rental'),
  acquiring: z.literal('alfa'),
  issuer: z.literal('cloudkassir'),
  sellerIdentity: identity,
  merchantIdentity: identity,
  registerIdentity: identity,
  merchantProof: uuid,
  registerProof: uuid,
  ofdProof: uuid,
  validFrom: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
});

// The approval comes from an independent, revocable internal test source. Only
// checkPolicy is allowed to consume this registry. No identifiers leave it.
export function rentalRegistry(
  candidate: FiscalPolicy,
  current: () => unknown,
  now: () => number = Date.now,
): FiscalRegistry {
  const fixed = structuredClone(candidate);
  return {
    lookup(binding) {
      return isDeepStrictEqual(binding, fixed.seller) ? structuredClone(fixed) : null;
    },
    approved(policy) {
      const result = approval.safeParse(current());
      if (!result.success) return false;
      const a = result.data;
      const p = policy.seller.profile;
      const time = now();
      const templates = [
        policy.prepayment,
        policy.settlement,
        policy.refundAdvance,
        policy.refundSettled,
      ];
      return (
        isDeepStrictEqual(policy, fixed) &&
        isDeepStrictEqual(policy, a.policy) &&
        p.environment === 'test' &&
        p.fiscalIssuer === 'direct' &&
        !policy.bankIssues &&
        policy.directIssues &&
        policy.serviceName === 'Тестовая аренда корта' &&
        templates.every((t) => uuid.safeParse(t).success) &&
        new Set([...templates, a.merchantProof, a.registerProof, a.ofdProof, policy.approvalId])
          .size === 8 &&
        a.merchantIdentity === a.sellerIdentity &&
        a.registerIdentity === a.sellerIdentity &&
        a.sellerIdentity.length === (p.sellerKind === 'legal_entity' ? 10 : 12) &&
        time >= Date.parse(a.validFrom) &&
        time < Date.parse(a.validUntil) &&
        time >= Date.parse(p.validFrom) &&
        time < Date.parse(p.validUntil)
      );
    },
  };
}
