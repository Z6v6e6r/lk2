import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerProfileEditorRoutes } from './profile-editor-routes.js';

it('binds private reads and commands to the authenticated subject and validates fields before saving', async () => {
  const userId = randomUUID(),
    tenant = randomUUID(),
    key = randomUUID();
  const app = fastify();
  let permissions: string[] = [];
  const read = vi.fn().mockResolvedValue({ userId, email: 'self@example.test' });
  const apply = vi.fn().mockResolvedValue({ userId, version: 1 });
  app.addHook('preHandler', (req, _reply, done) => {
    req.tenantId = tenant;
    req.padlHubClaims = {
      sub: userId,
      permissions,
      sid: randomUUID(),
      roles: ['client'],
      tenants: [tenant],
    };
    done();
  });
  registerProfileEditorRoutes(app, {
    repository: { read, apply },
    enabled: true,
    mailEnabled: false,
    authenticatedTenantHandlers: [],
    commandHandlers: [],
  });
  const url = '/user/api/v1/test/profile/editor';
  const fields = {
    firstName: 'Анна',
    lastName: 'Тестовая',
    birthDate: '1999-02-01',
    gender: 'F',
    telegram: 'example',
    side: 'BOTH',
    hand: 'LEFT',
    style: 'BALANCED',
  };
  const save = { action: 'save', version: 0, userId, fields };
  const put = (payload: object) =>
    app.inject({ url, method: 'PUT', payload, headers: { 'idempotency-key': key } });
  try {
    expect((await app.inject({ url })).statusCode).toBe(403);
    expect(read).not.toHaveBeenCalled();
    permissions = ['profile.read'];
    const self = await app.inject({ url });
    expect(self.headers['cache-control']).toBe('private, no-store');
    expect(read).toHaveBeenCalledWith(tenant, userId);
    read.mockResolvedValueOnce({ userId: randomUUID(), email: 'other@example.test' });
    const mismatch = await app.inject({ url });
    expect(mismatch.statusCode).toBe(503);
    expect(mismatch.body).not.toContain('other@example.test');
    expect((await put({ ...save, userId: randomUUID() })).statusCode).toBe(403);
    expect(
      (await put({ userId, version: 0, action: 'request', email: 'own@example.test' })).statusCode,
    ).toBe(503);
    for (const change of [
      { birthDate: '2099-01-01' },
      { birthDate: '2001-02-29' },
      { telegram: 't.me/fake' },
      { verified: true },
      { level: 7 },
      { firstName: '123' },
      { hand: 'ANY' },
    ]) {
      expect((await put({ ...save, fields: { ...fields, ...change } })).statusCode).toBe(400);
    }
    expect(apply).not.toHaveBeenCalled();
    expect((await put(save)).statusCode).toBe(200);
    expect(apply).toHaveBeenCalledWith(tenant, save, key, expect.any(String));
    apply.mockResolvedValueOnce('conflict');
    expect((await put(save)).statusCode).toBe(409);
  } finally {
    await app.close();
  }
});

it('keeps GET and PUT closed until the editor is explicitly enabled', async () => {
  const app = fastify();
  const repository = { read: vi.fn(), apply: vi.fn() };
  app.addHook('preHandler', (req, _reply, done) => {
    req.tenantId = randomUUID();
    req.padlHubClaims = {
      sub: randomUUID(),
      permissions: ['profile.read'],
      tenants: [req.tenantId],
      roles: ['client'],
      sid: randomUUID(),
    };
    done();
  });
  registerProfileEditorRoutes(app, {
    enabled: false,
    mailEnabled: true,
    repository,
    authenticatedTenantHandlers: [],
    commandHandlers: [],
  });
  try {
    for (const method of ['GET', 'PUT'] as const)
      expect(
        (await app.inject({ method, url: '/user/api/v1/test/profile/editor' })).statusCode,
      ).toBe(503);
    expect(repository.read).not.toHaveBeenCalled();
    expect(repository.apply).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
