import { loadConfig } from '@phub/config';
import { PlayerLevelProjectionConflictError, type PlayerLevelRepository } from '@phub/database';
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
  JWT_ADMIN_AUDIENCE: 'phub-admin',
  JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters',
});
const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const levelId = '95a76d36-d8a7-4ff5-a988-84f33c0fd05a';
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const level = {
  playerId: userId,
  sportCode: 'PADEL',
  levelId,
  code: 'C+',
  title: 'C+',
  rank: 4,
  source: 'SELF_DECLARED' as const,
  numericValue: null,
  scaleVersion: 1,
  updatedAt: '2026-08-16T18:00:00.000Z',
};

function fakePool(): Pool {
  return {
    query: (text: string) =>
      text.includes('identity.tenants')
        ? Promise.resolve({ rows: [{ id: tenantId }] })
        : Promise.reject(new Error(`Unexpected query: ${text}`)),
  } as unknown as Pool;
}

async function token(permissions: readonly string[] = ['profile.read']): Promise<string> {
  return new SignJWT({
    tenants: [tenantId],
    roles: ['client'],
    permissions,
    sid: '55555555-5555-4555-8555-555555555555',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setSubject(userId)
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.JWT_ACCESS_SECRET));
}

function repository() {
  const setLevel = vi
    .fn()
    .mockResolvedValue({ outcome: 'applied', level, replayed: false } as const);
  return {
    value: {
      getState: vi.fn().mockResolvedValue({
        sportCode: 'PADEL',
        scaleVersion: 1,
        levels: [
          {
            id: levelId,
            sportCode: 'PADEL',
            code: 'C+',
            title: 'C+',
            rank: 4,
            sortOrder: 4,
            aliases: ['C+'],
            active: true,
            scaleVersion: 1,
          },
        ],
        currentLevel: null,
        projectionStatus: 'PENDING',
      }),
      setLevel,
    } satisfies PlayerLevelRepository,
    setLevel,
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('profile level routes', () => {
  it('lists the server-owned canonical scale for the authenticated player', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/level?sportCode=PADEL',
      headers: { authorization: `Bearer ${await token()}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      sportCode: 'PADEL',
      currentLevel: null,
      projectionStatus: 'PENDING',
      levels: [{ id: levelId, code: 'C+' }],
    });
  });

  it.each([
    [new Error('database unavailable'), 503, 'PROFILE_LEVEL_UNAVAILABLE'],
    [new PlayerLevelProjectionConflictError(), 409, 'PROFILE_LEVEL_PROJECTION_CONFLICT'],
  ] as const)(
    'keeps an unsuccessful projection read separate from pending (%s)',
    async (error, status, code) => {
      const repo = repository();
      repo.value.getState.mockRejectedValue(error);
      const app = await buildApp({
        config,
        logger: createLogger('profile-level-route-test', 'silent'),
        pool: fakePool(),
        playerLevelRepository: repo.value,
      });
      apps.push(app);
      const response = await app.inject({
        method: 'GET',
        url: '/user/api/v1/local-padel/profile/level',
        headers: { authorization: `Bearer ${await token()}` },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ code });
    },
  );

  it('derives the player and source for a non-PADEL sport command', async () => {
    const repo = repository();
    repo.setLevel.mockResolvedValue({
      outcome: 'applied',
      level: { ...level, sportCode: 'TENNIS' },
      replayed: false,
    });
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/profile/level',
      headers: {
        authorization: `Bearer ${await token()}`,
        'idempotency-key': 'profile-level-command-0001',
      },
      payload: { sportCode: 'TENNIS', levelId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ levelId, source: 'SELF_DECLARED' });
    expect(repo.setLevel).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        playerId: userId,
        sportCode: 'TENNIS',
        source: 'SELF_DECLARED',
        idempotencyKey: 'profile-level-command-0001',
      }),
    );
  });

  it('rejects caller-supplied actor and source fields', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/profile/level',
      headers: {
        authorization: `Bearer ${await token()}`,
        'idempotency-key': 'profile-level-command-0002',
      },
      payload: { sportCode: 'PADEL', levelId, playerId: userId, source: 'ONBOARDING' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'PROFILE_LEVEL_PAYLOAD_INVALID' });
    expect(repo.setLevel).not.toHaveBeenCalled();
  });

  it('reports CUP ownership instead of allowing self-declared overwrite', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'PUT',
      url: '/user/api/v1/local-padel/profile/level',
      headers: {
        authorization: `Bearer ${await token()}`,
        'idempotency-key': 'profile-level-command-cup-owned',
      },
      payload: { sportCode: 'PADEL', levelId },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'PROFILE_LEVEL_CUP_AUTHORITATIVE' });
    expect(repo.setLevel).not.toHaveBeenCalled();
  });

  it('publishes the established assessment without exposing its scoring operations', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/profile/level-assessment',
      headers: { authorization: `Bearer ${await token()}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      version: 'padel-self-assessment-v1',
      sportCode: 'PADEL',
      baseQuestionId: 'q1_1',
    });
    const payload: { readonly questions: readonly unknown[] } = response.json();
    expect(payload.questions).toHaveLength(21);
    expect(response.body).not.toContain('operation');
    expect(response.body).not.toContain('cap');
  });

  it('rejects a valid local PADEL assessment without writing a level', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/profile/level-assessment',
      headers: {
        authorization: `Bearer ${await token()}`,
        'idempotency-key': 'profile-level-assessment-0001',
      },
      payload: {
        sportCode: 'PADEL',
        assessmentVersion: 'padel-self-assessment-v1',
        answers: {
          q1_1: ['one_two_years'],
          q3_1: ['3_4'],
          q3_2: ['yes'],
          q3_3: ['regular'],
          q3_4: ['unstable'],
          q3_5: ['4_8'],
          q3_6: ['1_3'],
        },
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'PROFILE_LEVEL_CUP_AUTHORITATIVE' });
    expect(repo.setLevel).not.toHaveBeenCalled();
  });

  it('rejects client-computed assessment output and hidden-branch answers', async () => {
    const repo = repository();
    const app = await buildApp({
      config,
      logger: createLogger('profile-level-route-test', 'silent'),
      pool: fakePool(),
      playerLevelRepository: repo.value,
    });
    apps.push(app);
    const response = await app.inject({
      method: 'POST',
      url: '/user/api/v1/local-padel/profile/level-assessment',
      headers: {
        authorization: `Bearer ${await token()}`,
        'idempotency-key': 'profile-level-assessment-0002',
      },
      payload: {
        sportCode: 'PADEL',
        assessmentVersion: 'padel-self-assessment-v1',
        answers: { q1_1: ['less_month'], q4_6: ['3_plus'] },
        levelCode: 'A',
        numericScore: 10,
        playerId: userId,
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'LEVEL_ASSESSMENT_PAYLOAD_INVALID' });
    expect(repo.setLevel).not.toHaveBeenCalled();
  });
});

