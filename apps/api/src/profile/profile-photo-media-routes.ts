import { createHash } from 'node:crypto';

import {
  ProfilePhotoIdempotencyConflictError,
  ProfilePhotoGrantStaleError,
  type ProfileSummaryRepository,
} from '@phub/database';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { jwtVerify } from 'jose';
import sharp from 'sharp';

import { sendApiError } from '../http-errors.js';
import { ifNoneMatchMatches } from '../media/conditional-media-get.js';
import {
  ProfilePhotoMediaNotFoundError,
  type ProfilePhotoMediaStore,
} from './profile-photo-media-store.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IMAGE_CONTENT_TYPES = new Set(['image/avif', 'image/jpeg', 'image/png', 'image/webp']);

/**
 * A rejected photo command is a typed, expected outcome with two different causes (a reused command
 * key versus a consumed one-time grant). Both used to be silent, which made a live 409 impossible to
 * attribute from the API logs; record the stable code without any credential or provider value.
 */
function logPhotoCommandRejection(
  request: FastifyRequest,
  input: { readonly code: string; readonly tenantId: string; readonly userId: string },
): void {
  request.log.warn(
    {
      event: 'profile_photo_command_rejected',
      code: input.code,
      tenantId: input.tenantId,
      userId: input.userId,
    },
    'client-assisted profile photo command rejected',
  );
}

async function verifyProfilePhotoGrant(input: {
  readonly token: string | undefined;
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly issuer: string;
  readonly audience: string;
  readonly secret: string;
}): Promise<{ readonly grantId: string; readonly issuedAt: string } | undefined> {
  if (!input.token) return undefined;
  try {
    const verified = await jwtVerify(input.token, new TextEncoder().encode(input.secret), {
      issuer: input.issuer,
      audience: `${input.audience}:profile-photo-sync`,
      algorithms: ['HS256'],
    });
    if (
      verified.protectedHeader.typ !== 'phub-profile-photo-grant+jwt' ||
      verified.payload.sub !== input.userId ||
      verified.payload.tenantId !== input.tenantId ||
      verified.payload.sid !== input.sessionId ||
      verified.payload.scope !== 'profile.photo.sync' ||
      typeof verified.payload.jti !== 'string' ||
      !UUID_PATTERN.test(verified.payload.jti) ||
      typeof verified.payload.iat !== 'number' ||
      typeof verified.payload.issuedAtMs !== 'number' ||
      !Number.isSafeInteger(verified.payload.issuedAtMs)
    ) {
      return undefined;
    }
    return {
      grantId: verified.payload.jti,
      issuedAt: new Date(verified.payload.issuedAtMs).toISOString(),
    };
  } catch {
    return undefined;
  }
}

function registerImageContentTypeParsers(app: FastifyInstance, maxBytes: number): void {
  for (const contentType of IMAGE_CONTENT_TYPES) {
    if (app.hasContentTypeParser(contentType)) continue;
    app.addContentTypeParser(
      contentType,
      { parseAs: 'buffer', bodyLimit: maxBytes },
      (_request, body, done) => done(null, body),
    );
  }
}

