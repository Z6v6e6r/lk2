import { useCallback, useLayoutEffect, useMemo, useReducer, useState } from 'react';
import { createGameSalesClient, type PadlHubApiClient } from '@phub/api-sdk';
import type { AuthenticatedSession } from '../auth-gateway.js';
import { isId, saleTime } from './order-status.js';
import { useGameOrders, type GameOrders } from './useGameOrders.js';

type Ready = Extract<GameOrders, { state: 'ready' }>;
type Access = Ready['active'];
type Link = { orderId: string; version: number; operationKey: string };
// The original owner grants this independently of today's admissions switch.
// It must withdraw the capability on the first cancellation decision, including review.
type CancellationGrant = Link & {
  owner: 'LK2';
  grantId: string;
  allowed: true;
  previousDecision: 'none';
};
export type PilotRead = {
  contractVersion: 1;
  owner: 'LK2';
  salesEnabled: boolean;
  gameOrders:
    Omit<Ready, 'onSupport' | 'onOpenOrder' | 'onRefresh'> | { state: 'unavailable' | 'revoked' };
  legacyGameAccess?: {
    active: Access;
    viewerUserId: string;
    accessUntil: string;
    upcomingVersion: string;
    bookingIds: readonly string[];
  };
  checkout?: {
    stationId: string;
    courtId: string;
    serviceId: string;
    day: string;
    stationName: string;
    courtName: string;
    terms: { version: number; text: string };
    receiptContact: { verified: boolean; id: string } | null;
    quoteId: string;
    operationKey: string;
  };
  recover?: Link;
  cancellable: readonly CancellationGrant[];
};

// Explicit synthetic owner adapter only. read() combines the L12 result with
// capabilities for the same authenticated snapshot. Operation keys are opaque,
// stable for a given command even after restart, and never identify a customer.
// The host invalidates synchronously on session, grant or pilot-mode changes.
export interface WebSalePilot {
  readonly environment: 'test';
  readonly contractVersion: 1;
  readonly client: Pick<PadlHubApiClient, 'request'>;
  currentGrantId(): string | null;
  subscribe(invalidate: () => void): () => void;
  read(): Promise<PilotRead>;
}
export function localPilot(pilot: WebSalePilot | undefined) {
  return !import.meta.env.PROD &&
    import.meta.env.DEV &&
    import.meta.env.VITE_LK2_REAL_ACCOUNT !== '1' &&
    import.meta.env.VITE_LK2_LOCAL_PREVIEW === '1' &&
    pilot?.environment === 'test' &&
    pilot.contractVersion === 1
    ? pilot
    : undefined;
}
export function pilotPath(path: string) {
  if (path === '/game-sales/new') return 'new';
  const id = /^\/game-sales\/orders\/([^/]+)$/.exec(path)?.[1];
  return id && isId(id) ? id.toLowerCase() : null;
}
export type PilotGrant = {
  source: Ready;
  data: PilotRead;
  client: ReturnType<typeof createGameSalesClient>;
  current: () => boolean;
  check: () => Promise<PilotRead>;
};
// A recheck is an independent grant. Never fill missing access or freshness
// fields with values from an earlier response.
export function freshPilotRead(data: PilotRead) {
  const source = data?.gameOrders;
  const now = Date.now();
  return (
    source?.state === 'ready' &&
    saleTime(source.freshUntil) > now &&
    saleTime(source.accessUntil) > now
  );
}
function valid(data: PilotRead, session: AuthenticatedSession, grantId: string) {
  const active = data?.gameOrders?.state === 'ready' ? data.gameOrders.active : null;
  return (
    data?.owner === 'LK2' &&
    data.contractVersion === 1 &&
    typeof data.salesEnabled === 'boolean' &&
    Array.isArray(data.cancellable) &&
    data.gameOrders?.state === 'ready' &&
    Array.isArray(data.gameOrders.entries) &&
    !!active &&
    isId(active.tenantId) &&
    isId(active.userId) &&
    active.tenantId === session.context.tenant.id &&
    active.userId === session.context.user.id &&
    active.grantId === grantId &&
    isId(grantId)
  );
}

