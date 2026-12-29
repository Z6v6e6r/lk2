import type {
  ProfileOnboardingRepository,
  OnboardingFields,
} from '@phub/database/profile-onboarding';
import { evaluatePadelLevelAssessment, personalNamePart } from '@phub/domain';
import type { FastifyInstance, FastifyRequest, FastifyReply, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { sendApiError } from '../http-errors.js';

const name = z.string().trim().refine(personalNamePart);
const patch = z
  .object({
    userId: z.string().uuid(),
    firstName: name.optional(),
    lastName: name.optional(),
    gender: z.enum(['M', 'F']).optional(),
    birthDate: z
      .string()
      .date()
      .refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10))
      .optional(),
    city: z.enum(['Москва', 'Питер', 'Сочи', 'Завидово']).optional(),
    email: z.string().trim().email().max(254).optional(),
    level: z.number().min(1).max(7).optional(),
    assessment: z
      .object({
        version: z.string().max(80),
        answers: z.record(
          z.string().regex(/^[a-z0-9_]{1,32}$/),
          z.array(z.string().max(40)).min(1).max(8),
        ),
      })
      .strict()
      .optional(),
  })
  .strict();

function unavailable(req: FastifyRequest, reply: FastifyReply) {
  req.log.warn({ correlationId: req.id }, 'profile onboarding unavailable');
  return sendApiError(
    req,
    reply,
    503,
    'ONBOARDING_UNAVAILABLE',
    'Не удалось проверить профиль. Повторите попытку.',
  );
}

// Compare registered route templates, never raw request URLs or user-controlled identifiers.
// Keep authentication, support, safety controls and recovery of existing operations available.
const beforeCompletion = new Set([
  'PUT profile/onboarding',
  'DELETE profile/photo',
  'POST communities/:communityId/join-requests/:requestId/cancel',
  'POST communities/:communityId/members/me/leave',
  'POST communities/:communityId/posts/:postId/archive',
  'POST communities/:communityId/posts/:postId/comments/:commentId/archive',
  'DELETE communities/:communityId/posts/:targetId/reaction',
  'DELETE communities/:communityId/comments/:targetId/reaction',
  'POST community-direct-invites/:inviteId/revoke',
  'POST games/:gameId/cancel',
  'DELETE games/:gameId/participants/me',
  'DELETE games/:gameId/waitlist/me',
  'POST games/:gameId/leave-operation/reconcile',
  'POST game-operations/:operationId/reconcile',
  'POST subscription-purchase-operations/:operationId/reconcile',
  'POST messaging/users/:otherUserId/block',
  'POST conversations/:conversationId/messages/:messageId/report',
  'DELETE profile/friends/:userId',
  'POST profile/friend-requests/:requestId/decline',
]);
export async function enforceOnboarding(
  req: FastifyRequest,
  reply: FastifyReply,
  repository: ProfileOnboardingRepository,
) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.tenantId || !req.padlHubClaims)
    return;
  const path = req.routeOptions.url?.match(/^\/user\/api\/v[0-9]+\/:tenantKey\/(.+)$/u)?.[1];
  if (
    !path ||
    path.startsWith('auth/') ||
    path.startsWith('support/') ||
    (req.method === 'DELETE' && path.startsWith('notification-endpoints/')) ||
    beforeCompletion.has(req.method + ' ' + path)
  )
    return;
  try {
    const state = await repository.get(req.tenantId, req.padlHubClaims.sub);
    if (state.missing.length)
      sendApiError(req, reply, 409, 'PROFILE_INCOMPLETE', 'Сначала заполните профиль.');
  } catch {
    unavailable(req, reply);
  }
}

export function registerProfileOnboardingRoutes(
  app: FastifyInstance,
  options: {
    repository?: ProfileOnboardingRepository;
    authenticatedTenantHandlers: readonly preHandlerHookHandler[];
    commandHandlers: readonly preHandlerHookHandler[];
  },
) {
  for (const method of ['GET', 'PUT'] as const)
    app.route({
      method,
      url: '/user/api/v1/:tenantKey/profile/onboarding',
      preHandler:
        method === 'GET' ? [...options.authenticatedTenantHandlers] : [...options.commandHandlers],
      handler: async (req, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const tenantId = req.tenantId,
          userId = req.padlHubClaims?.sub;
        if (!tenantId || !userId)
          return sendApiError(req, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        if (!req.padlHubClaims?.permissions.includes('profile.read'))
          return sendApiError(req, reply, 403, 'ONBOARDING_FORBIDDEN', 'Нет доступа к профилю.');
        const invalid = () =>
          sendApiError(req, reply, 400, 'ONBOARDING_INVALID', 'Проверьте данные профиля.');
        if (!z.object({}).strict().safeParse(req.query).success) return invalid();
        if (!options.repository) return unavailable(req, reply);
        try {
          if (method === 'GET') return await options.repository.get(tenantId, userId);
          const parsed = patch.safeParse(req.body);
          const idempotencyKey = req.headers['idempotency-key'];
          if (!parsed.success || typeof idempotencyKey !== 'string') return invalid();
          if (parsed.data.userId !== userId)
            return sendApiError(req, reply, 403, 'ONBOARDING_SUBJECT_CHANGED', 'Войдите снова.');
          const { userId: subject, assessment, ...values } = parsed.data;
          const fields = values as Partial<OnboardingFields>;
          if (assessment) {
            if (fields.level !== undefined) return invalid();
            const result = evaluatePadelLevelAssessment(assessment.version, assessment.answers);
            if (result.outcome !== 'completed') return invalid();
            fields.level = result.numericScore;
          }
          if (!Object.keys(fields).length) return invalid();
          const state = await options.repository.save({
            tenantId,
            userId: subject,
            idempotencyKey,
            fields,
            correlationId: req.id,
          });
          if (state === 'conflict')
            return sendApiError(
              req,
              reply,
              409,
              'ONBOARDING_CONFLICT',
              'Профиль изменился. Обновите данные.',
            );
          return state;
        } catch {
          return unavailable(req, reply);
        }
      },
    });
}
