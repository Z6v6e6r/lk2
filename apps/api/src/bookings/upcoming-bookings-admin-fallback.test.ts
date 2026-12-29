import { describe, expect, it, vi } from 'vitest';

import type { UpcomingBookingsProjection, UpcomingBookingsRepository } from '@phub/database';
import type { VivaClientAdminBooking } from '@phub/viva-adapter';

import {
  ADMIN_UPCOMING_BOOKINGS_TTL_MS,
  mapAdminBookingsToUpcomingItems,
  refreshUpcomingBookingsFromAdmin,
} from './upcoming-bookings-admin-fallback.js';

type ReplaceInput = Parameters<UpcomingBookingsRepository['replace']>[0];
const now = new Date('2026-12-24T12:00:00.000Z');

function booking(overrides: Partial<VivaClientAdminBooking> = {}): VivaClientAdminBooking {
  return {
    startsAt: '2026-12-26T07:00:00+03:00',
    duration: 'PT1H',
    studioName: 'Люберцы',
    roomName: 'Корт №1',
    directionName: 'Открытая игра на 4-ых человек.',
    exerciseTypeName: 'Открытая игра',
    format: 'GROUP',
    paymentType: 'SUBSCRIPTION',
    trial: false,
    cancelled: false,
    cancelledAt: null,
    visitConfirmed: false,
    settlementStatus: 'NOT_REQUIRED',
    familyBooking: false,
    createdAt: '2026-12-20T10:00:00+03:00',
    ...overrides,
  };
}

describe('upcoming admin booking fallback', () => {
  it('maps a future admin booking into the existing provider-free projection item', () => {
    const items = mapAdminBookingsToUpcomingItems([booking()], now);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'game',
      title: 'Открытая игра',
      startsAt: '2026-12-26T04:00:00.000Z',
      venue: 'Люберцы · Корт №1',
      status: 'confirmed',
      route: '/games',
    });
    expect(items[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(JSON.stringify(items)).not.toContain('Открытая игра на 4-ых');
  });

  it('drops cancelled and past rows, classifies trainings, and preserves payment state', () => {
    const items = mapAdminBookingsToUpcomingItems(
      [
        booking(),
        booking({ exerciseTypeName: 'Групповая тренировка', directionName: 'Тренировка' }),
        booking({ startsAt: '2026-12-23T07:00:00+03:00' }),
        booking({ cancelled: true, cancelledAt: '2026-12-23T12:00:00+03:00' }),
        booking({
          settlementStatus: 'WAITING',
          exerciseTypeName: 'Турнир',
          directionName: 'Американо',
        }),
      ],
      now,
    );

    expect(items).toHaveLength(3);
    expect(new Set(items.map((item) => item.kind))).toEqual(
      new Set(['game', 'training', 'tournament']),
    );
    expect(items.find((item) => item.kind === 'tournament')).toMatchObject({
      status: 'payment_required',
      route: '/tournaments',
    });
    expect(items.find((item) => item.kind === 'training')?.route).toBe('/trainings');
  });

  it('resolves the mapped Viva client and replaces the projection with a 60s freshness window', async () => {
    const stored: UpcomingBookingsProjection = {
      tenantId: 'tenant-1',
      userId: 'user-1',
      version: 'old',
      generatedAt: '2026-12-21T15:09:59.165Z',
      staleAt: '2026-12-21T15:10:59.164Z',
      updatedAt: '2026-12-21T15:09:59.165Z',
      items: [],
    };
    const replace = vi.fn<(input: ReplaceInput) => Promise<UpcomingBookingsProjection>>((input) =>
      Promise.resolve({
        ...stored,
        ...input,
        updatedAt: input.generatedAt,
      }),
    );
    const source = { listBookings: vi.fn().mockResolvedValue({ items: [booking()] }) };
    const resolveVivaClientId = vi.fn().mockResolvedValue('viva-client-1');

    const result = await refreshUpcomingBookingsFromAdmin({
      tenantId: 'tenant-1',
      userId: 'user-1',
      repository: { replace },
      resolveVivaClientId,
      source,
      correlationId: 'request-1',
      now,
    });

    expect(resolveVivaClientId).toHaveBeenCalledWith({ tenantId: 'tenant-1', userId: 'user-1' });
    expect(source.listBookings).toHaveBeenCalledWith({
      providerClientId: 'viva-client-1',
      correlationId: 'request-1',
      page: 0,
      size: 50,
      period: 'FUTURE',
      includeCancelled: false,
    });
    expect(replace).toHaveBeenCalledTimes(1);
    const replaceArg = replace.mock.calls[0]?.[0];
    expect(replaceArg).toMatchObject({
      tenantId: 'tenant-1',
      userId: 'user-1',
      generatedAt: now.toISOString(),
      staleAt: new Date(now.getTime() + ADMIN_UPCOMING_BOOKINGS_TTL_MS).toISOString(),
    });
    expect(replaceArg?.items).toHaveLength(1);
    expect(result?.items).toHaveLength(1);
  });

  it('does not call Viva when the current user has no server-side Viva client mapping', async () => {
    const source = { listBookings: vi.fn() };
    const replace = vi.fn();

    await expect(
      refreshUpcomingBookingsFromAdmin({
        tenantId: 'tenant-1',
        userId: 'user-1',
        repository: { replace },
        resolveVivaClientId: vi.fn().mockResolvedValue(undefined),
        source,
        correlationId: 'request-1',
        now,
      }),
    ).resolves.toBeUndefined();
    expect(source.listBookings).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
