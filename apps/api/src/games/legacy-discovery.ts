import { withTenantTransaction } from '@phub/database';
import type { LegacyDiscoveryCandidate, LegacyDiscoveryCard } from '@phub/legacy-games-adapter';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Pool } from 'pg';

type DiscoveryPage =
  | {
      readonly state: 'DISABLED' | 'SYNCING' | 'UNAVAILABLE';
      readonly observedAt: null;
      readonly items: readonly [];
    }
  | {
      readonly state: 'READY';
      readonly observedAt: string;
      readonly items: readonly LegacyDiscoveryCard[];
    };

export interface LegacyDiscoveryRuntime {
  readonly targetTenantKey: string;
  start(): void;
  close(): Promise<void>;
  read(tenantId: string): Promise<DiscoveryPage>;
}

const refreshIntervalMs = 30_000;
const maxAgeMs = 120_000;

export function createLegacyDiscoveryRuntime(options: {
  readonly targetTenantKey: string;
  readonly source: {
    read(now: Date): Promise<readonly LegacyDiscoveryCandidate[]>;
    close(): Promise<void>;
  };
  readonly excludeCanonical: (
    tenantId: string,
    items: readonly LegacyDiscoveryCandidate[],
  ) => Promise<readonly LegacyDiscoveryCandidate[]>;
  readonly onRefreshFailure: () => void;
  readonly intervalMs?: number;
  readonly now?: () => Date;
}): LegacyDiscoveryRuntime {
  let snapshot: {
    readonly observedAt: Date;
    readonly items: readonly LegacyDiscoveryCandidate[];
  } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let active = false;
  let failed = false;
  const now = options.now ?? (() => new Date());

  async function refresh(): Promise<void> {
    const readStartedAt = now();
    try {
      const items = await options.source.read(readStartedAt);
      if (active) {
        snapshot = { observedAt: readStartedAt, items };
        failed = false;
      }
    } catch {
      snapshot = null;
      failed = true;
      options.onRefreshFailure();
    } finally {
      if (active) {
        timer = setTimeout(() => {
          inFlight = refresh();
        }, options.intervalMs ?? refreshIntervalMs);
        timer.unref();
      }
    }
  }

  return {
    targetTenantKey: options.targetTenantKey,
    start() {
      if (active) return;
      active = true;
      inFlight = refresh();
    },
    async close() {
      active = false;
      snapshot = null;
      clearTimeout(timer);
      await options.source.close();
      await inFlight;
    },
    async read(tenantId) {
      const current = snapshot;
      if (!current)
        return { state: failed ? 'UNAVAILABLE' : 'SYNCING', observedAt: null, items: [] };
      const isCurrent = () => {
        const age = now().getTime() - current.observedAt.getTime();
        return snapshot === current && age >= 0 && age <= maxAgeMs;
      };
      if (isCurrent()) {
        try {
          const items = await options.excludeCanonical(tenantId, current.items);
          if (isCurrent())
            return {
              state: 'READY',
              observedAt: current.observedAt.toISOString(),
              items: items.map(({ card }) => card),
            };
        } catch {
          options.onRefreshFailure();
        }
      }
      return { state: 'UNAVAILABLE', observedAt: null, items: [] };
    },
  };
}

/** Suppression is tenant-scoped and uses existing exact integration identities. */
export async function excludeCanonicalLegacyGames(
  pool: Pool,
  tenantId: string,
  candidates: readonly LegacyDiscoveryCandidate[],
): Promise<readonly LegacyDiscoveryCandidate[]> {
  if (candidates.length === 0) return candidates;
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{
      readonly external_system: string;
      readonly external_id: string;
    }>(
      `select mapping.external_system, mapping.external_id
         from integration.external_entity_map mapping
         join games.games game on game.tenant_id = mapping.tenant_id and game.id = mapping.internal_id
        where mapping.tenant_id = $1
          and ((mapping.external_system = 'LK_LEGACY_SNAPSHOT' and mapping.entity_type = 'game'
                and mapping.external_id = any($2::text[]))
            or (mapping.external_system = 'VIVA' and mapping.entity_type = 'exercise'
                and mapping.external_id = any($3::text[])))`,
      [
        tenantId,
        [...new Set(candidates.flatMap((candidate) => candidate.gameKeys))],
        [...new Set(candidates.flatMap((candidate) => candidate.exerciseKeys))],
      ],
    );
    const legacy = new Set(
      rows
        .filter((row) => row.external_system === 'LK_LEGACY_SNAPSHOT')
        .map((row) => row.external_id),
    );
    const exercises = new Set(
      rows.filter((row) => row.external_system === 'VIVA').map((row) => row.external_id),
    );
    return candidates.filter(
      (candidate) =>
        !candidate.gameKeys.some((key) => legacy.has(key)) &&
        !candidate.exerciseKeys.some((key) => exercises.has(key)),
    );
  });
}

export function registerLegacyDiscoveryRoute(
  app: FastifyInstance,
  runtime: LegacyDiscoveryRuntime | undefined,
  handlers: readonly preHandlerHookHandler[],
): void {
  if (runtime) {
    app.addHook('onReady', (done) => {
      runtime.start();
      done();
    });
    app.addHook('onClose', async () => runtime.close());
  }
  app.get<{ Params: { tenantKey: string } }>(
    '/user/api/v1/:tenantKey/games/legacy-discovery',
    { preHandler: [...handlers] },
    async (request, reply): Promise<DiscoveryPage> => {
      reply.header('Cache-Control', 'private, no-store');
      const tenantId = (request as FastifyRequest & { readonly tenantId?: string }).tenantId;
      if (!runtime || runtime.targetTenantKey !== request.params.tenantKey || !tenantId)
        return { state: 'DISABLED', observedAt: null, items: [] };
      return runtime.read(tenantId);
    },
  );
}
