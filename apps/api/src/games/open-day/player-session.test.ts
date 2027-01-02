import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { it, expect } from 'vitest';
import { scenario } from '../share-settlement/scenario.test-fixture.js';
import type { OpenOptions } from '../open-seats/contract.js';
import { bindPlayerSession } from './player-session.js';

function setup() {
  const tenantId = uid(),
    actorId = uid();
  const claims = {
    sub: actorId,
    tenants: [tenantId],
    aud: 'player',
    permissions: ['games.play'],
    exp: Math.floor(Date.now() / 1000) + 3600,
    sid: uid(),
  };
  const request = { tenantId, padlHubClaims: claims } as unknown as FastifyRequest;
  const subject = { tenantId, actorId, tenantKey: 'sandbox', stationId: uid() };
  const options = {
    environment: 'local',
    port: scenario().seat(1).source.port,
    authorize: () => Promise.resolve({ ...subject }),
    canReadCreation: () => Promise.resolve(true),
  } as unknown as OpenOptions;
  const auth = {
    isAccessSessionActive: () => Promise.resolve(true),
    getUserContext: () => Promise.resolve({ id: actorId, tenantId, displayName: 'test' }),
  };
  const bind = () =>
    bindPlayerSession(options, request, auth, {
      JWT_AUDIENCE: 'player',
      JWT_ADMIN_AUDIENCE: 'admin',
    });
  return { claims, request, subject, auth, options, bind };
}
it('pins one authenticated request without exposing a session id', async () => {
  const f = setup(),
    current = await f.bind(),
    grant = await current(f.request);
  expect(grant?.grantId).toMatch(/^[a-f0-9-]{36}$/);
  expect(grant).toEqual({
    ...f.subject,
    grantId: grant?.grantId,
    expiresAt: new Date(f.claims.exp * 1000).toISOString(),
    permission: 'games.play',
  });
  expect(await current(f.request)).toEqual(grant);
  expect((await (await f.bind())(f.request))?.grantId).not.toBe(grant?.grantId);
  await expect(current({ ...f.request })).rejects.toThrow();
});
it('fails closed on revocation, different account, scope drift or non-player authority', async () => {
  type F = ReturnType<typeof setup>;
  const changes: ((f: F) => void)[] = [
    (f) => {
      f.auth.isAccessSessionActive = () => Promise.resolve(false);
    },
    (f) => {
      f.auth.getUserContext = () => Promise.reject(Error('offline'));
    },
    (f) => {
      f.options.canReadCreation = () => Promise.resolve(false);
    },
    (f) => {
      f.subject.stationId = uid();
    },
    (f) => {
      f.subject.actorId = uid();
    },
    (f) => {
      f.claims.sid = uid();
    },
    (f) => {
      f.claims.exp++;
    },
    (f) => {
      f.claims.exp = 1;
    },
    (f) => {
      f.claims.aud = 'admin';
    },
    (f) => {
      f.claims.permissions = [];
    },
    (f) => {
      f.claims.tenants = [];
    },
    (f) => {
      Object.assign(f.request, { cupAdminDelegated: true });
    },
    (f) => {
      Object.assign(f.options, { environment: 'production' });
    },
  ];
  for (const change of changes) {
    const f = setup(),
      current = await f.bind();
    change(f);
    await expect(current(f.request)).rejects.toThrow();
  }
});
