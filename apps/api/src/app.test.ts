import { createHash } from 'node:crypto';

import { loadConfig } from '@phub/config';
import type {
  ProfileFriendshipRepository,
  ProfileLevelHistoryRepository,
  ProfilePrivacyRepository,
} from '@phub/database';
import { DEFAULT_PROFILE_PRIVACY_SETTINGS } from '@phub/domain';
import { buildHomeBase } from '@phub/home-projection';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { requireIdempotencyKey, sanitizeRequestLogUrl } from './app.js';
import type { UserVivaAdminSource } from './admin/user-viva-admin-routes.js';
import { buildAppWithActiveSession as buildApp } from './testing/build-test-app.js';
import { AuthServiceError } from './auth/auth-service.js';
import { buildMockHomeDashboard } from './home/home-dashboard.js';

const config = loadConfig({
  APP_ENV: 'ci',
  DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
  JWT_ISSUER: 'phub-identity',
  JWT_AUDIENCE: 'phub-api',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
});

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';

function fakePool(): Pool {
  return {
    query: (text: string) => {
      if (text.includes('select 1 as ready')) return Promise.resolve({ rows: [{ ready: 1 }] });
      if (text.includes('identity.tenants')) return Promise.resolve({ rows: [{ id: tenantId }] });
      return Promise.reject(new Error(`Unexpected query: ${text}`));
    },
  } as unknown as Pool;
}