describe('profile onboarding', () => {
  async function fixture() {
    const status = { userId, displayName: 'Игрок ПадлхАБ', missing: ['firstName'], city: null };
    const repository = {
      get: vi.fn().mockResolvedValue(status),
      save: vi.fn().mockResolvedValue({ ...status, missing: [] }),
    };
    const app = await buildApp({
      config,
      logger: createLogger('onboarding', 'silent'),
      pool: fakePool(),
      profileOnboardingRepository: repository,
    });
    apps.push(app);
    const headers = {
      authorization: 'Bearer ' + (await token()),
      'idempotency-key': 'profile-onboarding-command-0001',
    };
    return { app, repository, headers, url: '/user/api/v1/local-padel/profile/onboarding' };
  }
  it('checks session, tenant and subject and never trusts phone or CUP fields', async () => {
    const { app, repository, headers, url } = await fixture();
    const read = await app.inject({ url, headers });
    expect(read.statusCode).toBe(200);
    expect(read.headers['cache-control']).toContain('no-store');
    expect(repository.get).toHaveBeenCalledWith(tenantId, userId);
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(
      (await app.inject({ url, headers: { authorization: 'Bearer ' + (await token([])) } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url,
          headers,
          method: 'PUT',
          payload: { userId: levelId, firstName: 'Анна' },
        })
      ).statusCode,
    ).toBe(403);
    for (const fields of [
      { firstName: '79990000001_test' },
      { phone: 'changed' },
      { birthDate: '2100-01-01' },
      { birthDate: '2024-02-31' },
      { level: 8 },
      { level: 3, assessment: { version: 'v', answers: {} } },
      { email: 'invalid' },
      { gender: 'U' },
      { levelId },
    ]) {
      expect(
        (await app.inject({ method: 'PUT', url, headers, payload: { userId, ...fields } }))
          .statusCode,
      ).toBe(400);
    }
    expect(repository.save).not.toHaveBeenCalled();
  });
  it('computes a preliminary estimate only from valid answers', async () => {
    const { app, repository, headers, url } = await fixture();
    const assessment = {
      version: 'padel-self-assessment-v1',
      answers: {
        q1_1: ['less_month'],
        q1_2: ['no'],
        q1_3: ['try_new'],
        q1_4: ['hard'],
        q1_5: ['rest'],
      },
    };
    const result = await app.inject({
      url,
      headers,
      method: 'PUT',
      payload: { userId, assessment },
    });
    expect(result.statusCode).toBe(200);
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId, tenantId, fields: { level: 1 } }),
    );
  });
  it('keeps withdrawal and removal available without bypassing the original command handlers', async () => {
    const { app, repository, headers } = await fixture();
    const base = '/user/api/v1/local-padel/';
    const community = 'communities/' + levelId;
    const post = community + '/posts/' + userId;
    for (const [method, path] of [
      ['DELETE', 'profile/photo'],
      ['POST', community + '/join-requests/' + userId + '/cancel'],
      ['POST', community + '/members/me/leave'],
      ['POST', post + '/archive'],
      ['POST', post + '/comments/' + levelId + '/archive'],
      ['DELETE', post + '/reaction'],
      ['DELETE', community + '/comments/' + levelId + '/reaction'],
    ] as const) {
      const result = await app.inject({ url: base + path, method, headers, payload: {} });
      expect(result.body, path).not.toContain('PROFILE_INCOMPLETE');
      expect(result.body, path).not.toContain('Route ' + method + ':');
    }
    expect(repository.get).not.toHaveBeenCalled();
    for (const [method, path] of [
      ['POST', 'profile/photo'],
      ['POST', community + '/posts'],
      ['POST', post + '/restore'],
      ['POST', post + '/comments'],
      ['POST', post + '/comments/' + levelId + '/restore'],
      ['PUT', post + '/reaction'],
    ] as const) {
      const result = await app.inject({ url: base + path, method, headers, payload: {} });
      expect(result.body, path).toContain('PROFILE_INCOMPLETE');
    }
  });
  it('blocks friend requests and mutations before domain handlers and fails closed on read errors', async () => {
    const { app, repository, headers } = await fixture();
    for (const path of [
      'profile/friends/' + levelId,
      'conversations/direct',
      'conversations/' + levelId + '/messages',
      'games',
      'subscription-purchase-operations/quote',
      'subscription-purchase-operations',
      'subscription-purchase-operations/' + levelId + '/payment-launch',
      'community-direct-invites/redeem',
      'communities/' + levelId + '/members/me/join',
      'tournaments/' + levelId + '/registrations',
      'trainings/' + levelId + '/registrations',
      'games/' + levelId + '/join',
    ]) {
      const response = await app.inject({
        url: '/user/api/v1/local-padel/' + path,
        method: 'POST',
        headers: {
          ...headers,
          authorization:
            'Bearer ' +
            (await token([
              'profile.read',
              'chat.direct.create',
              'chat.message.send',
              'games.read',
              'games.play',
            ])),
        },
        payload: {},
      });
      expect(response.body, path).toContain('PROFILE_INCOMPLETE');
    }
    repository.get.mockRejectedValue(new Error('db unavailable'));
    const denied = await app.inject({
      url: '/user/api/v1/local-padel/profile/friends/' + levelId,
      method: 'POST',
      headers,
      payload: {},
    });
    expect(denied.statusCode).toBe(503);
  });
});
