import { createHmac, timingSafeEqual } from 'node:crypto';

import { normalizePhoneE164 } from '@phub/auth';
import type { AppConfig } from '@phub/config';
import { isValidIdempotencyKey, type ClientPlatform } from '@phub/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { sendApiError } from '../http-errors.js';
import { AuthServiceError, type AuthService, type AuthSessionResult } from './auth-service.js';
import { normalizeLoginEmail } from './local-password.js';
import type { PhoneSubjectLinkService } from './phone-subject-link-service.js';

export const REFRESH_COOKIE_NAME = 'phub_refresh';
export const OAUTH_BROWSER_COOKIE_NAME = 'phub_oauth_browser';
export const BOT_AUTH_COOKIE_NAME = 'phub_bot_auth';

const challengeBodySchema = z.object({
  method: z.literal('phone_otp'),
  phone: z.string().min(5).max(32),
});
const passwordLoginBodySchema = z
  .object({
    email: z.string().min(3).max(254),
    password: z.string().min(1).max(512),
  })
  .strict();
const verifyBodySchema = z.object({
  code: z.string().regex(/^\d{4}$/),
  acceptance: z
    .object({
      publicOfferAccepted: z.literal(true),
      personalDataPolicyAccepted: z.literal(true),
    })
    .optional(),
});
const vivaOAuthStartBodySchema = z.object({
  provider: z.enum(['vkid', 'yandex']),
  acceptance: z.object({
    publicOfferAccepted: z.literal(true),
    personalDataPolicyAccepted: z.literal(true),
  }),
});
const yandexOAuthStartBodySchema = z.object({
  acceptance: z.object({
    publicOfferAccepted: z.literal(true),
    personalDataPolicyAccepted: z.literal(true),
  }),
});
const vivaOAuthRecoveryBodySchema = z.object({ provider: z.literal('yandex') });
const androidOpaqueSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const androidOAuthStartBodySchema = z
  .object({
    codeChallenge: androidOpaqueSchema,
    clientState: androidOpaqueSchema,
    acceptance: z
      .object({ publicOfferAccepted: z.literal(true), personalDataPolicyAccepted: z.literal(true) })
      .strict(),
  })
  .strict();
const androidOAuthExchangeBodySchema = z
  .object({
    code: androidOpaqueSchema,
    codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    clientState: androidOpaqueSchema,
  })
  .strict();
const vivaOAuthCallbackQuerySchema = z.object({
  state: z.string().min(20).max(512),
  code: z.string().min(1).max(4096),
});
const vivaAccessBodySchema = z.object({ handoffCode: z.string().min(20).max(256).optional() });
const paramsSchema = z.object({
  tenantKey: z.string(),
});
const verifyParamsSchema = paramsSchema.extend({ challengeId: z.string().uuid() });
const playerLinkFields = {
  purpose: z.literal('PLAYER_ID'),
  phone: z.string().regex(/^\+7\d{10}$/),
};
const subjectLinkStartBodySchema = z.union([
  z.object({ phone: z.string().min(5).max(32) }).strict(),
  z.object(playerLinkFields).strict(),
]);
const subjectLinkCode = z.object({ code: z.string().regex(/^\d{4}$/) }).strict();
const subjectLinkVerifyBodySchema = z.union([
  subjectLinkCode,
  subjectLinkCode.extend(playerLinkFields),
]);
const botAuthProviderSchema = z.enum(['MAX', 'TELEGRAM']);
const botAuthStartBodySchema = z
  .object({
    provider: botAuthProviderSchema,
    phoneE164: z
      .string()
      .regex(/^\+7[0-9]{10}$/)
      .optional(),
    acceptance: z
      .object({ publicOfferAccepted: z.literal(true), personalDataPolicyAccepted: z.literal(true) })
      .strict(),
  })
  .strict();
