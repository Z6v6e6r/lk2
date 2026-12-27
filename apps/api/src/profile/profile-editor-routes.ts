import type { ProfileEditorRepository } from '@phub/database/profile-editor';
import { personalNamePart } from '@phub/domain';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { sendApiError } from '../http-errors.js';

const subject = { userId: z.string().uuid(), version: z.number().int().nonnegative() };
const name = z.string().trim().refine(personalNamePart);
const command = z.discriminatedUnion('action', [
  z
    .object({
      ...subject,
      action: z.literal('save'),
      fields: z
        .object({
          firstName: name,
          lastName: name,
          gender: z.enum(['M', 'F']),
          birthDate: z
            .string()
            .date()
            .refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10)),
          telegram: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_]{4,31}$/u)
            .nullable(),
          hand: z.enum(['RIGHT', 'LEFT']).nullable(),
          side: z.enum(['RIGHT', 'LEFT', 'BOTH']).nullable(),
          style: z.enum(['ATTACK', 'DEFENCE', 'BALANCED']).nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({ ...subject, action: z.literal('request'), email: z.string().trim().email().max(254) })
    .strict(),
  z
    .object({
      ...subject,
      action: z.literal('confirm'),
      challengeId: z.string().uuid(),
      code: z.string().regex(/^[0-9]{8}$/u),
    })
    .strict(),
]);
export function registerProfileEditorRoutes(
  app: FastifyInstance,
  options: {
    repository?: ProfileEditorRepository;
    enabled: boolean;
    mailEnabled: boolean;
    authenticatedTenantHandlers: readonly preHandlerHookHandler[];
    commandHandlers: readonly preHandlerHookHandler[];
  },
) {
  for (const method of ['GET', 'PUT'] as const)
    app.route({
      method,
      url: '/user/api/v1/:tenantKey/profile/editor',
      ...(method === 'PUT'
        ? {
            config: {
              rateLimit: {
                max: 15,
                timeWindow: '1 minute',
                keyGenerator: (req: FastifyRequest) =>
                  'profile-editor:' + req.tenantId + ':' + req.padlHubClaims?.sub,
              },
            },
          }
        : {}),
      preHandler:
        method === 'GET' ? [...options.authenticatedTenantHandlers] : [...options.commandHandlers],
      handler: async (req, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const tenant = req.tenantId,
          user = req.padlHubClaims?.sub;
        if (!tenant || !user)
          return sendApiError(req, reply, 401, 'AUTH_REQUIRED', 'Войдите в аккаунт.');
        const forbidden = () =>
          sendApiError(req, reply, 403, 'PROFILE_EDITOR_FORBIDDEN', 'Нет доступа к профилю.');
        if (!req.padlHubClaims?.permissions.includes('profile.read')) return forbidden();
        const invalid = () =>
          sendApiError(req, reply, 400, 'PROFILE_EDITOR_INVALID', 'Проверьте поля профиля.');
        const unavailable = () =>
          sendApiError(
            req,
            reply,
            503,
            'PROFILE_EDITOR_UNAVAILABLE',
            'Редактор временно недоступен.',
          );
        if (!z.object({}).strict().safeParse(req.query).success) return invalid();
        if (!options.enabled || !options.repository) return unavailable();
        try {
          const get = async () => {
            if (method === 'GET') return options.repository!.read(tenant, user);
            const parsed = command.safeParse(req.body),
              key = z.string().uuid().safeParse(req.headers['idempotency-key']);
            if (!parsed.success || !key.success) return 'invalid';
            if (parsed.data.userId !== user) return 'forbidden';
            if (parsed.data.action === 'request' && !options.mailEnabled) return 'disabled';
            return options.repository!.apply(tenant, parsed.data, key.data, req.id);
          };
          const result = await get();
          switch (result) {
            case 'invalid':
              return invalid();
            case 'forbidden':
              return forbidden();
            case 'disabled':
              return sendApiError(
                req,
                reply,
                503,
                'PROFILE_EMAIL_DISABLED',
                'Отправка писем временно недоступна.',
              );
            case 'invalid_code':
              return sendApiError(
                req,
                reply,
                400,
                'PROFILE_EMAIL_CODE_INVALID',
                'Неверный или просроченный код.',
              );
            case 'conflict':
              return sendApiError(
                req,
                reply,
                409,
                'PROFILE_EDITOR_CONFLICT',
                'Профиль изменился. Откройте редактор заново.',
              );
            case 'limited':
              return sendApiError(
                req,
                reply,
                429,
                'PROFILE_EMAIL_LIMIT',
                'Подождите перед повторной отправкой.',
              );
            default:
              return result.userId === user ? result : unavailable();
          }
        } catch {
          req.log.warn({ correlationId: req.id }, 'profile editor unavailable');
          return unavailable();
        }
      },
    });
}
