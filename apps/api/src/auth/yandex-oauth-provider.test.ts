import { describe, expect, it, vi } from 'vitest';

import {
  YandexOAuthProvider,
  type YandexOAuthMetric,
  type YandexOAuthProviderOptions,
} from './yandex-oauth-provider.js';

const options: YandexOAuthProviderOptions = {
  clientId: 'padlhub-yandex-client',
  clientSecret: 'synthetic-yandex-client-secret',
  redirectUri: 'https://app.example.test/user/api/v1/local-padel/auth/yandex/callback',
  scopes: '',
  timeoutMs: 1_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('YandexOAuthProvider', () => {
  it('builds the direct Yandex authorization URL with PKCE and the approved redirect URI', () => {
    const provider = new YandexOAuthProvider({
      ...options,
      scopes: 'login:info login:email',
    });
    const url = new URL(
      provider.createAuthorizationUrl({
        state: 'browser-bound-state-0123456789',
        codeChallenge: 'pkce-challenge',
      }),
    );
    expect(url.origin).toBe('https://oauth.yandex.ru');
    expect(url.pathname).toBe('/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(options.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(options.redirectUri);
    expect(url.searchParams.get('state')).toBe('browser-bound-state-0123456789');
    expect(url.searchParams.get('code_challenge')).toBe('pkce-challenge');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('login:info login:email');
  });

  it('exchanges the code with the client secret and maps the Yandex user to a stable subject', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 1000034426,
          login: 'padel-user',
          client_id: options.clientId,
          first_name: 'Иван',
          last_name: 'Петров',
          default_phone: { number: '+79037659418' },
        }),
      );
    const provider = new YandexOAuthProvider({
      ...options,
      fetchImplementation,
    });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-test-correlation',
      }),
    ).resolves.toEqual({
      issuer: 'https://login.yandex.ru',
      subject: '1000034426',
      displayName: 'Иван Петров',
      phoneE164: '+79037659418',
    });

    const [tokenUrl, tokenInit] = fetchImplementation.mock.calls[0] as [URL, RequestInit];
    expect(tokenUrl.toString()).toBe('https://oauth.yandex.ru/token');
    expect(tokenInit.method).toBe('POST');
    if (typeof tokenInit.body !== 'string') throw new Error('expected form body');
    const tokenBody = new URLSearchParams(tokenInit.body);
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenBody.get('client_id')).toBe(options.clientId);
    expect(tokenBody.get('client_secret')).toBe(options.clientSecret);
    expect(tokenBody.get('redirect_uri')).toBe(options.redirectUri);
    expect(tokenBody.get('code_verifier')).toBe('pkce-verifier');

    const [infoUrl, infoInit] = fetchImplementation.mock.calls[1] as [URL, RequestInit];
    expect(infoUrl.toString()).toBe('https://login.yandex.ru/info?format=json');
    expect(infoInit.headers).toMatchObject({ Authorization: 'OAuth yandex-access-token' });
  });

  it('maps an invalid authorization code to AUTH_CODE_INVALID without exposing provider details', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: 'invalid_grant' }, 400));
    const provider = new YandexOAuthProvider({
      ...options,
      fetchImplementation,
    });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'expired-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-invalid-grant',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
  });

  it('uses the provider phone only as optional account-link evidence, not as a login key', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: '1000034426',
          login: 'padel-user',
          client_id: options.clientId,
          default_phone: { number: '+7 (903) 765-94-18' },
        }),
      );
    const provider = new YandexOAuthProvider({ ...options, fetchImplementation });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-phone',
      }),
    ).resolves.toMatchObject({ subject: '1000034426', phoneE164: '+79037659418' });
  });

  it('logs presence-only phone claim diagnostics without the phone value', async () => {
    const metrics: YandexOAuthMetric[] = [];
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: '1000034426',
          login: 'padel-user',
          client_id: options.clientId,
          default_phone: { number: '+7 (903) 765-94-18' },
          scope: 'login:default_phone login:info',
        }),
      );
    const provider = new YandexOAuthProvider({
      ...options,
      fetchImplementation,
      onMetric: (metric) => metrics.push(metric),
    });

    await provider.exchangeAuthorizationCode({
      code: 'authorization-code',
      codeVerifier: 'pkce-verifier',
      redirectUri: options.redirectUri,
      correlationId: 'yandex-oauth-phone-diagnostic',
    });
    const userInfo = metrics.find(
      (metric) => metric.operation === 'user_info' && metric.outcome === 'success',
    );
    expect(userInfo?.profileDiagnostics).toEqual({
      fieldNames: ['client_id', 'default_phone', 'id', 'login', 'scope'],
      defaultPhone: 'normalized',
      scopes: ['login:default_phone', 'login:info'],
    });
    expect(JSON.stringify(metrics)).not.toContain('903');
  });

  it('distinguishes missing, null and unparseable default_phone claims', async () => {
    for (const [profile, expected] of [
      [{ id: '1000034426' }, 'absent'],
      [{ id: '1000034426', default_phone: null }, 'null'],
      [{ id: '1000034426', default_phone: { number: null } }, 'number_missing'],
      [{ id: '1000034426', default_phone: { number: '123' } }, 'number_invalid'],
    ] as const) {
      const metrics: YandexOAuthMetric[] = [];
      const fetchImplementation = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
        .mockResolvedValueOnce(jsonResponse(profile));
      const provider = new YandexOAuthProvider({
        ...options,
        fetchImplementation,
        onMetric: (metric) => metrics.push(metric),
      });
      await provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-phone-state',
      });
      expect(metrics.at(-1)?.profileDiagnostics?.defaultPhone).toBe(expected);
    }
  });

  it('accepts nullable optional profile fields and synthesizes a non-empty display name', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 1000034426,
          login: null,
          client_id: null,
          first_name: null,
          last_name: null,
          real_name: null,
          default_phone: { number: null },
        }),
      );
    const provider = new YandexOAuthProvider({ ...options, fetchImplementation });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-null-fields',
      }),
    ).resolves.toEqual({
      issuer: 'https://login.yandex.ru',
      subject: '1000034426',
      displayName: 'Пользователь Яндекс',
    });
  });

  it('accepts an absent duplicate client_id after our confidential code exchange', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(jsonResponse({ id: '1000034426', login: 'padel-user' }));
    const provider = new YandexOAuthProvider({ ...options, fetchImplementation });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-no-client-id',
      }),
    ).resolves.toMatchObject({ subject: '1000034426', displayName: 'padel-user' });
  });

  it('logs only invalid field names and a stable reason when the profile shape is rejected', async () => {
    const metrics: YandexOAuthMetric[] = [];
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(jsonResponse({ login: 'padel-user', client_id: options.clientId }));
    const provider = new YandexOAuthProvider({
      ...options,
      fetchImplementation,
      onMetric: (metric) => metrics.push(metric),
    });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-missing-id',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_PROVIDER_UNAVAILABLE' });
    expect(metrics).toContainEqual(
      expect.objectContaining({
        operation: 'user_info',
        outcome: 'invalid',
        invalidReason: 'schema',
        invalidPaths: ['id'],
        correlationId: 'yandex-oauth-missing-id',
      }),
    );
  });

  it('fails closed and records the reason when user information belongs to another Yandex client', async () => {
    const metrics: YandexOAuthMetric[] = [];
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'yandex-access-token' }))
      .mockResolvedValueOnce(
        jsonResponse({ id: '1000034426', login: 'padel-user', client_id: 'another-client' }),
      );
    const provider = new YandexOAuthProvider({
      ...options,
      fetchImplementation,
      onMetric: (metric) => metrics.push(metric),
    });

    await expect(
      provider.exchangeAuthorizationCode({
        code: 'authorization-code',
        codeVerifier: 'pkce-verifier',
        redirectUri: options.redirectUri,
        correlationId: 'yandex-oauth-client-mismatch',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_PROVIDER_UNAVAILABLE' });
    expect(metrics).toContainEqual(
      expect.objectContaining({
        operation: 'user_info',
        outcome: 'invalid',
        invalidReason: 'client_id_mismatch',
        correlationId: 'yandex-oauth-client-mismatch',
      }),
    );
  });
});
