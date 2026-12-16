import { resolveOwnPlayer, withTenantTransaction } from '@phub/database';
import { findArchiveMapping } from '../bookings/lk1-history.js';
import { createCupLevelHistorySource, InvalidHistoryCursor } from '@phub/legacy-games-adapter';
import type { AppConfig } from '@phub/config';
import type { Pool } from 'pg';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { sendApiError } from '../http-errors.js';

const querySchema = z
  .object({
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .min(40)
      .max(512)
      .optional(),
  })
  .strict();

export function createLevelChanges(
  config: Pick<AppConfig, 'ACTIVITY_HISTORY_LK1_RESULTS_ENABLED' | 'PLAYER_IDENTITY_LINK_ENABLED'>,
  pool: Pool,
) {
  if (!config.ACTIVITY_HISTORY_LK1_RESULTS_ENABLED) return undefined;
  const source = createCupLevelHistorySource();
  // Only personal PADEL history may follow the same verified link as the current level.
  // Keep the link proof and the owner's unique mapping in one read-only snapshot.
  function resolveViewer(tenantId: string, userId: string) {
    return withTenantTransaction(
      pool,
      tenantId,
      async (client) => {
        const direct = await findArchiveMapping(client, { tenantId, userId });
        if (direct) return { ...direct, playerId: userId };
        if (!config.PLAYER_IDENTITY_LINK_ENABLED) return;
        const playerId = await resolveOwnPlayer(client, tenantId, userId);
        if (!playerId) return;
        const linked = await findArchiveMapping(client, { tenantId, userId: playerId });
        return linked && { ...linked, playerId };
      },
      'read-snapshot',
    );
  }
  return {
    async list(tenantId: string, userId: string, cursor?: string) {
      const mapping = await resolveViewer(tenantId, userId);
      if (!mapping) return null;
      const scope = mapping.playerId === userId ? mapping.id : mapping.playerId + ':' + mapping.id;
      const result = await source.list(tenantId, userId, scope, mapping.external_id, cursor);
      const current = await resolveViewer(tenantId, userId);
      if (
        current?.playerId !== mapping.playerId ||
        current.id !== mapping.id ||
        current.external_id !== mapping.external_id
      )
        throw new Error('HISTORY_OWNER_CHANGED');
      return result;
    },
  };
}
export type LevelChanges = NonNullable<ReturnType<typeof createLevelChanges>>;
export function registerLevelChanges(
  app: FastifyInstance,
  handlers: readonly preHandlerHookHandler[],
  service?: LevelChanges,
) {
  app.get(
    '/user/api/v1/:tenantKey/profile/level-history/changes',
    { preHandler: [...handlers], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const tenantId = request.tenantId,
        userId = request.padlHubClaims?.sub;
      if (!tenantId || !userId)
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      if (!request.padlHubClaims?.permissions.includes('profile.read'))
        return sendApiError(
          request,
          reply,
          403,
          'PROFILE_LEVEL_HISTORY_PERMISSION_REQUIRED',
          'Нет доступа к истории уровня.',
        );
      const invalid = () =>
        sendApiError(
          request,
          reply,
          400,
          'PROFILE_LEVEL_HISTORY_QUERY_INVALID',
          'Обновите историю уровня.',
        );
      const query = querySchema.safeParse(request.query);
      if (!query.success) return invalid();
      try {
        if (service) {
          const result = await service.list(tenantId, userId, query.data.cursor);
          if (!result) return { userId, items: [], nextCursor: null, status: 'UNLINKED' };
          return { userId, ...result, status: 'READY' };
        }
      } catch (error) {
        if (error instanceof InvalidHistoryCursor) return invalid();
        request.log.warn({ correlationId: request.id }, 'level changes unavailable');
      }
      return sendApiError(
        request,
        reply,
        503,
        'PROFILE_LEVEL_HISTORY_UNAVAILABLE',
        'История уровня временно недоступна.',
      );
    },
  );
}
