import { isDeepStrictEqual } from 'node:util';

import type { InternalApiComponents } from '@phub/api-contracts';
import { z } from 'zod';

type Schemas = InternalApiComponents['schemas'];
export type SellerProfile = Readonly<Schemas['GameSaleSellerProfile']>;
export const gameSaleId = z.uuid().refine((value) => /^[1-8]$/.test(value[14] ?? ''));
export const gameSaleVersion = z.int().positive().max(2147483647);
export const gameSaleTimestamp = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{4,}/.test(value));
const id = gameSaleId.toLowerCase();
const version = gameSaleVersion;
const timestamp = gameSaleTimestamp;
export const profileSchema = z
  .strictObject({
    tenantId: id,
    sellerProfileId: id,
    sellerProfileVersion: version,
    sellerId: id,
    sellerKind: z.enum(['legal_entity', 'individual_entrepreneur']),
    stationId: id,
    serviceId: id,
    serviceVersion: version,
    channel: z.literal('lk2_web'),
    validFrom: timestamp,
    validUntil: timestamp,
    environment: z.literal('test'),
    acquiringRouteId: id,
    fiscalRouteId: id,
    fiscalIssuer: z.enum(['bank', 'direct']),
    fiscalPolicyVersion: version,
    state: z.enum(['published', 'revoked']),
  })
  .refine((p) => Date.parse(p.validFrom) < Date.parse(p.validUntil));

// Server-owned test inventory. Never persist the tax numbers on an order or return them to CUP.
const account = z.strictObject({
  tenantId: id,
  sellerId: id,
  inn: z.string().regex(/^(?:[0-9]{10}|[0-9]{12})$/),
  environment: z.literal('test'),
});
const routeSchema = z.strictObject({
  // L08 must supply a server-side check against the immutable private registry,
  // independently of the three mutable account records. Lookup by tenant, profile
  // ID, version and seller ID. Never store INN or its digest in the sales journal.
  matchesPublishedInn: z.custom<(profile: SellerProfile, inn: string) => boolean>(
    (value) => typeof value === 'function',
  ),
  seller: account,
  acquiring: account.extend({
    bank: z.literal('alfa'),
    routeId: id,
    merchantId: id,
    issuesReceipts: z.boolean(),
  }),
  fiscal: account.extend({
    routeId: id,
    cashboxId: id,
    policyVersion: version,
    directIssuance: z.boolean(),
  }),
});

export type TestSettlementRoute = z.infer<typeof routeSchema>;
export type PinnedSeller = Readonly<{
  profile: SellerProfile;
  merchantId: string;
  cashboxId: string;
}>;

export class GameSalePaymentError extends Error {
  constructor(
    public readonly code: Schemas['GameSaleConflict']['code'] | 'FORBIDDEN' | 'INVALID_PROFILE',
  ) {
    super(code);
  }
}

function bind(profile: SellerProfile, route: TestSettlementRoute): PinnedSeller {
  const result = routeSchema.safeParse(route);
  if (!result.success || profile.environment !== 'test')
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
  const { seller, acquiring, fiscal } = result.data;
  let matches: boolean;
  try {
    matches = result.data.matchesPublishedInn(profile, seller.inn);
  } catch {
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
  }
  if (
    matches !== true ||
    seller.inn.length !== (profile.sellerKind === 'legal_entity' ? 10 : 12) ||
    ![seller, acquiring, fiscal].every(
      (r) =>
        r.tenantId === profile.tenantId && r.sellerId === profile.sellerId && r.inn === seller.inn,
    ) ||
    acquiring.routeId !== profile.acquiringRouteId ||
    fiscal.routeId !== profile.fiscalRouteId ||
    fiscal.policyVersion !== profile.fiscalPolicyVersion ||
    acquiring.issuesReceipts !== (profile.fiscalIssuer === 'bank') ||
    fiscal.directIssuance !== (profile.fiscalIssuer === 'direct')
  )
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
  return Object.freeze({ profile, merchantId: acquiring.merchantId, cashboxId: fiscal.cashboxId });
}

/**
 * Pure transition for one locked profile head. The command owner authenticates the
 * publisher, deduplicates the command and commits the snapshot, audit and outbox together.
 * Revocation remains possible if the private account has already been disabled.
 */
export function applySellerProfile(
  publisher: { tenantId: string; stationId: string; canPublish: boolean },
  current: PinnedSeller | null,
  input: unknown,
  route?: TestSettlementRoute,
): PinnedSeller {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) throw new GameSalePaymentError('INVALID_PROFILE');
  const profile = Object.freeze(parsed.data);
  if (
    publisher.canPublish !== true ||
    publisher.tenantId !== profile.tenantId ||
    publisher.stationId !== profile.stationId
  )
    throw new GameSalePaymentError('FORBIDDEN');
  if (current) {
    const before = current.profile;
    if (
      before.tenantId !== profile.tenantId ||
      before.stationId !== profile.stationId ||
      before.sellerProfileId !== profile.sellerProfileId ||
      before.sellerProfileVersion > profile.sellerProfileVersion
    )
      throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
    if (before.sellerProfileVersion === profile.sellerProfileVersion) {
      if (isDeepStrictEqual(before, profile)) return current;
      if (
        before.state === 'published' &&
        profile.state === 'revoked' &&
        isDeepStrictEqual({ ...before, state: 'revoked' }, profile)
      )
        return Object.freeze({ ...current, profile });
      throw new GameSalePaymentError('SALE_VERSION_CONFLICT');
    }
  }
  if (profile.state !== 'published' || !route)
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
  return bind(profile, route);
}

export function assertPinnedRoute(pinned: PinnedSeller, route: TestSettlementRoute): void {
  if (!isDeepStrictEqual(pinned, bind(pinned.profile, route)))
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
}

/** Use the current heads of all profiles for this sale, not the one requested by a browser. */
export function assertSaleProfile(
  order: {
    tenantId: string;
    stationId: string;
    serviceId: string;
    serviceVersion: number;
    seller: PinnedSeller;
  },
  heads: readonly PinnedSeller[],
  now: number,
): void {
  const matches = heads.filter(
    ({ profile: p }) =>
      p.state === 'published' &&
      p.environment === 'test' &&
      p.channel === 'lk2_web' &&
      p.tenantId === order.tenantId &&
      p.stationId === order.stationId &&
      p.serviceId === order.serviceId &&
      p.serviceVersion === order.serviceVersion &&
      Date.parse(p.validFrom) <= now &&
      now < Date.parse(p.validUntil),
  );
  if (matches.length !== 1 || !isDeepStrictEqual(matches[0], order.seller))
    throw new GameSalePaymentError('SALE_PROFILE_INACTIVE');
}
