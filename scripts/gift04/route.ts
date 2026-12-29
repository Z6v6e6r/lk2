import { z } from 'zod';

export const bankReturn = 'https://padlhub.su/giftcard/return';
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const shared = {
  issuer: z.literal('CLOUDKASSIR_DIRECT'),
  evidenceSha: sha,
  shortNamespaceFree: z.literal(true),
  validUntil: z.string().datetime(),
};
const ordinary = z.strictObject({
  ...shared,
  merchant: z.string().regex(/^[a-z0-9_-]{2,40}$/),
  bankFiscalization: z.literal('DISABLED'),
  receiptIdempotencyProof: sha.optional(),
});
const control = z.strictObject({
  ...shared,
  merchant: z.literal('ffc'),
  bankFiscalization: z.literal('OWNER_ACCEPTED_UNVERIFIED'),
  ownerSha: sha,
  gatewayKeySha: sha,
  opensAt: z.string().datetime(),
  createUntil: z.string().datetime(),
});
// The exception is for authenticated control purchases only. No fiscal retry proof is accepted.
export const fiscalRoute = z
  .discriminatedUnion('bankFiscalization', [ordinary, control])
  .refine((r) => {
    if (r.bankFiscalization === 'DISABLED') return true;
    const begin = Date.parse(r.opensAt),
      end = Date.parse(r.createUntil);
    return end > begin && end - begin <= 86400000 && end < Date.parse(r.validUntil);
  });
export type FiscalRoute = z.infer<typeof fiscalRoute>;
export function canRegister(route: FiscalRoute, now = Date.now()) {
  return (
    now < Date.parse(route.validUntil) &&
    (route.bankFiscalization === 'DISABLED' ||
      (Date.parse(route.opensAt) <= now && now < Date.parse(route.createUntil)))
  );
}
// Keep the previous commercial fingerprint for ordinary orders. Never couple existing
// encrypted orders to a changing settlement deadline.
export function controlScope(route: FiscalRoute) {
  return route.bankFiscalization === 'DISABLED'
    ? []
    : [
        route.bankFiscalization,
        route.ownerSha,
        route.gatewayKeySha,
        route.opensAt,
        route.createUntil,
        route.evidenceSha,
      ];
}

// A closed checkout can retain issued certificates after the switch to public sales.
// The original scope is needed only for reading sealed fields and reconciling payment.
export const previousRoute = fiscalRoute
  .refine((route) => route.bankFiscalization === 'OWNER_ACCEPTED_UNVERIFIED')
  .optional();
export function compatibleRoutes(c: {
  route: FiscalRoute;
  previousRoute?: FiscalRoute | undefined;
}) {
  return (
    !c.previousRoute ||
    (c.route.bankFiscalization === 'DISABLED' &&
      c.previousRoute.bankFiscalization === 'OWNER_ACCEPTED_UNVERIFIED' &&
      c.previousRoute.merchant === c.route.merchant)
  );
}
