import { createHash } from 'node:crypto';

import type { ProfileFriendshipRepository } from '@phub/database';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { PROFILE_EXTENDED_READ_PERMISSION } from './profile-view.js';
import { sendApiError } from '../http-errors.js';

const targetParamsSchema = z.object({ userId: z.string().uuid() }).passthrough();
const requestParamsSchema = z.object({ requestId: z.string().uuid() }).passthrough();
const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(24).default(8),
    direction: z.enum(['incoming', 'outgoing']).default('incoming'),
  })
  .strict();

function principal(request: FastifyRequest): { tenantId: string; userId: string } | undefined {
  const tenantId = request.tenantId;
  const userId = request.padlHubClaims?.sub;
  return tenantId && userId ? { tenantId, userId } : undefined;
}

function unavailable(request: FastifyRequest, reply: FastifyReply) {
  return sendApiError(
    request,
    reply,
    503,
    'PROFILE_FRIENDSHIPS_UNAVAILABLE',
    'Друзья временно недоступны.',
  );
}

function canUseFriendships(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.padlHubClaims?.permissions.includes('profile.read')) return true;
  sendApiError(
    request,
    reply,
    403,
    'PROFILE_FRIENDSHIPS_PERMISSION_REQUIRED',
    'Нет доступа к друзьям профиля.',
  );
  return false;
}

function targetParams(request: FastifyRequest, reply: FastifyReply) {
  const parsed = targetParamsSchema.safeParse(request.params);
  if (parsed.success) return parsed.data;
  sendApiError(request, reply, 400, 'PROFILE_FRIEND_TARGET_INVALID', 'Профиль игрока не найден.');
  return undefined;
}

function requestParams(request: FastifyRequest, reply: FastifyReply) {
  const parsed = requestParamsSchema.safeParse(request.params);
  if (parsed.success) return parsed.data;
  sendApiError(request, reply, 400, 'PROFILE_FRIEND_REQUEST_INVALID', 'Заявка не найдена.');
  return undefined;
}

function requireIdempotencyKey(request: FastifyRequest, reply: FastifyReply): string | undefined {
  const idempotencyKey = request.headers['idempotency-key'];
  if (typeof idempotencyKey === 'string' && idempotencyKey.length >= 16) return idempotencyKey;
  sendApiError(
    request,
    reply,
    400,
    'IDEMPOTENCY_KEY_REQUIRED',
    'Для команды нужен заголовок Idempotency-Key.',
  );
  return undefined;
}

