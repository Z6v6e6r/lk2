import { resolveLevelHistoryOwner } from '@phub/database';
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

export function createLevelChanges(config: AppConfig, pool: Pool) {
  const {
    CUP_HISTORY_MONGO_URI: uri,
    CUP_HISTORY_TENANT_ID: owner,
    CUP_HISTORY_CURSOR_KEY: key,
  } = config;
  if (!uri || !owner || !key) return undefined;
  const source = createCupLevelHistorySource(uri, Buffer.from(key, 'hex'));
  return {
    close: source.close,
    async list(tenantId: string, userId: string, cursor?: string) {
      if (tenantId !== owner) throw new Error('HISTORY_DISABLED');
      const clientId = await resolveLevelHistoryOwner(pool, tenantId, userId);
      if (!clientId) return null;
      return source.list(tenantId, userId, clientId, cursor);
    },
  };
}
export type LevelChanges = NonNullable<ReturnType<typeof createLevelChanges>>;
export function registerLevelChanges(
  app: FastifyInstance,
  handlers: readonly preHandlerHookHandler[],
  service?: LevelChanges,
) {
  if (service) app.addHook('onClose', async () => service.close());
  app.get(
    '/user/api/v1/:tenantKey/profile/level-history/changes',
    { preHandler: [...handlers] },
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
