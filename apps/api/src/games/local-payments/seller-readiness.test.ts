import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';

import { applySellerProfile, profileSchema, type TestSettlementRoute } from './seller-profile.js';
import {
  inspectRentalSeller,
  type RentalSellerSnapshot,
  type RentalSellerTarget,
} from './seller-readiness.js';

const now = Date.parse('2030-01-10T12:00:00+03:00');
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const other = id(999);
const { profile: p } = fixture;

function rental() {
  const {
    tenantId,
    stationId,
    serviceId,
    serviceVersion,
    sellerId,
    sellerProfileId,
    sellerProfileVersion,
    acquiringRouteId,
  } = p;
  const merchantId = id(101);
  const account = { tenantId, sellerId, environment: 'test', inn: '0'.repeat(10) } as const;
  const route: TestSettlementRoute = {
    seller: { ...account },
    acquiring: {
      ...account,
      bank: 'alfa',
      routeId: acquiringRouteId,
      merchantId,
      issuesReceipts: false,
    },
    fiscal: {
      ...account,
      routeId: p.fiscalRouteId,
      cashboxId: id(102),
      policyVersion: p.fiscalPolicyVersion,
      directIssuance: true,
    },
    matchesPublishedInn: (profile, value) => profile.sellerId === sellerId && value === account.inn,
  };
  const published = applySellerProfile({ tenantId, stationId, canPublish: true }, null, p, route);
  const seller = { ...published, profile: profileSchema.parse(published.profile) };
  const target: RentalSellerTarget = {
    tenantId,
    stationId,
    serviceId,
    serviceVersion,
    seller,
    day: '2030-01-11',
    startsAt: '2030-01-10T21:00:00Z',
    endsAt: '2030-01-11T01:30:00+03:00',
  };
  const fiscal = { approvalId: id(110), registerId: id(111), ofdId: id(112) };
  const input: RentalSellerSnapshot = {
    complete: true,
    nextCursor: null,
    seller: structuredClone(seller),
    approval: {
      ...fiscal,
      category: 'court_rental',
      acquiring: 'alfa',
      issuer: 'cloudkassir',
      merchantProof: id(113),
      registerProof: id(114),
      ofdProof: id(115),
      validFrom: new Date(now).toISOString(),
      validUntil: target.endsAt,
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
      tariffId: id(116),
      revision: 1,
      approvalId: id(117),
      validFrom: target.day,
      validUntil: '2030-01-12',
      rateBps: 100,
      rounding: 'half_up',
      refundPolicy: 'reprice_net',
    },
    receipts: {
      ...fiscal,
      originalPrepayment: id(118),
      originalSettlement: id(119),
      refundAdvance: id(120),
      refundSettled: id(121),
    },
  };
  const approved = structuredClone(input);
  const registry = {
    route,
    heads: [seller],
    approved: vi.fn((candidate: RentalSellerSnapshot) => isDeepStrictEqual(candidate, approved)),
  };
  const inspect = (snapshot: unknown = input, clock = now) =>
    inspectRentalSeller(target, registry, snapshot, clock);
  return { target, input, registry, route, inspect };
}

