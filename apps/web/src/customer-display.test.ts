import { afterEach, expect, it, vi } from 'vitest';
import { PadlHubApiClient } from '@phub/api-sdk';
import { monthlyDisplayReporter, canDispatchPaidDisplay } from './monthly-purchase-attempt.js';

const operationId = '10000000-0000-8000-8000-000000000001';
const receiptId = '10000000-0000-4000-8000-000000000002';
const grant = {
  receiptId,
  templateCode: 'PAID',
  locale: 'ru-RU',
  expiresAt: '2099-01-01T00:00:00.000Z',
};
afterEach(() => {
  vi.unstubAllEnvs();
});

function setup(sessionMode: 'cookie' | 'memory' = 'cookie') {
  const calls: { url: string; init: RequestInit }[] = [];
  let principal: string | null = 'epoch';
  let visible = true;
  const controller = new AbortController();
  const expired = vi.fn();
  const reply = vi.fn(() => Promise.resolve(Response.json(grant)));
  const client = new PadlHubApiClient({
    baseUrl: 'https://synthetic.invalid',
    tenantKey: 'demo',
    platform: 'web',
    sessionMode,
    appVersion: 'synthetic',
    onSessionExpired: expired,
    initialAccessToken: 'synthetic-access',
    fetchImplementation: (url, init) => {
      if (typeof url !== 'string' || !init) throw new Error('SDK request must be explicit');
      calls.push({ url, init });
      return reply();
    },
  });
  const report = monthlyDisplayReporter(client, () => principal);
  return {
    calls,
    client,
    reply,
    expired,
    controller,
    retire() {
      principal = null;
    },
    hide() {
      visible = false;
    },
    send: () => report(operationId, 'epoch', () => visible, controller.signal),
  };
}

it('does not report without explicit opt-in or without a visible original principal', async () => {
  vi.stubEnv('VITE_CUSTOMER_DISPLAY', undefined);
  const f = setup();
  await f.send();
  vi.stubEnv('VITE_CUSTOMER_DISPLAY', '1');
  f.retire();
  await f.send();
  expect(f.calls).toHaveLength(0);
  const other = setup();
  other.hide();
  await other.send();
  expect(other.calls).toHaveLength(0);
});

it.each([
  'retired',
  'token',
  'hidden',
  'unmounted',
  'wrong-template',
  'wrong-locale',
  'expired',
  'invalid-id',
] as const)('never confirms after %s', async (reason) => {
  vi.stubEnv('VITE_CUSTOMER_DISPLAY', '1');
  const f = setup();
  const response = { ...grant };
  if (reason === 'wrong-template') response.templateCode = 'FAILED';
  if (reason === 'wrong-locale') response.locale = 'en-US';
  if (reason === 'expired') response.expiresAt = '2020-01-01T00:00:00.000Z';
  if (reason === 'invalid-id') response.receiptId = 'invalid';
  f.reply.mockResolvedValueOnce(Response.json(response));
  const pending = f.send();
  expect(canDispatchPaidDisplay(f.controller.signal)).toBe(true);
  if (reason === 'retired') f.retire();
  if (reason === 'hidden') f.hide();
  if (reason === 'token') f.client.setAccessToken('synthetic-rotated');
  if (reason === 'unmounted') f.controller.abort();
  await pending.catch(() => {});
  expect(f.calls).toHaveLength(1);
  expect(canDispatchPaidDisplay(f.controller.signal)).toBe(false);
});

it.each(['issue', 'confirm'] as const)(
  'no refresh, logout, purchase or retry on %s denial',
  async (action) => {
    vi.stubEnv('VITE_CUSTOMER_DISPLAY', '1');
    const f = setup();
    if (action === 'confirm') f.reply.mockResolvedValueOnce(Response.json(grant));
    f.reply.mockResolvedValueOnce(Response.json({ code: 'DENIED' }, { status: 401 }));
    await expect(f.send()).rejects.toMatchObject({ status: 401 });
    expect(f.calls).toHaveLength(action === 'issue' ? 1 : 2);
    expect(f.expired).not.toHaveBeenCalled();
    expect(f.client.getAccessToken()).toBe('synthetic-access');
    for (const { url, init } of f.calls) {
      expect(url).toBe('https://synthetic.invalid/user/api/v1/demo/customer-displays');
      expect(init).toMatchObject({
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        method: 'POST',
      });
      const headers = new Headers(init.headers);
      expect(headers.get('x-app-platform')).toBe('web');
      expect(headers.get('idempotency-key')).toMatch(/^[a-f0-9-]{36}$/);
      expect(headers.has('cookie')).toBe(false);
    }
    expect(f.calls[0]?.init.body).toBe(JSON.stringify({ action: 'issue', operationId }));
    if (action === 'confirm') {
      expect(f.calls[1]?.init.body).toBe(
        JSON.stringify({ action: 'confirm', receiptId, templateCode: 'PAID', locale: 'ru-RU' }),
      );
    }
  },
);

it('never sends in memory-session mode where a 401 would terminate the session', async () => {
  vi.stubEnv('VITE_CUSTOMER_DISPLAY', '1');
  const f = setup('memory');
  await expect(f.send()).rejects.toBeDefined();
  expect(f.calls).toHaveLength(0);
  expect(f.client.getAccessToken()).toBe('synthetic-access');
  expect(f.expired).not.toHaveBeenCalled();
});
