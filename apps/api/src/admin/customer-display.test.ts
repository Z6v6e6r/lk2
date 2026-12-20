import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerCustomerDisplay, customerObserver } from './customer-display.js';

it('accepts only current session commands, never forwards purchase payloads or awaits failing analytics', async () => {
  expect(await customerObserver(undefined, vi.fn())).toBeUndefined();
  const app = Fastify();
  const operationId = randomUUID(),
    receiptId = randomUUID(),
    userId = randomUUID(),
    sessionId = randomUUID();
  const receipt = {
    templateCode: 'PAID',
    locale: 'ru-RU' as const,
    receiptId,
    expiresAt: new Date().toISOString(),
  };
  const observer = {
    observe: vi.fn().mockRejectedValue(new Error('offline')),
    issue: vi.fn().mockResolvedValue(receipt),
    confirm: vi.fn().mockResolvedValue({ replayed: false, id: randomUUID() }),
  };
  app.decorate('accessSessionChecker', () => Promise.resolve(true));
  let active = true;
  app.addHook('onRequest', (r, _p, done) => {
    if (active) {
      r.tenantId = randomUUID();
      r.padlHubClaims = { sub: userId, sid: sessionId, roles: ['client'] } as never;
    }
    done();
  });
  registerCustomerDisplay(app, observer, []);
  const prefix = '/user/api/v1/:tenantKey/subscription-purchase-operations';
  const value = { operationId, status: 'PAID', provider: 'private' };
  app.post(prefix, () => Promise.resolve(value));
  const headers = { 'x-app-platform': 'ios', 'idempotency-key': randomUUID() };
  const post = (payload: Record<string, unknown>, query = '') =>
    app.inject({
      method: 'POST',
      url: '/user/api/v1/demo/customer-displays' + query,
      headers,
      payload,
    });
  try {
    const paid = await app.inject({
      method: 'POST',
      url: prefix.replace(':tenantKey', 'demo'),
      headers,
    });
    expect(paid.json()).toEqual(value);
    expect(observer.observe).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'IOS', sessionId, userId }),
      operationId,
    );
    expect(JSON.stringify(observer.observe.mock.calls)).not.toContain('private');
    const issue = { action: 'issue', operationId };
    expect((await post({ ...issue, userId })).statusCode).toBe(400);
    expect((await post(issue, '?stationId=untrusted')).statusCode).toBe(400);
    expect((await post(issue)).json()).toEqual(receipt);
    const confirm = { action: 'confirm', receiptId, templateCode: 'PAID', locale: 'ru-RU' };
    expect((await post({ ...confirm, templateCode: 'CANCELLED' })).statusCode).toBe(400);
    expect((await post(confirm)).statusCode).toBe(200);
    active = false;
    expect((await post(confirm)).statusCode).toBe(403);
    expect(observer.confirm).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});
