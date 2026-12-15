import type { GiftCertificateIssuanceRepository } from '@phub/database';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import type { GiftCertificateArtifactReadStore } from '../gift-certificates/gift-certificate-artifact-store.js';
import { sendApiError } from '../http-errors.js';

const journal = '/admin/api/v1/:tenantKey/gift-certificate-purchase-attempts';
const uuid = z.uuid();
const paging = z.object({ before: uuid.optional() }).strict();
const pdfLimit = 8 * 1024 * 1024;

function operator(request: FastifyRequest, reply: FastifyReply, permission: string) {
  reply.header('Cache-Control', 'private, no-store');
  const claims = request.padlHubClaims;
  if (!claims || !request.tenantId) {
    sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
    return;
  }
  if (
    request.headers['x-app-platform'] !== 'cup-admin' ||
    !claims.roles.includes('admin') ||
    !claims.permissions.includes(permission)
  ) {
    sendApiError(
      request,
      reply,
      403,
      'GIFT_CERTIFICATE_SALES_PERMISSION_REQUIRED',
      'Недостаточно прав.',
    );
    return;
  }
  return { tenantId: request.tenantId, actorUserId: claims.sub };
}

export function registerGiftCertificatePurchaseJournalRoutes(
  app: FastifyInstance,
  options: {
    repository?: Pick<
      GiftCertificateIssuanceRepository,
      'listPurchaseAttempts' | 'getArtifactForOperator' | 'recordOperatorCopy'
    >;
    artifactStore?: GiftCertificateArtifactReadStore;
    artifactsEnabled: boolean;
    authenticatedTenantHandlers: readonly preHandlerHookHandler[];
  },
): void {
  app.get(
    journal,
    { preHandler: [...options.authenticatedTenantHandlers] },
    async (request, reply) => {
      const current = operator(request, reply, 'gift_certificates.sales.read');
      if (!current) return;
      const parsed = paging.safeParse(request.query);
      if (!parsed.success) {
        return sendApiError(
          request,
          reply,
          400,
          'GIFT_JOURNAL_CURSOR_INVALID',
          'Страница журнала недоступна.',
        );
      }
      if (!options.repository) {
        return sendApiError(
          request,
          reply,
          503,
          'GIFT_JOURNAL_UNAVAILABLE',
          'Журнал временно недоступен.',
        );
      }
      const page = await options.repository.listPurchaseAttempts(
        current.tenantId,
        parsed.data.before ?? null,
      );
      return {
        ...page,
        items: page.items.map((row) => ({
          ...row,
          certificateReady:
            row.certificateReady && options.artifactsEnabled && Boolean(options.artifactStore),
        })),
      };
    },
  );

  app.get(
    `${journal}/:orderId/certificate.pdf`,
    { preHandler: [...options.authenticatedTenantHandlers], exposeHeadRoute: false },
    async (request, reply) => {
      const current = operator(request, reply, 'gift_certificates.sales.copy');
      if (!current) return;
      const orderId = uuid.safeParse((request.params as { orderId?: string }).orderId);
      const artifact =
        orderId.success && options.artifactsEnabled && options.artifactStore && options.repository
          ? await options.repository.getArtifactForOperator(current.tenantId, orderId.data)
          : undefined;
      if (!artifact || !options.artifactStore || !options.repository) {
        return sendApiError(
          request,
          reply,
          404,
          'GIFT_CERTIFICATE_ARTIFACT_NOT_READY',
          'Копия сертификата недоступна.',
        );
      }
      try {
        const pdf = await options.artifactStore.readPdf(artifact.objectKey, pdfLimit);
        await options.repository.recordOperatorCopy({
          ...current,
          certificateId: artifact.certificateId,
          correlationId: request.id,
        });
        return reply
          .header('X-Content-Type-Options', 'nosniff')
          .header('Content-Disposition', 'attachment; filename="gift-certificate.pdf"')
          .type('application/pdf')
          .send(pdf);
      } catch {
        request.log.warn(
          { certificateId: artifact.certificateId },
          'Gift certificate operator copy unavailable',
        );
        return sendApiError(
          request,
          reply,
          503,
          'GIFT_CERTIFICATE_ARTIFACT_UNAVAILABLE',
          'Копия временно недоступна.',
        );
      }
    },
  );
}