export function useWebSalePilot(
  injected: WebSalePilot | undefined,
  session: AuthenticatedSession | null,
  path: string,
  navigate: (path: string) => void,
) {
  const pilot = localPilot(injected);
  const client = useMemo(() => pilot && createGameSalesClient(pilot.client), [pilot]);
  const [epoch, refresh] = useReducer((v) => v + 1, 0);
  const request = useMemo(() => ({ pilot, session, path, epoch }), [pilot, session, path, epoch]);
  const [state, setState] = useState<{
    request: typeof request;
    data?: PilotRead;
    current: () => boolean;
  }>();
  const userId = session?.context.user.id;
  const canRead = !!session?.context.permissions.includes('games.play');
  useLayoutEffect(() => {
    if (!pilot || !session || !canRead) return;
    const grantId = pilot.currentGrantId();
    let live = true;
    function invalidate() {
      if (live) {
        live = false;
        refresh();
      }
    }
    const current = () =>
      live && !!grantId && pilot.currentGrantId() === grantId && !!localPilot(pilot);
    const stop = pilot.subscribe(invalidate);
    window.addEventListener('pageshow', invalidate);
    document.addEventListener('visibilitychange', invalidate);
    let timer: number | undefined;
    void (async () => {
      try {
        if (!grantId || !isId(grantId)) return;
        const data = structuredClone(await pilot.read());
        if (!current()) return;
        // Independent legacy visibility expires even when the local feed is unavailable.
        const deadlines = [saleTime(data.legacyGameAccess?.accessUntil ?? '')];
        if (valid(data, session, grantId) && data.gameOrders.state === 'ready') {
          deadlines.push(
            saleTime(data.gameOrders.accessUntil),
            saleTime(data.gameOrders.freshUntil),
          );
        }
        const now = Date.now();
        if (!(saleTime(data.legacyGameAccess?.accessUntil) > now)) delete data.legacyGameAccess;
        const until = Math.min(...deadlines.filter((time) => time > now));
        if (Number.isFinite(until))
          timer = window.setTimeout(invalidate, Math.min(until - now, 2147483647));
        setState({ request, data, current });
      } catch {
        if (live) setState({ request, current });
      }
    })();
    return () => {
      live = false;
      stop();
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', invalidate);
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [request, pilot, session, canRead]);

  const result = state?.request === request && state.current() ? state : undefined;
  const data = result?.data;
  const grantId = canRead ? pilot?.currentGrantId() : null;
  const open = useCallback(
    (orderId: string) => navigate('/game-sales/orders/' + orderId),
    [navigate],
  );
  let source: GameOrders | undefined;
  if (pilot) {
    if (!session || !canRead || !grantId || data?.gameOrders?.state === 'revoked')
      source = { state: 'revoked' };
    else if (!data || data.gameOrders?.state === 'unavailable')
      source = { state: 'unavailable', onRefresh: refresh };
    else if (!valid(data, session, grantId) || data.gameOrders?.state !== 'ready')
      source = { state: 'revoked' };
    else
      source = {
        ...data.gameOrders,
        onRefresh: refresh,
        onOpenOrder: open,
        onSupport: () => navigate('/support'),
      };
  }
  const view = useGameOrders(source, userId ?? null);
  const current = useCallback(
    () => !!result?.current() && !!data && freshPilotRead(data),
    [result, data],
  );
  const grant: PilotGrant | null =
    pilot && client && session && data && grantId && view.state === 'visible' && !view.stale
      ? {
          data,
          source: view.source,
          current,
          client,
          check: async () => {
            if (!current()) throw Error('SALE_ACCESS_EXPIRED');
            const next = structuredClone(await pilot.read());
            if (!current() || !valid(next, session, grantId) || !freshPilotRead(next))
              throw Error('SALE_ACCESS_EXPIRED');
            return next;
          },
        }
      : null;
  const legacy = data?.legacyGameAccess;
  const independentlyGranted =
    legacy &&
    session &&
    grantId &&
    data?.owner === 'LK2' &&
    data.contractVersion === 1 &&
    source?.state !== 'revoked' &&
    legacy.active?.tenantId === session.context.tenant.id &&
    legacy.active?.userId === userId &&
    legacy.active.grantId === grantId &&
    legacy.viewerUserId === userId &&
    Array.isArray(legacy.bookingIds) &&
    legacy.bookingIds.every(isId);
  const loading = !!grantId && isId(grantId) && state?.request !== request;
  return {
    grant,
    source,
    loading,
    home: {
      ...(source ? { gameOrders: source } : {}),
      ...(independentlyGranted ? { legacyGameAccess: legacy } : {}),
      ...(grant?.data.salesEnabled && grant.data.checkout && !grant.data.recover
        ? { onNewSale: () => navigate('/game-sales/new') }
        : {}),
    },
  };
}
