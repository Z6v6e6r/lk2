import { selectActivePhoto } from '../bookings/recommendation-card-photos.js';
import type { LocationRepository } from '@phub/database';
import { withTenantTransaction } from '@phub/database';
import {
  LegacyDiscoveryReadError,
  type LegacyDiscoveryCandidate,
  type LegacyDiscoveryCard,
  type LegacyDiscoveryErrorCode,
} from '@phub/legacy-games-adapter';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Pool } from 'pg';

type DiscoveryPage = {
  readonly state: 'DISABLED' | 'SYNCING' | 'UNAVAILABLE' | 'PARTIAL' | 'READY';
  readonly observedAt: string | null;
  readonly lastSuccessfulAt: string | null;
  readonly errorCode: LegacyDiscoveryErrorCode | 'CANONICAL_PROJECTION_LAG' | null;
  readonly items: readonly LegacyDiscoveryCard[];
  readonly canonicalProjectionGaps: number;
};

const disabledPage: DiscoveryPage = {
  state: 'DISABLED',
  observedAt: null,
  lastSuccessfulAt: null,
  errorCode: null,
  items: [],
  canonicalProjectionGaps: 0,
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
  ) => Promise<{
    readonly items: readonly LegacyDiscoveryCandidate[];
    readonly canonicalProjectionGaps: number;
  }>;
  readonly onRefreshFailure: (code: LegacyDiscoveryErrorCode) => void;
  readonly onRefreshSuccess?: (
    items: readonly LegacyDiscoveryCandidate[],
    completedAt: Date,
  ) => void;
  readonly intervalMs?: number;
  readonly now?: () => Date;
}): LegacyDiscoveryRuntime {
  let snapshot: {
    readonly observedAt: Date;
    readonly completedAt: Date;
    readonly items: readonly LegacyDiscoveryCandidate[];
  } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let active = false;
  let failure: LegacyDiscoveryErrorCode | null = null;
  let lastSuccessfulAt: string | null = null;
  const now = options.now ?? (() => new Date());

  async function refresh(): Promise<void> {
    const readStartedAt = now();
    try {
      const items = await options.source.read(readStartedAt);
      if (active) {
        const completedAt = now();
        snapshot = { observedAt: readStartedAt, completedAt, items };
        lastSuccessfulAt = completedAt.toISOString();
        failure = null;
        options.onRefreshSuccess?.(items, completedAt);
      }
    } catch (error) {
      if (active) {
        snapshot = null;
        failure = error instanceof LegacyDiscoveryReadError ? error.code : 'SOURCE_UNAVAILABLE';
        options.onRefreshFailure(failure);
      }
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
      const unavailable = (errorCode: LegacyDiscoveryErrorCode): DiscoveryPage => ({
        ...disabledPage,
        state: 'UNAVAILABLE',
        lastSuccessfulAt,
        errorCode,
      });
      if (!current)
        return failure
          ? unavailable(failure)
          : { ...disabledPage, state: 'SYNCING', lastSuccessfulAt };
      const isCurrent = () => {
        const age = now().getTime() - current.observedAt.getTime();
        return snapshot === current && age >= 0 && age <= maxAgeMs;
      };
      if (isCurrent()) {
        try {
          const { items, canonicalProjectionGaps } = await options.excludeCanonical(
            tenantId,
            current.items,
          );
          if (isCurrent())
            return {
              state: canonicalProjectionGaps > 0 ? 'PARTIAL' : 'READY',
              observedAt: current.observedAt.toISOString(),
              lastSuccessfulAt: current.completedAt.toISOString(),
              errorCode: canonicalProjectionGaps > 0 ? 'CANONICAL_PROJECTION_LAG' : null,
              canonicalProjectionGaps,
              items: items.map(({ card }) => card),
            };
        } catch {
          options.onRefreshFailure('CANONICAL_LOOKUP');
          return unavailable('CANONICAL_LOOKUP');
        }
      }
      return unavailable(failure ?? 'STALE');
    },
  };
}

/** Suppression is tenant-scoped and uses existing exact integration identities. */
export async function excludeCanonicalLegacyGames(
  pool: Pool,
  tenantId: string,
  candidates: readonly LegacyDiscoveryCandidate[],
) {
  if (candidates.length === 0) return { items: candidates, canonicalProjectionGaps: 0 };
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{
      readonly external_system: string;
      readonly external_id: string;
      readonly game_id: string;
      readonly projection_missing: boolean;
    }>(
      `select mapping.external_system, mapping.external_id, game.id as game_id,
              (game.visibility = 'PUBLIC' and game.lifecycle_state = 'SCHEDULED'
                and (card.game_id is null or card.visibility <> 'PUBLIC'
                  or card.lifecycle_state <> 'SCHEDULED' or card.aggregate_revision <> game.revision)
              ) as projection_missing
         from integration.external_entity_map mapping
         join games.games game on game.tenant_id = mapping.tenant_id and game.id = mapping.internal_id
         left join games.card_projections card on card.tenant_id = game.tenant_id and card.game_id = game.id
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
    const mappedIds = [
      ...new Set(candidates.filter((c) => c.expectedStationSlug).map((c) => c.card.stationId)),
    ];
    const profiles = new Map<string, { slug: string; timezone: string }>();
    if (mappedIds.length) {
      const result = await client.query<{ id: string; slug: string; timezone: string }>(
        `select id, slug, timezone from locations.profiles
         where tenant_id=$1 and id=any($2::uuid[]) and publication_status in ('DRAFT','PUBLISHED')`,
        [tenantId, mappedIds],
      );
      for (const row of result.rows) profiles.set(row.id, row);
    }
    const legacy = new Set(
      rows
        .filter((row) => row.external_system === 'LK_LEGACY_SNAPSHOT')
        .map((row) => row.external_id),
    );
    const exercises = new Set(
      rows.filter((row) => row.external_system === 'VIVA').map((row) => row.external_id),
    );
    return {
      items: candidates.filter(
        (candidate) =>
          (!candidate.expectedStationSlug ||
            (profiles.get(candidate.card.stationId)?.slug === candidate.expectedStationSlug &&
              profiles.get(candidate.card.stationId)?.timezone === candidate.card.timeZone)) &&
          !candidate.gameKeys.some((key) => legacy.has(key)) &&
          !candidate.exerciseKeys.some((key) => exercises.has(key)),
      ),
      canonicalProjectionGaps: new Set(
        rows.filter((row) => row.projection_missing).map((row) => row.game_id),
      ).size,
    };
  });
}

export function registerLegacyDiscoveryRoute(
  app: FastifyInstance,
  runtime: LegacyDiscoveryRuntime | undefined,
  handlers: readonly preHandlerHookHandler[],
  locations?: Pick<LocationRepository, 'readRecommendationPhotos'>,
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
        return disabledPage;
      const page = await runtime.read(tenantId);
      if (!locations?.readRecommendationPhotos || !page.items.length) return page;
      try {
        const photos = await locations.readRecommendationPhotos(tenantId, [
          ...new Set(page.items.map((item) => item.stationId)),
        ]);
        return {
          ...page,
          items: page.items.map((item) => {
            const photo = selectActivePhoto(
              (photos.get(item.stationId) ?? []).filter((photo) => photo.eventType === 'GAME'),
              item.id,
            );
            return photo
              ? {
                  ...item,
                  cardImageUrl: `/public/api/v1/${encodeURIComponent(request.params.tenantKey)}/location-media/${photo.assetId}`,
                }
              : item;
          }),
        };
      } catch {
        request.log.warn({ event: 'legacy_game_photo_read_failed' });
        return page;
      }
    },
  );
}
