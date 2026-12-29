import { createHash } from 'node:crypto';

import type {
  UpcomingBookingProjectionItem,
  UpcomingBookingsProjection,
  UpcomingBookingsRepository,
} from '@phub/database';
import { vivaReadSnapshotUuid, type VivaClientAdminBooking } from '@phub/viva-adapter';

export const ADMIN_UPCOMING_BOOKINGS_TTL_MS = 60_000;
const ADMIN_UPCOMING_PAGE_SIZE = 50;
const PAYMENT_REQUIRED_STATUSES = new Set(['UNPAID', 'WAITING', 'PARTIALLY_PAID']);

type UpcomingKind = UpcomingBookingProjectionItem['kind'];

function normalized(value: string | null): string {
  return (value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^a-z0-9а-я]+/g, '');
}

function kindOf(booking: VivaClientAdminBooking): UpcomingKind | undefined {
  const markers = [normalized(booking.exerciseTypeName), normalized(booking.directionName)];
  if (
    markers.some((marker) =>
      [
        'турнир',
        'tournament',
        'американо',
        'americano',
        'мексикано',
        'mexicano',
        'roundrobin',
      ].some((word) => marker.includes(word)),
    )
  )
    return 'tournament';
  if (
    markers.some((marker) =>
      ['трен', 'training', 'coach', 'групп', 'group'].some((word) => marker.includes(word)),
    )
  )
    return 'training';
  if (
    markers.some((marker) =>
      ['свояигра', 'открытаяигра', 'opengame', 'сплит', 'split', 'игра', 'game'].some((word) =>
        marker.includes(word),
      ),
    )
  )
    return 'game';
  return undefined;
}

function itemOf(
  booking: VivaClientAdminBooking,
  nowMs: number,
): UpcomingBookingProjectionItem | undefined {
  if (booking.cancelled) return undefined;
  const startsAtMs = Date.parse(booking.startsAt);
  if (!Number.isFinite(startsAtMs) || startsAtMs < nowMs) return undefined;
  const kind = kindOf(booking);
  const title = (booking.exerciseTypeName ?? booking.directionName ?? '').trim().slice(0, 160);
  if (!kind || !title) return undefined;
  const startsAt = new Date(startsAtMs).toISOString();
  const venue =
    [booking.studioName, booking.roomName]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join(' · ')
      .slice(0, 160) || 'ПадлхАБ';
  const route =
    kind === 'tournament' ? '/tournaments' : kind === 'training' ? '/trainings' : '/games';
  // Admin data has no PadlHub booking UUID. Use a stable provider-free id; the route lands
  // on the matching catalog because this source cannot safely claim a specific event link.
  const id = vivaReadSnapshotUuid(
    'booking',
    createHash('sha256')
      .update(
        JSON.stringify([
          startsAt,
          booking.duration,
          booking.studioName,
          booking.roomName,
          booking.directionName,
          booking.exerciseTypeName,
        ]),
      )
      .digest('hex'),
  );
  const status =
    booking.settlementStatus && PAYMENT_REQUIRED_STATUSES.has(booking.settlementStatus)
      ? ('payment_required' as const)
      : ('confirmed' as const);
  return { id, kind, title, startsAt, venue, status, route };
}

/** Maps the read-only admin booking list to the existing upcoming projection shape. */
export function mapAdminBookingsToUpcomingItems(
  bookings: readonly VivaClientAdminBooking[],
  now: Date = new Date(),
): readonly UpcomingBookingProjectionItem[] {
  const byId = new Map<string, UpcomingBookingProjectionItem>();
  for (const booking of bookings) {
    const item = itemOf(booking, now.getTime());
    if (item) byId.set(item.id, item);
  }
  return [...byId.values()]
    .sort(
      (left, right) =>
        left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id),
    )
    .slice(0, ADMIN_UPCOMING_PAGE_SIZE);
}

export interface AdminUpcomingBookingsSource {
  listBookings(input: {
    readonly providerClientId: string;
    readonly correlationId: string;
    readonly page: number;
    readonly size: number;
    readonly period: 'FUTURE';
    readonly includeCancelled: false;
  }): Promise<{ readonly items: readonly VivaClientAdminBooking[] }>;
}

/**
 * Rebuilds the stale upcoming projection from the server-side Viva Admin read.
 * This runs only for an authenticated PadlHub user and only with that user's own
 * server-resolved Viva client mapping; no Viva identifier crosses the public response.
 */
export async function refreshUpcomingBookingsFromAdmin(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly repository: Pick<UpcomingBookingsRepository, 'replace'>;
  readonly resolveVivaClientId: (input: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<string | undefined>;
  readonly source: AdminUpcomingBookingsSource;
  readonly correlationId: string;
  readonly now?: Date;
}): Promise<UpcomingBookingsProjection | undefined> {
  const providerClientId = await input.resolveVivaClientId({
    tenantId: input.tenantId,
    userId: input.userId,
  });
  if (!providerClientId) return undefined;
  const page = await input.source.listBookings({
    providerClientId,
    correlationId: input.correlationId,
    page: 0,
    size: ADMIN_UPCOMING_PAGE_SIZE,
    period: 'FUTURE',
    includeCancelled: false,
  });
  const generatedAt = input.now ?? new Date();
  const items = mapAdminBookingsToUpcomingItems(page.items, generatedAt);
  const version = createHash('sha256').update(JSON.stringify(items)).digest('hex');
  return input.repository.replace({
    tenantId: input.tenantId,
    userId: input.userId,
    version,
    generatedAt: generatedAt.toISOString(),
    staleAt: new Date(generatedAt.getTime() + ADMIN_UPCOMING_BOOKINGS_TTL_MS).toISOString(),
    items,
  });
}