const botAuthAttemptParamsSchema = paramsSchema.extend({ attemptId: z.string().uuid() });
const botAuthIntegrationParamsSchema = z.object({ attemptId: z.string().uuid() });
const botAuthCompletionBodySchema = z.union([
  z.object({ completionCode: z.string().regex(/^\d{6}$/) }).strict(),
  z.object({ returnToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
]);
const botAuthIntegrationPresenceBodySchema = z
  .object({
    tenantKey: z.string().min(1).max(63),
    provider: botAuthProviderSchema,
    providerSubject: z.string().trim().min(1).max(500),
    providerChatId: z.string().trim().min(1).max(500).optional(),
    providerDisplayName: z.string().trim().max(200).optional(),
    presenceCode: z.string().regex(/^\d{6}$/),
  })
  .strict();
const botAuthIntegrationPhoneBodySchema = z
  .object({
    tenantKey: z.string().min(1).max(63),
    provider: botAuthProviderSchema,
    providerSubject: z.string().trim().min(1).max(500),
    phoneE164: z.string().min(5).max(32),
    providerDisplayName: z.string().trim().max(200).optional(),
  })
  .strict();

function protectedRateKey(
  request: FastifyRequest,
  config: AppConfig,
  operation: 'challenge' | 'verify' | 'viva-authorize' | 'yandex-authorize' | 'password',
): string {
  const params = request.params as { tenantKey?: string; challengeId?: string };
  const body = request.body as { phone?: unknown; email?: unknown } | undefined;
  const discriminator =
    operation === 'password'
      ? (normalizeLoginEmail(typeof body?.email === 'string' ? body.email : '') ?? 'invalid-email')
      : operation === 'challenge'
        ? (normalizePhoneE164(typeof body?.phone === 'string' ? body.phone : '') ?? 'invalid-phone')
        : operation === 'verify'
          ? (params.challengeId ?? 'invalid-challenge')
          : 'oauth-start';
  const digest = createHmac('sha256', config.JWT_REFRESH_SECRET)
    .update(discriminator)
    .digest('base64url');
  return `auth:${operation}:${params.tenantKey ?? 'invalid-tenant'}:${digest}:${request.ip}`;
}

function isAllowedBrowserOrigin(request: FastifyRequest, config: AppConfig): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  return config.CORS_ORIGINS.split(',')
    .map((value) => value.trim())
    .includes(origin);
}

function hasRequiredAllowedBrowserOrigin(request: FastifyRequest, config: AppConfig): boolean {
  const origin = request.headers.origin;
  return (
    typeof origin === 'string' &&
    config.CORS_ORIGINS.split(',')
      .map((value) => value.trim())
      .includes(origin)
  );
}

function errorMessage(code: string): string {
  const messages: Readonly<Record<string, string>> = {
    AUTH_CREDENTIAL_INVALID: 'Email или пароль не подошли.',
    AUTH_PHONE_INVALID: 'Введите корректный номер телефона.',
    AUTH_CODE_INVALID: 'Код не подошёл. Проверьте его и попробуйте ещё раз.',
    AUTH_CODE_EXPIRED: 'Код истёк. Запросите новый код.',
    AUTH_CHALLENGE_IN_PROGRESS: 'Код уже проверяется. Подождите и повторите.',
    AUTH_RATE_LIMITED: 'Слишком много попыток. Повторите позже.',
    AUTH_PROVIDER_UNAVAILABLE: 'Вход временно недоступен. Повторите позже.',
    AUTH_SESSION_CHECK_UNAVAILABLE: 'Проверка сессии недоступна.',
    AUTH_OAUTH_BROWSER_MISMATCH: 'Сессия входа открыта в другом браузере. Начните вход заново.',
    AUTH_ADMIN_ACCESS_DENIED: 'Для этой учётной записи доступ в ЦУП не выдан.',
    AUTH_SESSION_REVOKED: 'Сессия завершена. Войдите снова.',
    AUTH_REFRESH_RACE: 'Сессия обновляется в другой вкладке. Повторите запрос.',
    VIVA_REAUTH_REQUIRED: 'Сессия Viva завершена. Войдите через Viva снова.',
    VIVA_DELEGATION_BUSY: 'Сессия Viva обновляется в другой вкладке. Повторите запрос.',
    LEGAL_ACCEPTANCE_REQUIRED: 'Подтвердите публичную оферту и обработку персональных данных.',
    AUTH_IDENTITY_CONFLICT:
      'Профиль уже связан с другим аккаунтом ПадлхАБ. Обратитесь в поддержку.',
    AUTH_PHONE_ALREADY_BOUND:
      'Этот телефон уже привязан к другому аккаунту ПадлхАБ. Обратитесь в поддержку.',
    AUTH_IDENTITY_LINK_REQUIRED:
      'Сначала свяжите этот профиль Viva с аккаунтом ПадлхАБ через поддержку.',
    AUTH_SUBJECT_LINK_DISABLED: 'Связывание профиля сейчас недоступно.',
    AUTH_SUBJECT_LINK_UNAVAILABLE:
      'Не удалось подтвердить данные аккаунта. Проверьте профиль или обратитесь в поддержку.',
    IDEMPOTENCY_KEY_CONFLICT: 'Этот ключ операции уже использован с другими данными.',
    TENANT_KEY_INVALID: 'Некорректный идентификатор организации.',
    TENANT_NOT_FOUND: 'Организация не найдена.',
  };
  return messages[code] ?? 'Не удалось выполнить вход.';
}

function requireAuthIdempotency(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || !isValidIdempotencyKey(key)) {
    sendApiError(
      request,
      reply,
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Для операции требуется корректный Idempotency-Key.',
    );
  }
  return Promise.resolve();
}

function idempotencyKey(request: FastifyRequest): string {
  return request.headers['idempotency-key'] as string;
}

function handleAuthError(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  if (error instanceof AuthServiceError) {
    return sendApiError(request, reply, error.status, error.code, errorMessage(error.code));
  }
  if (error instanceof z.ZodError) {
    return sendApiError(request, reply, 400, 'INVALID_REQUEST', 'Проверьте данные запроса.');
  }
  throw error;
}

export interface UserRuntimeCapabilities {
  readonly cupSupport?: boolean;
  readonly phoneSubjectLink: boolean;
  readonly playerIdentityLink?: boolean;
  readonly profileEditor?: boolean;
  readonly profileOnboarding?: boolean;
  readonly communityDirectory: boolean;
  readonly communityReadDetail: boolean;
  readonly communityReadFeed: boolean;
  readonly communityReadChat: boolean;
  readonly communityReadRating: boolean;
  readonly communityCanonical: boolean;
  readonly communityDirectInvites: boolean;
  readonly communityRealtime: boolean;
}