export function registerProfileFriendshipRoutes(
  app: FastifyInstance,
  options: {
    readonly repository?: ProfileFriendshipRepository;
    readonly authenticatedTenantHandlers: readonly preHandlerHookHandler[];
    readonly commandHandlers: readonly preHandlerHookHandler[];
  },
): void {
  app.get(
    '/user/api/v1/:tenantKey/profile/friend-directory',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const viewer = principal(request);
      if (!viewer || !options.repository?.directory) return unavailable(request, reply);
      const query = z
        .object({
          tab: z.enum(['friends', 'requests', 'recent', 'players']).default('friends'),
          sort: z.enum(['games', 'date', 'name']).default('games'),
          search: z.string().trim().max(80).optional(),
          friend: z.string().uuid().optional(),
          after: z.string().uuid().optional(),
          archive: z
            .enum(['true', 'false'])
            .transform((v) => v === 'true')
            .optional(),
        })
        .strict()
        .safeParse(request.query);
      if (!query.success || (query.data.tab === 'players' && (query.data.search?.length ?? 0) < 2))
        return sendApiError(
          request,
          reply,
          400,
          'FRIEND_FILTER_INVALID',
          'Проверьте параметры поиска.',
        );
      const page = await options.repository.directory(
        viewer.tenantId,
        viewer.userId,
        query.data,
        request.padlHubClaims?.permissions.includes(PROFILE_EXTENDED_READ_PERMISSION) === true,
      );
      return (
        page ??
        sendApiError(
          request,
          reply,
          409,
          'FRIEND_LIST_CHANGED',
          'Список обновился. Загрузите его заново.',
        )
      );
    },
  );
  app.get(
    '/user/api/v1/:tenantKey/profile/friends/:userId/games',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const viewer = principal(request),
        peer = targetParams(request, reply);
      if (!peer) return;
      if (!request.padlHubClaims?.permissions.includes('games.play'))
        return sendApiError(request, reply, 403, 'GAMES_PERMISSION_REQUIRED', 'Игры недоступны.');
      if (!viewer || !options.repository?.gamesForFriend) return unavailable(request, reply);
      return options.repository.gamesForFriend(viewer.tenantId, viewer.userId, peer.userId);
    },
  );
  app.post(
    '/user/api/v1/:tenantKey/profile/friend-actions',
    { preHandler: [...options.commandHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const viewer = principal(request),
        key = requireIdempotencyKey(request, reply);
      if (!key) return;
      if (!viewer || !options.repository?.act) return unavailable(request, reply);
      const body = z
        .object({
          action: z.enum(['SEND', 'REVOKE', 'WITHDRAW']),
          id: z
            .string()
            .uuid()
            .transform((v) => v.toLowerCase()),
          recipient: z
            .string()
            .uuid()
            .transform((v) => v.toLowerCase()),
        })
        .strict()
        .safeParse(request.body);
      if (!body.success || key.length > 128)
        return sendApiError(
          request,
          reply,
          400,
          'FRIEND_ACTION_INVALID',
          'Проверьте параметры действия.',
        );
      if (
        body.data.action !== 'WITHDRAW' &&
        !request.padlHubClaims?.permissions.includes('games.play')
      )
        return sendApiError(request, reply, 403, 'GAMES_PERMISSION_REQUIRED', 'Игры недоступны.');
      const result = await options.repository.act({
        ...body.data,
        actor: viewer.userId,
        tenantId: viewer.tenantId,
        correlation: request.id,
        key,
      });
      if (!result)
        return sendApiError(
          request,
          reply,
          409,
          'FRIEND_ACTION_UNAVAILABLE',
          'Действие недоступно. Обновите список.',
        );
      reply.header('X-Idempotent-Replayed', String(result.replayed));
      return { status: result.status };
    },
  );
  app.get(
    '/user/api/v1/:tenantKey/profile/friends',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      if (!options.repository) return unavailable(request, reply);
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) {
        return sendApiError(
          request,
          reply,
          400,
          'PROFILE_FRIENDS_QUERY_INVALID',
          'Проверьте параметры списка друзей.',
        );
      }
      return options.repository.list(current.tenantId, current.userId, query.data.limit);
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/profile/friend-requests',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const current = principal(request);
      if (!current) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      if (!options.repository) return unavailable(request, reply);
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) {
        return sendApiError(
          request,
          reply,
          400,
          'PROFILE_FRIEND_REQUESTS_QUERY_INVALID',
          'Проверьте параметры списка заявок.',
        );
      }
      return query.data.direction === 'outgoing'
        ? options.repository.listOutgoing(current.tenantId, current.userId, query.data.limit)
        : options.repository.listIncoming(current.tenantId, current.userId, query.data.limit);
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/profile/friends/:userId',
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const current = principal(request);
      const target = targetParams(request, reply);
      if (!current || !target) return;
      if (!options.repository) return unavailable(request, reply);
      return options.repository.get(current.tenantId, current.userId, target.userId);
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/profile/friends/:userId',
    { preHandler: [...options.commandHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const current = principal(request);
      const target = targetParams(request, reply);
      const idempotencyKey = requireIdempotencyKey(request, reply);
      if (!current || !target || !idempotencyKey) return;
      if (!options.repository) return unavailable(request, reply);
      const requestHash = createHash('sha256').update(target.userId).digest('hex');
      const result = await options.repository.request({
        tenantId: current.tenantId,
        actorUserId: current.userId,
        targetUserId: target.userId,
        idempotencyKey,
        requestHash,
        correlationId: request.id,
      });
      if (result.outcome === 'self_target') {
        return sendApiError(
          request,
          reply,
          409,
          'PROFILE_FRIEND_SELF_TARGET',
          'Нельзя добавить в друзья самого себя.',
        );
      }
      if (result.outcome === 'target_not_found') {
        return sendApiError(request, reply, 404, 'PROFILE_NOT_FOUND', 'Профиль игрока не найден.');
      }
      if (result.outcome === 'target_unreachable') {
        return sendApiError(
          request,
          reply,
          409,
          'PROFILE_FRIEND_TARGET_UNREACHABLE',
          'Игрок ещё не входил в ПадлхАБ, и связь с его прежней записью не найдена: заявку сохранить нельзя.',
        );
      }
      if (result.outcome === 'idempotency_conflict') {
        return sendApiError(
          request,
          reply,
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key уже использован для другой команды.',
        );
      }
      reply.header('X-Idempotent-Replayed', String(result.replayed));
      return reply.code(result.replayed ? 200 : 201).send(result.friendship);
    },
  );

  app.delete(
    '/user/api/v1/:tenantKey/profile/friends/:userId',
    { preHandler: [...options.commandHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!canUseFriendships(request, reply)) return;
      const current = principal(request);
      const target = targetParams(request, reply);
      const idempotencyKey = requireIdempotencyKey(request, reply);
      if (!current || !target || !idempotencyKey) return;
      const body = z
        .object({ expectedCreatedAt: z.string().datetime() })
        .strict()
        .safeParse(request.body);
      if (!body.success)
        return sendApiError(
          request,
          reply,
          400,
          'PROFILE_FRIEND_REMOVE_INVALID',
          'Обновите профиль и повторите попытку.',
        );
      if (!options.repository) return unavailable(request, reply);
      const expectedCreatedAt = new Date(body.data.expectedCreatedAt).toISOString();
      const requestHash = createHash('sha256')
        .update(`REMOVE:${target.userId}:${expectedCreatedAt}`)
        .digest('hex');
      const result = await options.repository.remove({
        tenantId: current.tenantId,
        actorUserId: current.userId,
        targetUserId: target.userId,
        expectedCreatedAt,
        requestHash,
        idempotencyKey,
        correlationId: request.id,
      });
      if (result.outcome === 'not_found')
        return sendApiError(
          request,
          reply,
          404,
          'PROFILE_FRIENDSHIP_NOT_FOUND',
          'Игрок уже не в друзьях. Обновите профиль.',
        );
      if (result.outcome === 'friendship_changed')
        return sendApiError(
          request,
          reply,
          409,
          'PROFILE_FRIENDSHIP_CHANGED',
          'Статус дружбы изменился. Обновите профиль.',
        );
      if (result.outcome === 'idempotency_conflict')
        return sendApiError(
          request,
          reply,
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key уже использован для другой команды.',
        );
      reply.header('X-Idempotent-Replayed', String(result.replayed));
      return result.friendship;
    },
  );

  for (const [suffix, action] of [
    ['accept', 'ACCEPT'],
    ['decline', 'DECLINE'],
  ] as const) {
    app.post(
      `/user/api/v1/:tenantKey/profile/friend-requests/:requestId/${suffix}`,
      { preHandler: [...options.commandHandlers] },
      async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!canUseFriendships(request, reply)) return;
        const current = principal(request);
        const params = requestParams(request, reply);
        const idempotencyKey = requireIdempotencyKey(request, reply);
        if (!current || !params || !idempotencyKey) return;
        if (!options.repository) return unavailable(request, reply);
        const result = await options.repository.respond({
          tenantId: current.tenantId,
          actorUserId: current.userId,
          requestId: params.requestId,
          action,
          idempotencyKey,
          correlationId: request.id,
        });
        if (result.outcome === 'not_found') {
          return sendApiError(
            request,
            reply,
            404,
            'PROFILE_FRIEND_REQUEST_NOT_FOUND',
            'Заявка не найдена.',
          );
        }
        if (result.outcome === 'idempotency_conflict') {
          return sendApiError(
            request,
            reply,
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key уже использован для другой команды.',
          );
        }
        reply.header('X-Idempotent-Replayed', String(result.replayed));
        return reply.code(result.replayed ? 200 : 201).send(result.friendship);
      },
    );
  }
}
