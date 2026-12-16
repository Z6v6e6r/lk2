import { expect, it } from 'vitest';
import { compatibleRoutes, fiscalRoute, previousRoute } from './route.js';

it('keeps only an authenticated, same-merchant predecessor for a public route', () => {
  const active = fiscalRoute.parse({
    merchant: 'ffc',
    issuer: 'CLOUDKASSIR_DIRECT',
    bankFiscalization: 'DISABLED',
    evidenceSha: 'a'.repeat(64),
    shortNamespaceFree: true,
    validUntil: '2030-01-01T00:00:00Z',
  });
  const old = previousRoute.parse({
    ...active,
    bankFiscalization: 'OWNER_ACCEPTED_UNVERIFIED',
    opensAt: '2026-01-01T00:00:00Z',
    createUntil: '2026-01-02T00:00:00Z',
    ownerSha: 'b'.repeat(64),
    gatewayKeySha: 'c'.repeat(64),
  })!;
  expect(compatibleRoutes({ route: active, previousRoute: old })).toBe(true);
  expect(compatibleRoutes({ route: old, previousRoute: old })).toBe(false);
  expect(compatibleRoutes({ route: active, previousRoute: active })).toBe(false);
  expect(
    compatibleRoutes({
      route: fiscalRoute.parse({ ...active, merchant: 'other' }),
      previousRoute: old,
    }),
  ).toBe(false);
  expect(previousRoute.safeParse(active).success).toBe(false);
});