async function accessToken(
  tenants: readonly string[] = [tenantId],
  permissions: readonly string[] = ['profile.read'],
): Promise<string> {
  return new SignJWT({
    tenants,
    roles: ['client'],
    permissions,
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject('49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('health endpoints', () => {
  it('answers 429 RATE_LIMIT_EXCEEDED, not 500, once the request limit is exhausted', async () => {
    const app = await buildApp({ config, logger: createLogger('api-test', 'silent') });
    apps.push(app);
    const statuses: number[] = [];
    let limited: Awaited<ReturnType<typeof app.inject>> | undefined;
    for (let index = 0; index < 125 && !limited; index += 1) {
      const response = await app.inject({ method: 'GET', url: '/health/live' });
      statuses.push(response.statusCode);
      if (response.statusCode !== 200) limited = response;
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(120);
    expect(limited?.statusCode).toBe(429);
    expect(limited?.json()).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED' });
    expect(limited?.headers['retry-after']).toBeDefined();
  });

  it('allows CUP preflight for state-changing admin methods', async () => {
    const app = await buildApp({
      config: { ...config, CORS_ORIGINS: 'http://127.0.0.1:3001' },
      logger: createLogger('api-test', 'silent'),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/admin/api/v1/local-padel/gift-certificate-catalog/draft',
      headers: {
        origin: 'http://127.0.0.1:3001',
        'access-control-request-method': 'PUT',
        'access-control-request-headers':
          'authorization,content-type,idempotency-key,x-app-platform,x-app-version,x-correlation-id',
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3001');
    expect(response.headers['access-control-allow-methods']).toContain('PUT');
  });

  it('allows the browser profile-photo grant header in cross-origin preflight', async () => {
    const app = await buildApp({
      config: { ...config, CORS_ORIGINS: 'https://app.padlhub.test' },
      logger: createLogger('api-test', 'silent'),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/user/api/v1/local-padel/profile/photo',
      headers: {
        origin: 'https://app.padlhub.test',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,idempotency-key,x-profile-photo-grant',
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('https://app.padlhub.test');
    expect(response.headers['access-control-allow-headers']?.toLowerCase()).toContain(
      'x-profile-photo-grant',
    );
  });

  it('removes OAuth and other query parameters from request logs', () => {
    expect(
      sanitizeRequestLogUrl(
        '/user/api/v1/local-padel/auth/viva/callback?state=secret&code=one-time-code',
      ),
    ).toBe('/user/api/v1/local-padel/auth/viva/callback');
    expect(sanitizeRequestLogUrl('/health/ready')).toBe('/health/ready');
  });

  it('returns liveness and propagates a correlation ID', async () => {
    const app = await buildApp({ config, logger: createLogger('api-test', 'silent') });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-correlation-id': 'test-correlation-123' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-correlation-id']).toBe('test-correlation-123');
    expect(response.json()).toMatchObject({ status: 'ok', service: 'phub-api' });
  });

  it('does not claim readiness without its database dependency', async () => {
    const app = await buildApp({ config, logger: createLogger('api-test', 'silent') });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
  });

  it('reports readiness when PostgreSQL responds', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
  });

  it('exposes an explicitly supplied local contour attestation on readiness', async () => {
    const runtimeContourAttestation = {
      database: 'a'.repeat(64),
      redis: 'b'.repeat(64),
    };
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      runtimeContourAttestation,
    });
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ runtimeContour: runtimeContourAttestation });
  });

  it('keeps legacy community detail default-off and serves it only with flag and service', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    const token = await accessToken();
    const url = `/user/api/v1/local-padel/community-views/${communityId}`;
    const disabled = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(disabled);

    expect(
      (
        await disabled.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(503);

    const enabled = await buildApp({
      config: loadConfig({
        APP_ENV: 'ci',
        DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
        REDIS_URL: 'redis://localhost:6379',
        RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
        JWT_ISSUER: config.JWT_ISSUER,
        JWT_AUDIENCE: config.JWT_AUDIENCE,
        JWT_ACCESS_SECRET: config.JWT_ACCESS_SECRET,
        JWT_REFRESH_SECRET: config.JWT_REFRESH_SECRET,
        COMMUNITIES_READ_MODE: 'legacy',
        COMMUNITY_LEGACY_READ_DETAIL_ENABLED: 'true',
      }),
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      communityReadExperienceService: {
        getDetail: vi.fn().mockResolvedValue({
          id: communityId,
          title: 'Padel Friends',
          logoUrl: null,
          isVerified: true,
          description: null,
          memberCount: 42,
          readOnly: true,
        }),
        getFeed: vi.fn(),
        getChat: vi.fn(),
        getRating: vi.fn(),
      },
    });
    apps.push(enabled);

    expect(
      (
        await enabled.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('retries Community media object-store readiness after a transient failure', async () => {
    const checkReady = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('s3 unavailable'))
      .mockResolvedValue(undefined);
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      communityMediaObjectStore: { checkReady } as never,
    });
    apps.push(app);

    const unavailable = await app.inject({ method: 'GET', url: '/health/ready' });
    const recovered = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(unavailable.statusCode).toBe(503);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toMatchObject({
      status: 'ready',
      database: true,
      communityMedia: true,
    });
    expect(checkReady).toHaveBeenCalledTimes(2);
  });

  it('requires a PadlHub token before tenant resolution', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/user/api/v1/local-padel/context' });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('resolves tenant context only from matching PadlHub claims', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/context',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      tenantId,
      roles: ['client'],
      runtimeCapabilities: {
        communityDirectInvites: false,
        communityRealtime: false,
      },
    });
  });

  it('reports runtime capability only when the corresponding server runtime is wired', async () => {
    const app = await buildApp({
      config: {
        ...config,
        COMMUNITY_INVITES_ENABLED: true,
        COMMUNITIES_REALTIME_ENABLED: true,
      },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      communityDirectInviteService: {} as never,
      realtimeAuthorizationRepository: {} as never,
      realtimeTicketIssuer: {} as never,
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/context',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      runtimeCapabilities: {
        communityDirectInvites: true,
        communityRealtime: true,
      },
    });
  });

  it.each(['STANDARD', 'LOCAL_PADEL_WEB'] as const)(
    'returns the effective server-owned routing plan for the authenticated client (%s)',
    async (scope) => {
      const app = await buildApp({
        config: { ...config, VIVA_DIRECT_READ_ENABLED: true, VIVA_DIRECT_READ_SCOPE: scope },
        logger: createLogger('api-test', 'silent'),
        pool: fakePool(),
        clientRoutingPlanRepository: {
          get: () =>
            Promise.resolve({
              mode: 'MIXED_END_USER_READS',
              revision: '3',
              validForSeconds: 60,
              directOperations: ['profile.read'],
              providerTenantKey: 'iSkq6G',
              delegationReady: true,
            }),
        },
      });
      apps.push(app);
      const response = await app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/routing-plan',
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'x-app-platform': 'web',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('private, max-age=30');
      expect(response.json()).toMatchObject({
        revision: '3',
        mode: 'MIXED_END_USER_READS',
        directViva: {
          providerTenantKey: 'iSkq6G',
          allowedRequestHeaders: ['Authorization'],
        },
      });
    },
  );

  it('accepts only redacted direct Viva outcome metrics', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/routing-outcomes',
      headers: { authorization: `Bearer ${await accessToken()}` },
      payload: {
        operation: 'profile.read',
        routingRevision: '7',
        outcome: 'UNAVAILABLE',
        statusClass: '5xx',
        durationMs: 812,
      },
    });
    expect(response.statusCode).toBe(204);
    const mediaResponse = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/routing-outcomes',
      headers: { authorization: `Bearer ${await accessToken()}` },
      payload: {
        operation: 'profile.photo.sync',
        routingRevision: '7',
        outcome: 'SUCCESS',
        statusClass: '2xx',
        durationMs: 203,
      },
    });
    expect(mediaResponse.statusCode).toBe(204);
  });

  it('fails closed for administrative clients even when the tenant is mixed', async () => {
    const app = await buildApp({
      config: { ...config, VIVA_DIRECT_READ_ENABLED: true },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      clientRoutingPlanRepository: {
        get: () =>
          Promise.resolve({
            mode: 'MIXED_END_USER_READS',
            revision: '3',
            validForSeconds: 60,
            directOperations: ['profile.read'],
            providerTenantKey: 'iSkq6G',
            delegationReady: true,
          }),
      },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/routing-plan',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'x-app-platform': 'cup-admin',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: 'PADLHUB_ONLY' });
    expect(response.json()).not.toHaveProperty('directViva');
  });

  it('stops delegated Viva token issuance when the effective plan is PadlHub-only', async () => {
    const issueVivaAccessToken = vi.fn().mockResolvedValue({
      accessToken: 'must-not-be-issued',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      authService: { issueVivaAccessToken } as never,
      clientRoutingPlanRepository: {
        get: () =>
          Promise.resolve({
            mode: 'PADLHUB_ONLY',
            revision: '4',
            validForSeconds: 60,
            directOperations: [],
            delegationReady: true,
          }),
      },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/auth/viva/access',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'x-app-platform': 'web',
        'idempotency-key': 'viva-access-disabled-test-0001',
      },
      payload: {},
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'DIRECT_VIVA_DISABLED' });
    expect(issueVivaAccessToken).not.toHaveBeenCalled();
  });

  it('lets the auth service report delegation recovery under an enabled direct policy', async () => {
    const issueVivaAccessToken = vi
      .fn()
      .mockRejectedValue(new AuthServiceError('VIVA_REAUTH_REQUIRED'));
    const directConfig = loadConfig({
      APP_ENV: 'ci',
      DATABASE_URL: 'postgresql://phub:test@localhost:5432/phub',
      REDIS_URL: 'redis://localhost:6379',
      RABBITMQ_URL: 'amqp://phub:test@localhost:5672',
      JWT_ISSUER: config.JWT_ISSUER,
      JWT_AUDIENCE: config.JWT_AUDIENCE,
      JWT_ACCESS_SECRET: config.JWT_ACCESS_SECRET,
      JWT_REFRESH_SECRET: config.JWT_REFRESH_SECRET,
      VIVA_MODE: 'sandbox',
      VIVA_DIRECT_READ_ENABLED: 'true',
      VIVA_OAUTH_ENABLED: 'true',
      VIVA_OAUTH_REDIRECT_URI:
        'https://api.example.test/user/api/v1/local-padel/auth/viva/callback',
      VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
      VIVA_DELEGATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    });
    const app = await buildApp({
      config: directConfig,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      authService: { issueVivaAccessToken } as never,
      clientRoutingPlanRepository: {
        get: () =>
          Promise.resolve({
            mode: 'MIXED_END_USER_READS',
            revision: '5',
            validForSeconds: 60,
            directOperations: ['profile.read'],
            providerTenantKey: 'iSkq6G',
            delegationReady: false,
          }),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/auth/viva/access',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'x-app-platform': 'web',
        'idempotency-key': 'viva-access-recovery-test-0001',
      },
      payload: {},
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'VIVA_REAUTH_REQUIRED' });
    expect(issueVivaAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca' }),
    );
  });

  it.each(['STANDARD', 'LOCAL_PADEL_WEB'] as const)(
    'returns the current PadlHub WebP mapping with delegated Viva access (%s)',
    async (scope) => {
      const issueVivaAccessToken = vi.fn().mockResolvedValue({
        accessToken: 'short-lived-viva-access-token',
        expiresAt: '2099-01-01T00:00:00.000Z',
        profilePhotoGrant: 'short-lived-profile-photo-grant',
      });
      const getPhotoDeliveryState = vi.fn().mockResolvedValue({
        deliveryId: '33333333-3333-4333-8333-333333333333',
        syncedAt: '2026-08-15T08:00:00.000Z',
      });
      const app = await buildApp({
        config: {
          ...config,
          VIVA_MODE: 'sandbox',
          VIVA_DIRECT_READ_ENABLED: true,
          VIVA_DIRECT_READ_SCOPE: scope,
          VIVA_OAUTH_ENABLED: true,
        },
        logger: createLogger('api-test', 'silent'),
        pool: fakePool(),
        authService: { issueVivaAccessToken } as never,
        clientRoutingPlanRepository: {
          get: () =>
            Promise.resolve({
              mode: 'MIXED_END_USER_READS',
              revision: '6',
              validForSeconds: 60,
              directOperations: ['profile.read'],
              providerTenantKey: 'iSkq6G',
              delegationReady: true,
            }),
        },
        profilePhotoMediaRepository: {
          getPhotoObjectKey: vi.fn(),
          getPhotoDeliveryIds: vi.fn(),
          getPhotoDeliveryState,
        },
      });
      apps.push(app);

      const response = await app.inject({
        method: 'POST',
        url: '/user/api/v1/local-padel/auth/viva/access',
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'x-app-platform': 'web',
          'idempotency-key': 'viva-access-photo-state-test-0001',
        },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        accessToken: 'short-lived-viva-access-token',
        profilePhoto: {
          avatarUrl: `/public/api/v1/media/profile-photos/${tenantId}/33333333-3333-4333-8333-333333333333`,
          syncedAt: '2026-08-15T08:00:00.000Z',
        },
      });
      expect(getPhotoDeliveryState).toHaveBeenCalledWith(
        tenantId,
        '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      );
    },
  );

  it('omits the Viva handoff from the OAuth redirect when the effective plan is PadlHub-only', async () => {
    const app = await buildApp({
      config: {
        ...config,
        VIVA_OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example.test/',
      },
      logger: createLogger('api-test', 'silent'),
      authService: {
        completeVivaOAuth: () =>
          Promise.resolve({
            accessToken: 'padlhub-access-token',
            tokenType: 'Bearer',
            expiresAt: '2099-01-01T00:00:00.000Z',
            refreshToken: 'padlhub-refresh-token',
            refreshExpiresAt: '2099-02-01T00:00:00.000Z',
            user: {
              id: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
              tenantId,
              displayName: 'Игрок ПадлхАБ',
            },
            roles: ['client'],
            permissions: ['profile.read'],
            vivaHandoffCode: 'one-time-viva-handoff-code',
          }),
      } as never,
      clientRoutingPlanRepository: {
        get: () =>
          Promise.resolve({
            mode: 'PADLHUB_ONLY',
            revision: '4',
            validForSeconds: 60,
            directOperations: [],
            delegationReady: true,
          }),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/auth/viva/callback?state=${'s'.repeat(24)}&code=oauth-code`,
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('https://app.example.test/');
  });

  it('only reads counts for the authenticated owner and isolates failures', async () => {
    const counters = {
      games: 12,
      tournaments: 7,
      historyComplete: true,
      friends: 1,
      communities: 15,
    };
    const get = vi.fn().mockResolvedValue(counters);
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileCountersRepository: { get },
    });
    apps.push(app);
    const owner = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const read = async (route: string, permissions = ['profile.read']) =>
      app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/' + route,
        headers: { authorization: `Bearer ${await accessToken([tenantId], permissions)}` },
      });
    const other = await read('profiles/6a81e965-c508-4321-812c-4be323606a70');
    expect(other.statusCode).toBe(200);
    expect(other.json()).not.toHaveProperty('counters');
    expect((await read('profile', [])).json()).not.toHaveProperty('counters');
    expect(get).not.toHaveBeenCalled();
    for (const route of ['profile', 'profiles/' + owner]) {
      const response = await read(route);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ counters });
      expect(response.headers['cache-control']).toContain('no-store');
    }
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith(tenantId, owner);
    get.mockRejectedValueOnce(new Error('unavailable'));
    const degraded = await read('profile');
    expect(degraded.statusCode).toBe(200);
    expect(degraded.json()).toMatchObject({ userId: owner });
    expect(degraded.json()).not.toHaveProperty('counters');
  });

  it('returns one normalized PadlHub profile aggregate', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      displayName: 'Игрок ПадлхАБ',
      currency: 'RUB',
      level: { assessmentRequired: false },
    });
  });

  it('loads the authenticated owner privacy policy with no-store caching', async () => {
    const settings = {
      ...DEFAULT_PROFILE_PRIVACY_SETTINGS,
      contactPolicy: 'AUTHORIZED' as const,
      chatPolicy: 'NOBODY' as const,
      version: 2,
      updatedAt: '2026-07-17T12:00:00.000Z',
    };
    const get = vi.fn().mockResolvedValue(settings);
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profilePrivacyRepository: { get, update: vi.fn() },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/privacy',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual(settings);
    expect(get).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca');
  });

  it('updates owner privacy through an idempotent optimistic command', async () => {
    const settings = {
      ...DEFAULT_PROFILE_PRIVACY_SETTINGS,
      contactPolicy: 'NOBODY' as const,
      chatPolicy: 'AUTHORIZED' as const,
      version: 3,
      updatedAt: '2026-07-17T12:01:00.000Z',
    };
    const update = vi.fn<ProfilePrivacyRepository['update']>().mockResolvedValue({
      outcome: 'applied' as const,
      settings,
      replayed: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profilePrivacyRepository: { get: vi.fn(), update },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/profile/privacy',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'idempotency-key': 'profile-privacy-api-test-0001',
        'x-correlation-id': 'profile-privacy-correlation-0001',
      },
      payload: {
        expectedVersion: 2,
        contactPolicy: 'NOBODY',
        chatPolicy: 'AUTHORIZED',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-idempotent-replayed']).toBe('false');
    expect(response.json()).toEqual(settings);
    const updateInput = update.mock.calls[0]?.[0];
    expect(updateInput).toMatchObject({
      tenantId,
      userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      actorUserId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      idempotencyKey: 'profile-privacy-api-test-0001',
      correlationId: 'profile-privacy-correlation-0001',
      expectedVersion: 2,
      contactPolicy: 'NOBODY',
      chatPolicy: 'AUTHORIZED',
    });
    expect(updateInput?.requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('binds the private directory and game messages to the active principal and permissions', async () => {
    const directory = vi.fn().mockResolvedValue({ items: [] });
    const gamesForFriend = vi.fn().mockResolvedValue([]);
    const act = vi
      .fn()
      .mockResolvedValueOnce({ status: 'SENT', replayed: true })
      .mockResolvedValue(null);
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        directory,
        act,
        gamesForFriend,
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const root = '/user/api/v1/local-padel/profile/';
    const url = root + 'friend-directory';
    const headers = { authorization: 'Bearer ' + (await accessToken()) };
    const actor = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const recipient = '6a81e965-c508-4321-812c-4be323606a70';
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url: url + '?actor=' + recipient, headers })).statusCode).toBe(400);
    expect((await app.inject({ url: url + '?tab=players&search=x', headers })).statusCode).toBe(
      400,
    );
    expect(directory).not.toHaveBeenCalled();
    expect((await app.inject({ url, headers })).headers['cache-control']).toBe('no-store');
    expect(directory).toHaveBeenCalledWith(
      tenantId,
      actor,
      { tab: 'friends', sort: 'games' },
      false,
    );
    const games = root + 'friends/' + recipient + '/games';
    expect((await app.inject({ url: games, headers })).statusCode).toBe(403);
    const payload = { action: 'SEND', recipient, id: '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91' };
    const command = { method: 'POST' as const, url: root + 'friend-actions', payload };
    const key = 'profile-friend-message-test-0001';
    expect(
      (await app.inject({ ...command, headers: { ...headers, 'idempotency-key': key } }))
        .statusCode,
    ).toBe(403);
    const allowed = {
      authorization: 'Bearer ' + (await accessToken([tenantId], ['profile.read', 'games.play'])),
      'idempotency-key': key,
    };
    expect((await app.inject({ url: games, headers: allowed })).statusCode).toBe(200);
    expect(gamesForFriend).toHaveBeenCalledWith(tenantId, actor, recipient);
    expect(
      (
        await app.inject({
          ...command,
          headers: allowed,
          payload: { ...payload, actor: recipient },
        })
      ).statusCode,
    ).toBe(400);
    expect(act).not.toHaveBeenCalled();
    const response = await app.inject({ ...command, headers: allowed });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-idempotent-replayed']).toBe('true');
    expect(response.json()).toEqual({ status: 'SENT' });
    expect(act).toHaveBeenCalledWith(expect.objectContaining({ ...payload, key, actor, tenantId }));
    expect((await app.inject({ ...command, headers: allowed })).statusCode).toBe(409);
  });

  it('lists friends from the authenticated LOCAL_ONLY profile aggregate', async () => {
    const list = vi.fn<ProfileFriendshipRepository['list']>().mockResolvedValue({
      items: [
        {
          userId: '6a81e965-c508-4321-812c-4be323606a70',
          displayName: 'Мария Соколова',
          avatarUrl: null,
          levelLabel: 'C',
          addedAt: '2026-07-26T10:00:00.000Z',
          route: '/profile/6a81e965-c508-4321-812c-4be323606a70',
        },
      ],
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list,
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/friends?limit=4',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      items: [{ displayName: 'Мария Соколова', levelLabel: 'C' }],
    });
    expect(list).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', 4);
  });

  it('limits rating changes to the authenticated owner and keeps a failed read private', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [], nextCursor: null })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('private-source'));
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      levelChanges: { list },
    });
    apps.push(app);
    const url = '/user/api/v1/local-padel/profile/level-history/changes';
    const headers = { authorization: 'Bearer ' + (await accessToken()) };
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url,
          headers: { authorization: 'Bearer ' + (await accessToken([tenantId], [])) },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url, headers: { authorization: 'Bearer ' + (await accessToken([])) } }))
        .statusCode,
    ).not.toBe(200);
    for (const suffix of [
      '?limit=100',
      '?userId=other',
      '?cursor=abc',
      '?cursor=' + 'a'.repeat(513),
    ])
      expect((await app.inject({ url: url + suffix, headers })).statusCode).toBe(400);
    expect(list).not.toHaveBeenCalled();
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(list).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', undefined);
    expect((await app.inject({ url, headers })).json()).toMatchObject({
      status: 'UNLINKED',
      items: [],
      nextCursor: null,
    });
    const failed = await app.inject({ url, headers });
    expect(failed.statusCode).toBe(503);
    expect(failed.body).not.toContain('private-source');
  });

  it('returns chronological level history for the authenticated profile', async () => {
    const list = vi.fn<ProfileLevelHistoryRepository['list']>().mockResolvedValue({
      userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      items: [
        {
          changedAt: '2026-05-10T09:00:00.000Z',
          levelLabel: 'D+',
          levelValue: 2.75,
        },
        {
          changedAt: '2026-07-20T12:00:00.000Z',
          levelLabel: 'C',
          levelValue: 3.1,
        },
      ],
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileLevelHistoryRepository: { list },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/level-history?limit=100',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(
      'private, max-age=15, stale-while-revalidate=45',
    );
    expect(response.json()).toMatchObject({
      items: [{ levelLabel: 'D+' }, { levelLabel: 'C' }],
    });
    expect(list).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', 100);
  });

  it('sends a friend request through an audited idempotent command route', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const friendship = {
      userId: targetUserId,
      status: 'PENDING_OUTGOING' as const,
      createdAt: '2026-07-26T10:00:00.000Z',
      requestId: '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91',
    };
    const request = vi.fn<ProfileFriendshipRepository['request']>().mockResolvedValue({
      outcome: 'applied',
      friendship,
      replayed: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request,
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/profile/friends/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'idempotency-key': 'profile-friend-add-test-0001',
        'x-correlation-id': 'profile-friend-correlation-0001',
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-idempotent-replayed']).toBe('false');
    expect(response.json()).toEqual(friendship);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      tenantId,
      actorUserId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      targetUserId,
      idempotencyKey: 'profile-friend-add-test-0001',
      correlationId: 'profile-friend-correlation-0001',
    });
    expect(request.mock.calls[0]?.[0].requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('removes the authenticated actor pair and enforces the command boundary', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const friendship = {
      userId: targetUserId,
      status: 'NONE' as const,
      createdAt: null,
      requestId: null,
    };
    const remove = vi
      .fn<ProfileFriendshipRepository['remove']>()
      .mockResolvedValue({ outcome: 'applied', friendship, replayed: false });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        get: vi.fn(),
        list: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
        remove,
      },
    });
    apps.push(app);
    const url = `/user/api/v1/local-padel/profile/friends/${targetUserId}`;
    const headers = {
      authorization: `Bearer ${await accessToken()}`,
      'idempotency-key': 'remove-friend-test-0001',
    };
    const payload = { expectedCreatedAt: '2026-09-17T10:00:00.000Z' };
    const response = await app.inject({ method: 'DELETE', url, headers, payload });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(friendship);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(remove).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
        targetUserId,
        ...payload,
        requestHash: createHash('sha256')
          .update(`REMOVE:${targetUserId}:${payload.expectedCreatedAt}`)
          .digest('hex'),
      }),
    );
    remove.mockClear();
    const invalid = [
      await app.inject({ method: 'DELETE', url, payload }),
      await app.inject({
        method: 'DELETE',
        url,
        payload,
        headers: { ...headers, authorization: `Bearer ${await accessToken([tenantId], [])}` },
      }),
      await app.inject({
        method: 'DELETE',
        url,
        payload,
        headers: {
          ...headers,
          authorization: `Bearer ${await accessToken(['11111111-1111-4111-8111-111111111111'])}`,
        },
      }),
      await app.inject({
        method: 'DELETE',
        url,
        payload,
        headers: { authorization: headers.authorization },
      }),
      await app.inject({
        method: 'DELETE',
        url,
        headers,
        payload: { ...payload, actorUserId: targetUserId },
      }),
      await app.inject({ method: 'DELETE', url, headers, payload: {} }),
      await app.inject({
        method: 'DELETE',
        url: url.replace(targetUserId, 'invalid'),
        headers,
        payload,
      }),
    ];
    expect(invalid.map((value) => value.statusCode)).toEqual([401, 403, 403, 400, 400, 400, 400]);
    expect(remove).not.toHaveBeenCalled();
    for (const [outcome, status, code] of [
      ['not_found', 404, 'PROFILE_FRIENDSHIP_NOT_FOUND'],
      ['friendship_changed', 409, 'PROFILE_FRIENDSHIP_CHANGED'],
      ['idempotency_conflict', 409, 'IDEMPOTENCY_KEY_REUSED'],
    ] as const) {
      remove.mockResolvedValueOnce({ outcome });
      const error = await app.inject({ method: 'DELETE', url, headers, payload });
      expect(error.statusCode).toBe(status);
      expect(error.json<{ code: string }>().code).toBe(code);
    }
    remove.mockResolvedValueOnce({ outcome: 'applied', friendship, replayed: true });
    const replay = await app.inject({ method: 'DELETE', url, headers, payload });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-idempotent-replayed']).toBe('true');
  });

  it('refuses a friend request to an account that never signed in', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const request = vi
      .fn<ProfileFriendshipRepository['request']>()
      .mockResolvedValue({ outcome: 'target_unreachable' });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        list: vi.fn(),
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request,
        respond: vi.fn(),
        remove: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/profile/friends/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'idempotency-key': 'profile-friend-unreachable-test-0001',
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'PROFILE_FRIEND_TARGET_UNREACHABLE' });
  });

  it('reports a deferred friend request for an imported player whose association is known', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const request = vi.fn<ProfileFriendshipRepository['request']>().mockResolvedValue({
      outcome: 'applied',
      friendship: {
        userId: targetUserId,
        status: 'PENDING_DEFERRED',
        createdAt: '2026-09-18T09:00:00.000Z',
        requestId: null,
      },
      replayed: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        list: vi.fn(),
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request,
        respond: vi.fn(),
        remove: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/profile/friends/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'idempotency-key': 'profile-friend-deferred-test-0001',
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-idempotent-replayed']).toBe('false');
    expect(response.json()).toMatchObject({
      userId: targetUserId,
      status: 'PENDING_DEFERRED',
      requestId: null,
    });
  });

  it('lists incoming friend requests for the notifications feed', async () => {
    const listIncoming = vi.fn<ProfileFriendshipRepository['listIncoming']>().mockResolvedValue({
      items: [
        {
          requestId: '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91',
          userId: '6a81e965-c508-4321-812c-4be323606a70',
          displayName: 'Мария Соколова',
          avatarUrl: null,
          levelLabel: 'C',
          createdAt: '2026-07-26T10:00:00.000Z',
          route: '/profile/6a81e965-c508-4321-812c-4be323606a70',
        },
      ],
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        listIncoming,
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/friend-requests?limit=4',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      items: [{ displayName: 'Мария Соколова', requestId: '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91' }],
    });
    expect(listIncoming).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', 4);
  });

  it('lists outgoing friend requests for the requester without accept or decline actions', async () => {
    const listOutgoing = vi.fn<ProfileFriendshipRepository['listOutgoing']>().mockResolvedValue({
      items: [
        {
          requestId: 'd0a3bd8e-1d4a-4d3a-9d21-2a1a8f9c4b77',
          userId: 'b7f0d3a2-5c6e-4c1f-9a0e-1d2c3b4a5f60',
          displayName: 'Пётр Волков',
          avatarUrl: null,
          levelLabel: 'B',
          createdAt: '2026-07-25T10:00:00.000Z',
          route: '/profile/b7f0d3a2-5c6e-4c1f-9a0e-1d2c3b4a5f60',
        },
      ],
    });
    const listIncoming = vi.fn<ProfileFriendshipRepository['listIncoming']>();
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        listIncoming,
        listOutgoing,
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/friend-requests?limit=4&direction=outgoing',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      items: [{ displayName: 'Пётр Волков', requestId: 'd0a3bd8e-1d4a-4d3a-9d21-2a1a8f9c4b77' }],
    });
    expect(listOutgoing).toHaveBeenCalledWith(tenantId, '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', 4);
    expect(listIncoming).not.toHaveBeenCalled();
  });

  it('rejects an unknown friend request direction instead of silently listing incoming', async () => {
    const listIncoming = vi.fn<ProfileFriendshipRepository['listIncoming']>();
    const listOutgoing = vi.fn<ProfileFriendshipRepository['listOutgoing']>();
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        listIncoming,
        listOutgoing,
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/friend-requests?direction=all',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'PROFILE_FRIEND_REQUESTS_QUERY_INVALID' });
    expect(listIncoming).not.toHaveBeenCalled();
    expect(listOutgoing).not.toHaveBeenCalled();
  });

  it.each([
    ['accept', 'ACCEPT'],
    ['decline', 'DECLINE'],
  ] as const)('answers a friend request over %s', async (suffix, action) => {
    const requestId = '18f7c9a6-8a1b-4c27-9d0e-3e34bb4c2b91';
    const friendship = {
      userId: '6a81e965-c508-4321-812c-4be323606a70',
      status: action === 'ACCEPT' ? ('FRIEND' as const) : ('NONE' as const),
      createdAt: action === 'ACCEPT' ? '2026-07-26T10:00:00.000Z' : null,
      requestId: null,
    };
    const respond = vi.fn<ProfileFriendshipRepository['respond']>().mockResolvedValue({
      outcome: 'applied',
      friendship,
      replayed: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profileFriendshipRepository: {
        remove: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        listIncoming: vi.fn(),
        listOutgoing: vi.fn(),
        deliverDeferredFriendRequests: vi.fn(),
        hasPendingDeferredRequests: vi.fn().mockResolvedValue(false),
        deliverDeferredFriendRequestsForPlayerKeys: vi
          .fn()
          .mockResolvedValue({ delivered: 0, pending: 0 }),
        request: vi.fn(),
        respond,
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/user/api/v1/local-padel/profile/friend-requests/${requestId}/${suffix}`,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'idempotency-key': `profile-friend-${suffix}-test-0001`,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual(friendship);
    expect(respond.mock.calls[0]?.[0]).toMatchObject({
      tenantId,
      actorUserId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      requestId,
      action,
    });
  });

  it('returns a self profile view with private account data', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profiles/49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      profile: {
        userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
        level: { label: 'C+', value: 3.8 },
      },
      privateAccount: { balanceMinor: 245_000, currency: 'RUB' },
      access: {
        audience: 'SELF',
        tier: 'SELF',
        contact: { status: 'HIDDEN', reason: 'SELF_PROFILE' },
      },
    });
  });

  it('filters another player profile before it reaches a basic client', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/profiles/${targetUserId}`,
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      profile: { level: { value?: number } };
      privateAccount?: unknown;
      access: { tier: string; contact: unknown; chat: unknown };
    }>();
    expect(body.profile.level).not.toHaveProperty('value');
    expect(body).not.toHaveProperty('privateAccount');
    expect(body.access).toMatchObject({
      tier: 'BASIC',
      contact: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
      chat: { status: 'LOCKED', reason: 'ACCESS_REQUIRED' },
    });
    expect(JSON.stringify(body)).not.toContain('0000');
    expect(JSON.stringify(body)).not.toContain('245000');
  });

  it('does not expose the chat route while messaging runtime is disabled', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/profiles/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken(
          [tenantId],
          [
            'profile.read',
            'profile.extended.read',
            'profile.contact.request',
            'chat.direct.create',
          ],
        )}`,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      profile: { level: { value: 3.8 } },
      access: {
        audience: 'OTHER',
        tier: 'INTERACTION',
        contact: { status: 'LOCKED', reason: 'FEATURE_UNAVAILABLE' },
        chat: { status: 'HIDDEN' },
      },
    });
  });

  it('publishes profile-to-chat capability only when HTTP and direct gates are enabled', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const getRuntimeSettings = vi.fn().mockResolvedValue({
      httpEnabled: true,
      directEnabled: true,
      realtimeEnabled: false,
      contextualEnabled: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      messagingRepository: { getRuntimeSettings } as never,
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/profiles/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken(
          [tenantId],
          ['profile.read', 'chat.direct.create'],
        )}`,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      access: {
        chat: {
          status: 'AVAILABLE',
          route: `/chats/new?recipientUserId=${targetUserId}&open=1`,
        },
      },
    });
    expect(getRuntimeSettings).toHaveBeenCalledWith(tenantId);
  });

  it('lets the target privacy policy override viewer entitlements', async () => {
    const targetUserId = '6a81e965-c508-4321-812c-4be323606a70';
    const get = vi.fn().mockResolvedValue({
      contactPolicy: 'NOBODY',
      chatPolicy: 'NOBODY',
      version: 4,
      updatedAt: '2026-07-17T12:00:00.000Z',
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      profilePrivacyRepository: { get, update: vi.fn() },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/profiles/${targetUserId}`,
      headers: {
        authorization: `Bearer ${await accessToken(
          [tenantId],
          ['profile.read', 'profile.contact.request', 'chat.direct.create'],
        )}`,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      access: {
        contact: { status: 'LOCKED', reason: 'PROFILE_RESTRICTED' },
        chat: { status: 'LOCKED', reason: 'PROFILE_RESTRICTED' },
      },
    });
    expect(get).toHaveBeenCalledWith(tenantId, targetUserId);
  });

  it('returns upcoming bookings with PadlHub UUIDs from one projection version', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('private');
    const body = response.json<{
      version: string;
      generatedAt: string;
      staleAt: string;
      items: { id: string; route: string }[];
    }>();
    expect(body.version).toBeTruthy();
    expect(body.generatedAt).toBeTruthy();
    expect(body.staleAt).toBeTruthy();
    expect(body.items).toHaveLength(2);
    expect(body.items[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(body.items[0]?.route).toMatch(/^\/(?:bookings|games)\//);
    expect(body.items[0]?.route).toContain(body.items[0]?.id);
    expect(JSON.stringify(body)).not.toContain('externalId');
  });

  it('reads My bookings from the dedicated client-assisted projection', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const generatedAt = new Date().toISOString();
    const staleAt = new Date(Date.now() + 60_000).toISOString();
    const get = vi.fn().mockResolvedValue({
      tenantId,
      userId,
      version: 'b'.repeat(64),
      generatedAt,
      staleAt,
      items: [],
      updatedAt: generatedAt,
    });
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      upcomingBookingsRepository: { get, replace: vi.fn() },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      state: 'READY',
      version: 'b'.repeat(64),
      generatedAt,
      staleAt,
      items: [],
    });
    expect(get).toHaveBeenCalledWith(tenantId, userId);
  });

  it.each(['missing', 'stale'] as const)(
    'keeps pending result visible when provider upcoming is %s',
    async (state) => {
      const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
      const gameId = '11111111-1111-4111-8111-111111111111';
      const now = new Date().toISOString();
      const value = {
        gameId,
        aggregateRevision: 1,
        projectionRevision: 1,
        lifecycleState: 'FINISHED' as const,
        visibility: 'PUBLIC' as const,
        startsAt: new Date(Date.now() - 7200000).toISOString(),
        endsAt: new Date(Date.now() - 3600000).toISOString(),
        projectedAt: now,
        rosterVerifiedAt: now,
        basePayload: {
          id: gameId,
          tenantId,
          revision: 1,
          organizerUserId: userId,
          title: 'Счёт ожидается',
          kind: 'FRIENDLY',
          visibility: 'PUBLIC',
          lifecycleState: 'FINISHED',
          timezone: 'Europe/Moscow',
          startsAt: new Date(Date.now() - 7200000).toISOString(),
          endsAt: new Date(Date.now() - 3600000).toISOString(),
          station: { id: gameId, name: 'Тестовый клуб' },
          capacity: 4,
          participants: [
            { userId, displayName: 'Игрок', role: 'ORGANIZER', paymentState: 'NOT_REQUIRED' },
          ],
          seatReservations: [],
          waitlist: [],
          waitlistEnabled: false,
          result: {
            state: 'AWAITING_SUBMISSION',
            requiredConfirmationUserIds: [],
            confirmedByUserIds: [],
          },
        },
      };
      const app = await buildApp({
        config: { ...config, HOME_READ_MODE: 'projection' },
        logger: createLogger('api-test', 'silent'),
        pool: fakePool(),
        upcomingBookingsRepository: {
          get: vi.fn().mockResolvedValue(
            state === 'missing'
              ? undefined
              : {
                  tenantId,
                  userId,
                  version: 'old',
                  generatedAt: now,
                  staleAt: '2020-01-01T00:00:00Z',
                  updatedAt: now,
                  items: [],
                },
          ),
          replace: vi.fn(),
        },
        gameReadRepository: {
          getCardProjection: vi.fn(),
          listPublicCardProjections: vi.fn(),
          listViewerCardProjections: vi.fn().mockResolvedValue({ items: [value] }),
          getCardProjections: vi.fn().mockResolvedValue(new Map([[gameId, value]])),
        },
      });
      apps.push(app);
      const response = await app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/bookings/upcoming',
        headers: { authorization: `Bearer ${await accessToken()}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<{ items: { gameId: string }[] }>().items).toEqual([
        expect.objectContaining({ gameId }),
      ]);
    },
  );

  it('keeps bookings available without roster identities when the roster read fails', async () => {
    const generatedAt = new Date().toISOString();
    const item = {
      id: '11111111-1111-4111-8111-111111111111',
      gameId: '22222222-2222-4222-8222-222222222222',
      kind: 'game' as const,
      title: 'Игра',
      startsAt: generatedAt,
      venue: 'Корт',
      status: 'confirmed' as const,
      route: '/games/22222222-2222-4222-8222-222222222222',
    };
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      upcomingBookingsRepository: {
        get: vi.fn().mockResolvedValue({
          tenantId,
          userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
          version: 'test',
          generatedAt,
          staleAt: new Date(Date.now() + 60000).toISOString(),
          updatedAt: generatedAt,
          items: [item],
        }),
        replace: vi.fn(),
      },
      gameReadRepository: {
        getCardProjection: vi.fn(),
        listPublicCardProjections: vi.fn(),
        listViewerCardProjections: vi.fn().mockResolvedValue({ items: [] }),
        getCardProjections: vi.fn().mockRejectedValue(new Error('read unavailable')),
      },
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json<{ items: unknown[] }>().items).toEqual([
      { ...item, roster: { state: 'UNAVAILABLE' } },
    ]);
  });

  it('returns the complete home dashboard as one protected snapshot', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('private');
    const body = response.json<{
      snapshot: { source: string };
      profile: { userId: string };
      counters: { unreadChats: number };
      capabilities: { canViewCommunities: boolean };
      quickActions: unknown[];
      communities: unknown[];
    }>();
    expect(body).toMatchObject({
      snapshot: { source: 'LOCAL_MOCK' },
      profile: { userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca' },
      counters: { unreadChats: 3 },
      capabilities: { canViewCommunities: true },
    });
    expect(body.quickActions).toHaveLength(4);
    expect(body.communities).toHaveLength(3);
  });

  it('serves HomeBase when optional sections are stale or unavailable', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const now = new Date();
    const homeBase = buildHomeBase({
      viewerUserId: userId,
      sourceRevision: '3',
      generatedAt: now,
      ttlSeconds: 300,
      quickActions: [],
      locations: [],
      additionalLinks: [],
      capabilities: {
        canCreateGame: true,
        canManageTournaments: false,
        canViewCommunities: true,
      },
      communities: {
        revision: '7',
        observedAt: new Date(now.getTime() - 6 * 60_000),
        value: [],
      },
      promotions: {
        revision: '4',
        observedAt: new Date(now.getTime() - 11 * 60_000),
        value: {
          hero: { rotationEnabled: false, intervalSeconds: 6, items: [] },
          standard: { rotationEnabled: false, intervalSeconds: 6, items: [] },
        },
      },
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeBaseRepository: {
        get: () =>
          Promise.resolve({
            tenantId,
            userId,
            sourceRevision: '3',
            sourceEventId: '55555555-5555-4555-8555-555555555555',
            producer: 'HOME_BASE_PROJECTOR',
            snapshotVersion: homeBase.snapshot.version,
            payload: homeBase,
            payloadChecksum: 'a'.repeat(64),
            generatedAt: homeBase.snapshot.generatedAt,
            checkedAt: homeBase.snapshot.generatedAt,
            updatedAt: homeBase.snapshot.generatedAt,
          }),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home/base',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      snapshot: { completeness: 'PARTIAL' },
      viewerUserId: userId,
      communities: { status: 'STALE', revision: '7' },
      promotions: { status: 'UNAVAILABLE' },
    });
    expect(response.body).not.toContain('"profile"');
    expect(response.body).not.toContain('"upcoming"');
    expect(response.body).not.toContain('"subscriptions"');
    expect(response.body).not.toContain('"counters"');
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('provisions a missing HomeBase synchronously for the authenticated viewer', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const now = new Date();
    const homeBase = buildHomeBase({
      viewerUserId: userId,
      sourceRevision: '1',
      generatedAt: now,
      ttlSeconds: 300,
      quickActions: [],
      locations: [],
      additionalLinks: [],
      capabilities: {
        canCreateGame: true,
        canManageTournaments: false,
        canViewCommunities: true,
      },
    });
    const persistedProjection = {
      tenantId,
      userId,
      sourceRevision: '1',
      sourceEventId: '55555555-5555-4555-8555-555555555555',
      producer: 'HOME_BASE_PROJECTOR',
      snapshotVersion: homeBase.snapshot.version,
      payload: homeBase,
      payloadChecksum: 'a'.repeat(64),
      generatedAt: homeBase.snapshot.generatedAt,
      checkedAt: homeBase.snapshot.generatedAt,
      updatedAt: homeBase.snapshot.generatedAt,
    } as const;
    let projection: typeof persistedProjection | undefined;
    const get = vi.fn(() => Promise.resolve(projection));
    const homeBaseProjector = vi.fn(() => {
      projection = persistedProjection;
      return Promise.resolve();
    });
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeBaseRepository: { get },
      homeBaseProjector,
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home/base',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'x-correlation-id': 'home-base-on-demand-test',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      snapshot: { source: 'LOCAL_PROJECTION', completeness: 'PARTIAL' },
      viewerUserId: userId,
    });
    expect(homeBaseProjector).toHaveBeenCalledWith({
      tenantId,
      userId,
      correlationId: 'home-base-on-demand-test',
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('serves a validated persisted Home projection independently of Viva mode', async () => {
    const projectionConfig = {
      ...config,
      HOME_READ_MODE: 'projection' as const,
      VIVA_MODE: 'sandbox' as const,
    };
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const generatedAt = new Date();
    const dashboard = buildMockHomeDashboard({
      tenantId,
      userId,
      displayName: 'Алексей',
      phoneLast4: '3190',
      roles: ['client'],
      permissions: ['profile.read'],
      now: generatedAt,
    });
    const payload = {
      ...dashboard,
      snapshot: { ...dashboard.snapshot, source: 'LOCAL_PROJECTION' as const },
    };
    const app = await buildApp({
      config: projectionConfig,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: {
        get: () =>
          Promise.resolve({
            tenantId,
            userId,
            sourceRevision: '1',
            sourceEventId: '55555555-5555-4555-8555-555555555555',
            producer: 'HOME_IMPORT',
            snapshotVersion: payload.snapshot.version,
            payload,
            payloadChecksum: 'a'.repeat(64),
            generatedAt: payload.snapshot.generatedAt,
            staleAt: payload.snapshot.staleAt,
            updatedAt: payload.snapshot.generatedAt,
          }),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      snapshot: { source: 'LOCAL_PROJECTION' },
      profile: { userId, displayName: 'Алексей' },
    });
  });

  it('does not fall back to mock data when a real Home projection is absent', async () => {
    const projectionConfig = {
      ...config,
      HOME_READ_MODE: 'projection' as const,
      VIVA_MODE: 'sandbox' as const,
    };
    const app = await buildApp({
      config: projectionConfig,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: () => Promise.resolve(undefined) },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'HOME_PROJECTION_NOT_READY' });
  });

  it('opens a roster participant profile from the server-owned summary when no Home snapshot exists', async () => {
    const targetUserId = 'b1dc7c9c-1aed-448d-987e-3235a839b505';
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: () => Promise.resolve(undefined) },
      profileSummaryRepository: {
        getCupProjectedLevels: () =>
          Promise.resolve(new Map([[targetUserId, { label: 'C', value: 3.43844 }]])),
        get: (_tenantId, userId) =>
          Promise.resolve(
            userId === targetUserId
              ? {
                  userId: targetUserId,
                  displayName: 'Дмитрий Крикунов',
                  avatarUrl: 'https://media.padlhub.test/profiles/dmitriy.webp',
                  levelLabel: 'A',
                  levelValue: 6.5,
                }
              : undefined,
          ),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: `/user/api/v1/local-padel/profiles/${targetUserId}`,
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      profile: {
        userId: targetUserId,
        displayName: 'Дмитрий Крикунов',
        firstName: 'Дмитрий',
        lastName: 'Крикунов',
        level: { label: 'C', assessmentRequired: false },
      },
      access: { audience: 'OTHER', tier: 'BASIC' },
    });
  });

  it('serves the profile from the local summary when no Home projection exists', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const get = vi.fn().mockResolvedValue({
      userId,
      displayName: 'Сергеев Алексей',
      avatarUrl: null,
      levelLabel: null,
      levelValue: null,
    });
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: () => Promise.resolve(undefined) },
      profileSummaryRepository: { get },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('private');
    const body = response.json<Record<string, unknown>>();
    expect(body).toMatchObject({ userId, displayName: 'Сергеев Алексей' });
    // Provider-owned values are unknown locally and must not be fabricated.
    expect(body).not.toHaveProperty('balanceMinor');
    expect(body).not.toHaveProperty('currency');
    expect(body).not.toHaveProperty('level');
    expect(body).not.toHaveProperty('phoneLast4');
    expect(JSON.stringify(body)).not.toContain('PROFILE_PROJECTION_NOT_READY');
    expect(get).toHaveBeenCalledWith(tenantId, userId);
  });

  it('falls back to the auth user context name when the local summary is missing', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: () => Promise.resolve(undefined) },
      profileSummaryRepository: { get: vi.fn().mockResolvedValue(undefined) },
      authService: {
        getUserContext: () =>
          Promise.resolve({ id: userId, tenantId, displayName: 'Алексей Сергеев' }),
      } as never,
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ userId, displayName: 'Алексей Сергеев' });
    expect(response.json()).not.toHaveProperty('balanceMinor');
  });

  it('serves persisted Home identity and hides stale level while CUP projection is pending', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const generatedAt = new Date();
    const dashboard = buildMockHomeDashboard({
      tenantId,
      userId,
      displayName: 'Алексей',
      phoneLast4: '3190',
      roles: ['client'],
      permissions: ['profile.read'],
      now: generatedAt,
    });
    const payload = {
      ...dashboard,
      snapshot: { ...dashboard.snapshot, source: 'LOCAL_PROJECTION' as const },
    };
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: {
        get: () =>
          Promise.resolve({
            tenantId,
            userId,
            sourceRevision: '1',
            sourceEventId: '55555555-5555-4555-8555-555555555555',
            producer: 'HOME_IMPORT',
            snapshotVersion: payload.snapshot.version,
            payload,
            payloadChecksum: 'a'.repeat(64),
            generatedAt: payload.snapshot.generatedAt,
            staleAt: payload.snapshot.staleAt,
            updatedAt: payload.snapshot.generatedAt,
          }),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    const expected = Object.fromEntries(
      Object.entries(payload.profile).filter(([key]) => key !== 'level'),
    );
    expect(response.json()).toEqual(expected);
    expect(response.json()).toHaveProperty('balanceMinor');
    expect(response.json()).toHaveProperty('currency');
    expect(response.json()).not.toHaveProperty('level');
  });

  it('answers an explicit unavailable state when no bookings projection exists', async () => {
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: () => Promise.resolve(undefined) },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const body = response.json<{
      state: string;
      version: string;
      generatedAt: string;
      staleAt: string;
      items: unknown[];
    }>();
    expect(body.state).toBe('UNAVAILABLE');
    expect(body.version).toBe('UNAVAILABLE');
    expect(Number.isFinite(Date.parse(body.generatedAt))).toBe(true);
    expect(body.items).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('BOOKINGS_PROJECTION_NOT_READY');
  });

  it('answers the unavailable state when the dedicated bookings projection is absent', async () => {
    const app = await buildApp({
      config: { ...config, HOME_READ_MODE: 'projection' as const, VIVA_MODE: 'sandbox' as const },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      upcomingBookingsRepository: {
        get: vi.fn().mockResolvedValue(undefined),
        replace: vi.fn(),
      },
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ state: 'UNAVAILABLE', items: [] });
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('rebuilds a stale future-bookings projection from the server-side Viva admin read when direct Viva is off', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const stored = {
      tenantId,
      userId,
      version: 'old',
      generatedAt: '2026-12-21T15:09:59.165Z',
      staleAt: '2026-12-21T15:10:59.164Z',
      updatedAt: '2026-12-21T15:09:59.165Z',
      items: [],
    };
    const replace = vi.fn<(input: typeof stored) => Promise<typeof stored>>((input) =>
      Promise.resolve({ ...stored, ...input }),
    );
    const listBookings = vi.fn().mockResolvedValue({
      items: [
        {
          startsAt: new Date(Date.now() + 86_400_000).toISOString(),
          duration: 'PT1H',
          studioName: 'Люберцы',
          roomName: 'Корт №1',
          directionName: 'Открытая игра на 4-ых человек.',
          exerciseTypeName: 'Открытая игра',
          format: 'GROUP',
          paymentType: 'SUBSCRIPTION',
          trial: false,
          cancelled: false,
          cancelledAt: null,
          visitConfirmed: false,
          settlementStatus: 'NOT_REQUIRED',
          familyBooking: false,
          createdAt: '2026-12-20T10:00:00+03:00',
        },
      ],
    });
    const app = await buildApp({
      config: {
        ...config,
        HOME_READ_MODE: 'projection' as const,
        VIVA_MODE: 'sandbox' as const,
        VIVA_DIRECT_READ_ENABLED: false,
      },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      upcomingBookingsRepository: { get: vi.fn().mockResolvedValue(stored), replace },
      userVivaAdminSource: { listBookings } as unknown as UserVivaAdminSource,
      resolveUserVivaClientId: vi.fn().mockResolvedValue('viva-client-1'),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/bookings/upcoming',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      state: 'READY',
      items: [
        {
          kind: 'game',
          title: 'Открытая игра',
          venue: 'Люберцы · Корт №1',
          status: 'confirmed',
          route: '/games',
        },
      ],
    });
    const listBookingsArg = listBookings.mock.calls[0]?.[0] as
      | {
          providerClientId: string;
          correlationId?: unknown;
          page: number;
          size: number;
          period: string;
          includeCancelled: boolean;
        }
      | undefined;
    expect(listBookingsArg).toMatchObject({
      providerClientId: 'viva-client-1',
      page: 0,
      size: 50,
      period: 'FUTURE',
      includeCancelled: false,
    });
    expect(typeof listBookingsArg?.correlationId).toBe('string');
    expect(replace).toHaveBeenCalledTimes(1);
    const replaceArg = replace.mock.calls[0]?.[0];
    expect(replaceArg).toMatchObject({ tenantId, userId });
    expect(replaceArg?.items).toHaveLength(1);
  });

  it('serves the /home subscriptions fallback from Admin when the Home snapshot is absent', async () => {
    const listSubscriptions = vi.fn().mockResolvedValue({
      items: [
        {
          productName: 'Падел.Дружба 2.0',
          status: 'ACTIVE',
          variant: 'BY_VISITS',
          appliesTo: 'BOOKING',
          paymentMethod: 'NO_PAYMENT',
          costKopecks: 0,
          purchasedAt: '2026-10-16T08:37:07.384369',
          activatedAt: '2026-10-16T09:40:34.478895',
          expiresOn: '2026-12-31',
          holdUntil: null,
          refundedAt: null,
          visitsTotal: 22,
          visitsLeft: 12,
          freezeDaysTotal: 0,
          freezeDaysAvailable: 0,
          limitations: { studios: [], exerciseTypes: [], directions: [] },
          bookingsCount: 4,
        },
      ],
    });
    const app = await buildApp({
      config: {
        ...config,
        HOME_READ_MODE: 'projection' as const,
        VIVA_MODE: 'sandbox' as const,
        VIVA_DIRECT_READ_ENABLED: false,
        PLAYER_IDENTITY_LINK_ENABLED: true,
      },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: { get: vi.fn().mockResolvedValue(undefined) },
      playerLevelRepository: {
        getState: vi.fn().mockResolvedValue({
          sportCode: 'PADEL',
          projectionStatus: 'PROJECTED',
          currentLevel: {
            playerId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
            sportCode: 'PADEL',
            source: 'MANUAL',
            code: 'B+',
            numericValue: 4.70001,
          },
        }),
        setLevel: vi.fn(),
      },
      userVivaAdminSource: { listSubscriptions } as unknown as UserVivaAdminSource,
      resolveUserVivaClientId: vi.fn().mockResolvedValue('viva-client-1'),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json()).toMatchObject({
      snapshot: { source: 'LOCAL_PROJECTION' },
      profile: {
        userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
        level: { label: 'B+', value: 4.70001 },
      },
      subscriptions: [
        {
          title: 'Падел.Дружба 2.0',
          status: 'active',
          remainingUnits: 12,
          validUntil: '2026-12-31T23:59:59.000Z',
        },
      ],
      upcoming: [],
    });
    expect(listSubscriptions).toHaveBeenCalledTimes(1);
    const listSubscriptionsArg = listSubscriptions.mock.calls[0]?.[0] as
      | {
          providerClientId: string;
          correlationId?: unknown;
          page: number;
          size: number;
          group: string;
        }
      | undefined;
    expect(listSubscriptionsArg).toMatchObject({
      providerClientId: 'viva-client-1',
      page: 0,
      size: 50,
      group: 'CURRENT',
    });
    expect(typeof listSubscriptionsArg?.correlationId).toBe('string');
  });

  it('serves the admin subscriptions fallback when the existing Home snapshot is stale', async () => {
    const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
    const staleNow = new Date('2020-01-01T00:00:00.000Z');
    const mock = buildMockHomeDashboard({
      tenantId,
      userId,
      displayName: 'Анна',
      phoneLast4: '0001',
      roles: ['client'],
      permissions: ['profile.read'],
      now: staleNow,
    });
    const payload = {
      ...mock,
      snapshot: { ...mock.snapshot, source: 'LOCAL_PROJECTION' as const },
    };
    const listSubscriptions = vi.fn().mockResolvedValue({
      items: [
        {
          productName: 'Падел.Дружба 2.0',
          status: 'ACTIVE',
          variant: 'BY_VISITS',
          visitsLeft: 12,
          activatedAt: '2026-10-16T09:40:34.478895',
          expiresOn: '2026-12-31',
          costKopecks: 0,
          purchasedAt: '2026-10-16T08:37:07.384369',
        },
      ],
    });
    const app = await buildApp({
      config: {
        ...config,
        HOME_READ_MODE: 'projection' as const,
        VIVA_MODE: 'sandbox' as const,
        VIVA_DIRECT_READ_ENABLED: false,
      },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      homeDashboardRepository: {
        get: vi.fn().mockResolvedValue({
          tenantId,
          userId,
          sourceRevision: '1',
          sourceEventId: '55555555-5555-4555-8555-555555555555',
          producer: 'HOME_IMPORT',
          snapshotVersion: payload.snapshot.version,
          payload,
          payloadChecksum: 'a'.repeat(64),
          generatedAt: payload.snapshot.generatedAt,
          staleAt: payload.snapshot.staleAt,
          updatedAt: payload.snapshot.generatedAt,
        }),
      },
      userVivaAdminSource: { listSubscriptions } as unknown as UserVivaAdminSource,
      resolveUserVivaClientId: vi.fn().mockResolvedValue('viva-client-1'),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/home',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      snapshot: { source: 'LOCAL_PROJECTION' },
      subscriptions: [{ title: 'Падел.Дружба 2.0', remainingUnits: 12 }],
    });
    expect(response.json<{ snapshot: { version: string } }>().snapshot.version).toMatch(
      /^admin-subscriptions-v1-/,
    );
    expect(listSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('rejects a token that does not contain the resolved tenant', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/context',
      headers: { authorization: `Bearer ${await accessToken([])}` },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });
  it('rejects a malformed tenant key before database resolution', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/INVALID_KEY/context',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'TENANT_KEY_INVALID' });
  });

  it('enforces idempotency keys on critical command handlers', async () => {
    const app = await buildApp({ config, logger: createLogger('api-test', 'silent') });
    apps.push(app);
    app.post('/test-command', { preHandler: requireIdempotencyKey }, () => ({ accepted: true }));

    const rejected = await app.inject({ method: 'POST', url: '/test-command' });
    const accepted = await app.inject({
      method: 'POST',
      url: '/test-command',
      headers: { 'idempotency-key': 'test-command-key-123456' },
    });

    expect(rejected.statusCode).toBe(400);
    expect(accepted.statusCode).toBe(200);
  });

  it('composes the WARN quote behind user auth, games permission, tenant and idempotency gates', async () => {
    const actorContextRepository = {
      resolve: vi.fn().mockResolvedValue({
        outcome: 'ok',
        providerClientId: 'viva-client-opaque',
        providerMappingId: '44444444-4444-4444-8444-444444444444',
      }),
    };
    const delegationIssuer = {
      issue: vi.fn().mockResolvedValue('header.payload.signature'),
    };
    const quoteClient = {
      quote: vi.fn().mockResolvedValue({
        outcome: 'FULL_PRICE_ONLY',
        paymentIntent: 'AUTO_BEST_PRICE',
        serviceAllowed: true,
        subscriptionBenefitAllowed: false,
        blockers: [{ code: 'SUBSCRIPTION_NOT_FOUND' }],
        warnings: [],
        expiresAt: '2026-08-24T10:02:00.000Z',
      }),
    };
    const app = await buildApp({
      config: { ...config, SUBSCRIPTION_RUNTIME_WARN_MODE: 'WARN' },
      logger: createLogger('api-test', 'silent'),
      pool: fakePool(),
      subscriptionRuntimeActorContextRepository: actorContextRepository,
      subscriptionRuntimeDelegationIssuer: delegationIssuer,
      subscriptionRuntimeQuoteClient: quoteClient,
    });
    apps.push(app);
    const request = {
      method: 'POST' as const,
      url: '/user/api/v1/local-padel/subscription-runtime/quote',
      headers: { 'idempotency-key': ['warn', 'operation', 'app', '0001'].join(':') },
      payload: {
        action: 'JOIN_GAME',
        target: { kind: 'GAME', id: 'game-001' },
        paymentIntent: 'AUTO_BEST_PRICE',
      },
    };

    expect((await app.inject(request)).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          ...request,
          headers: {
            ...request.headers,
            authorization: `Bearer ${await accessToken()}`,
          },
        })
      ).statusCode,
    ).toBe(403);
    const accepted = await app.inject({
      ...request,
      headers: {
        ...request.headers,
        authorization: `Bearer ${await accessToken([tenantId], ['games.play'])}`,
      },
    });

    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ mode: 'WARN', verdict: 'warning' });
    expect(actorContextRepository.resolve).toHaveBeenCalledWith({
      tenantId,
      userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
      sessionId: '55555555-5555-4555-8555-555555555555',
    });
    expect(delegationIssuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        tenantKey: 'local-padel',
        userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
        idempotencyKey: request.headers['idempotency-key'],
      }),
    );
    expect(quoteClient.quote).toHaveBeenCalledOnce();
  });

  it('uses the standardized error envelope', async () => {
    const app = await buildApp({ config, logger: createLogger('api-test', 'silent') });
    apps.push(app);
    app.get('/explode', () => {
      throw new Error('sensitive internal detail');
    });

    const response = await app.inject({ method: 'GET', url: '/explode' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(response.body).not.toContain('sensitive internal detail');
  });
});
