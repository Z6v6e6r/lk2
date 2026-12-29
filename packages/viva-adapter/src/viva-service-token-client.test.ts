import { describe, expect, it, vi } from 'vitest';
import { VivaServiceTokenClient, VivaServiceTokenError } from './viva-service-token-client.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function client(fetchImplementation: typeof fetch, now: () => number) {
  return new VivaServiceTokenClient({
    tokenUrl: 'https://kc.vivacrm.test/realms/prod/protocol/openid-connect/token',
    clientId: 'synthetic-client',
    username: 'synthetic-user',
    password: 'synthetic-password',
    timeoutMs: 500,
    now,
    fetchImplementation,
  });
}

describe('VivaServiceTokenClient', () => {
  it('uses the service password grant, caches the token and renews it before expiry', async () => {
    let clock = 1_000_000;
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'token-one', expires_in: 3600 }))
      .mockResolvedValueOnce(json({ access_token: 'token-two', expires_in: 3600 }));
    const subject = client(fetchImplementation, () => clock);

    await expect(subject.getAccessToken()).resolves.toBe('token-one');
    await expect(subject.getAccessToken()).resolves.toBe('token-one');
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImplementation.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://kc.vivacrm.test/realms/prod/protocol/openid-connect/token');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.body).toBe(
      new URLSearchParams({
        grant_type: 'password',
        client_id: 'synthetic-client',
        username: 'synthetic-user',
        password: 'synthetic-password',
      }).toString(),
    );

    clock += 3_600_000 - 60_000;
    await expect(subject.getAccessToken()).resolves.toBe('token-two');
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent renewals into one token request', async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((resolver) => {
      resolve = resolver;
    });
    const fetchImplementation = vi.fn().mockReturnValue(pending);
    const subject = client(fetchImplementation, () => 1);

    const first = subject.getAccessToken();
    const second = subject.getAccessToken();
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    resolve(json({ access_token: 'shared-token', expires_in: 3600 }));
    await expect(Promise.all([first, second])).resolves.toEqual(['shared-token', 'shared-token']);
  });

  it('fails closed on an unavailable or malformed token endpoint response', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(json({ error: 'invalid_grant' }, 401))
      .mockResolvedValueOnce(json({ access_token: 'missing-expiry' }))
      .mockResolvedValueOnce(json({ access_token: 'bad-expiry', expires_in: 0 }));
    const subject = client(fetchImplementation, () => 1);

    await expect(subject.getAccessToken()).rejects.toMatchObject({
      code: 'VIVA_SERVICE_TOKEN_UNAVAILABLE',
      status: 401,
    });
    await expect(subject.getAccessToken()).rejects.toBeInstanceOf(VivaServiceTokenError);
    await expect(subject.getAccessToken()).rejects.toMatchObject({
      code: 'VIVA_SERVICE_TOKEN_RESPONSE_INVALID',
    });
  });
});
