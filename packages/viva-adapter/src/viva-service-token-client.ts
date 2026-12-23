import { z } from 'zod';

export type VivaServiceTokenMetric = {
  readonly outcome: 'success' | 'timeout' | 'failure' | 'invalid';
  readonly status?: number;
  readonly durationMs: number;
};

export interface VivaServiceTokenClientOptions {
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly username: string;
  readonly password: string;
  readonly timeoutMs?: number;
  /** Renew before the access token expires. Default 60 seconds. */
  readonly renewalSkewMs?: number;
  readonly fetchImplementation?: typeof fetch;
  readonly now?: () => number;
  readonly onMetric?: (metric: VivaServiceTokenMetric) => void;
}

export class VivaServiceTokenError extends Error {
  public constructor(
    public readonly code:
      | 'VIVA_SERVICE_TOKEN_UNAVAILABLE'
      | 'VIVA_SERVICE_TOKEN_TIMEOUT'
      | 'VIVA_SERVICE_TOKEN_RESPONSE_INVALID',
    public readonly status?: number,
  ) {
    super(code);
    this.name = 'VivaServiceTokenError';
  }
}

const tokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().finite().positive(),
  })
  .passthrough();

/**
 * Server-only Viva service auth used by the existing Admin phone lookup. The CUP Node-RED
 * service account uses a Keycloak password grant whose access token expires in seven days.
 * This client caches that bearer token in process memory and renews it without a restart.
 * Credentials and provider payloads are never logged.
 */
export class VivaServiceTokenClient {
  private readonly fetchImplementation: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly renewalSkewMs: number;
  private cached: { readonly accessToken: string; readonly expiresAt: number } | undefined;
  private pending: Promise<string> | undefined;

  public constructor(private readonly options: VivaServiceTokenClientOptions) {
    if (!options.tokenUrl || !options.clientId || !options.username || !options.password) {
      throw new Error('VIVA_SERVICE_TOKEN_CREDENTIALS_REQUIRED');
    }
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.renewalSkewMs = options.renewalSkewMs ?? 60_000;
  }

  public getAccessToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > this.now()) {
      return Promise.resolve(this.cached.accessToken);
    }
    if (!this.pending) {
      this.pending = this.acquire().finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }

  private async acquire(): Promise<string> {
    const startedAt = this.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImplementation(this.options.tokenUrl, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'PadlHub-LK2/1.0',
        },
        body: new URLSearchParams({
          grant_type: 'password',
          client_id: this.options.clientId,
          username: this.options.username,
          password: this.options.password,
        }).toString(),
      });
      if (!response.ok) {
        this.emit({
          outcome: 'failure',
          status: response.status,
          durationMs: this.now() - startedAt,
        });
        throw new VivaServiceTokenError('VIVA_SERVICE_TOKEN_UNAVAILABLE', response.status);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        this.emit({
          outcome: 'invalid',
          status: response.status,
          durationMs: this.now() - startedAt,
        });
        throw new VivaServiceTokenError('VIVA_SERVICE_TOKEN_RESPONSE_INVALID', response.status);
      }
      const parsed = tokenResponseSchema.safeParse(payload);
      if (!parsed.success) {
        this.emit({
          outcome: 'invalid',
          status: response.status,
          durationMs: this.now() - startedAt,
        });
        throw new VivaServiceTokenError('VIVA_SERVICE_TOKEN_RESPONSE_INVALID', response.status);
      }
      const expiresInMs = parsed.data.expires_in * 1000;
      const skew = Math.min(this.renewalSkewMs, expiresInMs / 2);
      this.cached = {
        accessToken: parsed.data.access_token,
        expiresAt: this.now() + expiresInMs - skew,
      };
      this.emit({
        outcome: 'success',
        status: response.status,
        durationMs: this.now() - startedAt,
      });
      return parsed.data.access_token;
    } catch (error) {
      if (error instanceof VivaServiceTokenError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        this.emit({ outcome: 'timeout', durationMs: this.now() - startedAt });
        throw new VivaServiceTokenError('VIVA_SERVICE_TOKEN_TIMEOUT');
      }
      this.emit({ outcome: 'failure', durationMs: this.now() - startedAt });
      throw new VivaServiceTokenError('VIVA_SERVICE_TOKEN_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  }

  private emit(metric: VivaServiceTokenMetric): void {
    try {
      this.options.onMetric?.(metric);
    } catch {
      // Telemetry must never change token acquisition.
    }
  }
}
