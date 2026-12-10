import { createHash } from 'node:crypto';

import type { GiftCertificateCheckRepository } from '@phub/database';
import { GIFT_CERTIFICATE_SHORT_CODE_PREFIX } from '@phub/gift-certificates';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { sendApiError } from '../http-errors.js';
import type { LegacyGiftCertificateSource } from './gift-certificate-legacy-source.js';

const lookupBody = z.strictObject({
  code: z
    .string()
    .trim()
    .max(40)
    .transform((value) => value.toUpperCase()),
});

const shortCodePrefix = `${GIFT_CERTIFICATE_SHORT_CODE_PREFIX.toUpperCase()}-`;

function canonicalCode(code: string): string | undefined {
  if (/^PHGC(?:-[A-F0-9]{4}){6}$/.test(code)) return code;
  if (/^PHGC[A-F0-9]{24}$/.test(code)) return code.replace(/(.{4})(?!$)/g, '$1-');
  if (
    code.startsWith(shortCodePrefix) &&
    /^[A-Z0-9]{6}$/.test(code.slice(shortCodePrefix.length))
  ) {
    return code;
  }
  return undefined;
}

export function registerGiftCertificateCheckRoutes(
  app: FastifyInstance,
  options: {
    readonly repository?: GiftCertificateCheckRepository;
    readonly legacy?: LegacyGiftCertificateSource;
    readonly authenticatedTenantHandlers: readonly preHandlerHookHandler[];
  },
): void {
  app.post(
    '/admin/api/v1/:tenantKey/gift-certificates/lookup',
    {
      bodyLimit: 1024,
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => `gift-certificates:${request.ip}`,
        },
      },
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
      },
      preHandler: [...options.authenticatedTenantHandlers],
    },
    async (request, reply) => {
      const { padlHubClaims: claims, tenantId } = request;
      if (
        request.headers['x-app-platform'] !== 'cup-admin' ||
        !claims?.roles.includes('admin') ||
        !claims.permissions.includes('gift_certificates.issued.read')
      ) {
        return sendApiError(
          request,
          reply,
          403,
          'GIFT_CERTIFICATE_LOOKUP_PERMISSION_REQUIRED',
          'Нет права на проверку выпущенных сертификатов.',
        );
      }
      if (!tenantId)
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      const parsed = lookupBody.safeParse(request.body);
      const input = parsed.success ? parsed.data.code : '';
      const code = canonicalCode(input);
      if (
        !code &&
        (!/^[A-Z0-9][A-Z0-9*_.-]{4,39}$/.test(input) ||
          input.startsWith('PHGC') ||
          input.startsWith(shortCodePrefix))
      ) {
        return sendApiError(
          request,
          reply,
          400,
          'GIFT_CERTIFICATE_CODE_INVALID',
          'Введите код активации из сертификата целиком.',
        );
      }
      if (!code) {
        const certificates = await options.legacy?.lookup(tenantId, input);
        if (certificates) return { certificates };
        return sendApiError(
          request,
          reply,
          503,
          'LEGACY_GIFT_CERTIFICATE_LOOKUP_UNAVAILABLE',
          'Реестр прежних сертификатов временно недоступен.',
        );
      }
      if (!options.repository) {
        return sendApiError(
          request,
          reply,
          503,
          'GIFT_CERTIFICATE_LOOKUP_UNAVAILABLE',
          'Проверка сертификатов временно недоступна.',
        );
      }
      const digest = createHash('sha256').update(code).digest('hex');
      const result = await options.repository.findByCodeDigest(tenantId, digest);
      return { certificates: result ? [result] : [] };
    },
  );
}
