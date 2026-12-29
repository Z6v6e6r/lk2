import { homeDashboardSchema, type HomeDashboard } from '@phub/home-projection';
import { vivaReadSnapshotUuid, type VivaClientAdminSubscription } from '@phub/viva-adapter';

type HomeSubscription = HomeDashboard['subscriptions'][number];

function subscriptionStatus(status: string): HomeSubscription['status'] {
  switch (status.toUpperCase()) {
    case 'ACTIVE':
      return 'active';
    case 'NEW':
      return 'scheduled';
    case 'HOLD':
      return 'paused';
    case 'NO_VISITS':
      return 'exhausted';
    default:
      return 'expired';
  }
}

function validUntil(value: string | null): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T23:59:59.000Z`;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function subscriptionId(item: VivaClientAdminSubscription): string {
  // Admin list removes the provider subscription id. A deterministic PadlHub UUID still gives
  // the subscription card its existing /subscriptions/:id route across reads.
  return vivaReadSnapshotUuid(
    'booking',
    `admin-subscription:${JSON.stringify([
      item.productName,
      item.activatedAt,
      item.expiresOn,
      item.costKopecks,
      item.purchasedAt,
    ])}`,
  );
}

function remainingUnits(item: VivaClientAdminSubscription): number | undefined {
  // The old Home reader was variant-aware. Admin currently exposes visitsLeft
  // and availableMinutes; it has no trustworthy integer balances for BY_DURATION,
  // so omit those rows instead of showing a false zero.
  const raw =
    item.variant === 'BY_VISITS'
      ? item.visitsLeft
      : item.variant === 'BY_TIME'
        ? item.availableMinutes
        : item.variant === 'BY_DURATION'
          ? undefined
          : item.unitsLeft;
  if (raw === undefined || raw === null) return undefined;
  return Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : undefined;
}

export function mapAdminSubscriptionsToHomeSubscriptions(
  subscriptions: readonly VivaClientAdminSubscription[],
): readonly HomeSubscription[] {
  return subscriptions.flatMap((item) => {
    const title = item.productName.trim().slice(0, 160);
    if (!title) return [];
    const remaining = remainingUnits(item);
    if (remaining === undefined) return [];
    return [
      {
        id: subscriptionId(item),
        title,
        status: subscriptionStatus(item.status),
        remainingUnits: remaining,
        validUntil: validUntil(item.expiresOn),
        route: `/subscriptions/${subscriptionId(item)}`,
      },
    ];
  });
}

export interface AdminSubscriptionsSource {
  listSubscriptions(input: {
    readonly providerClientId: string;
    readonly correlationId: string;
    readonly page: number;
    readonly size: number;
    readonly group: 'CURRENT';
  }): Promise<{ readonly items: readonly VivaClientAdminSubscription[] }>;
}

/**
 * The Viva-home worker only syncs delegated users, so after OAuth-off its Home
 * dashboard snapshot is absent. Rebuild the only /home section still consumed by
 * LK2 Web — subscriptions — directly from the server-side Admin read for the
 * authenticated user's own Viva mapping. Other sections are explicit empty
 * placeholders; the main Home base endpoint remains the primary Home source.
 */
export async function buildAdminSubscriptionsHomeFallback(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly phoneLast4?: string;
  readonly resolveVivaClientId: (input: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<string | undefined>;
  readonly source: AdminSubscriptionsSource;
  readonly correlationId: string;
  readonly now?: Date;
}): Promise<HomeDashboard | undefined> {
  const providerClientId = await input.resolveVivaClientId({
    tenantId: input.tenantId,
    userId: input.userId,
  });
  if (!providerClientId) return undefined;
  const page = await input.source.listSubscriptions({
    providerClientId,
    correlationId: input.correlationId,
    page: 0,
    size: 50,
    group: 'CURRENT',
  });
  const subscriptions = mapAdminSubscriptionsToHomeSubscriptions(page.items).slice(0, 6);
  const now = input.now ?? new Date();
  return homeDashboardSchema.parse({
    snapshot: {
      version: `admin-subscriptions-v1-${now.getTime()}`,
      generatedAt: now.toISOString(),
      staleAt: new Date(now.getTime() + 60_000).toISOString(),
      source: 'LOCAL_PROJECTION' as const,
    },
    profile: {
      userId: input.userId,
      displayName: input.displayName.trim().slice(0, 200) || 'Игрок ПадлхАБ',
      ...(input.phoneLast4 && /^\d{4}$/.test(input.phoneLast4)
        ? { phoneLast4: input.phoneLast4 }
        : {}),
    },
    counters: {
      unreadChats: 0,
      upcomingEvents: 0,
      activeSubscriptions: subscriptions.filter((item) => item.status === 'active').length,
    },
    quickActions: [],
    upcoming: [],
    subscriptions,
    communities: [],
    promotion: null,
    promotions: { rotationEnabled: false, intervalSeconds: 6, items: [] },
    locations: [],
    additionalLinks: [],
    capabilities: { canCreateGame: false, canManageTournaments: false, canViewCommunities: false },
  });
}