const disabledUserRuntimeCapabilities: UserRuntimeCapabilities = {
  phoneSubjectLink: false,
  communityDirectory: false,
  communityReadDetail: false,
  communityReadFeed: false,
  communityReadChat: false,
  communityReadRating: false,
  communityCanonical: false,
  communityDirectInvites: false,
  communityRealtime: false,
};

function publicSession(result: AuthSessionResult, runtimeCapabilities: UserRuntimeCapabilities) {
  return {
    accessToken: result.accessToken,
    tokenType: result.tokenType,
    expiresAt: result.expiresAt,
    user: { id: result.user.id, displayName: result.user.displayName },
    context: {
      tenantId: result.user.tenantId,
      userId: result.user.id,
      displayName: result.user.displayName,
      ...(result.user.phoneLast4 ? { phoneLast4: result.user.phoneLast4 } : {}),
      roles: result.roles,
      permissions: result.permissions,
      runtimeCapabilities,
    },
  };
}

function accessAudience(request: FastifyRequest): 'client' | 'admin' {
  return request.headers['x-app-platform'] === 'cup-admin' ? 'admin' : 'client';
}

function preventCredentialCaching(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');
}

function setRefreshCookie(
  reply: FastifyReply,
  config: AppConfig,
  tenantKey: string,
  result: AuthSessionResult,
): void {
  reply.setCookie(REFRESH_COOKIE_NAME, result.refreshToken, {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: `/user/api/v1/${tenantKey}/auth`,
    maxAge: config.AUTH_REFRESH_TTL_SECONDS,
  });
}

function botAuthCookiePath(tenantKey: string): string {
  return `/user/api/v1/${tenantKey}/auth/bot`;
}

function setBotAuthCookie(
  reply: FastifyReply,
  config: AppConfig,
  tenantKey: string,
  browserSecret: string,
): void {
  reply.setCookie(BOT_AUTH_COOKIE_NAME, browserSecret, {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: botAuthCookiePath(tenantKey),
    maxAge: config.BOT_AUTH_ATTEMPT_TTL_SECONDS,
  });
}

function clearBotAuthCookie(reply: FastifyReply, config: AppConfig, tenantKey: string): void {
  reply.clearCookie(BOT_AUTH_COOKIE_NAME, {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: botAuthCookiePath(tenantKey),
  });
}

function hasValidBotAuthIntegrationToken(request: FastifyRequest, config: AppConfig): boolean {
  const expected = config.BOT_AUTH_CUP_INTEGRATION_TOKEN;
  const provided = request.headers['x-cup-bot-auth-token'];
  if (!expected || typeof provided !== 'string') return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function clearRefreshCookie(reply: FastifyReply, config: AppConfig, tenantKey: string): void {
  reply.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: `/user/api/v1/${tenantKey}/auth`,
  });
}

type OAuthCallbackKind = 'viva' | 'yandex';

function oauthCallbackPath(tenantKey: string, kind: OAuthCallbackKind = 'viva'): string {
  return `/user/api/v1/${tenantKey}/auth/${kind}/callback`;
}

function oauthBrowserCookieName(config: AppConfig, state: string): string {
  const suffix = createHmac('sha256', config.JWT_REFRESH_SECRET)
    .update(state)
    .digest('base64url')
    .slice(0, 16);
  return `${OAUTH_BROWSER_COOKIE_NAME}_${suffix}`;
}

function setOAuthBrowserCookie(
  reply: FastifyReply,
  config: AppConfig,
  tenantKey: string,
  state: string,
  nonce: string,
  kind: OAuthCallbackKind = 'viva',
): void {
  reply.setCookie(oauthBrowserCookieName(config, state), nonce, {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: oauthCallbackPath(tenantKey, kind),
    maxAge: config.AUTH_CHALLENGE_TTL_SECONDS,
  });
}

function clearOAuthBrowserCookie(
  reply: FastifyReply,
  config: AppConfig,
  tenantKey: string,
  state: string,
  kind: OAuthCallbackKind = 'viva',
): void {
  reply.clearCookie(oauthBrowserCookieName(config, state), {
    httpOnly: true,
    secure: config.AUTH_COOKIE_SECURE,
    sameSite: 'lax',
    path: oauthCallbackPath(tenantKey, kind),
  });
}

