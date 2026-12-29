import { useSyncExternalStore } from 'react';
import { validOrder, saleTime, type OrderSnapshot } from './order-status.js';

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
  const fresh = saleTime(source.freshUntil);
  if (!(saleTime(source.accessUntil) > now) || !Number.isFinite(fresh)) return 'expired';
  return fresh > now ? 'fresh' : 'stale';
}

function watch(source: GameOrders | undefined, notify: () => void) {
  if (source?.state !== 'ready' || deadline(source) === 'expired') return () => {};
  const next =
    deadline(source) === 'fresh'
      ? Math.min(saleTime(source.freshUntil), saleTime(source.accessUntil))
      : saleTime(source.accessUntil);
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
  const { active, entries: rows } = source;
  if (
    !Array.isArray(rows) ||
    !active?.userId ||
    active.userId !== viewerId ||
    typeof active.tenantId !== 'string' ||
    !active.tenantId.trim() ||
    typeof active.grantId !== 'string' ||
    !active.grantId.trim()
  )
    return { state: 'denied' } as const;
  const ids = new Set<string>();
  const entries: (Entry & { slotLabel: string; dayKey: string })[] = [];
  for (const entry of source.entries) {
    if (!entry || typeof entry !== 'object') return { state: 'denied' } as const;
    const { access, order } = entry;
    if (
      access?.userId !== active.userId ||
      access.tenantId !== active.tenantId ||
      access.grantId !== active.grantId ||
      !validOrder(entry) ||
      typeof entry.station !== 'string' ||
      !entry.station.trim() ||
      typeof entry.court !== 'string' ||
      !entry.court.trim() ||
      typeof entry.timeZone !== 'string' ||
      !entry.timeZone.trim() ||
      !['missing', 'recorded', 'unknown'].includes(entry.result) ||
      ids.has(order.orderId.toLowerCase())
    )
      return { state: 'denied' } as const;
    const formatted = slot(entry);
    if (!formatted) return { state: 'denied' } as const;
    ids.add(order.orderId.toLowerCase());
    entries.push({ ...entry, ...formatted });
  }
  return { state: 'visible', entries, source, stale: freshness !== 'fresh' } as const;
}
