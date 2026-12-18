export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
}

export interface WebAccessTokenStore {
  read(): string | undefined;
  write(accessToken: string): void;
  clear(): void;
}

export class MemoryAccessTokenStore implements WebAccessTokenStore {
  private accessToken: string | undefined;

  public read(): string | undefined {
    return this.accessToken;
  }

  public write(accessToken: string): void {
    this.accessToken = accessToken;
  }

  public clear(): void {
    this.accessToken = undefined;
  }
}

export interface SecureTokenStore {
  read(): Promise<TokenPair | undefined>;
  write(tokens: TokenPair): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryTokenStore implements SecureTokenStore {
  private tokens: TokenPair | undefined;

  public read(): Promise<TokenPair | undefined> {
    return Promise.resolve(this.tokens);
  }

  public write(tokens: TokenPair): Promise<void> {
    this.tokens = tokens;
    return Promise.resolve();
  }

  public clear(): Promise<void> {
    this.tokens = undefined;
    return Promise.resolve();
  }
}

export const MOBILE_TOKEN_STORAGE_REQUIREMENT = 'KEYCHAIN_OR_KEYSTORE' as const;

export const REALTIME_TICKET_SCOPE = 'realtime.connect' as const;
export const REALTIME_TICKET_TTL_SECONDS = 30;

export function realtimeTicketRedisKey(ticketId: string): string {
  return `auth:realtime-ticket:${ticketId}`;
}

export type IdentityProviderKey = 'VIVA' | 'LOCAL';

export interface VerifiedExternalIdentity {
  readonly issuer: string;
  readonly subject: string;
  /** Stable provider-owned person identifier used only inside the integration boundary. */
  readonly providerUserId?: string;
  readonly phoneE164?: string;
  readonly displayName: string;
}

/**
 * Normalized result of a phone-code exchange. Identity providers may attach a
 * server-only refresh credential when the same exchange can also authorize
 * user-scoped reads. The credential never crosses a PadlHub public contract.
 */
export interface VerifiedPhoneAuthentication {
  readonly identity: VerifiedExternalIdentity;
  readonly delegation?: {
    readonly refreshToken: string;
    readonly refreshExpiresIn?: number;
  };
}

export type PhoneVerificationResult = VerifiedExternalIdentity | VerifiedPhoneAuthentication;

export interface IdentityProviderPort {
  readonly key: IdentityProviderKey;
  requestPhoneCode(input: {
    readonly phoneE164: string;
    readonly providerTenantKey: string;
    readonly correlationId: string;
  }): Promise<void>;
  verifyPhoneCode(input: {
    readonly phoneE164: string;
    readonly code: string;
    readonly providerTenantKey: string;
    readonly correlationId: string;
  }): Promise<PhoneVerificationResult>;
}

export type VivaOAuthProvider = 'vkid' | 'yandex';

export type VivaOAuthIdentityResolution =
  'CANONICAL_PROFILE' | 'SUBJECT_PROVISIONING' | 'EXISTING_SUBJECT';

export type VivaOAuthIdentityMode = 'STANDARD' | 'RECOVERY_SUBJECT_ONLY';

/** Server-only proof. Never a login key or a field supplied by an SDK. */
export interface VivaPlayerProof {
  readonly claim: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerTenantKey: string;
  readonly providerClientId: string;
  readonly expiresAt: string;
}

type VivaOAuthTokens = {
  readonly playerProof?: VivaPlayerProof;
  readonly accessToken: string;
  readonly accessExpiresIn?: number;
  readonly refreshToken: string;
  readonly refreshExpiresIn?: number;
};

export type VivaOAuthExchangeResult = VivaOAuthTokens &
  (
    | {
        readonly identity: VerifiedExternalIdentity;
        readonly identityResolution: 'CANONICAL_PROFILE' | 'SUBJECT_PROVISIONING';
      }
    | {
        readonly identity: Pick<VerifiedExternalIdentity, 'issuer' | 'subject'>;
        readonly identityResolution: 'EXISTING_SUBJECT';
      }
  );

export interface VivaOAuthProviderPort {
  createAuthorizationUrl(input: {
    readonly provider: VivaOAuthProvider;
    readonly tenantKey: string;
    readonly redirectUri: string;
    readonly state: string;
    readonly codeChallenge: string;
  }): string;
  exchangeAuthorizationCode(input: {
    readonly provider: VivaOAuthProvider;
    readonly code: string;
    readonly codeVerifier: string;
    readonly providerTenantKey: string;
    readonly redirectUri: string;
    readonly correlationId: string;
    readonly identityMode: VivaOAuthIdentityMode;
  }): Promise<VivaOAuthExchangeResult>;
  refreshUserDelegation(input: {
    readonly refreshToken: string;
    readonly correlationId: string;
    readonly playerTenant?: string;
  }): Promise<{
    readonly playerProof?: VivaPlayerProof;
    readonly accessToken: string;
    readonly accessExpiresIn?: number;
    readonly refreshToken?: string;
    readonly refreshExpiresIn?: number;
  }>;
}

export type IdentityProviderErrorCode =
  'AUTH_CODE_INVALID' | 'AUTH_RATE_LIMITED' | 'AUTH_PROVIDER_UNAVAILABLE';

export class IdentityProviderError extends Error {
  public constructor(public readonly code: IdentityProviderErrorCode) {
    super(code);
    this.name = 'IdentityProviderError';
  }
}

export function normalizePhoneE164(value: string): string | undefined {
  const digits = value.replace(/\D/g, '');
  const normalized =
    digits.length === 10
      ? `7${digits}`
      : digits.length === 11 && digits.startsWith('8')
        ? `7${digits.slice(1)}`
        : digits;
  return normalized.length === 11 && normalized.startsWith('7') ? `+${normalized}` : undefined;
}

export function maskPhone(phoneE164: string): string {
  return `${phoneE164.slice(0, 2)} *** ***-**-${phoneE164.slice(-2)}`;
}

export function assertNoExternalIdentityToken(tokens: TokenPair & { vivaToken?: never }): void {
  if ('vivaToken' in tokens) {
    throw new Error('External identity tokens must never be stored by PadlHub clients');
  }
}

/**
 * Permissions that only ever appear on an admin-audience access token. A client token never
 * carries them, and an admin audience additionally requires the `admin` role.
 */
export const ADMIN_ONLY_PERMISSIONS = [
  'support.read',
  'support.manage',
  'notifications.manage',
  'locations.read',
  'locations.manage',
  'locations.publish',
  'gift_certificates.catalog.read',
  'gift_certificates.analytics.read',
  'gift_certificates.catalog.manage',
  'gift_certificates.catalog.publish',
  'gift_certificates.issued.read',
  'gift_certificates.sales.read',
  'gift_certificates.sales.copy',
  'communities.moderation.read',
  'communities.join.decide',
  'communities.content.moderation.read',
  'communities.content.moderation.decide',
  'communities.invite.quota.override',
  'communities.create.quota.override',
  'chat.moderation.read',
  'chat.moderation.decide',
] as const;

/**
 * Every permission a PadlHub player surface can require. Used only by the
 * `BETA_FULL_CLIENT_ACCESS_ENABLED` testing switch and the matching backfill script, so a closed
 * beta can exercise every client feature without an operator granting rights account by account.
 * The admin role and every `ADMIN_ONLY_PERMISSIONS` entry stay out of this list on purpose.
 *
 * `games.test-courts` is the two-court beta pilot right. The owner decided on 2026-11-08 that any
 * phone number that signs in to the disposable beta contour must be able to test it, so the right
 * belongs to the beta catalog instead of an operator-maintained per-account list. It only gates the
 * two synthetic test courts named in `GAME_TEST_COURT_SCOPE`; ordinary courts and every provider
 * booking path stay behind their existing gates.
 */
export const FULL_CLIENT_PERMISSIONS = [
  'profile.read',
  'profile.extended.read',
  'profile.contact.request',
  'chat.direct.create',
  'games.play',
  'games.test-courts',
  'communities.create',
  'tournaments.manage',
] as const;

export function isAdminOnlyPermission(permission: string): boolean {
  return (ADMIN_ONLY_PERMISSIONS as readonly string[]).includes(permission);
}

/**
 * Client permissions actually written into the access token. The stored profile stays the source
 * of truth; the beta switch only adds the testing catalog, and admin-only entries are removed from
 * a client-audience token even when a stored profile carries them.
 */
export function resolveClientPermissions(input: {
  readonly stored: readonly string[];
  readonly fullClientAccess: boolean;
}): string[] {
  const permissions = new Set(input.stored);
  if (input.fullClientAccess) {
    for (const permission of FULL_CLIENT_PERMISSIONS) permissions.add(permission);
  }
  for (const permission of ADMIN_ONLY_PERMISSIONS) permissions.delete(permission);
  return [...permissions];
}

/**
 * Adds the closed-beta client catalog to a stored access profile without removing anything. Roles
 * other than the guaranteed `client` role and every existing permission, including admin-only ones,
 * stay in place, so a bulk testing grant can never demote an operator or drop console access.
 */
export function mergeFullClientAccess(stored: {
  readonly roles?: readonly string[] | null;
  readonly permissions?: readonly string[] | null;
}): { readonly roles: readonly string[]; readonly permissions: readonly string[] } {
  const roles = new Set(stored.roles ?? []);
  roles.add('client');
  const permissions = new Set(stored.permissions ?? []);
  for (const permission of FULL_CLIENT_PERMISSIONS) permissions.add(permission);
  return {
    roles: [...roles].sort(),
    permissions: [...permissions].sort(),
  };
}