export function registerProfilePhotoMediaRoutes(
  app: FastifyInstance,
  options: {
    readonly repository?: Pick<ProfileSummaryRepository, 'getPhotoObjectKey'> &
      Partial<
        Pick<
          ProfileSummaryRepository,
          | 'findOwnerAvatarReplay'
          | 'reserveClientAssistedPhoto'
          | 'finalizeClientAssistedPhoto'
          | 'removeClientAssistedPhoto'
        >
      >;
    readonly store?: ProfilePhotoMediaStore;
    readonly maxBytes: number;
    readonly maxDimension: number;
    readonly webpQuality: number;
    readonly previousObjectRetentionSeconds: number;
    readonly ownerUploadEnabled?: boolean;
    readonly clientSyncEnabled: boolean;
    readonly scopedSyncAllowed?: (
      tenantId: string,
      userId: string,
      tenantKey: string,
    ) => Promise<boolean>;
    readonly commandHandlers: readonly preHandlerHookHandler[];
    readonly grantIssuer: string;
    readonly grantAudience: string;
    readonly grantSecret: string;
  },
): void {
  registerImageContentTypeParsers(app, options.maxBytes);

  async function syncAllowed(
    request: FastifyRequest,
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    if (!options.clientSyncEnabled) return false;
    if (!options.scopedSyncAllowed) return true;
    if (request.headers['x-app-platform'] !== 'web') return false;
    const { tenantKey } = request.params as { tenantKey: string };
    return options.scopedSyncAllowed(tenantId, userId, tenantKey).catch(() => false);
  }

  for (const ownerUpload of [false, true])
    app.post(
      ownerUpload
        ? '/user/api/v1/:tenantKey/profile/editor/avatar/:userId'
        : '/user/api/v1/:tenantKey/profile/photo',
      {
        preHandler: [...options.commandHandlers],
        bodyLimit: options.maxBytes,
        ...(ownerUpload
          ? {
              config: {
                rateLimit: {
                  max: 8,
                  timeWindow: '1 hour',
                  keyGenerator: (req: FastifyRequest) =>
                    'profile-avatar:' + req.tenantId + ':' + req.padlHubClaims?.sub,
                },
              },
            }
          : {}),
      },
      async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const tenantId = request.tenantId;
        const userId = request.padlHubClaims?.sub;
        const sessionId = request.padlHubClaims?.sid;
        if (!tenantId || !userId || !sessionId) {
          return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        }
        const key = request.headers['idempotency-key'];
        if (
          ownerUpload &&
          ((request.params as { userId: string }).userId !== userId ||
            !request.padlHubClaims?.permissions.includes('profile.read'))
        )
          return sendApiError(
            request,
            reply,
            403,
            'PROFILE_EDITOR_FORBIDDEN',
            'Нет доступа к профилю.',
          );
        if (ownerUpload && (typeof key !== 'string' || !UUID_PATTERN.test(key)))
          return sendApiError(
            request,
            reply,
            400,
            'PROFILE_EDITOR_INVALID',
            'Неверный ключ команды.',
          );
        if (ownerUpload && !options.ownerUploadEnabled)
          return sendApiError(
            request,
            reply,
            503,
            'PROFILE_AVATAR_DISABLED',
            'Загрузка фото временно недоступна.',
          );
        if (!ownerUpload && !(await syncAllowed(request, tenantId, userId))) {
          return sendApiError(
            request,
            reply,
            503,
            'PROFILE_PHOTO_SYNC_DISABLED',
            'Синхронизация аватара ещё не включена.',
          );
        }
        if (
          !options.repository?.reserveClientAssistedPhoto ||
          !options.repository.finalizeClientAssistedPhoto ||
          !options.store?.put
        ) {
          return sendApiError(
            request,
            reply,
            503,
            'PROFILE_PHOTO_SYNC_UNAVAILABLE',
            'Загрузка аватара временно недоступна.',
          );
        }
        const grant = ownerUpload
          ? { grantId: String(key), issuedAt: new Date().toISOString() }
          : await verifyProfilePhotoGrant({
              token:
                typeof request.headers['x-profile-photo-grant'] === 'string'
                  ? request.headers['x-profile-photo-grant']
                  : undefined,
              tenantId,
              userId,
              sessionId,
              issuer: options.grantIssuer,
              audience: options.grantAudience,
              secret: options.grantSecret,
            });
        if (!grant) {
          return sendApiError(
            request,
            reply,
            403,
            'PROFILE_PHOTO_GRANT_REQUIRED',
            'Разрешение на синхронизацию аватара отсутствует или истекло.',
          );
        }
        const source = request.body;
        const idempotencyKey = request.headers['idempotency-key'];
        const contentType = String(request.headers['content-type'] ?? '')
          .split(';')[0]
          ?.toLowerCase();
        if (Buffer.isBuffer(source) && source.byteLength > options.maxBytes) {
          return sendApiError(
            request,
            reply,
            413,
            'PROFILE_PHOTO_TOO_LARGE',
            'Размер аватара превышает допустимый предел.',
          );
        }
        if (!Buffer.isBuffer(source) || !contentType || !IMAGE_CONTENT_TYPES.has(contentType)) {
          return sendApiError(
            request,
            reply,
            415,
            'PROFILE_PHOTO_TYPE_INVALID',
            'Поддерживаются AVIF, JPEG, PNG и WebP.',
          );
        }
        const requestSha256 = createHash('sha256').update(source).digest('hex');
        if (ownerUpload) {
          try {
            if (!options.repository.findOwnerAvatarReplay)
              throw new Error('AVATAR_REPLAY_UNAVAILABLE');
            const replay = await options.repository.findOwnerAvatarReplay(
              tenantId,
              userId,
              String(key),
              requestSha256,
            );
            if (replay) return { avatarUrl: replay, replayed: true };
          } catch (e) {
            if (e instanceof ProfilePhotoIdempotencyConflictError)
              return sendApiError(
                request,
                reply,
                409,
                'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT',
                'Этот ключ уже использован для другого фото.',
              );
            return sendApiError(
              request,
              reply,
              503,
              'PROFILE_PHOTO_STORAGE_UNAVAILABLE',
              'Загрузка фото временно недоступна.',
            );
          }
        }
        let webp: Buffer;
        try {
          webp = await sharp(source, { failOn: 'error', limitInputPixels: 40_000_000 })
            .rotate()
            .resize({
              width: options.maxDimension,
              height: options.maxDimension,
              fit: 'inside',
              withoutEnlargement: true,
            })
            .webp({ quality: options.webpQuality, effort: 4 })
            .toBuffer();
          if (webp.byteLength === 0 || webp.byteLength > options.maxBytes) {
            throw new Error('PROFILE_PHOTO_INVALID');
          }
        } catch {
          request.log.warn({ correlationId: request.id }, 'profile photo preparation failed');
          return sendApiError(
            request,
            reply,
            422,
            'PROFILE_PHOTO_INVALID',
            'Аватар повреждён или превышает допустимые размеры.',
          );
        }
        const contentSha256 = createHash('sha256').update(webp).digest('hex');

        const objectKey = `profile-photos/${tenantId}/${userId}/${contentSha256}.webp`;
        const syncedAt = new Date();
        const command = {
          tenantId,
          userId,
          ...(ownerUpload ? { ownerUpload: true } : {}),
          objectKey,
          contentSha256,
          requestSha256,
          idempotencyKey: idempotencyKey as string,
          grantId: grant.grantId,
          grantIssuedAt: grant.issuedAt,
        } as const;
        try {
          const reservation = await options.repository.reserveClientAssistedPhoto({
            ...command,
            expiresAt: new Date(
              syncedAt.getTime() + options.previousObjectRetentionSeconds * 1_000,
            ).toISOString(),
          });
          if (reservation.avatarUrl) {
            reply.status(200);
            return { avatarUrl: reservation.avatarUrl, replayed: true };
          }
          await options.store.put({ key: objectKey, body: webp, sha256: contentSha256 });
          const result = await options.repository.finalizeClientAssistedPhoto({
            ...command,
            syncedAt: syncedAt.toISOString(),
            previousObjectRetentionSeconds: options.previousObjectRetentionSeconds,
            correlationId: request.id,
          });
          reply.status(result.replayed ? 200 : 201);
          return result;
        } catch (error) {
          if (error instanceof ProfilePhotoIdempotencyConflictError) {
            logPhotoCommandRejection(request, {
              code: 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT',
              tenantId,
              userId,
            });
            return sendApiError(
              request,
              reply,
              409,
              'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT',
              'Этот Idempotency-Key уже использован для другого изображения.',
            );
          }
          if (error instanceof ProfilePhotoGrantStaleError) {
            logPhotoCommandRejection(request, {
              code: 'PROFILE_PHOTO_GRANT_STALE',
              tenantId,
              userId,
            });
            return sendApiError(
              request,
              reply,
              409,
              'PROFILE_PHOTO_GRANT_STALE',
              'Получено устаревшее разрешение на синхронизацию аватара.',
            );
          }
          request.log.error({ correlationId: request.id }, 'profile photo sync failed');
          return sendApiError(
            request,
            reply,
            503,
            'PROFILE_PHOTO_STORAGE_UNAVAILABLE',
            'Хранилище аватаров временно недоступно.',
          );
        }
      },
    );

  app.delete(
    '/user/api/v1/:tenantKey/profile/photo',
    { preHandler: [...options.commandHandlers] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const tenantId = request.tenantId;
      const userId = request.padlHubClaims?.sub;
      const sessionId = request.padlHubClaims?.sid;
      if (!tenantId || !userId || !sessionId) {
        return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
      }
      if (!(await syncAllowed(request, tenantId, userId))) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_PHOTO_SYNC_DISABLED',
          'Синхронизация аватара ещё не включена.',
        );
      }
      if (!options.repository?.removeClientAssistedPhoto) {
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_PHOTO_SYNC_UNAVAILABLE',
          'Удаление аватара временно недоступно.',
        );
      }
      const grant = await verifyProfilePhotoGrant({
        token:
          typeof request.headers['x-profile-photo-grant'] === 'string'
            ? request.headers['x-profile-photo-grant']
            : undefined,
        tenantId,
        userId,
        sessionId,
        issuer: options.grantIssuer,
        audience: options.grantAudience,
        secret: options.grantSecret,
      });
      if (!grant) {
        return sendApiError(
          request,
          reply,
          403,
          'PROFILE_PHOTO_GRANT_REQUIRED',
          'Разрешение на синхронизацию аватара отсутствует или истекло.',
        );
      }
      const observedAt = new Date();
      try {
        const result = await options.repository.removeClientAssistedPhoto({
          tenantId,
          userId,
          idempotencyKey: request.headers['idempotency-key'] as string,
          grantId: grant.grantId,
          grantIssuedAt: grant.issuedAt,
          observedAt: observedAt.toISOString(),
          expiresAt: new Date(
            observedAt.getTime() + options.previousObjectRetentionSeconds * 1_000,
          ).toISOString(),
          previousObjectRetentionSeconds: options.previousObjectRetentionSeconds,
          correlationId: request.id,
        });
        reply.status(result.replayed ? 200 : 201);
        return result;
      } catch (error) {
        if (error instanceof ProfilePhotoIdempotencyConflictError) {
          logPhotoCommandRejection(request, {
            code: 'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT',
            tenantId,
            userId,
          });
          return sendApiError(
            request,
            reply,
            409,
            'PROFILE_PHOTO_IDEMPOTENCY_CONFLICT',
            'Этот Idempotency-Key уже использован для другой команды.',
          );
        }
        if (error instanceof ProfilePhotoGrantStaleError) {
          logPhotoCommandRejection(request, {
            code: 'PROFILE_PHOTO_GRANT_STALE',
            tenantId,
            userId,
          });
          return sendApiError(
            request,
            reply,
            409,
            'PROFILE_PHOTO_GRANT_STALE',
            'Получено устаревшее разрешение на удаление аватара.',
          );
        }
        request.log.error(
          { error, tenantId, userId },
          'client-assisted profile photo delete failed',
        );
        return sendApiError(
          request,
          reply,
          503,
          'PROFILE_PHOTO_STORAGE_UNAVAILABLE',
          'Удаление аватара временно недоступно.',
        );
      }
    },
  );

  app.get('/public/api/v1/media/profile-photos/:tenantId/:deliveryId', async (request, reply) => {
    const params = request.params as { tenantId?: string; deliveryId?: string };
    const tenantId = params.tenantId;
    const deliveryId = params.deliveryId;
    if (
      !tenantId ||
      !deliveryId ||
      !UUID_PATTERN.test(tenantId) ||
      !UUID_PATTERN.test(deliveryId)
    ) {
      return sendApiError(request, reply, 404, 'PROFILE_PHOTO_NOT_FOUND', 'Аватар не найден.');
    }
    if (!options.repository || !options.store) {
      return sendApiError(
        request,
        reply,
        503,
        'PROFILE_PHOTO_UNAVAILABLE',
        'Аватар временно недоступен.',
      );
    }
    try {
      const objectKey = await options.repository.getPhotoObjectKey(tenantId, deliveryId);
      if (!objectKey) {
        return sendApiError(request, reply, 404, 'PROFILE_PHOTO_NOT_FOUND', 'Аватар не найден.');
      }
      const object = await options.store.read(objectKey);
      reply.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
      if (object.etag) reply.header('ETag', object.etag);
      // An unchanged avatar costs a header-only revalidation instead of the whole WebP body, which
      // is what a returning app previously paid for every image on every screen.
      if (ifNoneMatchMatches(request.headers['if-none-match'], object.etag)) {
        // The stored body was already opened; releasing it keeps the S3 socket and its read
        // timeout from lingering for every revalidated avatar.
        object.body.destroy();
        return reply.status(304).send();
      }
      reply.type('image/webp');
      if (object.contentLength !== undefined) reply.header('Content-Length', object.contentLength);
      return reply.send(object.body);
    } catch (error) {
      if (error instanceof ProfilePhotoMediaNotFoundError) {
        return sendApiError(request, reply, 404, 'PROFILE_PHOTO_NOT_FOUND', 'Аватар не найден.');
      }
      request.log.error({ error, tenantId, deliveryId }, 'profile photo media read failed');
      return sendApiError(
        request,
        reply,
        503,
        'PROFILE_PHOTO_STORAGE_UNAVAILABLE',
        'Хранилище аватаров временно недоступно.',
      );
    }
  });
}
