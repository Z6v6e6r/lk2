import {
  IdentityProviderError,
  normalizePhoneE164,
  type VerifiedExternalIdentity,
} from '@phub/auth';
import { z } from 'zod';

export const DIRECT_YANDEX_AUTHORIZATION_URL = 'https://oauth.yandex.ru/authorize';
export const DIRECT_YANDEX_TOKEN_URL = 'https://oauth.yandex.ru/token';
export const DIRECT_YANDEX_USERINFO_URL = 'https://login.yandex.ru/info';
export const DIRECT_YANDEX_ISSUER = 'https://login.yandex.ru';

export interface YandexOAuthMetric {
  readonly operation: 'token_exchange' | 'user_info';
  readonly outcome: 'success' | 'invalid' | 'rate_limited' | 'unavailable';
  readonly status?: number;
  readonly correlationId?: string;
  readonly durationMs: number;
}

export interface YandexOAuthProviderOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly scopes: string;
  readonly timeoutMs: number;
  readonly fetchImplementation?: typeof fetch;
  readonly onMetric?: (metric: YandexOAuthMetric) => void;
}

export interface YandexOAuthProviderPort {
  createAuthorizationUrl(input: { readonly state: string; readonly codeChallenge: string }): string;
  exchangeAuthorizationCode(input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly correlationId: string;
  }): Promise<VerifiedExternalIdentity>;
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

const yandexUserInfoSchema = z
  .object({
    id: z.union([z.string().min(1), z.number().finite()]).transform((value) => String(value)),
    login: z.string().min(1),
    client_id: z.string().min(1),
    real_name: z.string().optional(),
    first_name: z.string().optional(),
    last_name: z.string().optional(),
    default_phone: z
      .object({ number: z.string().min(1) })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Direct Yandex ID OAuth 2.0 authorization-code client. This is not the Viva Keycloak broker:
 * the client id, redirect URI and secret are PadlHub's own Yandex OAuth application's values.
 */
export class YandexOAuthProvider implements YandexOAuthProviderPort {
  private readonly fetchImplementation: typeof fetch;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  public constructor(private readonly options: YandexOAuthProviderOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  public createAuthorizationUrl(input: {
    readonly state: string;
    readonly codeChallenge: string;
  }): string {
    const url = new URL(DIRECT_YANDEX_AUTHORIZATION_URL);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      ...(this.options.scopes.trim() ? { scope: this.options.scopes.trim() } : {}),
    }).toString();
    return url.toString();
  }

  public async exchangeAuthorizationCode(input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly correlationId: string;
  }): Promise<VerifiedExternalIdentity> {
    const startedAt = Date.now();
    const tokenUrl = new URL(DIRECT_YANDEX_TOKEN_URL);
    let response: Response;
    try {
      response = await this.fetchWithPolicy(
        tokenUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Correlation-ID': input.correlationId,
          },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: this.options.clientId,
            client_secret: this.options.clientSecret,
            code: input.code,
            redirect_uri: input.redirectUri,
            code_verifier: input.codeVerifier,
          }).toString(),
        },
        false,
      );
    } catch (error) {
      this.emit(
        { operation: 'token_exchange', outcome: 'unavailable', correlationId: input.correlationId },
        startedAt,
      );
      throw error;
    }

    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => undefined);
      const error =
        payload && typeof payload === 'object' && 'error' in payload ? payload.error : undefined;
      const providerError = typeof error === 'string' ? error : undefined;
      const outcome =
        response.status === 429
          ? 'rate_limited'
          : response.status >= 400 && response.status < 500
            ? 'invalid'
            : 'unavailable';
      this.emit(
        {
          operation: 'token_exchange',
          outcome,
          status: response.status,
          correlationId: input.correlationId,
        },
        startedAt,
      );
      if (response.status === 429) throw new IdentityProviderError('AUTH_RATE_LIMITED');
      if (providerError === 'invalid_grant' || providerError === 'bad_verification_code') {
        throw new IdentityProviderError('AUTH_CODE_INVALID');
      }
      if (response.status >= 400 && response.status < 500) {
        throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
      }
      throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
    }

    const tokens = tokenResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!tokens.success) {
      this.emit(
        { operation: 'token_exchange', outcome: 'invalid', correlationId: input.correlationId },
        startedAt,
      );
      throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
    }
    this.emit(
      {
        operation: 'token_exchange',
        outcome: 'success',
        status: response.status,
        correlationId: input.correlationId,
      },
      startedAt,
    );
    return this.readUserInfo(tokens.data.access_token, input.correlationId);
  }

  private async readUserInfo(
    accessToken: string,
    correlationId: string,
  ): Promise<VerifiedExternalIdentity> {
    const startedAt = Date.now();
    const url = new URL(DIRECT_YANDEX_USERINFO_URL);
    url.searchParams.set('format', 'json');
    const response = await this.fetchWithPolicy(
      url,
      { headers: { Authorization: `OAuth ${accessToken}` } },
      true,
    );
    if (!response.ok) {
      this.emit(
        {
          operation: 'user_info',
          outcome:
            response.status === 429
              ? 'rate_limited'
              : response.status >= 500
                ? 'unavailable'
                : 'invalid',
          status: response.status,
          correlationId,
        },
        startedAt,
      );
      if (response.status === 429) throw new IdentityProviderError('AUTH_RATE_LIMITED');
      throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const profile = yandexUserInfoSchema.safeParse(await response.json().catch(() => undefined));
    if (!profile.success || profile.data.client_id !== this.options.clientId) {
      this.emit({ operation: 'user_info', outcome: 'invalid', correlationId }, startedAt);
      throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const displayName =
      [profile.data.first_name, profile.data.last_name]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(' ')
        .trim()
        .slice(0, 200) ||
      profile.data.real_name?.trim().slice(0, 200) ||
      profile.data.login.trim().slice(0, 200);
    if (!displayName) {
      this.emit({ operation: 'user_info', outcome: 'invalid', correlationId }, startedAt);
      throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
    }
    this.emit(
      { operation: 'user_info', outcome: 'success', status: response.status, correlationId },
      startedAt,
    );
    const phoneE164 = profile.data.default_phone
      ? normalizePhoneE164(profile.data.default_phone.number)
      : undefined;
    return {
      issuer: DIRECT_YANDEX_ISSUER,
      subject: profile.data.id,
      displayName,
      ...(phoneE164 ? { phoneE164 } : {}),
    };
  }

  private emit(metric: Omit<YandexOAuthMetric, 'durationMs'>, startedAt: number): void {
    this.options.onMetric?.({ ...metric, durationMs: Date.now() - startedAt });
  }

  private recordExternalFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= 5) this.circuitOpenUntil = Date.now() + 30_000;
  }

  private recordExternalResponse(response: Response): void {
    if (response.status >= 500) this.recordExternalFailure();
    else if (response.status !== 429) this.consecutiveFailures = 0;
  }

  private async fetchWithPolicy(
    url: URL,
    init: RequestInit,
    retryableRead: boolean,
  ): Promise<Response> {
    const attempts = retryableRead ? 2 : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (Date.now() < this.circuitOpenUntil) {
        throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
      try {
        const response = await this.fetchImplementation(url, {
          ...init,
          signal: controller.signal,
        });
        this.recordExternalResponse(response);
        if (response.status < 500 || attempt === attempts) return response;
      } catch {
        this.recordExternalFailure();
        if (attempt === attempts) {
          throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new IdentityProviderError('AUTH_PROVIDER_UNAVAILABLE');
  }
}
