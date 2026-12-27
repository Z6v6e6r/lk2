import { loadConfig } from '@phub/config';
import type { NotificationInboxRepository, NotificationPreferenceRepository } from '@phub/database';
import { createLogger } from '@phub/observability';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildAppWithActiveSession as buildApp } from '../testing/build-test-app.js';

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

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const itemId = '11111111-1111-4111-8111-111111111111';
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

function fakePool(): Pool {
  return {
    query: (text: string) => {
      if (text.includes('identity.tenants')) return Promise.resolve({ rows: [{ id: tenantId }] });
      return Promise.reject(new Error(`Unexpected query: ${text}`));
    },
  } as unknown as Pool;
}

async function accessToken(): Promise<string> {
  return new SignJWT({
    tenants: [tenantId],
    roles: ['client'],
    permissions: ['notifications.read'],
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject(userId)
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
}

function repository(
  overrides: Partial<NotificationInboxRepository> = {},
): NotificationInboxRepository {
  return {
    getRuntimeSettings: vi.fn().mockResolvedValue({
      inAppEnabled: true,
      webPushEnabled: false,
      iosPushEnabled: false,
      androidPushEnabled: false,
    }),
    listInbox: vi.fn().mockResolvedValue({
      items: [
        {
          id: itemId,
          category: 'GAME',
          title: 'Игра скоро начнётся',
          body: 'Начало в 19:00',
          deepLink: `/games/${itemId}`,
          createdAt: '2026-07-16T12:00:00.000Z',
        },
      ],
      unreadCount: 1,
    }),
    markReadThrough: vi.fn().mockResolvedValue({
      outcome: 'updated',
      readThrough: { id: itemId, createdAt: '2026-07-16T12:00:00.000Z' },
      changedCount: 1,
      replayed: false,
    }),
    ...overrides,
  };
}

function preferenceRepository(
  overrides: Partial<NotificationPreferenceRepository> = {},
): NotificationPreferenceRepository {
  return {
    listConfigurableChannels: vi.fn().mockResolvedValue([
      { category: 'ADMIN_MESSAGE', channel: 'IN_APP' },
      { category: 'ADMIN_MESSAGE', channel: 'PUSH' },
      { category: 'MESSAGING', channel: 'IN_APP' },
      { category: 'MESSAGING', channel: 'PUSH' },
    ]),
    listPreferences: vi.fn().mockResolvedValue([]),
    replacePreferences: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('notification User API', () => {
  it('returns the authenticated user inbox without cacheable data', async () => {
    const listInbox = vi.fn().mockResolvedValue({
      items: [
        {
          id: itemId,
          category: 'GAME',
          title: 'Игра скоро начнётся',
          body: 'Начало в 19:00',
          deepLink: `/games/${itemId}`,
          createdAt: '2026-07-16T12:00:00.000Z',
        },
      ],
      unreadCount: 1,
    });
    const notificationRepository = repository({ listInbox });
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository,
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications?limit=20&unreadOnly=true',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ items: [{ id: itemId }], unreadCount: 1 });
    expect(listInbox).toHaveBeenCalledWith({
      tenantId,
      userId,
      limit: 20,
      unreadOnly: true,
    });
  });

  it('keeps the route closed until the tenant gate is enabled', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository({
        getRuntimeSettings: vi.fn().mockResolvedValue({
          inAppEnabled: false,
          webPushEnabled: false,
          iosPushEnabled: false,
          androidPushEnabled: false,
        }),
      }),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'NOTIFICATIONS_DISABLED' });
  });

  it('requires idempotency and advances the read cursor through the repository', async () => {
    const markReadThrough = vi.fn().mockResolvedValue({
      outcome: 'updated',
      readThrough: { id: itemId, createdAt: '2026-07-16T12:00:00.000Z' },
      changedCount: 1,
      replayed: false,
    });
    const notificationRepository = repository({ markReadThrough });
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository,
    });
    apps.push(app);
    const authorization = `Bearer ${await accessToken()}`;

    const missingKey = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/notifications/read-cursor',
      headers: { authorization },
      payload: { throughId: itemId },
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });

    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/notifications/read-cursor',
      headers: { authorization, 'idempotency-key': 'notification-read-test-0001' },
      payload: { throughId: itemId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ changedCount: 1, replayed: false });
    expect(markReadThrough).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, userId, throughItemId: itemId }),
    );
  });

  it('returns the merged preference view with an absent row defaulting to enabled', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository({
        getRuntimeSettings: vi.fn().mockResolvedValue({
          inAppEnabled: true,
          webPushEnabled: true,
          iosPushEnabled: false,
          androidPushEnabled: false,
        }),
      }),
      notificationPreferenceRepository: preferenceRepository({
        listPreferences: vi.fn().mockResolvedValue([
          {
            category: 'MESSAGING',
            channel: 'PUSH',
            enabled: false,
            quietFrom: '23:00',
            quietUntil: '07:00',
            timezone: 'Europe/Moscow',
          },
        ]),
      }),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      categories: [
        {
          category: 'ADMIN_MESSAGE',
          channels: [
            {
              channel: 'IN_APP',
              enabled: true,
              timezone: 'Europe/Moscow',
              available: true,
            },
            {
              channel: 'PUSH',
              enabled: true,
              timezone: 'Europe/Moscow',
              available: true,
            },
          ],
        },
        {
          category: 'MESSAGING',
          channels: [
            {
              channel: 'IN_APP',
              enabled: true,
              timezone: 'Europe/Moscow',
              available: true,
            },
            {
              channel: 'PUSH',
              enabled: false,
              timezone: 'Europe/Moscow',
              available: true,
              quietFrom: '23:00',
              quietUntil: '07:00',
            },
          ],
        },
      ],
    });
  });

  it('allows Android-only tenants to manage PUSH preferences and quiet hours', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository({
        getRuntimeSettings: vi.fn().mockResolvedValue({
          inAppEnabled: false,
          webPushEnabled: false,
          iosPushEnabled: false,
          androidPushEnabled: true,
        }),
      }),
      notificationPreferenceRepository: preferenceRepository(),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json<{ categories: { channels: { channel: string; available: boolean }[] }[] }>()
        .categories.flatMap(
          (category: { channels: { channel: string; available: boolean }[] }) => category.channels,
        )
        .filter((channel: { channel: string }) => channel.channel === 'PUSH')
        .every((channel: { available: boolean }) => channel.available),
    ).toBe(true);
  });

  it('marks a channel unavailable when its tenant runtime gate is off', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository(),
      notificationPreferenceRepository: preferenceRepository(),
    });
    apps.push(app);

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization: `Bearer ${await accessToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      categories: [
        {
          category: 'ADMIN_MESSAGE',
          channels: [
            expect.objectContaining({ channel: 'IN_APP', available: true }),
            expect.objectContaining({ channel: 'PUSH', available: false }),
          ],
        },
        {
          category: 'MESSAGING',
          channels: [
            expect.objectContaining({ channel: 'IN_APP', available: true }),
            expect.objectContaining({ channel: 'PUSH', available: false }),
          ],
        },
      ],
    });
  });

  it('rejects an unknown category, an unavailable channel and an incomplete quiet window', async () => {
    const replacePreferences = vi.fn();
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository(),
      notificationPreferenceRepository: preferenceRepository({ replacePreferences }),
    });
    apps.push(app);
    const authorization = `Bearer ${await accessToken()}`;
    const headers = { authorization, 'idempotency-key': 'notification-preference-test-0001' };
    const send = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'PUT',
        url: '/user/api/v1/local-padel/notifications/preferences',
        headers,
        payload,
      });

    const unknownCategory = await send({
      categories: [{ category: 'UNKNOWN', channels: [{ channel: 'IN_APP', enabled: false }] }],
    });
    expect(unknownCategory.statusCode).toBe(400);
    expect(unknownCategory.json()).toMatchObject({
      code: 'NOTIFICATION_PREFERENCE_NOT_CONFIGURABLE',
    });

    const unavailableChannel = await send({
      categories: [{ category: 'BOOKING', channels: [{ channel: 'IN_APP', enabled: false }] }],
    });
    expect(unavailableChannel.statusCode).toBe(400);
    expect(unavailableChannel.json()).toMatchObject({
      code: 'NOTIFICATION_PREFERENCE_NOT_CONFIGURABLE',
    });

    const incompleteWindow = await send({
      categories: [
        {
          category: 'MESSAGING',
          channels: [{ channel: 'PUSH', enabled: true, quietFrom: '23:00' }],
        },
      ],
    });
    expect(incompleteWindow.statusCode).toBe(400);
    expect(incompleteWindow.json()).toMatchObject({ code: 'NOTIFICATION_PREFERENCE_INVALID' });

    const unknownZone = await send({
      categories: [
        {
          category: 'MESSAGING',
          channels: [{ channel: 'PUSH', enabled: true, timezone: 'Not/AZone' }],
        },
      ],
    });
    expect(unknownZone.statusCode).toBe(400);
    expect(unknownZone.json()).toMatchObject({ code: 'NOTIFICATION_PREFERENCE_INVALID' });

    const duplicatedChannel = await send({
      categories: [
        {
          category: 'MESSAGING',
          channels: [
            { channel: 'PUSH', enabled: true },
            { channel: 'PUSH', enabled: false },
          ],
        },
      ],
    });
    expect(duplicatedChannel.statusCode).toBe(400);
    expect(duplicatedChannel.json()).toMatchObject({ code: 'NOTIFICATION_PREFERENCE_INVALID' });
    expect(replacePreferences).not.toHaveBeenCalled();
  });

  it('requires idempotency and applies the normalized preference write', async () => {
    const replacePreferences = vi
      .fn<NotificationPreferenceRepository['replacePreferences']>()
      .mockResolvedValue([
        {
          category: 'MESSAGING',
          channel: 'PUSH',
          enabled: false,
          quietFrom: '23:00',
          quietUntil: '07:00',
          timezone: 'Europe/Moscow',
        },
      ]);
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository(),
      notificationPreferenceRepository: preferenceRepository({ replacePreferences }),
    });
    apps.push(app);
    const authorization = `Bearer ${await accessToken()}`;
    const payload = {
      categories: [
        {
          category: 'MESSAGING',
          channels: [{ channel: 'PUSH', enabled: false, quietFrom: '23:00', quietUntil: '07:00' }],
        },
      ],
    };

    const missingKey = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization },
      payload,
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });

    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization, 'idempotency-key': 'notification-preference-test-0002' },
      payload,
    });
    expect(response.statusCode).toBe(200);
    expect(replacePreferences).toHaveBeenCalledTimes(1);
    const command = replacePreferences.mock.calls[0]?.[0];
    expect(command).toMatchObject({
      tenantId,
      userId,
      entries: [
        {
          category: 'MESSAGING',
          channel: 'PUSH',
          enabled: false,
          quietFrom: '23:00',
          quietUntil: '07:00',
          timezone: 'Europe/Moscow',
        },
      ],
    });
    expect(typeof command?.correlationId).toBe('string');
    expect(response.json()).toMatchObject({
      categories: [
        {
          category: 'ADMIN_MESSAGE',
          channels: [
            { channel: 'IN_APP', enabled: true, available: true },
            { channel: 'PUSH', enabled: true, available: false },
          ],
        },
        {
          category: 'MESSAGING',
          channels: [
            { channel: 'IN_APP', enabled: true, available: true },
            {
              channel: 'PUSH',
              enabled: false,
              available: false,
              quietFrom: '23:00',
              quietUntil: '07:00',
            },
          ],
        },
      ],
    });
  });

  it('keeps the preference routes closed while the notification section is disabled', async () => {
    const app = await buildApp({
      config,
      logger: createLogger('notification-api-test', 'silent'),
      pool: fakePool(),
      notificationRepository: repository({
        getRuntimeSettings: vi.fn().mockResolvedValue({
          inAppEnabled: false,
          webPushEnabled: false,
          iosPushEnabled: false,
          androidPushEnabled: false,
        }),
      }),
      notificationPreferenceRepository: preferenceRepository(),
    });
    apps.push(app);
    const authorization = `Bearer ${await accessToken()}`;

    const read = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization },
    });
    expect(read.statusCode).toBe(404);
    expect(read.json()).toMatchObject({ code: 'NOTIFICATIONS_DISABLED' });

    const write = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/notifications/preferences',
      headers: { authorization, 'idempotency-key': 'notification-preference-test-0003' },
      payload: {
        categories: [{ category: 'MESSAGING', channels: [{ channel: 'PUSH', enabled: true }] }],
      },
    });
    expect(write.statusCode).toBe(404);
    expect(write.json()).toMatchObject({ code: 'NOTIFICATIONS_DISABLED' });
  });
});

describe('personal notification bots', () => {
  it('requires a session, uses only its owner and rejects arbitrary recipient addresses', async () => {
    const list = vi
      .fn()
      .mockResolvedValue([{ provider: 'MAX', available: true, linked: true, enabled: false }]);
    const change = vi.fn().mockResolvedValueOnce('conflict').mockResolvedValueOnce([]);
    const app = await buildApp({
      config,
      logger: createLogger('bot-api-test', 'silent'),
      pool: fakePool(),
      botNotificationRepository: { list, change },
    });
    apps.push(app);
    const url = '/user/api/v1/local-padel/notifications/bots';
    const authorization = 'Bearer ' + (await accessToken());
    const headers = { authorization, 'idempotency-key': 'personal-notification-test-01' };
    const payload = { provider: 'MAX', enabled: true };
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect(list).not.toHaveBeenCalled();
    const result = await app.inject({ method: 'GET', url, headers });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.json()).toMatchObject({ channels: [{ provider: 'MAX', enabled: false }] });
    expect(list).toHaveBeenCalledWith({ tenantId, userId });
    expect(
      (await app.inject({ method: 'PUT', url, headers: { authorization }, payload })).statusCode,
    ).toBe(400);
    for (const extra of [
      { userId: itemId },
      { tenantId: itemId },
      { subject: '456' },
      { provider: 'SMS' },
      { enabled: 'true' },
    ]) {
      expect(
        (await app.inject({ method: 'PUT', url, headers, payload: { ...payload, ...extra } }))
          .statusCode,
      ).toBe(400);
    }
    expect(change).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'PUT', url, headers, payload })).statusCode).toBe(409);
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({
        ...payload,
        userId,
        tenantId,
        idempotencyKey: headers['idempotency-key'],
      }),
    );
    expect(
      (
        await app.inject({
          method: 'PUT',
          url,
          headers: { ...headers, 'idempotency-key': 'personal-notification-test-02' },
          payload: { provider: 'TELEGRAM', enabled: false },
        })
      ).statusCode,
    ).toBe(200);
  });
});
