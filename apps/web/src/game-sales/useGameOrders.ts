import { useSyncExternalStore } from 'react';
import { validOrder, type OrderSnapshot } from './order-status.js';

// L12 supplies payer-authorized snapshots. The active session comes from the host,
// never from a link, browser storage, the order itself or the legacy booking feed.
type Access = { tenantId: string; userId: string; grantId: string };
type Entry = OrderSnapshot & {
  access: Access;
  station: string;
  court: string;
  timeZone: string;
  result: 'missing' | 'recorded' | 'unknown';
};
type Ready = {
  state: 'ready';
  active: Access;
  freshUntil: string;
  accessUntil: string;
  entries: readonly Entry[];
  onOpenOrder: (orderId: string) => void;
  onSupport: (context: { stationId: string; orderId: string }) => void;
  onRefresh: () => void;
};
export type GameOrders =
  | { state: 'signed_out'; onSignIn: (orderId: string) => void }
  | { state: 'revoked' }
  | { state: 'unavailable'; onRefresh: () => void }
  | Ready;

export function deadline(source: GameOrders | undefined) {
  if (source?.state !== 'ready') return 'hidden';
  const now = Date.now();
  if (!(Date.parse(source.accessUntil) > now)) return 'expired';
  return Date.parse(source.freshUntil) > now ? 'fresh' : 'stale';
}

function watch(source: GameOrders | undefined, notify: () => void) {
  if (source?.state !== 'ready') return () => {};
  const next =
    deadline(source) === 'fresh'
      ? Math.min(Date.parse(source.freshUntil), Date.parse(source.accessUntil))
      : Date.parse(source.accessUntil);
  let timer: number | undefined;
  function schedule() {
    const wait = next - Date.now();
    if (wait > 0) timer = window.setTimeout(schedule, Math.min(wait, 2_147_483_647));
    else notify();
  }
  if (next > Date.now()) schedule();
  document.addEventListener('visibilitychange', notify);
  window.addEventListener('pageshow', notify);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', notify);
    window.removeEventListener('pageshow', notify);
  };
}

function slot(entry: Entry) {
  try {
    const format = new Intl.DateTimeFormat('ru-RU', {
      timeZone: entry.timeZone,
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    const start = new Date(entry.order.startsAt);
    return {
      slotLabel: format.formatRange(start, new Date(entry.order.endsAt)),
      dayKey: new Intl.DateTimeFormat('sv-SE', { timeZone: entry.timeZone }).format(start),
    };
  } catch {
    return null;
  }
}

export function useGameOrders(source: GameOrders | undefined, viewerId: string | null) {
  const freshness = useSyncExternalStore(
    (notify) => watch(source, notify),
    () => deadline(source),
    () => 'hidden' as const,
  );
  if (!source || source.state === 'signed_out') return { state: 'hidden' } as const;
  if (source.state === 'unavailable')
    return { state: 'unavailable', onRefresh: source.onRefresh } as const;
  if (source.state !== 'ready' || freshness === 'hidden' || freshness === 'expired')
    return { state: 'denied' } as const;
  const { active } = source;
  if (!active?.userId || !active.tenantId || !active.grantId || active.userId !== viewerId)
    return { state: 'denied' } as const;
  const ids = new Set<string>();
  const entries: (Entry & { slotLabel: string; dayKey: string })[] = [];
  for (const entry of source.entries) {
    const { access, order } = entry;
    if (
      access?.userId !== active.userId ||
      access.tenantId !== active.tenantId ||
      access.grantId !== active.grantId ||
      !validOrder(entry) ||
      !entry.station?.trim() ||
      !entry.court?.trim() ||
      !entry.timeZone ||
      ids.has(order.orderId)
    )
      return { state: 'denied' } as const;
    const formatted = slot(entry);
    if (!formatted) return { state: 'denied' } as const;
    ids.add(order.orderId);
    entries.push({ ...entry, ...formatted });
  }
  return { state: 'visible', entries, source, stale: freshness !== 'fresh' } as const;
}
