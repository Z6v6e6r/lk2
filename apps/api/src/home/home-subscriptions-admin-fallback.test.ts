import { describe, expect, it, vi } from 'vitest';

import type { VivaClientAdminSubscription } from '@phub/viva-adapter';

import {
  buildAdminSubscriptionsHomeFallback,
  mapAdminSubscriptionsToHomeSubscriptions,
} from './home-subscriptions-admin-fallback.js';

const now = new Date('2026-12-24T15:00:00.000Z');
const userId = '50000000-0000-4000-8000-000000000001';

function subscription(
  overrides: Partial<VivaClientAdminSubscription> = {},
): VivaClientAdminSubscription {
  return {
    productName: 'Падел.Дружба 2.0',
    status: 'ACTIVE',
    variant: 'BY_VISITS',
    appliesTo: 'BOOKING',
    paymentMethod: 'NO_PAYMENT',
    costKopecks: 0,
    purchasedAt: '2026-10-16T08:37:07.384369',
    activatedAt: '2026-10-16T09:40:34.478895',
    expiresOn: '2026-12-31',
    holdUntil: null,
    refundedAt: null,
    visitsTotal: 22,
    visitsLeft: 12,
    freezeDaysTotal: 0,
    freezeDaysAvailable: 0,
    limitations: { studios: [], exerciseTypes: [], directions: [] },
    bookingsCount: 4,
    ...overrides,
  };
}

describe('admin subscriptions Home fallback', () => {
  it('maps ACTIVE BY_VISITS subscriptions to the HomeSubscription shape', () => {
    const [item] = mapAdminSubscriptionsToHomeSubscriptions([subscription()]);
    expect(item).toMatchObject({
      title: 'Падел.Дружба 2.0',
      status: 'active',
      remainingUnits: 12,
      validUntil: '2026-12-31T23:59:59.000Z',
    });
    expect(item?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(item?.route).toBe(`/subscriptions/${item?.id}`);
  });

  it("returns a schema-valid minimal HomeDashboard with the user's admin subscriptions", async () => {
    const listSubscriptions = vi.fn().mockResolvedValue({
      items: [
        subscription(),
        subscription({ productName: 'Резидентство ПадлхАБ', visitsLeft: 30 }),
      ],
    });
    const resolveVivaClientId = vi.fn().mockResolvedValue('viva-client-1');

    const dashboard = await buildAdminSubscriptionsHomeFallback({
      tenantId: 'tenant-1',
      userId,
      displayName: 'Анна Петрова',
      phoneLast4: '0001',
      resolveVivaClientId,
      source: { listSubscriptions },
      correlationId: 'corr-1',
      now,
    });

    expect(resolveVivaClientId).toHaveBeenCalledWith({ tenantId: 'tenant-1', userId });
    expect(listSubscriptions).toHaveBeenCalledWith({
      providerClientId: 'viva-client-1',
      correlationId: 'corr-1',
      page: 0,
      size: 50,
      group: 'CURRENT',
    });
    expect(dashboard?.snapshot).toMatchObject({ source: 'LOCAL_PROJECTION' });
    expect(dashboard?.subscriptions).toHaveLength(2);
    expect(dashboard?.subscriptions[0]?.remainingUnits).toBe(12);
    expect(dashboard?.profile).toMatchObject({ userId, displayName: 'Анна Петрова' });
    expect(dashboard?.upcoming).toEqual([]);
  });

  it('does not call Viva when this user has no server-side Viva client mapping', async () => {
    const listSubscriptions = vi.fn();
    await expect(
      buildAdminSubscriptionsHomeFallback({
        tenantId: 'tenant-1',
        userId,
        displayName: 'Анна',
        resolveVivaClientId: vi.fn().mockResolvedValue(undefined),
        source: { listSubscriptions },
        correlationId: 'corr-1',
        now,
      }),
    ).resolves.toBeUndefined();
    expect(listSubscriptions).not.toHaveBeenCalled();
  });

  it('uses variant-specific balances and omits BY_DURATION when no truthful integer is available', () => {
    const items = mapAdminSubscriptionsToHomeSubscriptions([
      subscription({ variant: 'BY_TIME', visitsLeft: null, availableMinutes: 45 }),
      subscription({ variant: 'BY_DURATION', visitsLeft: null }),
      subscription({ variant: null, visitsLeft: null, unitsLeft: 7 }),
    ]);
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.remainingUnits)).toEqual([45, 7]);
  });
});