describe('one-off test court rental seller readiness', () => {
  it('uses Moscow service day and half-open validity, returning no identifiers or sale authority', () => {
    const { inspect, registry } = rental();
    expect(inspect()).toStrictEqual({
      state: 'matched',
      reason: null,
      environment: 'test',
      salesEnabled: false,
    });
    expect(registry.approved).toHaveBeenCalledOnce();
  });

  it.each(['merchantProof', 'registerProof', 'ofdProof'] as const)('rejects missing %s', (key) => {
    const { input, inspect } = rental();
    input.approval[key] = ' ';
    expect(inspect().state).toBe('blocked');
  });

  it.each(['originalPrepayment', 'originalSettlement', 'refundAdvance', 'refundSettled'] as const)(
    'requires independent and approved evidence for %s',
    (key) => {
      const { input, inspect } = rental();
      input.receipts[key] = 'unknown';
      expect(inspect().state).toBe('blocked');
      input.receipts[key] = input.approval.ofdProof;
      expect(inspect().reason).toBe('receipts');
      input.receipts[key] = other;
      expect(inspect().reason).toBe('unverified');
    },
  );

  it('rejects incomplete or ambiguous inventory, foreign attributes and other service categories', () => {
    const { input, inspect, registry } = rental();
    for (const delta of [
      { complete: false },
      { nextCursor: 'more' },
      { merchants: [other] },
      { seller: { ...input.seller, cashboxId: ' ' } },
      { approval: { ...input.approval, category: 'training' } },
      { approval: { ...input.approval, issuer: 'bank' } },
      { tariff: { ...input.tariff, environment: 'live' } },
      { tariff: { ...input.tariff, rateBps: -1 } },
    ]) {
      expect(inspect({ ...input, ...delta }).state).toBe('blocked');
    }
    expect(registry.approved).not.toHaveBeenCalled();
  });

  it('binds the independently selected station, tenant, service and revision', () => {
    for (const delta of [
      { stationId: other },
      { tenantId: other },
      { serviceId: other },
      { serviceVersion: 99 },
    ]) {
      const { target, inspect } = rental();
      Object.assign(target, delta);
      expect(inspect().reason).toBe('profile');
    }
  });

  it('rejects a swapped seller and duplicate or briefly overlapping heads', () => {
    const { input, registry, inspect } = rental();
    expect(inspect({ ...input, seller: { ...input.seller, merchantId: other } }).reason).toBe(
      'profile',
    );
    registry.heads.push(input.seller);
    expect(inspect().reason).toBe('profile');
    registry.heads[1] = {
      ...input.seller,
      profile: {
        ...input.seller.profile,
        sellerProfileId: other,
        validFrom: '2030-01-10T21:02:00Z',
        validUntil: '2030-01-10T21:03:00Z',
      },
    };
    expect(inspect().reason).toBe('profile');
    registry.heads[1] = {
      ...input.seller,
      profile: { ...input.seller.profile, validFrom: '2030-01-10T22:30:00Z' },
    };
    expect(inspect().state).toBe('matched');
  });

  it('blocks unpinned routes, a second receipt sender and coherent substitution of all account identities', () => {
    for (const delta of [{ merchantId: other }, { issuesReceipts: true }]) {
      const { route, inspect } = rental();
      Object.assign(route.acquiring, delta);
      expect(inspect().reason).toBe('route');
    }
    for (const delta of [{ cashboxId: other }, { directIssuance: false }, { policyVersion: 8 }]) {
      const { route, inspect } = rental();
      Object.assign(route.fiscal, delta);
      expect(inspect().reason).toBe('route');
    }
    const { route, inspect } = rental();
    for (const account of [route.seller, route.acquiring, route.fiscal])
      account.inn = '1'.repeat(10);
    expect(inspect().reason).toBe('route');
  });

  it('requires coverage through slot end and a real observation time before the game', () => {
    const { input, target, inspect } = rental();
    expect(inspect(input, Number.NaN).state).toBe('blocked');
    expect(inspect(input, Date.parse(target.startsAt)).state).toBe('blocked');
    expect(inspect(input, now - 1).reason).toBe('approval');
    input.approval.validUntil = new Date(Date.parse(target.endsAt) - 1).toISOString();
    expect(inspect().reason).toBe('approval');
    target.endsAt = '2030-02-01T00:00:00.001Z';
    expect(inspect().reason).toBe('profile');
  });

  it('rejects tariff substitution, including revision and commission changes', () => {
    const { input, target, inspect } = rental();
    for (const delta of [
      { stationId: other },
      { sellerId: other },
      { sellerProfileVersion: 4 },
      { merchantId: other },
      { acquiringRouteId: other },
      { validUntil: target.day },
      { validFrom: '2030-01-12' },
    ]) {
      expect(inspect({ ...input, tariff: { ...input.tariff, ...delta } }).reason).toBe('tariff');
    }
    for (const delta of [{ revision: 2 }, { rateBps: 99 }, { approvalId: other }]) {
      expect(inspect({ ...input, tariff: { ...input.tariff, ...delta } }).reason).toBe(
        'unverified',
      );
    }
    target.day = '2030-01-10';
    expect(inspect().reason).toBe('input');
  });

  it.each(['approvalId', 'registerId', 'ofdId'] as const)(
    'binds %s even on a coordinated swap',
    (key) => {
      const { input, inspect } = rental();
      input.receipts[key] = other;
      expect(inspect().reason).toBe('receipts');
      input.approval[key] = other;
      expect(inspect().reason).toBe('unverified');
    },
  );

  it('does not let an approval callback normalize a substituted tariff into a match', () => {
    const { inspect, registry, input } = rental();
    input.tariff.revision = 2;
    registry.approved.mockImplementationOnce((candidate) => {
      candidate.tariff.revision = 1;
      return true;
    });
    expect(inspect().reason).toBe('unverified');
    expect(input.tariff.revision).toBe(2);
    expect(Object.isFrozen(input.tariff)).toBe(false);
  });

  it('fails closed on revocation and unavailable sources, without exposing errors', () => {
    const { inspect, registry } = rental();
    registry.approved.mockReturnValueOnce(false).mockImplementationOnce(() => {
      throw Error('private');
    });
    for (let i = 0; i < 2; i++)
      expect(inspect()).toStrictEqual({
        state: 'blocked',
        reason: 'unverified',
        environment: 'test',
        salesEnabled: false,
      });
    registry.heads = [];
    expect(inspect().reason).toBe('profile');
  });
});