function oauthBrowserBinding(
  request: FastifyRequest,
  config: AppConfig,
  state: string,
): { readonly matchesState: boolean; readonly nonce?: string } {
  const cookie = request.cookies[oauthBrowserCookieName(config, state)];
  if (!cookie) return { matchesState: false };
  return cookie ? { matchesState: true, nonce: cookie } : { matchesState: true };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  config: AppConfig,
  authenticatedPreHandlers: readonly preHandlerHookHandler[] = [],
  directVivaAccessAllowed?: (
    tenantId: string,
    userId: string,
    platform: ClientPlatform,
    tenantKey: string,
  ) => Promise<boolean>,
  runtimeCapabilities:
    | Partial<UserRuntimeCapabilities>
    | ((
        session: AuthSessionResult,
        tenantKey: string,
      ) =>
        | Partial<UserRuntimeCapabilities>
        | Promise<Partial<UserRuntimeCapabilities>>) = disabledUserRuntimeCapabilities,
  resolveProfilePhotoState?: (
    tenantId: string,
    userId: string,
  ) => Promise<{ readonly avatarUrl: string; readonly syncedAt: string } | undefined>,
  phoneSubjectLinkService?: PhoneSubjectLinkService,
  playerIdentityService?: PhoneSubjectLinkService,
): void {
  const resolveRuntimeCapabilities = async (
    session: AuthSessionResult,
    tenantKey: string,
  ): Promise<UserRuntimeCapabilities> => ({
    ...disabledUserRuntimeCapabilities,
    ...(typeof runtimeCapabilities === 'function'
      ? await runtimeCapabilities(session, tenantKey)
      : runtimeCapabilities),
  });
  for (const operation of ['start', 'exchange'] as const) {
    app.post(
      `/user/api/v1/:tenantKey/auth/viva/android/${operation}`,
      {
        config: {
          rateLimit: {
            max: operation === 'start' ? 5 : 20,
            timeWindow: '1 minute',
            groupId: `auth-android-${operation}`,
            keyGenerator: (request) => protectedRateKey(request, config, 'viva-authorize'),
          },
        },
        preHandler: requireAuthIdempotency,
      },
      async (request, reply) => {
        preventCredentialCaching(reply);
        reply.header('Referrer-Policy', 'no-referrer');
        if (!isAllowedBrowserOrigin(request, config))
          return sendApiError(
            request,
            reply,
            403,
            'AUTH_ORIGIN_REJECTED',
            'Недопустимый источник запроса.',
          );
        try {
          const { tenantKey } = paramsSchema.parse(request.params);
          if (operation === 'start') {
            const body = androidOAuthStartBodySchema.parse(request.body);
            return reply.send(
              await authService.startAndroidOAuth({
                tenantKey,
                codeChallenge: body.codeChallenge,
                clientState: body.clientState,
                ...body.acceptance,
                idempotencyKey: idempotencyKey(request),
              }),
            );
          }
          const body = androidOAuthExchangeBodySchema.parse(request.body);
          const session = await authService.exchangeAndroidOAuth({
            ...body,
            tenantKey,
            idempotencyKey: idempotencyKey(request),
            correlationId: request.id,
          });
          const capabilities = await resolveRuntimeCapabilities(session, tenantKey);
          setRefreshCookie(reply, config, tenantKey, session);
          reply.header('X-Android-OAuth-State', body.clientState);
          request.log.info(
            { authEvent: 'ANDROID_OAUTH_EXCHANGED', tenantKey },
            'Android session issued after PKCE verification',
          );
          return reply.send(publicSession(session, capabilities));
        } catch (error) {
          request.log.info(
            {
              authEvent: 'ANDROID_OAUTH_REJECTED',
              operation,
              code: error instanceof AuthServiceError ? error.code : 'AUTH_UNAVAILABLE',
            },
            'Android authentication did not complete',
          );
          return handleAuthError(error, request, reply);
        }
      },
    );
  }

  app.get(
    '/user/api/v1/:tenantKey/auth/viva/android/launch',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute', groupId: 'auth-android-launch' } },
    },
    async (request, reply) => {
      preventCredentialCaching(reply);
      reply.header('Referrer-Policy', 'no-referrer');
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const query = z.object({ code: androidOpaqueSchema }).strict().parse(request.query);
        const result = await authService.launchAndroidOAuth({
          tenantKey,
          code: query.code,
          correlationId: request.id,
        });
        setOAuthBrowserCookie(reply, config, tenantKey, result.state, result.browserNonce);
        return reply.redirect(result.redirectUrl);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/viva/authorize',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
          groupId: 'auth-viva-authorize',
          keyGenerator: (request) => protectedRateKey(request, config, 'viva-authorize'),
        },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = vivaOAuthStartBodySchema.parse(request.body);
        const result = await authService.startVivaOAuth({
          tenantKey,
          provider: body.provider,
          publicOfferAccepted: body.acceptance.publicOfferAccepted,
          personalDataPolicyAccepted: body.acceptance.personalDataPolicyAccepted,
          correlationId: request.id,
        });
        setOAuthBrowserCookie(reply, config, tenantKey, result.state, result.browserNonce);
        preventCredentialCaching(reply);
        return reply.status(200).send({ redirectUrl: result.redirectUrl });
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/yandex/authorize',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
          groupId: 'auth-yandex-direct-authorize',
          keyGenerator: (request) => protectedRateKey(request, config, 'yandex-authorize'),
        },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = yandexOAuthStartBodySchema.parse(request.body);
        const result = await authService.startYandexOAuth({
          tenantKey,
          publicOfferAccepted: body.acceptance.publicOfferAccepted,
          personalDataPolicyAccepted: body.acceptance.personalDataPolicyAccepted,
          correlationId: request.id,
        });
        setOAuthBrowserCookie(
          reply,
          config,
          tenantKey,
          result.state,
          result.browserNonce,
          'yandex',
        );
        preventCredentialCaching(reply);
        return reply.status(200).send({ redirectUrl: result.redirectUrl });
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/viva/reauthorize',
    { preHandler: [...authenticatedPreHandlers, requireAuthIdempotency] },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = vivaOAuthRecoveryBodySchema.parse(request.body ?? {});
        const tenantId = request.tenantId;
        const userId = request.padlHubClaims?.sub;
        const sessionId = request.padlHubClaims?.sid;
        if (!tenantId || !userId || !sessionId) {
          return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        }
        const result = await authService.startVivaOAuthRecovery({
          tenantKey,
          tenantId,
          userId,
          sessionId,
          provider: body.provider,
          correlationId: request.id,
          idempotencyKey: idempotencyKey(request),
        });
        setOAuthBrowserCookie(reply, config, tenantKey, result.state, result.browserNonce);
        preventCredentialCaching(reply);
        return reply.send({ redirectUrl: result.redirectUrl });
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.get('/user/api/v1/:tenantKey/auth/viva/callback', async (request, reply) => {
    let callbackTenantKey: string | undefined;
    let callbackState: string | undefined;
    let shouldClearOAuthBrowserCookie = false;
    try {
      const { tenantKey } = paramsSchema.parse(request.params);
      callbackTenantKey = tenantKey;
      const query = vivaOAuthCallbackQuerySchema.parse(request.query);
      callbackState = query.state;
      const browserBinding = oauthBrowserBinding(request, config, query.state);
      shouldClearOAuthBrowserCookie = browserBinding.matchesState;
      const completion = await authService.completeVivaOAuth({
        tenantKey,
        state: query.state,
        code: query.code,
        correlationId: request.id,
        idempotencyKey: query.state,
        ...(browserBinding.nonce ? { oauthBrowserNonce: browserBinding.nonce } : {}),
      });
      if (shouldClearOAuthBrowserCookie) {
        clearOAuthBrowserCookie(reply, config, tenantKey, query.state);
        shouldClearOAuthBrowserCookie = false;
      }
      if ('androidRedirectUrl' in completion) {
        preventCredentialCaching(reply);
        reply.header('Referrer-Policy', 'no-referrer');
        return reply.redirect(completion.androidRedirectUrl);
      }
      if (!completion.vivaRecovery) {
        setRefreshCookie(reply, config, tenantKey, completion);
      }
      preventCredentialCaching(reply);
      const redirectUrl = config.VIVA_OAUTH_SUCCESS_REDIRECT_URL;
      if (!redirectUrl) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      const target = new URL(redirectUrl);
      const directVivaAllowed =
        directVivaAccessAllowed &&
        (await directVivaAccessAllowed(
          completion.user.tenantId,
          completion.user.id,
          'web',
          tenantKey,
        ));
      if (directVivaAllowed) {
        const fragment = new URLSearchParams(target.hash.replace(/^#/, ''));
        fragment.set('viva_handoff', completion.vivaHandoffCode);
        if (completion.vivaRecovery) fragment.set('viva_recovery', '1');
        target.hash = fragment.toString();
      }
      return reply.redirect(target.toString());
    } catch (error) {
      if (callbackTenantKey && callbackState && shouldClearOAuthBrowserCookie) {
        clearOAuthBrowserCookie(reply, config, callbackTenantKey, callbackState);
      }
      return handleAuthError(error, request, reply);
    }
  });

  app.get('/user/api/v1/:tenantKey/auth/yandex/callback', async (request, reply) => {
    let callbackTenantKey: string | undefined;
    let callbackState: string | undefined;
    let shouldClearOAuthBrowserCookie = false;
    try {
      const { tenantKey } = paramsSchema.parse(request.params);
      callbackTenantKey = tenantKey;
      const query = vivaOAuthCallbackQuerySchema.parse(request.query);
      callbackState = query.state;
      const browserBinding = oauthBrowserBinding(request, config, query.state);
      shouldClearOAuthBrowserCookie = browserBinding.matchesState;
      const completion = await authService.completeYandexOAuth({
        tenantKey,
        state: query.state,
        code: query.code,
        correlationId: request.id,
        idempotencyKey: query.state,
        ...(browserBinding.nonce ? { oauthBrowserNonce: browserBinding.nonce } : {}),
      });
      if (shouldClearOAuthBrowserCookie) {
        clearOAuthBrowserCookie(reply, config, tenantKey, query.state, 'yandex');
        shouldClearOAuthBrowserCookie = false;
      }
      setRefreshCookie(reply, config, tenantKey, completion);
      preventCredentialCaching(reply);
      reply.header('Referrer-Policy', 'no-referrer');
      const redirectUrl = config.VIVA_OAUTH_SUCCESS_REDIRECT_URL;
      if (!redirectUrl) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      return reply.redirect(new URL(redirectUrl).toString());
    } catch (error) {
      if (callbackTenantKey && callbackState && shouldClearOAuthBrowserCookie) {
        clearOAuthBrowserCookie(reply, config, callbackTenantKey, callbackState, 'yandex');
      }
      return handleAuthError(error, request, reply);
    }
  });

  app.post(
    '/user/api/v1/:tenantKey/auth/viva/access',
    { preHandler: [...authenticatedPreHandlers, requireAuthIdempotency] },
    async (request, reply) => {
      try {
        const body = vivaAccessBodySchema.parse(request.body ?? {});
        const { tenantKey } = paramsSchema.parse(request.params);
        const tenantId = request.tenantId;
        const userId = request.padlHubClaims?.sub;
        const sessionId = request.padlHubClaims?.sid;
        if (!tenantId || !userId || !sessionId) {
          return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        }
        const platformHeader = request.headers['x-app-platform'];
        const platform: ClientPlatform =
          platformHeader === 'web' ||
          platformHeader === 'ios' ||
          platformHeader === 'android' ||
          platformHeader === 'cup-admin'
            ? platformHeader
            : 'internal';
        if (
          !directVivaAccessAllowed ||
          !(await directVivaAccessAllowed(tenantId, userId, platform, tenantKey))
        ) {
          return sendApiError(
            request,
            reply,
            403,
            'DIRECT_VIVA_DISABLED',
            'Прямое подключение к Viva отключено сервером.',
          );
        }
        const access = await authService.issueVivaAccessToken({
          tenantKey,
          tenantId,
          userId,
          sessionId,
          ...(body.handoffCode ? { handoffCode: body.handoffCode } : {}),
          correlationId: request.id,
        });
        let profilePhoto:
          { readonly avatarUrl: string; readonly syncedAt: string } | null | undefined;
        try {
          if (resolveProfilePhotoState) {
            profilePhoto = (await resolveProfilePhotoState(tenantId, userId)) ?? null;
          }
        } catch {
          // Stable media metadata is optional. A transient projection read must not
          // turn a valid delegated-access response into an authorization failure.
        }
        preventCredentialCaching(reply);
        return reply.send({
          ...access,
          ...(profilePhoto !== undefined ? { profilePhoto } : {}),
        });
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/identity-subject-link/challenges',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
          groupId: 'auth-subject-link-challenge',
          keyGenerator: (request) => protectedRateKey(request, config, 'challenge'),
        },
      },
      preHandler: [...authenticatedPreHandlers, requireAuthIdempotency],
    },
    async (request, reply) => {
      preventCredentialCaching(reply);
      if (!hasRequiredAllowedBrowserOrigin(request, config)) {
        return sendApiError(
          request,
          reply,
          403,
          'AUTH_ORIGIN_REJECTED',
          'Недопустимый источник запроса.',
        );
      }
      if (request.headers['x-session-intent'] !== 'identity-subject-link-start') {
        return sendApiError(request, reply, 400, 'SESSION_INTENT_REQUIRED', 'Некорректный запрос.');
      }
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = subjectLinkStartBodySchema.parse(request.body);
        const tenantId = request.tenantId;
        const userId = request.padlHubClaims?.sub;
        const sessionId = request.padlHubClaims?.sid;
        if (!tenantId || !userId || !sessionId) {
          return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        }
        const service = 'purpose' in body ? playerIdentityService : phoneSubjectLinkService;
        if (!service) throw new AuthServiceError('AUTH_SUBJECT_LINK_DISABLED');
        return reply.status(202).send(
          await service.start({
            actor: { tenantId, tenantKey, userId, sessionId, audience: 'client' },
            phone: body.phone,
            idempotencyKey: idempotencyKey(request),
            correlationId: request.id,
          }),
        );
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/identity-subject-link/challenges/:challengeId/verify',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          groupId: 'auth-subject-link-verify',
          keyGenerator: (request) => protectedRateKey(request, config, 'verify'),
        },
      },
      preHandler: [...authenticatedPreHandlers, requireAuthIdempotency],
    },
    async (request, reply) => {
      preventCredentialCaching(reply);
      if (!hasRequiredAllowedBrowserOrigin(request, config)) {
        return sendApiError(
          request,
          reply,
          403,
          'AUTH_ORIGIN_REJECTED',
          'Недопустимый источник запроса.',
        );
      }
      if (request.headers['x-session-intent'] !== 'identity-subject-link-verify') {
        return sendApiError(request, reply, 400, 'SESSION_INTENT_REQUIRED', 'Некорректный запрос.');
      }
      try {
        const { tenantKey, challengeId } = verifyParamsSchema.parse(request.params);
        const body = subjectLinkVerifyBodySchema.parse(request.body);
        const tenantId = request.tenantId;
        const userId = request.padlHubClaims?.sub;
        const sessionId = request.padlHubClaims?.sid;
        if (!tenantId || !userId || !sessionId) {
          return sendApiError(request, reply, 401, 'AUTH_REQUIRED', 'Требуется авторизация.');
        }
        const service = 'purpose' in body ? playerIdentityService : phoneSubjectLinkService;
        if (!service) throw new AuthServiceError('AUTH_SUBJECT_LINK_DISABLED');
        return reply.send(
          await service.verify({
            ...('purpose' in body ? { phone: body.phone } : {}),
            actor: { tenantId, tenantKey, userId, sessionId, audience: 'client' },
            challengeId,
            code: body.code,
            idempotencyKey: idempotencyKey(request),
            correlationId: request.id,
          }),
        );
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/password/login',
    {
      bodyLimit: 4096,
      errorHandler: (error, request, reply) => {
        if (error.code === 'RATE_LIMIT_EXCEEDED') {
          sendApiError(
            request,
            reply,
            429,
            'RATE_LIMIT_EXCEEDED',
            'Слишком много запросов. Повторите позже.',
          );
          return;
        }
        app.errorHandler(error, request, reply);
      },
      onSend: (_request, reply, payload, done) => {
        reply.header('Cache-Control', 'private, no-store');
        done(null, payload);
      },
      onRequest: async (_request, reply) => {
        preventCredentialCaching(reply);
      },
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
          groupId: 'auth-password',
          keyGenerator: (request) => protectedRateKey(request, config, 'password'),
        },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      preventCredentialCaching(reply);
      try {
        if (!isAllowedBrowserOrigin(request, config))
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса не разрешён.',
          );
        if (request.headers['x-session-intent'] !== 'password-login')
          return sendApiError(
            request,
            reply,
            400,
            'SESSION_INTENT_REQUIRED',
            'Некорректный запрос.',
          );
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = passwordLoginBodySchema.parse(request.body);
        // This is exclusively a consumer method. A platform header never selects staff audience.
        const session = await authService.loginWithPassword({
          ...body,
          tenantKey,
          clientIp: request.ip,
          correlationId: request.id,
          idempotencyKey: idempotencyKey(request),
        });
        setRefreshCookie(reply, config, tenantKey, session);
        return reply.send(
          publicSession(session, await resolveRuntimeCapabilities(session, tenantKey)),
        );
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/challenges',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
          groupId: 'auth-challenge',
          keyGenerator: (request) => protectedRateKey(request, config, 'challenge'),
        },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = challengeBodySchema.parse(request.body);
        const challenge = await authService.startPhoneChallenge({
          tenantKey,
          phone: body.phone,
          correlationId: request.id,
          idempotencyKey: idempotencyKey(request),
          accessAudience: accessAudience(request),
        });
        return reply.status(202).send(challenge);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/challenges/:challengeId/verify',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          groupId: 'auth-verify',
          keyGenerator: (request) => protectedRateKey(request, config, 'verify'),
        },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        const { tenantKey, challengeId } = verifyParamsSchema.parse(request.params);
        const body = verifyBodySchema.parse(request.body);
        const session = await authService.verifyPhoneChallenge({
          tenantKey,
          challengeId,
          code: body.code,
          correlationId: request.id,
          idempotencyKey: idempotencyKey(request),
          accessAudience: accessAudience(request),
          ...(body.acceptance ? { acceptance: body.acceptance } : {}),
        });
        setRefreshCookie(reply, config, tenantKey, session);
        preventCredentialCaching(reply);
        return reply.send(
          publicSession(session, await resolveRuntimeCapabilities(session, tenantKey)),
        );
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/session/refresh',
    { preHandler: requireAuthIdempotency },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        if (!isAllowedBrowserOrigin(request, config)) {
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса запрещён.',
          );
        }
        if (request.headers['x-session-intent'] !== 'refresh') {
          return sendApiError(
            request,
            reply,
            400,
            'SESSION_INTENT_REQUIRED',
            'Некорректный запрос.',
          );
        }
        const token = request.cookies[REFRESH_COOKIE_NAME];
        if (!token) throw new AuthServiceError('AUTH_SESSION_REVOKED');
        const session = await authService.refreshSession(
          tenantKey,
          token,
          request.id,
          idempotencyKey(request),
          accessAudience(request),
        );
        setRefreshCookie(reply, config, tenantKey, session);
        preventCredentialCaching(reply);
        return reply.send(
          publicSession(session, await resolveRuntimeCapabilities(session, tenantKey)),
        );
      } catch (error) {
        if (
          !(error instanceof AuthServiceError) ||
          (error.code !== 'AUTH_REFRESH_RACE' && error.code !== 'AUTH_ADMIN_ACCESS_DENIED')
        ) {
          clearRefreshCookie(
            reply,
            config,
            String((request.params as { tenantKey?: string }).tenantKey),
          );
        }
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.delete(
    '/user/api/v1/:tenantKey/auth/session',
    { preHandler: requireAuthIdempotency },
    async (request, reply) => {
      try {
        const { tenantKey } = paramsSchema.parse(request.params);
        if (!isAllowedBrowserOrigin(request, config)) {
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса запрещён.',
          );
        }
        if (request.headers['x-session-intent'] !== 'logout') {
          return sendApiError(
            request,
            reply,
            400,
            'SESSION_INTENT_REQUIRED',
            'Некорректный запрос.',
          );
        }
        const token = request.cookies[REFRESH_COOKIE_NAME];
        if (token) {
          await authService.revokeSession(
            tenantKey,
            token,
            request.id,
            request.headers['x-app-platform'] !== 'cup-admin',
          );
        }
        clearRefreshCookie(reply, config, tenantKey);
        return reply.status(204).send();
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/bot/attempts',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: { max: 10, timeWindow: '1 minute', groupId: 'auth-bot-start' },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        if (!isAllowedBrowserOrigin(request, config)) {
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса запрещён.',
          );
        }
        const { tenantKey } = paramsSchema.parse(request.params);
        const body = botAuthStartBodySchema.parse(request.body);
        const started = await authService.startBotAuthAttempt({
          tenantKey,
          ...(body.phoneE164 ? { phoneE164: body.phoneE164 } : {}),
          provider: body.provider,
          publicOfferAccepted: body.acceptance.publicOfferAccepted,
          personalDataPolicyAccepted: body.acceptance.personalDataPolicyAccepted,
          idempotencyKey: idempotencyKey(request),
          correlationId: request.id,
        });
        const { browserSecret, ...response } = started;
        setBotAuthCookie(reply, config, tenantKey, browserSecret);
        preventCredentialCaching(reply);
        return reply.send(response);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.get(
    '/user/api/v1/:tenantKey/auth/bot/attempts/:attemptId',
    {
      config: {
        rateLimit: { max: 180, timeWindow: '1 minute', groupId: 'auth-bot-status' },
      },
    },
    async (request, reply) => {
      try {
        const { tenantKey, attemptId } = botAuthAttemptParamsSchema.parse(request.params);
        const browserSecret = request.cookies[BOT_AUTH_COOKIE_NAME];
        if (!browserSecret) throw new AuthServiceError('AUTH_CODE_EXPIRED');
        const status = await authService.getBotAuthAttemptStatus({
          tenantKey,
          attemptId,
          browserSecret,
        });
        preventCredentialCaching(reply);
        if (status.state === 'EXPIRED') {
          clearBotAuthCookie(reply, config, tenantKey);
        }
        return reply.send(status);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/bot/attempts/:attemptId/complete',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: { max: 30, timeWindow: '1 minute', groupId: 'auth-bot-complete' },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        if (!isAllowedBrowserOrigin(request, config)) {
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса запрещён.',
          );
        }
        const { tenantKey, attemptId } = botAuthAttemptParamsSchema.parse(request.params);
        const browserSecret = request.cookies[BOT_AUTH_COOKIE_NAME];
        if (!browserSecret) throw new AuthServiceError('AUTH_CODE_EXPIRED');
        const body = botAuthCompletionBodySchema.parse(request.body ?? {});
        const session = await authService.completeBotAuthAttempt({
          tenantKey,
          attemptId,
          browserSecret,
          idempotencyKey: idempotencyKey(request),
          correlationId: request.id,
          ...body,
        });
        clearBotAuthCookie(reply, config, tenantKey);
        setRefreshCookie(reply, config, tenantKey, session);
        preventCredentialCaching(reply);
        return reply.send(
          publicSession(session, await resolveRuntimeCapabilities(session, tenantKey)),
        );
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/user/api/v1/:tenantKey/auth/bot/attempts/:attemptId/cancel',
    {
      config: {
        rateLimit: { max: 30, timeWindow: '1 minute', groupId: 'auth-bot-cancel' },
      },
      preHandler: requireAuthIdempotency,
    },
    async (request, reply) => {
      try {
        if (!isAllowedBrowserOrigin(request, config)) {
          return sendApiError(
            request,
            reply,
            403,
            'ORIGIN_NOT_ALLOWED',
            'Источник запроса запрещён.',
          );
        }
        const { tenantKey, attemptId } = botAuthAttemptParamsSchema.parse(request.params);
        const browserSecret = request.cookies[BOT_AUTH_COOKIE_NAME];
        if (browserSecret) {
          await authService.cancelBotAuthAttempt({ tenantKey, attemptId, browserSecret });
        }
        clearBotAuthCookie(reply, config, tenantKey);
        preventCredentialCaching(reply);
        return reply.status(204).send();
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/lk/integrations/v1/auth/bot-attempts/:attemptId/presence',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: { max: 300, timeWindow: '1 minute', groupId: 'auth-bot-integration' },
      },
    },
    async (request, reply) => {
      if (!hasValidBotAuthIntegrationToken(request, config)) {
        return sendApiError(request, reply, 403, 'BOT_AUTH_INTEGRATION_FORBIDDEN', 'Нет доступа.');
      }
      try {
        const { attemptId } = botAuthIntegrationParamsSchema.parse(request.params);
        const body = botAuthIntegrationPresenceBodySchema.parse(request.body);
        const result = await authService.verifyBotAuthPresence({
          tenantKey: body.tenantKey,
          attemptId,
          provider: body.provider,
          providerSubject: body.providerSubject,
          presenceCode: body.presenceCode,
          correlationId: request.id,
          ...(body.providerChatId ? { providerChatId: body.providerChatId } : {}),
          ...(body.providerDisplayName ? { providerDisplayName: body.providerDisplayName } : {}),
        });
        preventCredentialCaching(reply);
        return reply.send(result);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );

  app.post(
    '/lk/integrations/v1/auth/bot-attempts/:attemptId/phone',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: { max: 300, timeWindow: '1 minute', groupId: 'auth-bot-integration' },
      },
    },
    async (request, reply) => {
      if (!hasValidBotAuthIntegrationToken(request, config)) {
        return sendApiError(request, reply, 403, 'BOT_AUTH_INTEGRATION_FORBIDDEN', 'Нет доступа.');
      }
      try {
        const { attemptId } = botAuthIntegrationParamsSchema.parse(request.params);
        const body = botAuthIntegrationPhoneBodySchema.parse(request.body);
        const result = await authService.confirmBotAuthPhone({
          tenantKey: body.tenantKey,
          attemptId,
          provider: body.provider,
          providerSubject: body.providerSubject,
          phoneE164: body.phoneE164,
          correlationId: request.id,
          ...(body.providerDisplayName ? { providerDisplayName: body.providerDisplayName } : {}),
        });
        preventCredentialCaching(reply);
        return reply.send(result);
      } catch (error) {
        return handleAuthError(error, request, reply);
      }
    },
  );
}
