import { describe, expect, it, vi } from 'vitest';

import { PadlHubApiClient, type AuthenticatedSession } from './index.js';

const attemptId = 'ed120c5d-0a4f-45f7-8b1d-7f6a1e2d3c4b';
const expiresAt = '2026-12-23T12:30:00.000Z';
const session: AuthenticatedSession = {
  accessToken: 'padlhub-access-token-that-is-long-enough',
  tokenType: 'Bearer',
  expiresAt: '2026-12-23T12:40:00.000Z',
  user: { id: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca', displayName: 'Алексей' },
  context: {
    tenantId: '86afbe01-0318-4dd2-bc25-303b7bf0d430',
    userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
    displayName: 'Алексей',
    phoneLast4: '4567',
    roles: ['client'],
    permissions: ['profile.read'],
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Correlation-ID': 'bot-auth-test' },
  });
}

function client(fetcher: typeof fetch): PadlHubApiClient {
  return new PadlHubApiClient({
    baseUrl: 'https://api.padlhub.test/',
    tenantKey: 'local-padel',
    platform: 'web',
    appVersion: '1.2.3',
    fetchImplementation: fetcher,
  });
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function stringRequestBody(body: BodyInit | null | undefined): string {
  if (typeof body !== 'string') throw new Error('Expected a string request body');
  return body;
}

describe('PadlHubApiClient bot-auth methods', () => {
  it('creates a bot attempt with the browser cookie boundary and legal acceptance', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        attemptId,
        botUrl: 'https://t.me/bot?start=auth_x',
        presenceCode: '123456',
        expiresAt,
      }),
    );
    const api = client(fetcher);
    await expect(
      api.createBotAuthAttempt({
        provider: 'TELEGRAM',
        phoneE164: '+79990000001',
        acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
      }),
    ).resolves.toMatchObject({ attemptId, presenceCode: '123456' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(requestUrl(url)).toBe(
      'https://api.padlhub.test/user/api/v1/local-padel/auth/bot/attempts',
    );
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(header(init, 'Idempotency-Key')).toBeTruthy();
    expect(JSON.parse(stringRequestBody(init?.body))).toEqual({
      provider: 'TELEGRAM',
      phoneE164: '+79990000001',
      acceptance: { publicOfferAccepted: true, personalDataPolicyAccepted: true },
    });
  });

  it('sends the return proof only in a credentialed POST body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(session));
    const returnToken = 'x'.repeat(43);
    await client(fetcher).completeBotAuthAttempt(
      attemptId,
      { returnToken },
      'bot-return-idempotency-1',
    );
    const [url, init] = fetcher.mock.calls[0]!;
    expect(requestUrl(url)).not.toContain(returnToken);
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(JSON.parse(stringRequestBody(init?.body))).toEqual({ returnToken });
  });

  it('polls the attempt and completes it with the caller supplied idempotency key', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ state: 'APPROVED', expiresAt }))
      .mockResolvedValueOnce(jsonResponse(session));
    const api = client(fetcher);
    await expect(api.getBotAuthAttempt(attemptId)).resolves.toMatchObject({ state: 'APPROVED' });
    expect(requestUrl(fetcher.mock.calls[0]![0])).toBe(
      'https://api.padlhub.test/user/api/v1/local-padel/auth/bot/attempts/' + attemptId,
    );
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'include' });

    await expect(
      api.completeBotAuthAttempt(
        attemptId,
        { completionCode: '654321' },
        'bot-complete-idempotency-1',
      ),
    ).resolves.toMatchObject({ context: { userId: session.context.userId } });
    const [, init] = fetcher.mock.calls[1]!;
    expect(requestUrl(fetcher.mock.calls[1]![0])).toContain('/complete');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(header(init, 'Idempotency-Key')).toBe('bot-complete-idempotency-1');
    expect(JSON.parse(stringRequestBody(init?.body))).toEqual({ completionCode: '654321' });
    expect(api.getAccessToken()).toBe(session.accessToken);
  });

  it('cancels an attempt through the same-purpose endpoint without a new session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const api = client(fetcher);
    await api.cancelBotAuthAttempt(attemptId, 'bot-cancel-idempotency-1');
    const [url, init] = fetcher.mock.calls[0]!;
    expect(requestUrl(url)).toContain('/auth/bot/attempts/' + attemptId + '/cancel');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(header(init, 'Idempotency-Key')).toBe('bot-cancel-idempotency-1');
    expect(api.getAccessToken()).toBeUndefined();
  });
});
