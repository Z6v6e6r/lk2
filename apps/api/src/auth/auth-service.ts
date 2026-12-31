import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import {
  FULL_CLIENT_PERMISSIONS,
  IdentityProviderError,
  isAdminOnlyPermission,
  normalizePhoneE164,
  resolveClientPermissions,
  type IdentityProviderKey,
  type IdentityProviderPort,
  type VerifiedPhoneAuthentication,
  type VerifiedExternalIdentity,
  type VivaOAuthProvider,
  type VivaOAuthProviderPort,
  type VivaPlayerProof,
} from '@phub/auth';
import {
  VivaDelegationCryptoError,
  decryptVivaDelegationToken,
  encryptVivaDelegationToken,
} from '@phub/auth/viva-delegation';
import type { AppConfig } from '@phub/config';
import type { BotLoginMessage } from '@phub/notifications';
import type {
  BotLoginBinding,
  BotLoginProof,
  SignedPlayerCommand,
  SubjectLinkCommandResult,
} from '@phub/database';
import type { LocalPasswordLoginRepository } from '@phub/database/password-login';
import { SignJWT } from 'jose';

import type { AuthChallenge, AuthChallengeStore } from './challenge-store.js';
import type {
  BotAuthAttempt,
  BotAuthAttemptStore,
  BotAuthProvider,
} from './bot-auth-attempt-store.js';
import {
  normalizeLoginEmail,
  reservePasswordLoginSlot,
  verifyLocalPassword,
} from './local-password.js';
import type { PasswordLoginLimiter } from './password-login-limiter.js';
import type { VivaOAuthStart, VivaOAuthStateStore } from './oauth-state-store.js';
import type { YandexOAuthProviderPort } from './yandex-oauth-provider.js';
import {
  ANDROID_OAUTH_REDIRECT,
  type AndroidOAuthBinding,
  type AndroidOAuthStore,
} from './android-oauth-store.js';

const TENANT_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const OTP_PATTERN = /^\d{4}$/;
const BOT_AUTH_ISSUER: Readonly<Record<BotAuthProvider, string>> = {
  MAX: 'padlhub-bot:max',
  TELEGRAM: 'padlhub-bot:telegram',
};

export interface TenantAuthBinding {
  readonly tenantId: string;
  readonly tenantKey: string;
  readonly provider: IdentityProviderKey;
  readonly providerTenantKey: string;
}

export interface AuthUser {
  readonly id: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly phoneLast4?: string;
}

export interface UserAccessProfile {
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

export type AccessTokenAudience = 'client' | 'admin';

/** Access granted to an active user that has no explicit `identity.user_access_profiles` row. */
const DEFAULT_CLIENT_PERMISSIONS = ['profile.read'] as const;

export interface RefreshSessionIdentity {
  readonly sessionId: string;
  readonly familyId?: string;
  readonly tenantId: string;
  readonly tenantKey: string;
  readonly user: AuthUser;
}

export interface SaveVivaDelegationInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly refreshTokenCiphertext: string;
  readonly encryptionKeyVersion: string;
  readonly grantedScopes: readonly string[];
  readonly refreshExpiresAt?: Date;
  readonly correlationId: string;
}

export type RefreshSessionRotation =
  | { readonly outcome: 'rotated'; readonly identity: RefreshSessionIdentity }
  | { readonly outcome: 'race' }
  | { readonly outcome: 'invalid' };

export interface AccessSessionIdentity {
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
}

export interface AuthRepository {
  isAccessSessionActive?(input: AccessSessionIdentity): Promise<boolean>;
  resolveTenantAuthBinding(tenantKey: string): Promise<TenantAuthBinding | undefined>;
  resolveExistingExternalIdentity(input: {
    readonly binding: TenantAuthBinding;
    readonly identity: Pick<VerifiedExternalIdentity, 'issuer' | 'subject'>;
    readonly correlationId: string;
    readonly provider?: 'YANDEX' | 'MAX' | 'TELEGRAM';
  }): Promise<AuthUser | undefined>;
  upsertExternalIdentity(input: {
    readonly binding: TenantAuthBinding;
    readonly identity: VerifiedExternalIdentity;
    readonly correlationId: string;
    readonly provider?: 'YANDEX' | 'MAX' | 'TELEGRAM';
    /** Set only after the independent Viva Admin + phone-owner checks succeeded. */
    readonly linkToUserId?: string;
  }): Promise<AuthUser>;
  /** Transactional phone/Viva-aware identity linking or account creation for bot login. */
  resolveBotAuthUser?(input: {
    readonly phoneTag: string;
    readonly tenantId: string;
    readonly provider: 'MAX' | 'TELEGRAM';
    readonly issuer: string;
    readonly subject: string;
    readonly phoneE164: string;
    readonly displayName: string;
    readonly correlationId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
    readonly legalSource: 'MAX_BOT' | 'TELEGRAM_BOT';
    readonly vivaProfileClientId?: string;
  }): Promise<AuthUser>;
  getBotLoginBinding?(
    tenantId: string,
    phone: string,
    phoneTag: string,
  ): Promise<BotLoginBinding | undefined>;
  createRefreshSession(input: {
    readonly botLogin?: BotLoginProof;
    readonly sessionId: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly tokenHash: string;
    readonly expiresAt: Date;
    readonly correlationId: string;
  }): Promise<void>;
  rotateRefreshSession(input: {
    readonly tenantKey: string;
    readonly currentTokenHash: string;
    readonly nextTokenHash: string;
    readonly nextExpiresAt: Date;
    readonly correlationId: string;
    readonly nextSessionId: string;
  }): Promise<RefreshSessionRotation>;
  revokeRefreshSession(
    tenantKey: string,
    tokenHash: string,
    correlationId: string,
  ): Promise<boolean>;
  revokeSessionAndVivaDelegation(
    tenantKey: string,
    tokenHash: string,
    correlationId: string,
  ): Promise<boolean>;
  findRefreshSessionById(
    tenantKey: string,
    sessionId: string,
  ): Promise<RefreshSessionIdentity | undefined>;
  getUserContext(tenantId: string, userId: string): Promise<AuthUser | undefined>;
  getUserAccessProfile?(tenantId: string, userId: string): Promise<UserAccessProfile | undefined>;
  /**
   * Adds `permissions` to the account's durable `identity.user_access_profiles` row and returns the
   * profile the account now holds. Existing roles and permissions are never removed, so an operator
   * grant is never taken away. Used to make the closed-beta client catalog durable before it is
   * written into a client token: every messaging and communities gate reads the stored profile, so a
   * token may not carry a right the profile below it lacks.
   */
  ensureClientPermissions?(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly permissions: readonly string[];
    readonly correlationId: string;
  }): Promise<UserAccessProfile | undefined>;
  matchesAdminPhoneIdentity?(input: {
    readonly binding: TenantAuthBinding;
    readonly userId: string;
    readonly phoneE164: string;
    readonly issuer: string;
    readonly subject: string;
  }): Promise<boolean>;
  getUserByPhone?(tenantId: string, phoneE164: string): Promise<AuthUser | undefined>;
  getRefreshSessionPrincipal?(
    tenantKey: string,
    tokenHash: string,
  ): Promise<{ readonly tenantId: string; readonly userId: string } | undefined>;
  saveVivaDelegation(input: SaveVivaDelegationInput): Promise<void>;
  saveVivaDelegationForActiveSession(
    input: SaveVivaDelegationInput & { readonly sessionFamilyId: string },
  ): Promise<boolean>;
  getVivaDelegation(input: { readonly tenantId: string; readonly userId: string }): Promise<
    | {
        readonly issuer: string;
        readonly subject: string;
        readonly refreshTokenCiphertext: string;
        readonly encryptionKeyVersion: string;
        readonly refreshExpiresAt?: string;
      }
    | undefined
  >;
  recordLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly source: 'VIVA_OAUTH' | 'YANDEX_OAUTH';
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
    readonly oauthStateHash: string;
  }): Promise<void>;
  recordPhoneLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<void>;
  recordLegalAcceptanceIntent(input: {
    readonly tenantId: string;
    readonly provider: VivaOAuthProvider;
    readonly stateHash: string;
    readonly correlationId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<void>;
  hasCurrentLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<boolean>;
}

export type AuthServiceErrorCode =
  | 'AUTH_CREDENTIAL_INVALID'
  | 'AUTH_PHONE_INVALID'
  | 'AUTH_CODE_INVALID'
  | 'AUTH_CODE_EXPIRED'
  | 'AUTH_CHALLENGE_IN_PROGRESS'
  | 'AUTH_RATE_LIMITED'
  | 'AUTH_SESSION_CHECK_UNAVAILABLE'
  | 'AUTH_PROVIDER_UNAVAILABLE'
  | 'AUTH_OAUTH_BROWSER_MISMATCH'
  | 'AUTH_ADMIN_ACCESS_DENIED'
  | 'AUTH_SESSION_REVOKED'
  | 'AUTH_REFRESH_RACE'
  | 'VIVA_REAUTH_REQUIRED'
  | 'VIVA_DELEGATION_BUSY'
  | 'LEGAL_ACCEPTANCE_REQUIRED'
  | 'AUTH_IDENTITY_CONFLICT'
  | 'AUTH_PHONE_ALREADY_BOUND'
  | 'AUTH_IDENTITY_LINK_REQUIRED'
  | 'AUTH_SUBJECT_LINK_DISABLED'
  | 'AUTH_SUBJECT_LINK_UNAVAILABLE'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'TENANT_KEY_INVALID'
  | 'TENANT_NOT_FOUND';

const errorStatus: Readonly<Record<AuthServiceErrorCode, number>> = {
  AUTH_CREDENTIAL_INVALID: 401,
  AUTH_PHONE_INVALID: 400,
  AUTH_CODE_INVALID: 401,
  AUTH_CODE_EXPIRED: 410,
  AUTH_CHALLENGE_IN_PROGRESS: 409,
  AUTH_RATE_LIMITED: 429,
  AUTH_PROVIDER_UNAVAILABLE: 503,
  AUTH_SESSION_CHECK_UNAVAILABLE: 503,
  AUTH_OAUTH_BROWSER_MISMATCH: 401,
  AUTH_ADMIN_ACCESS_DENIED: 403,
  AUTH_SESSION_REVOKED: 401,
  AUTH_REFRESH_RACE: 409,
  VIVA_REAUTH_REQUIRED: 401,
  VIVA_DELEGATION_BUSY: 409,
  LEGAL_ACCEPTANCE_REQUIRED: 400,
  AUTH_IDENTITY_CONFLICT: 409,
  AUTH_PHONE_ALREADY_BOUND: 409,
  AUTH_IDENTITY_LINK_REQUIRED: 409,
  AUTH_SUBJECT_LINK_DISABLED: 404,
  AUTH_SUBJECT_LINK_UNAVAILABLE: 409,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  TENANT_KEY_INVALID: 400,
  TENANT_NOT_FOUND: 404,
};

export class AuthServiceError extends Error {
  public readonly status: number;

  public constructor(public readonly code: AuthServiceErrorCode) {
    super(code);
    this.name = 'AuthServiceError';
    this.status = errorStatus[code];
  }
}

export interface AuthSessionResult {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresAt: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: string;
  readonly user: AuthUser;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

export interface AuthServiceOptions {
  readonly config: AppConfig;
  readonly repository: AuthRepository;
  readonly localPasswordRepository?: LocalPasswordLoginRepository;
  readonly passwordLoginLimiter?: PasswordLoginLimiter;
  readonly challengeStore: AuthChallengeStore;
  readonly botAuthAttemptStore?: BotAuthAttemptStore;
  readonly dispatchBotLogin?: (message: BotLoginMessage) => void;
  readonly providers: ReadonlyMap<IdentityProviderKey, IdentityProviderPort>;
  readonly vivaOAuthProvider?: VivaOAuthProviderPort;
  readonly vivaOAuthStateStore?: VivaOAuthStateStore;
  readonly yandexOAuthProvider?: YandexOAuthProviderPort;
  readonly androidOAuthStore?: AndroidOAuthStore;
  readonly playerCards?: {
    suspendSignedPlayer: (tenant: string, actor: string, correlationId: string) => Promise<void>;
    claimRestore: (tenant: string, user: string) => Promise<boolean>;
    canStartPlayerLink?: (tenant: string, user: string) => Promise<boolean>;
    confirmSignedPlayer: (input: SignedPlayerCommand) => Promise<SubjectLinkCommandResult>;
    report: (outcome: string) => void;
  };
  /**
   * Server-side link between a PadlHub account and the legacy (CUP) viewer identity its provider phone
   * keys. Optional so environments without the provider profile read stay unchanged.
   */
  readonly legacyViewerIdentityLink?: LegacyViewerIdentityLink;
  /** ADR 0029 D5: canonical Viva profile mapping from an Admin lookup by the verified phone. */
  readonly vivaProfilePhoneLink?: VivaProfilePhoneLink;
  /** ADR 0029 D5: `VIVA/subscription` mappings from a server Admin read after a Viva OTP login. */
  readonly vivaSubscriptionMappingSync?: VivaSubscriptionMappingSync;
  /**
   * Reports a beta client-access convergence that could not be written. The token is still issued
   * from the stored profile, so this is the only trace of a divergence that will be retried on the
   * account's next token issuance.
   */
  readonly onClientAccessConvergenceFailure?: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly error: unknown;
  }) => void;
  readonly now?: () => Date;
}

export type VivaProfilePhoneLinkLookup =
  | { readonly kind: 'MATCHED'; readonly providerClientId: string }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'AMBIGUOUS' };

export type VivaProfilePhoneLinkOutcomeLabel =
  | 'linked'
  | 'unchanged'
  | 'user_conflict'
  | 'client_conflict'
  | 'already_mapped'
  | 'not_found'
  | 'ambiguous'
  | 'unavailable';

/**
 * Best-effort post-login step. It never fails or delays the login beyond the adapter's bounded
 * timeouts, never takes a phone from the client, and never overwrites an existing mapping.
 */
export interface VivaProfilePhoneLink {
  readonly enabled: boolean;
  readonly hasMapping: (input: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<boolean>;
  readonly lookup: (input: {
    readonly requireActive?: boolean;
    readonly phoneE164: string;
    readonly correlationId: string;
  }) => Promise<VivaProfilePhoneLinkLookup>;
  readonly link: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly providerClientId: string;
    readonly correlationId: string;
  }) => Promise<'linked' | 'unchanged' | 'user_conflict' | 'client_conflict'>;
  readonly onOutcome?: (outcome: VivaProfilePhoneLinkOutcomeLabel) => void;
  /** Total budget for the provider lookup inside the login request; default 3000 ms. */
  readonly lookupDeadlineMs?: number;
}

export type VivaSubscriptionMappingSyncOutcomeLabel =
  | 'synced'
  | 'synced_with_conflicts'
  | 'unmapped'
  | 'profile_changed'
  | 'ownership_conflict'
  | 'unavailable'
  | 'skipped_profile_link';

/**
 * Best-effort post-login step after the profile link. It never fails the login, waits at most
 * `deadlineMs`, and never deletes or overwrites a mapping owned by someone else.
 */
export interface VivaSubscriptionMappingSync {
  readonly enabled: boolean;
  readonly sync: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
  }) => Promise<Exclude<VivaSubscriptionMappingSyncOutcomeLabel, 'skipped_profile_link'>>;
  readonly onOutcome?: (outcome: VivaSubscriptionMappingSyncOutcomeLabel) => void;
  /** Longest the login waits for the sync; default 2500 ms. The sync itself is not cancelled. */
  readonly deadlineMs?: number;
}

export interface LegacyViewerIdentityLink {
  readonly enabled: boolean;
  /** Reads the provider-asserted phone for the freshly authenticated viewer, if any. */
  readonly readViewerPhone: (input: {
    readonly accessToken: string;
    readonly correlationId: string;
    readonly providerTenantKey: string;
  }) => Promise<string | undefined>;
  /**
   * Exchanges the stored delegation refresh token for an access token. The end-user CRM API is
   * certified for delegation tokens, so this is the fallback when the login token is not accepted.
   */
  readonly refreshDelegation?: (input: {
    readonly refreshToken: string;
    readonly correlationId: string;
  }) => Promise<{ readonly accessToken: string }>;
  /** Returns the phone already linked to this account, so a repeat login skips the provider read. */
  readonly readLinkedPhone: (input: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<string | undefined>;
  readonly linkPhone: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly phoneE164: string | undefined;
    readonly fetchedAt: string;
  }) => Promise<'linked' | 'unchanged' | 'conflict' | 'absent'>;
  readonly onOutcome?: (
    outcome: 'linked' | 'unchanged' | 'conflict' | 'absent' | 'unavailable',
  ) => void;
}

export class AuthService {
  private readonly now: () => Date;

  public constructor(private readonly options: AuthServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private vivaOAuthProviderAllowed(provider: VivaOAuthProvider): boolean {
    return this.options.config.VIVA_OAUTH_ALLOWED_PROVIDERS.split(',').includes(provider);
  }

  private async binding(tenantKey: string): Promise<TenantAuthBinding> {
    if (!TENANT_KEY_PATTERN.test(tenantKey)) throw new AuthServiceError('TENANT_KEY_INVALID');
    const binding = await this.options.repository.resolveTenantAuthBinding(tenantKey);
    if (!binding) throw new AuthServiceError('TENANT_NOT_FOUND');
    return binding;
  }

  private provider(key: IdentityProviderKey): IdentityProviderPort {
    const provider = this.options.providers.get(key);
    if (!provider) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    return provider;
  }

  private isCupDevAuthentication(
    phoneE164: string,
    audience: AccessTokenAudience | undefined,
  ): boolean {
    return (
      this.options.config.APP_ENV === 'local' &&
      this.options.config.CUP_DEV_AUTH_ENABLED &&
      audience === 'admin' &&
      phoneE164 === this.options.config.CUP_DEV_AUTH_PHONE_E164
    );
  }

  private mapProviderError(error: unknown): never {
    if (error instanceof IdentityProviderError) {
      throw new AuthServiceError(error.code);
    }
    throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
  }

  private mapIdentityRepositoryError(error: unknown): never {
    if (
      error instanceof Error &&
      (error.message === 'AUTH_CANONICAL_IDENTITY_CONFLICT' ||
        error.message === 'AUTH_USER_NOT_ACTIVE')
    ) {
      throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
    }
    if (error instanceof Error && error.message === 'AUTH_PHONE_ALREADY_BOUND') {
      throw new AuthServiceError('AUTH_PHONE_ALREADY_BOUND');
    }
    throw error;
  }

  /**
   * A new Yandex subject collided with the unique verified-phone owner. Link only after the
   * existing user's phone owner is unambiguous and the Viva Admin phone lookup confirms the
   * profile mapping; never merge two accounts or move a provider mapping on uncertainty.
   */
  private async linkYandexToExistingPhoneAccount(input: {
    readonly binding: TenantAuthBinding;
    readonly identity: VerifiedExternalIdentity;
    readonly correlationId: string;
  }): Promise<AuthUser> {
    const phoneE164 = input.identity.phoneE164;
    if (!phoneE164) throw new AuthServiceError('AUTH_PHONE_ALREADY_BOUND');
    const existing = await this.options.repository.getUserByPhone?.(
      input.binding.tenantId,
      phoneE164,
    );
    if (!existing) throw new AuthServiceError('AUTH_PHONE_ALREADY_BOUND');
    const outcome = await this.linkVivaProfileByPhone({
      tenantId: input.binding.tenantId,
      userId: existing.id,
      phoneE164,
      correlationId: input.correlationId,
    });
    if (outcome !== 'linked' && outcome !== 'unchanged' && outcome !== 'already_mapped') {
      throw new AuthServiceError('AUTH_PHONE_ALREADY_BOUND');
    }
    try {
      return await this.options.repository.upsertExternalIdentity({
        binding: input.binding,
        identity: input.identity,
        correlationId: input.correlationId,
        provider: 'YANDEX',
        linkToUserId: existing.id,
      });
    } catch (error) {
      this.mapIdentityRepositoryError(error);
    }
  }

  private refreshTokenHash(token: string): string {
    return createHmac('sha256', this.options.config.JWT_REFRESH_SECRET).update(token).digest('hex');
  }

  private deriveSecret(label: string, values: readonly string[]): Buffer {
    const hmac = createHmac('sha256', this.options.config.JWT_REFRESH_SECRET).update(label);
    for (const value of values) hmac.update('\0').update(value);
    return hmac.digest();
  }

  private deriveUuid(label: string, values: readonly string[]): string {
    const bytes = this.deriveSecret(label, values).subarray(0, 16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  private deriveRefreshToken(label: string, values: readonly string[]): string {
    return this.deriveSecret(label, values).toString('base64url');
  }

  private oauthBrowserNonceHash(nonce: string): string {
    return createHash('sha256').update(nonce).digest('hex');
  }

  private encryptVivaRefreshToken(value: string): string {
    try {
      return encryptVivaDelegationToken(value, this.options.config.VIVA_DELEGATION_ENCRYPTION_KEY);
    } catch {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
  }

  private decryptVivaRefreshToken(value: string, keyVersion: string): string {
    try {
      return decryptVivaDelegationToken({
        value,
        keyText: this.options.config.VIVA_DELEGATION_ENCRYPTION_KEY,
        keyVersion,
        expectedKeyVersion: this.options.config.VIVA_DELEGATION_KEY_VERSION,
      });
    } catch (error) {
      if (error instanceof VivaDelegationCryptoError && error.code === 'KEY_UNAVAILABLE') {
        throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      }
      throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
    }
  }

  public async startAndroidOAuth(input: {
    readonly tenantKey: string;
    readonly codeChallenge: string;
    readonly clientState: string;
    readonly publicOfferAccepted: boolean;
    readonly personalDataPolicyAccepted: boolean;
    readonly idempotencyKey: string;
  }): Promise<{ launchPath: string }> {
    const store = this.options.androidOAuthStore;
    if (
      !store ||
      !this.options.config.VIVA_OAUTH_ENABLED ||
      !this.options.vivaOAuthProvider ||
      !this.options.vivaOAuthStateStore ||
      !this.vivaOAuthProviderAllowed('yandex')
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    if (!input.publicOfferAccepted || !input.personalDataPolicyAccepted)
      throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    const binding = await this.binding(input.tenantKey);
    if (binding.provider !== 'VIVA') throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const launch = {
      client: 'ANDROID_NATIVE' as const,
      code: randomBytes(32).toString('base64url'),
      tenantKey: binding.tenantKey,
      codeChallenge: input.codeChallenge,
      clientState: input.clientState,
    };
    const reservation = await store.reserveStart({
      commandKey: `${binding.tenantKey}:${input.idempotencyKey}`,
      requestHash: createHash('sha256')
        .update(JSON.stringify([input.codeChallenge, input.clientState]))
        .digest('hex'),
      launch,
    });
    if ('conflict' in reservation) throw new AuthServiceError('IDEMPOTENCY_KEY_CONFLICT');
    return {
      launchPath: `/user/api/v1/${binding.tenantKey}/auth/viva/android/launch?code=${reservation.launch.code}`,
    };
  }

  public async launchAndroidOAuth(input: {
    readonly tenantKey: string;
    readonly code: string;
    readonly correlationId: string;
  }) {
    const launch = await this.options.androidOAuthStore?.takeLaunch(input.code, input.tenantKey);
    if (!launch || launch.client !== 'ANDROID_NATIVE')
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    return this.startVivaOAuth(
      {
        tenantKey: input.tenantKey,
        provider: 'yandex',
        publicOfferAccepted: true,
        personalDataPolicyAccepted: true,
        correlationId: input.correlationId,
      },
      {
        client: 'ANDROID_NATIVE',
        codeChallenge: launch.codeChallenge,
        clientState: launch.clientState,
      },
    );
  }

  public async exchangeAndroidOAuth(input: {
    readonly tenantKey: string;
    readonly code: string;
    readonly codeVerifier: string;
    readonly clientState: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
  }): Promise<AuthSessionResult> {
    if (!this.options.config.VIVA_OAUTH_ENABLED || !this.options.androidOAuthStore)
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const claim = await this.options.androidOAuthStore.claimHandoff({
      code: input.code,
      tenantKey: input.tenantKey,
      clientState: input.clientState,
      codeChallenge: createHash('sha256').update(input.codeVerifier).digest('base64url'),
      idempotencyKey: createHash('sha256').update(input.idempotencyKey).digest('hex'),
    });
    if ('rejected' in claim)
      throw new AuthServiceError(
        claim.rejected === 'conflict' ? 'IDEMPOTENCY_KEY_CONFLICT' : 'AUTH_CODE_EXPIRED',
      );
    const handoff = claim.handoff;
    const active = await this.options.repository.findRefreshSessionById(
      input.tenantKey,
      handoff.sessionId,
    );
    if (
      handoff.client !== 'ANDROID_NATIVE' ||
      !active ||
      active.sessionId !== handoff.sessionId ||
      active.tenantId !== handoff.tenantId ||
      active.tenantKey !== handoff.tenantKey ||
      active.user.id !== handoff.userId
    ) {
      throw new AuthServiceError('AUTH_SESSION_REVOKED');
    }
    const session = await this.sessionResult(
      active,
      this.deriveRefreshToken('android-oauth-refresh', [input.tenantKey, input.code]),
      input.correlationId,
    );
    // Access-profile resolution can await external storage. Recheck before disclosing any credential.
    const stillActive = await this.options.repository.findRefreshSessionById(
      input.tenantKey,
      handoff.sessionId,
    );
    if (
      !stillActive ||
      stillActive.sessionId !== active.sessionId ||
      stillActive.tenantId !== active.tenantId ||
      stillActive.user.id !== active.user.id
    )
      throw new AuthServiceError('AUTH_SESSION_REVOKED');
    return session;
  }

  public async startVivaOAuth(
    input: {
      readonly tenantKey: string;
      readonly provider: VivaOAuthProvider;
      readonly publicOfferAccepted: boolean;
      readonly personalDataPolicyAccepted: boolean;
      readonly correlationId: string;
    },
    android?: AndroidOAuthBinding,
  ): Promise<{ redirectUrl: string; state: string; browserNonce: string }> {
    if (
      !this.options.config.VIVA_OAUTH_ENABLED ||
      !this.options.vivaOAuthProvider ||
      !this.options.vivaOAuthStateStore ||
      !this.vivaOAuthProviderAllowed(input.provider)
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    if (!input.publicOfferAccepted || !input.personalDataPolicyAccepted) {
      throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    }
    const redirectUri = this.options.config.VIVA_OAUTH_REDIRECT_URI;
    if (!redirectUri) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const binding = await this.binding(input.tenantKey);
    if (binding.provider !== 'VIVA') throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(48).toString('base64url');
    const browserNonce = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const stateHash = createHash('sha256').update(state).digest('hex');
    await this.options.repository.recordLegalAcceptanceIntent({
      tenantId: binding.tenantId,
      provider: input.provider,
      stateHash,
      correlationId: input.correlationId,
      publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
      personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
    });
    await this.options.vivaOAuthStateStore.put(
      {
        state,
        tenantKey: binding.tenantKey,
        provider: input.provider,
        codeVerifier,
        publicOfferAccepted: true,
        personalDataPolicyAccepted: true,
        publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
        personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
        browserNonceHash: this.oauthBrowserNonceHash(browserNonce),
        ...(android ? { android } : {}),
      },
      this.options.config.AUTH_CHALLENGE_TTL_SECONDS,
    );
    return {
      redirectUrl: this.options.vivaOAuthProvider.createAuthorizationUrl({
        provider: input.provider,
        tenantKey: binding.providerTenantKey,
        redirectUri,
        state,
        codeChallenge,
      }),
      state,
      browserNonce,
    };
  }

  /**
   * Starts a direct Yandex ID OAuth 2.0 handshake owned by PadlHub. This login path does not
   * request or store a Viva delegation and must not be mixed with the Viva Keycloak broker state.
   */
  public async startYandexOAuth(input: {
    readonly tenantKey: string;
    readonly publicOfferAccepted: boolean;
    readonly personalDataPolicyAccepted: boolean;
    readonly correlationId: string;
  }): Promise<{ redirectUrl: string; state: string; browserNonce: string }> {
    if (
      !this.options.config.YANDEX_OAUTH_ENABLED ||
      !this.options.yandexOAuthProvider ||
      !this.options.vivaOAuthStateStore
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    if (!input.publicOfferAccepted || !input.personalDataPolicyAccepted) {
      throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    }
    if (!this.options.config.YANDEX_OAUTH_REDIRECT_URI) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const binding = await this.binding(input.tenantKey);
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(48).toString('base64url');
    const browserNonce = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const stateHash = createHash('sha256').update(state).digest('hex');
    await this.options.repository.recordLegalAcceptanceIntent({
      tenantId: binding.tenantId,
      provider: 'yandex',
      stateHash,
      correlationId: input.correlationId,
      publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
      personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
    });
    await this.options.vivaOAuthStateStore.put(
      {
        state,
        tenantKey: binding.tenantKey,
        provider: 'yandex',
        flow: 'DIRECT_YANDEX',
        codeVerifier,
        publicOfferAccepted: true,
        personalDataPolicyAccepted: true,
        publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
        personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
        browserNonceHash: this.oauthBrowserNonceHash(browserNonce),
      },
      this.options.config.AUTH_CHALLENGE_TTL_SECONDS,
    );
    return {
      redirectUrl: this.options.yandexOAuthProvider.createAuthorizationUrl({
        state,
        codeChallenge,
      }),
      state,
      browserNonce,
    };
  }

  public async completeYandexOAuth(input: {
    readonly tenantKey: string;
    readonly state: string;
    readonly code: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly oauthBrowserNonce?: string;
  }): Promise<AuthSessionResult> {
    if (
      !this.options.config.YANDEX_OAUTH_ENABLED ||
      !this.options.yandexOAuthProvider ||
      !this.options.vivaOAuthStateStore
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const redirectUri = this.options.config.YANDEX_OAUTH_REDIRECT_URI;
    if (!redirectUri) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    if (!input.code) throw new AuthServiceError('AUTH_CODE_EXPIRED');
    const callbackClaim = await this.options.vivaOAuthStateStore.claimCallback({
      state: input.state,
      tenantKey: input.tenantKey,
      ...(input.oauthBrowserNonce
        ? { browserNonceHash: this.oauthBrowserNonceHash(input.oauthBrowserNonce) }
        : {}),
    });
    if (callbackClaim.outcome !== 'claimed') {
      if (callbackClaim.outcome === 'mismatch') {
        throw new AuthServiceError('AUTH_OAUTH_BROWSER_MISMATCH');
      }
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    const pending = callbackClaim.state;
    if (
      pending.state !== input.state ||
      pending.tenantKey !== input.tenantKey ||
      pending.provider !== 'yandex' ||
      pending.flow !== 'DIRECT_YANDEX'
    ) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    const binding = await this.binding(input.tenantKey);
    let identity: VerifiedExternalIdentity;
    try {
      identity = await this.options.yandexOAuthProvider.exchangeAuthorizationCode({
        code: input.code,
        codeVerifier: pending.codeVerifier,
        redirectUri,
        correlationId: input.correlationId,
      });
    } catch (error) {
      this.mapProviderError(error);
    }
    let user: AuthUser;
    try {
      const existing = await this.options.repository.resolveExistingExternalIdentity({
        binding,
        identity,
        correlationId: input.correlationId,
        provider: 'YANDEX',
      });
      if (existing) {
        user = existing;
      } else {
        if (!this.options.config.YANDEX_OAUTH_SUBJECT_PROVISIONING_ENABLED || !identity.phoneE164) {
          throw new AuthServiceError('AUTH_IDENTITY_LINK_REQUIRED');
        }
        user = await this.options.repository.upsertExternalIdentity({
          binding,
          identity,
          correlationId: input.correlationId,
          provider: 'YANDEX',
        });
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'AUTH_PHONE_ALREADY_BOUND') {
        user = await this.linkYandexToExistingPhoneAccount({
          binding,
          identity,
          correlationId: input.correlationId,
        });
      } else {
        if (error instanceof AuthServiceError) throw error;
        this.mapIdentityRepositoryError(error);
      }
    }
    await this.options.repository.recordLegalAcceptances({
      tenantId: binding.tenantId,
      userId: user.id,
      correlationId: input.correlationId,
      source: 'YANDEX_OAUTH',
      publicOfferVersion: pending.publicOfferVersion,
      personalDataPolicyVersion: pending.personalDataPolicyVersion,
      oauthStateHash: createHash('sha256').update(input.state).digest('hex'),
    });
    if (identity.phoneE164) {
      const profileLink = await this.linkVivaProfileByPhone({
        tenantId: binding.tenantId,
        userId: user.id,
        phoneE164: identity.phoneE164,
        correlationId: input.correlationId,
      });
      await this.syncVivaSubscriptionMappings({
        tenantId: binding.tenantId,
        userId: user.id,
        correlationId: input.correlationId,
        profileLink,
      });
    }
    const sessionId = this.deriveUuid('yandex-oauth-session', [
      input.tenantKey,
      input.state,
      input.idempotencyKey,
    ]);
    const refreshToken = this.deriveRefreshToken('yandex-oauth-refresh', [
      input.tenantKey,
      input.state,
      input.idempotencyKey,
    ]);
    await this.options.repository.createRefreshSession({
      sessionId,
      tenantId: binding.tenantId,
      userId: user.id,
      tokenHash: this.refreshTokenHash(refreshToken),
      expiresAt: new Date(
        this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
      ),
      correlationId: input.correlationId,
    });
    return this.sessionResult(
      { sessionId, tenantId: binding.tenantId, tenantKey: binding.tenantKey, user },
      refreshToken,
      input.correlationId,
    );
  }

  /**
   * Replaces an invalid Viva delegation without manufacturing a new legal
   * acceptance. The caller is already authenticated by PadlHub; the callback
   * is additionally bound to that exact user.
   */
  public async startVivaOAuthRecovery(input: {
    readonly tenantKey: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly provider: VivaOAuthProvider;
    readonly correlationId: string;
    readonly idempotencyKey: string;
  }): Promise<{ redirectUrl: string; state: string; browserNonce: string }> {
    if (
      !this.options.config.VIVA_OAUTH_ENABLED ||
      !this.options.vivaOAuthProvider ||
      !this.options.vivaOAuthStateStore ||
      !this.vivaOAuthProviderAllowed(input.provider)
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const redirectUri = this.options.config.VIVA_OAUTH_REDIRECT_URI;
    if (!redirectUri) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const binding = await this.binding(input.tenantKey);
    if (binding.provider !== 'VIVA' || binding.tenantId !== input.tenantId) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const activeSession = await this.options.repository.findRefreshSessionById(
      input.tenantKey,
      input.sessionId,
    );
    if (
      !activeSession ||
      activeSession.tenantId !== input.tenantId ||
      activeSession.user.id !== input.userId
    ) {
      throw new AuthServiceError('AUTH_SESSION_REVOKED');
    }
    if (!activeSession.familyId) throw new AuthServiceError('AUTH_SESSION_REVOKED');
    const accepted = await this.options.repository.hasCurrentLegalAcceptances({
      tenantId: input.tenantId,
      userId: input.userId,
      publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
      personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
    });
    if (!accepted) throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    const proposedState = randomBytes(24).toString('base64url');
    const proposedCodeVerifier = randomBytes(48).toString('base64url');
    const proposedBrowserNonce = randomBytes(32).toString('base64url');
    const proposedStart: VivaOAuthStart = {
      state: {
        state: proposedState,
        tenantKey: binding.tenantKey,
        provider: input.provider,
        codeVerifier: proposedCodeVerifier,
        publicOfferAccepted: true,
        personalDataPolicyAccepted: true,
        publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
        personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
        browserNonceHash: this.oauthBrowserNonceHash(proposedBrowserNonce),
        recoveryUserId: input.userId,
        recoverySessionFamilyId: activeSession.familyId,
      },
      browserNonce: proposedBrowserNonce,
    };
    let reservation: Awaited<ReturnType<VivaOAuthStateStore['reserveStart']>>;
    try {
      reservation = await this.options.vivaOAuthStateStore.reserveStart({
        commandKey: this.deriveRefreshToken('viva-oauth-recovery-command', [
          binding.tenantId,
          input.userId,
          input.idempotencyKey,
        ]),
        requestHash: this.deriveRefreshToken('viva-oauth-recovery-request', [
          binding.tenantKey,
          input.userId,
          input.sessionId,
          input.provider,
          this.options.config.PUBLIC_OFFER_VERSION,
          this.options.config.PERSONAL_DATA_POLICY_VERSION,
        ]),
        start: proposedStart,
        ttlSeconds: this.options.config.AUTH_CHALLENGE_TTL_SECONDS,
      });
    } catch {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    if (reservation.outcome === 'conflict') {
      throw new AuthServiceError('IDEMPOTENCY_KEY_CONFLICT');
    }
    const start = reservation.start;
    const codeChallenge = createHash('sha256').update(start.state.codeVerifier).digest('base64url');
    return {
      redirectUrl: this.options.vivaOAuthProvider.createAuthorizationUrl({
        provider: start.state.provider,
        tenantKey: binding.providerTenantKey,
        redirectUri,
        state: start.state.state,
        codeChallenge,
      }),
      state: start.state.state,
      browserNonce: start.browserNonce,
    };
  }

  /**
   * Links the provider-asserted phone that keys viewer-scoped legacy (CUP) reads. The phone stays in
   * integration custody and is never the account's login key; a provider, storage or conflict failure
   * is logged as an outcome and never fails the login itself.
   */
  private async linkVivaProfileByPhone(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly phoneE164: string;
    readonly correlationId: string;
  }): Promise<VivaProfilePhoneLinkOutcomeLabel | 'disabled'> {
    const link = this.options.vivaProfilePhoneLink;
    if (!link?.enabled) return 'disabled';
    const report = (
      outcome: VivaProfilePhoneLinkOutcomeLabel,
    ): VivaProfilePhoneLinkOutcomeLabel => {
      try {
        link.onOutcome?.(outcome);
      } catch {
        // Telemetry must never change the login result.
      }
      return outcome;
    };
    try {
      if (await link.hasMapping({ tenantId: input.tenantId, userId: input.userId })) {
        return report('already_mapped');
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('VIVA_PROFILE_PHONE_LINK_DEADLINE')),
          link.lookupDeadlineMs ?? 3_000,
        );
      });
      const found = await Promise.race([
        link.lookup({ phoneE164: input.phoneE164, correlationId: input.correlationId }),
        deadline,
      ]).finally(() => clearTimeout(timer));
      if (found.kind === 'NOT_FOUND') return report('not_found');
      if (found.kind === 'AMBIGUOUS') return report('ambiguous');
      return report(
        await link.link({
          tenantId: input.tenantId,
          userId: input.userId,
          providerClientId: found.providerClientId,
          correlationId: input.correlationId,
        }),
      );
    } catch {
      return report('unavailable');
    }
  }

  /**
   * Writes the user's `VIVA/subscription` mappings after the profile step. It runs only when the
   * profile step left a mapping it trusts (or is disabled); a profile conflict or an unmapped user
   * skips it. Never fails the login.
   */
  private async syncVivaSubscriptionMappings(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly profileLink: VivaProfilePhoneLinkOutcomeLabel | 'disabled';
  }): Promise<void> {
    const sync = this.options.vivaSubscriptionMappingSync;
    if (!sync?.enabled) return;
    const report = (outcome: VivaSubscriptionMappingSyncOutcomeLabel): void => {
      try {
        sync.onOutcome?.(outcome);
      } catch {
        // Telemetry must never change the login result.
      }
    };
    if (
      input.profileLink !== 'disabled' &&
      input.profileLink !== 'linked' &&
      input.profileLink !== 'unchanged' &&
      input.profileLink !== 'already_mapped'
    ) {
      report('skipped_profile_link');
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('VIVA_SUBSCRIPTION_MAPPING_SYNC_DEADLINE')),
          sync.deadlineMs ?? 2_500,
        );
      });
      const running = sync.sync({
        tenantId: input.tenantId,
        userId: input.userId,
        correlationId: input.correlationId,
      });
      // A sync that outlives the deadline still finishes on its own; its result is not awaited.
      running.catch(() => undefined);
      report(await Promise.race([running, deadline]));
    } catch {
      report('unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  private async linkLegacyViewerIdentity(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly accessToken: string;
    readonly refreshToken?: string;
    readonly correlationId: string;
    readonly providerTenantKey: string;
  }): Promise<void> {
    const link = this.options.legacyViewerIdentityLink;
    if (!link?.enabled) return;
    try {
      const existing = await link.readLinkedPhone({
        tenantId: input.tenantId,
        userId: input.userId,
      });
      if (existing) return;
      const readWith = (accessToken: string) =>
        link.readViewerPhone({
          accessToken,
          correlationId: input.correlationId,
          providerTenantKey: input.providerTenantKey,
        });
      let phoneE164: string | undefined;
      let unavailable = false;
      try {
        phoneE164 = await readWith(input.accessToken);
      } catch {
        unavailable = true;
      }
      if (unavailable && input.refreshToken && link.refreshDelegation) {
        // The login token may carry an audience the end-user CRM API rejects. The delegation stored by
        // this very login is the certified credential, so retry through it before giving up.
        try {
          const refreshed = await link.refreshDelegation({
            refreshToken: input.refreshToken,
            correlationId: input.correlationId,
          });
          phoneE164 = await readWith(refreshed.accessToken);
          unavailable = false;
        } catch {
          unavailable = true;
        }
      }
      if (!phoneE164) {
        link.onOutcome?.(unavailable ? 'unavailable' : 'absent');
        return;
      }
      const outcome = await link.linkPhone({
        tenantId: input.tenantId,
        userId: input.userId,
        phoneE164,
        fetchedAt: this.now().toISOString(),
      });
      link.onOutcome?.(outcome);
    } catch {
      link.onOutcome?.('unavailable');
    }
  }

  public async completeVivaOAuth(input: {
    readonly tenantKey: string;
    readonly state: string;
    readonly code: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly oauthBrowserNonce?: string;
  }): Promise<
    | { readonly androidRedirectUrl: string }
    | (AuthSessionResult & { readonly vivaHandoffCode: string; readonly vivaRecovery: false })
    | {
        readonly user: AuthUser;
        readonly vivaHandoffCode: string;
        readonly vivaRecovery: true;
      }
  > {
    if (
      !this.options.config.VIVA_OAUTH_ENABLED ||
      !this.options.vivaOAuthProvider ||
      !this.options.vivaOAuthStateStore
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const redirectUri = this.options.config.VIVA_OAUTH_REDIRECT_URI;
    if (!redirectUri) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    if (!input.code) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    const callbackClaim = await this.options.vivaOAuthStateStore.claimCallback({
      state: input.state,
      tenantKey: input.tenantKey,
      ...(input.oauthBrowserNonce
        ? { browserNonceHash: this.oauthBrowserNonceHash(input.oauthBrowserNonce) }
        : {}),
    });
    if (callbackClaim.outcome !== 'claimed') {
      if (callbackClaim.outcome === 'mismatch') {
        throw new AuthServiceError('AUTH_OAUTH_BROWSER_MISMATCH');
      }
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    const pending = callbackClaim.state;
    if (pending.state !== input.state || pending.tenantKey !== input.tenantKey) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    if (pending.flow === 'DIRECT_YANDEX') {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    if (!this.vivaOAuthProviderAllowed(pending.provider)) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const binding = await this.binding(input.tenantKey);
    if (binding.provider !== 'VIVA') throw new AuthServiceError('AUTH_CODE_EXPIRED');
    const recoverySessionFamilyId = pending.recoverySessionFamilyId;
    if (pending.recoveryUserId && !recoverySessionFamilyId) {
      throw new AuthServiceError('AUTH_SESSION_REVOKED');
    }
    let result: Awaited<ReturnType<VivaOAuthProviderPort['exchangeAuthorizationCode']>>;
    try {
      result = await this.options.vivaOAuthProvider.exchangeAuthorizationCode({
        provider: pending.provider,
        code: input.code,
        codeVerifier: pending.codeVerifier,
        providerTenantKey: binding.providerTenantKey,
        redirectUri,
        correlationId: input.correlationId,
        identityMode: pending.recoveryUserId ? 'RECOVERY_SUBJECT_ONLY' : 'STANDARD',
      });
    } catch (error) {
      this.mapProviderError(error);
    }
    let user: AuthUser;
    try {
      // A broker subject identifies a login, not a player. Only the canonical profile
      // flow can provision here, even if an old deployment enables subject provisioning.
      if (
        pending.recoveryUserId ||
        result.identityResolution !== 'CANONICAL_PROFILE' ||
        !result.identity.providerUserId
      ) {
        const existing = await this.options.repository.resolveExistingExternalIdentity({
          binding,
          identity: result.identity,
          correlationId: input.correlationId,
        });
        if (!existing) throw new AuthServiceError('AUTH_IDENTITY_LINK_REQUIRED');
        if (pending.recoveryUserId && existing.id !== pending.recoveryUserId) {
          throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
        }
        user = existing;
      } else {
        user = await this.options.repository.upsertExternalIdentity({
          binding,
          identity: result.identity,
          correlationId: input.correlationId,
        });
      }
    } catch (error) {
      if (error instanceof AuthServiceError) throw error;
      this.mapIdentityRepositoryError(error);
    }
    if (!pending.recoveryUserId) {
      await this.options.repository.recordLegalAcceptances({
        tenantId: binding.tenantId,
        userId: user.id,
        correlationId: input.correlationId,
        source: 'VIVA_OAUTH',
        publicOfferVersion: pending.publicOfferVersion,
        personalDataPolicyVersion: pending.personalDataPolicyVersion,
        oauthStateHash: createHash('sha256').update(input.state).digest('hex'),
      });
    }
    const delegationInput = {
      tenantId: binding.tenantId,
      userId: user.id,
      issuer: result.identity.issuer,
      subject: result.identity.subject,
      refreshTokenCiphertext: this.encryptVivaRefreshToken(result.refreshToken),
      encryptionKeyVersion: this.options.config.VIVA_DELEGATION_KEY_VERSION,
      grantedScopes: this.options.config.VIVA_OAUTH_SCOPES.split(/\s+/).filter(Boolean),
      ...(result.refreshExpiresIn
        ? { refreshExpiresAt: new Date(this.now().getTime() + result.refreshExpiresIn * 1000) }
        : {}),
      correlationId: input.correlationId,
    } satisfies SaveVivaDelegationInput;
    if (pending.recoveryUserId) {
      if (!recoverySessionFamilyId) throw new AuthServiceError('AUTH_SESSION_REVOKED');
      const saved = await this.options.repository.saveVivaDelegationForActiveSession({
        ...delegationInput,
        sessionFamilyId: recoverySessionFamilyId,
      });
      if (!saved) throw new AuthServiceError('AUTH_SESSION_REVOKED');
    } else {
      await this.options.repository.saveVivaDelegation(delegationInput);
    }
    await this.linkLegacyViewerIdentity({
      tenantId: binding.tenantId,
      userId: user.id,
      accessToken: result.accessToken,
      ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
      correlationId: input.correlationId,
      providerTenantKey: binding.providerTenantKey,
    });
    const proof =
      pending.provider === 'yandex' &&
      result.playerProof?.subject === result.identity.subject &&
      result.playerProof.issuer === result.identity.issuer
        ? result.playerProof
        : undefined;
    if (pending.android) {
      if (
        pending.android.client !== 'ANDROID_NATIVE' ||
        pending.provider !== 'yandex' ||
        pending.recoveryUserId ||
        !this.options.androidOAuthStore
      )
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      const code = randomBytes(32).toString('base64url');
      const sessionId = this.deriveUuid('android-oauth-session', [input.tenantKey, input.state]);
      const refreshToken = this.deriveRefreshToken('android-oauth-refresh', [
        input.tenantKey,
        code,
      ]);
      await this.options.repository.createRefreshSession({
        sessionId,
        tenantId: binding.tenantId,
        userId: user.id,
        tokenHash: this.refreshTokenHash(refreshToken),
        expiresAt: new Date(
          this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
        ),
        correlationId: input.correlationId,
      });
      try {
        await this.options.androidOAuthStore.putHandoff(code, {
          ...pending.android,
          tenantKey: binding.tenantKey,
          tenantId: binding.tenantId,
          userId: user.id,
          sessionId,
        });
      } catch {
        // The browser never receives a credential; revoke only this newly created session.
        await this.options.repository.revokeRefreshSession(
          input.tenantKey,
          this.refreshTokenHash(refreshToken),
          input.correlationId,
        );
        throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      }
      if (pending.provider === 'yandex')
        await this.confirmPlayer(binding, user, sessionId, input.correlationId, proof);
      return {
        androidRedirectUrl: `${ANDROID_OAUTH_REDIRECT}#code=${code}&state=${pending.android.clientState}`,
      };
    }
    const vivaHandoffCode = randomBytes(24).toString('base64url');
    await this.options.vivaOAuthStateStore.putHandoff(
      {
        code: vivaHandoffCode,
        tenantId: binding.tenantId,
        userId: user.id,
        accessToken: result.accessToken,
        expiresAt: new Date(
          this.now().getTime() + (result.accessExpiresIn ?? 300) * 1000,
        ).toISOString(),
      },
      120,
    );
    if (pending.recoveryUserId) {
      return { user, vivaHandoffCode, vivaRecovery: true };
    }
    const sessionId = this.deriveUuid('viva-oauth-session', [
      input.tenantKey,
      input.state,
      input.idempotencyKey,
    ]);
    const refreshToken = this.deriveRefreshToken('viva-oauth-refresh', [
      input.tenantKey,
      input.state,
      input.idempotencyKey,
    ]);
    await this.options.repository.createRefreshSession({
      sessionId,
      tenantId: binding.tenantId,
      userId: user.id,
      tokenHash: this.refreshTokenHash(refreshToken),
      expiresAt: new Date(
        this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
      ),
      correlationId: input.correlationId,
    });
    if (pending.provider === 'yandex')
      await this.confirmPlayer(binding, user, sessionId, input.correlationId, proof);
    const session = await this.sessionResult(
      { sessionId, tenantId: binding.tenantId, tenantKey: binding.tenantKey, user },
      refreshToken,
      input.correlationId,
    );
    return { ...session, vivaHandoffCode, vivaRecovery: false };
  }

  /** Internal catalogue capability; never returned by an HTTP auth route. */
  public async issueTrainingCatalogueAccess(input: {
    readonly tenantKey: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly correlationId: string;
  }): Promise<{ readonly accessToken: string; readonly providerTenantKey: string }> {
    const binding = await this.binding(input.tenantKey);
    if (
      binding.tenantId !== input.tenantId ||
      binding.provider !== 'VIVA' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(binding.providerTenantKey)
    )
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    const delegation = await this.issueVivaAccessToken(input);
    const current = await this.binding(input.tenantKey);
    if (
      current.tenantId !== binding.tenantId ||
      current.provider !== binding.provider ||
      current.providerTenantKey !== binding.providerTenantKey
    )
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    return { accessToken: delegation.accessToken, providerTenantKey: binding.providerTenantKey };
  }

  public async issueVivaAccessToken(input: {
    readonly tenantKey: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly handoffCode?: string;
    readonly correlationId: string;
  }): Promise<{ accessToken: string; expiresAt: string; profilePhotoGrant: string }> {
    if (
      !this.options.config.VIVA_OAUTH_ENABLED ||
      !this.options.vivaOAuthProvider ||
      !this.options.vivaOAuthStateStore
    ) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    const activeSession = await this.options.repository.findRefreshSessionById(
      input.tenantKey,
      input.sessionId,
    );
    if (
      !activeSession?.familyId ||
      activeSession.tenantId !== input.tenantId ||
      activeSession.user.id !== input.userId
    ) {
      throw new AuthServiceError('AUTH_SESSION_REVOKED');
    }
    if (input.handoffCode) {
      const handoff = await this.options.vivaOAuthStateStore.takeHandoff(input.handoffCode);
      if (!handoff || handoff.tenantId !== input.tenantId || handoff.userId !== input.userId) {
        throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
      }
      const stillActive = await this.options.repository.findRefreshSessionById(
        input.tenantKey,
        input.sessionId,
      );
      if (
        stillActive?.familyId !== activeSession.familyId ||
        stillActive.tenantId !== input.tenantId ||
        stillActive.user.id !== input.userId
      ) {
        throw new AuthServiceError('AUTH_SESSION_REVOKED');
      }
      return {
        accessToken: handoff.accessToken,
        expiresAt: handoff.expiresAt,
        profilePhotoGrant: await this.issueProfilePhotoGrant(
          input.tenantId,
          input.userId,
          handoff.expiresAt,
          input.sessionId,
        ),
      };
    }

    const refreshed = await this.rotateDelegation(input, activeSession.familyId);
    // The refreshed delegation token is the credential the end-user CRM API certifies, so this live
    // path is also where an already signed-in viewer gets its legacy identity link, without waiting
    // for a new full login.
    await this.linkLegacyViewerIdentityFromDelegation({
      tenantId: input.tenantId,
      userId: input.userId,
      accessToken: refreshed.accessToken,
      correlationId: input.correlationId,
      tenantKey: input.tenantKey,
    });
    const expiresAt = new Date(
      this.now().getTime() + (refreshed.accessExpiresIn ?? 300) * 1000,
    ).toISOString();
    return {
      accessToken: refreshed.accessToken,
      expiresAt,
      profilePhotoGrant: await this.issueProfilePhotoGrant(
        input.tenantId,
        input.userId,
        expiresAt,
        input.sessionId,
      ),
    };
  }

  private async rotateDelegation(
    input: { tenantId: string; userId: string; correlationId: string },
    familyId: string,
    playerTenant?: string,
  ) {
    if (!this.options.vivaOAuthStateStore || !this.options.vivaOAuthProvider)
      throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
    const claimId = randomUUID();
    const lockKey = `${input.tenantId}:${input.userId}`;
    const claimed = await this.options.vivaOAuthStateStore.claimRefresh(lockKey, claimId, 15);
    if (!claimed) throw new AuthServiceError('VIVA_DELEGATION_BUSY');
    try {
      const delegation = await this.options.repository.getVivaDelegation(input);
      if (
        !delegation ||
        (delegation.refreshExpiresAt &&
          Date.parse(delegation.refreshExpiresAt) <= this.now().getTime())
      ) {
        throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
      }
      const refreshToken = this.decryptVivaRefreshToken(
        delegation.refreshTokenCiphertext,
        delegation.encryptionKeyVersion,
      );
      let refreshed: Awaited<ReturnType<VivaOAuthProviderPort['refreshUserDelegation']>>;
      try {
        refreshed = await this.options.vivaOAuthProvider.refreshUserDelegation({
          refreshToken,
          ...(playerTenant ? { playerTenant } : {}),
          correlationId: input.correlationId,
        });
      } catch (error) {
        if (error instanceof IdentityProviderError && error.code === 'AUTH_CODE_INVALID') {
          throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
        }
        this.mapProviderError(error);
      }
      const nextRefreshToken = refreshed.refreshToken ?? refreshToken;
      const saved = await this.options.repository.saveVivaDelegationForActiveSession({
        tenantId: input.tenantId,
        userId: input.userId,
        sessionFamilyId: familyId,
        issuer: delegation.issuer,
        subject: delegation.subject,
        refreshTokenCiphertext: this.encryptVivaRefreshToken(nextRefreshToken),
        encryptionKeyVersion: this.options.config.VIVA_DELEGATION_KEY_VERSION,
        grantedScopes: this.options.config.VIVA_OAUTH_SCOPES.split(/\s+/).filter(Boolean),
        ...(refreshed.refreshExpiresIn
          ? { refreshExpiresAt: new Date(this.now().getTime() + refreshed.refreshExpiresIn * 1000) }
          : delegation.refreshExpiresAt
            ? { refreshExpiresAt: new Date(delegation.refreshExpiresAt) }
            : {}),
        correlationId: input.correlationId,
      });
      if (!saved) throw new AuthServiceError('VIVA_REAUTH_REQUIRED');
      return {
        accessToken: refreshed.accessToken,
        accessExpiresIn: refreshed.accessExpiresIn,
        playerProof:
          refreshed.playerProof?.issuer === delegation.issuer &&
          refreshed.playerProof.subject === delegation.subject
            ? refreshed.playerProof
            : undefined,
      };
    } finally {
      await this.options.vivaOAuthStateStore.releaseRefresh(lockKey, claimId);
    }
  }

  private async confirmPlayer(
    binding: TenantAuthBinding,
    user: AuthUser,
    sessionId: string,
    correlationId: string,
    proof?: VivaPlayerProof,
    familyId?: string,
  ) {
    const cards = this.options.playerCards;
    if (
      !cards ||
      !this.options.config.PLAYER_IDENTITY_LINK_ENABLED ||
      !this.options.config.VIVA_OAUTH_ENABLED ||
      binding.provider !== 'VIVA' ||
      binding.tenantId !== user.tenantId ||
      binding.tenantKey !== this.options.config.VIVA_PLAYER_LINK_TENANT_KEY ||
      user.phoneLast4 ||
      binding.providerTenantKey !== this.options.config.VIVA_AUTH_TENANT_KEY
    )
      return;
    const suspend = () => cards.suspendSignedPlayer(user.tenantId, user.id, correlationId);
    try {
      if (!proof && familyId) {
        if (
          !(await cards.canStartPlayerLink?.(user.tenantId, user.id)) ||
          !(await cards.claimRestore(user.tenantId, user.id))
        )
          return;
        // A restored session may predate player linking. Rotate under the usual
        // delegation lock and persist the replacement before inspecting its proof.
        proof = (
          await this.rotateDelegation(
            { tenantId: user.tenantId, userId: user.id, correlationId },
            familyId,
            binding.providerTenantKey,
          )
        ).playerProof;
      }
      if (
        !proof ||
        proof.providerTenantKey !== binding.providerTenantKey ||
        proof.claim !== this.options.config.VIVA_PLAYER_CLIENT_ID_CLAIM ||
        !(Date.parse(proof.expiresAt) > this.now().getTime())
      ) {
        await suspend();
        return;
      }
      const decision = await cards.confirmSignedPlayer({
        ...proof,
        tenantId: user.tenantId,
        actorUserId: user.id,
        presentedSessionId: sessionId,
        correlationId,
      });
      if (decision.outcome === 'foreign_subject') await suspend();
      // The web callback is immediately followed by PadlHub cookie rotation.
      // Do not replace a just-verified ID token with a second provider grant.
      if (!familyId && decision.outcome === 'completed')
        await cards.claimRestore(user.tenantId, user.id).catch(() => false);
      cards.report(decision.outcome);
    } catch {
      await suspend().catch(() => undefined);
      cards.report('unavailable');
    }
  }

  /**
   * Links the provider-asserted legacy viewer phone from a freshly refreshed delegation. Best effort:
   * a provider or storage failure is reported as an outcome and never fails the caller.
   */
  private async linkLegacyViewerIdentityFromDelegation(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly accessToken: string;
    readonly correlationId: string;
    readonly tenantKey: string;
  }): Promise<void> {
    const link = this.options.legacyViewerIdentityLink;
    if (!link?.enabled) return;
    try {
      const existing = await link.readLinkedPhone({
        tenantId: input.tenantId,
        userId: input.userId,
      });
      if (existing) return;
      const binding = await this.binding(input.tenantKey);
      const phoneE164 = await link.readViewerPhone({
        accessToken: input.accessToken,
        correlationId: input.correlationId,
        providerTenantKey: binding.providerTenantKey,
      });
      if (!phoneE164) {
        link.onOutcome?.('absent');
        return;
      }
      const outcome = await link.linkPhone({
        tenantId: input.tenantId,
        userId: input.userId,
        phoneE164,
        fetchedAt: this.now().toISOString(),
      });
      link.onOutcome?.(outcome);
    } catch {
      link.onOutcome?.('unavailable');
    }
  }

  private async issueProfilePhotoGrant(
    tenantId: string,
    userId: string,
    accessExpiresAt: string,
    sessionId: string,
  ): Promise<string> {
    const issuedAt = this.now();
    const expiresAt = Math.min(Date.parse(accessExpiresAt), issuedAt.getTime() + 5 * 60 * 1_000);
    return new SignJWT({
      tenantId,
      sid: sessionId,
      scope: 'profile.photo.sync',
      issuedAtMs: issuedAt.getTime(),
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'phub-profile-photo-grant+jwt' })
      .setIssuer(this.options.config.JWT_ISSUER)
      .setAudience(`${this.options.config.JWT_AUDIENCE}:profile-photo-sync`)
      .setSubject(userId)
      .setJti(randomUUID())
      .setIssuedAt(Math.floor(issuedAt.getTime() / 1_000))
      .setExpirationTime(Math.floor(expiresAt / 1_000))
      .sign(new TextEncoder().encode(this.options.config.JWT_ACCESS_SECRET));
  }

  private async issueAccessToken(
    identity: RefreshSessionIdentity,
    audience: AccessTokenAudience,
    correlationId: string,
  ): Promise<{
    accessToken: string;
    expiresAt: string;
    roles: readonly string[];
    permissions: readonly string[];
  }> {
    const issuedAt = this.now();
    const expiresAt = new Date(
      issuedAt.getTime() + this.options.config.AUTH_ACCESS_TTL_SECONDS * 1000,
    );
    const storedAccess = await this.resolveStoredAccess(identity, audience, correlationId);
    this.assertAudienceAccess(audience, storedAccess);
    const roles =
      audience === 'admin'
        ? storedAccess.roles
        : storedAccess.roles.filter((role) => role !== 'admin');
    const permissions =
      audience === 'admin'
        ? storedAccess.permissions
        : resolveClientPermissions({
            stored: storedAccess.permissions,
            fullClientAccess: this.options.config.BETA_FULL_CLIENT_ACCESS_ENABLED,
          });
    const accessToken = await new SignJWT({
      tenants: [identity.tenantId],
      roles,
      permissions,
      sid: identity.sessionId,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(this.options.config.JWT_ISSUER)
      .setAudience(
        audience === 'admin'
          ? this.options.config.JWT_ADMIN_AUDIENCE
          : this.options.config.JWT_AUDIENCE,
      )
      .setSubject(identity.user.id)
      .setIssuedAt(Math.floor(issuedAt.getTime() / 1000))
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(new TextEncoder().encode(this.options.config.JWT_ACCESS_SECRET));
    return { accessToken, expiresAt: expiresAt.toISOString(), roles, permissions };
  }

  /**
   * Reads the profile a token is issued from. Under the closed-beta switch the client catalog is
   * added to every client token, but the stored profile stays the source of truth for every
   * messaging and communities gate. A peer who registered after the last operator backfill therefore
   * held an empty stored profile while their token claimed `chat.direct.create`, and the sender got a
   * stable `CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED` for a thread the peer could never open.
   *
   * The convergence is best effort: the refresh token has already rotated by the time a token is
   * signed, so a write failure must not cost the caller a login. The token is then issued from the
   * stored profile exactly as it was before the convergence existed — the same divergence, retried on
   * the next issuance — instead of failing the request.
   */
  private async resolveStoredAccess(
    identity: RefreshSessionIdentity,
    audience: AccessTokenAudience,
    correlationId: string,
  ): Promise<UserAccessProfile> {
    const repository = this.options.repository;
    if (
      audience === 'client' &&
      this.options.config.BETA_FULL_CLIENT_ACCESS_ENABLED &&
      repository.ensureClientPermissions
    ) {
      try {
        const stored = await repository.ensureClientPermissions({
          tenantId: identity.tenantId,
          userId: identity.user.id,
          permissions: FULL_CLIENT_PERMISSIONS,
          correlationId,
        });
        if (stored) return stored;
      } catch (error) {
        this.options.onClientAccessConvergenceFailure?.({
          tenantId: identity.tenantId,
          userId: identity.user.id,
          correlationId,
          error,
        });
      }
    }
    return (
      (await repository.getUserAccessProfile?.(identity.tenantId, identity.user.id)) ?? {
        roles: ['client'],
        permissions: DEFAULT_CLIENT_PERMISSIONS,
      }
    );
  }

  private assertAudienceAccess(audience: AccessTokenAudience, access: UserAccessProfile): void {
    if (
      audience === 'admin' &&
      (!access.roles.includes('admin') ||
        !access.permissions.some((permission) => isAdminOnlyPermission(permission)))
    ) {
      throw new AuthServiceError('AUTH_ADMIN_ACCESS_DENIED');
    }
  }

  private async assertUserAudienceAccess(
    tenantId: string,
    userId: string,
    audience: AccessTokenAudience,
  ): Promise<void> {
    if (audience !== 'admin') return;
    const access = (await this.options.repository.getUserAccessProfile?.(tenantId, userId)) ?? {
      roles: ['client'],
      permissions: DEFAULT_CLIENT_PERMISSIONS,
    };
    this.assertAudienceAccess(audience, access);
  }

  private async sessionResult(
    identity: RefreshSessionIdentity,
    refreshToken: string,
    correlationId: string,
    audience: AccessTokenAudience = 'client',
  ): Promise<AuthSessionResult> {
    const access = await this.issueAccessToken(identity, audience, correlationId);
    return {
      ...access,
      refreshToken,
      refreshExpiresAt: new Date(
        this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
      ).toISOString(),
      tokenType: 'Bearer',
      user: identity.user,
    };
  }

  public async loginWithPassword(input: {
    readonly tenantKey: string;
    readonly email: string;
    readonly password: string;
    readonly clientIp: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
  }): Promise<AuthSessionResult> {
    let release: () => void;
    try {
      release = reservePasswordLoginSlot();
    } catch {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    try {
      const binding = await this.binding(input.tenantKey);
      const repository = this.options.localPasswordRepository;
      if (
        !repository ||
        !this.options.passwordLoginLimiter ||
        !this.options.repository.isAccessSessionActive
      )
        throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      const emailKey = normalizeLoginEmail(input.email);
      if (!emailKey) throw new AuthServiceError('AUTH_CREDENTIAL_INVALID');
      if (
        !(await this.options.passwordLoginLimiter.allow(binding.tenantId, emailKey, input.clientIp))
      )
        throw new AuthServiceError('AUTH_RATE_LIMITED');
      const credential = await repository.findCredential(binding.tenantId, emailKey);
      const verified = await verifyLocalPassword(input.password, credential?.passwordHash);
      if (!verified || !credential) throw new AuthServiceError('AUTH_CREDENTIAL_INVALID');
      if (
        !(await this.options.repository.hasCurrentLegalAcceptances({
          tenantId: binding.tenantId,
          userId: credential.userId,
          publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
          personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
        }))
      )
        throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
      const values = [
        binding.tenantId,
        credential.id,
        String(credential.generation),
        emailKey,
        input.idempotencyKey,
      ];
      const refreshToken = this.deriveRefreshToken('local-password-refresh-v1', values);
      const result = await repository.commitLogin({
        tenantId: binding.tenantId,
        emailKey,
        credential,
        // Stable across a signing/refresh key rotation so an old receipt is found and denied.
        // The opaque command key is not a password/contact verifier.
        commandKeyHash: createHash('sha256')
          .update(
            JSON.stringify(['local-password-command-v1', binding.tenantId, input.idempotencyKey]),
          )
          .digest('hex'),
        requestHash: createHash('sha256')
          .update(
            JSON.stringify({
              contract: 'LOCAL_PASSWORD_V1',
              tenantId: binding.tenantId,
              emailKey,
              credentialId: credential.id,
              generation: credential.generation,
              audience: 'client',
              publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
              personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
            }),
          )
          .digest('hex'),
        sessionId: this.deriveUuid('local-password-session-v1', values),
        tokenHash: this.refreshTokenHash(refreshToken),
        expiresAt: new Date(
          this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
        ),
        correlationId: input.correlationId,
      });
      if (!('user' in result))
        throw new AuthServiceError(
          result.outcome === 'conflict' ? 'IDEMPOTENCY_KEY_CONFLICT' : 'AUTH_CREDENTIAL_INVALID',
        );
      const session = await this.sessionResult(
        {
          sessionId: result.sessionId,
          familyId: result.sessionId,
          tenantId: binding.tenantId,
          tenantKey: binding.tenantKey,
          user: result.user,
        },
        refreshToken,
        input.correlationId,
        'client',
      );
      if (
        !(await this.options.repository.isAccessSessionActive({
          tenantId: binding.tenantId,
          userId: result.user.id,
          sessionId: result.sessionId,
        }))
      )
        throw new AuthServiceError('AUTH_SESSION_REVOKED');
      return { ...session, refreshExpiresAt: result.expiresAt };
    } catch (error) {
      if (error instanceof AuthServiceError) throw error;
      // Never expose a DB exception containing an email, credential hash or connection context.
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    } finally {
      release();
    }
  }

  public async startPhoneChallenge(input: {
    readonly tenantKey: string;
    readonly phone: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly accessAudience?: AccessTokenAudience;
  }): Promise<{ challengeId: string; expiresAt: string; resendAfterSeconds: number }> {
    const phoneE164 = normalizePhoneE164(input.phone);
    if (!phoneE164) throw new AuthServiceError('AUTH_PHONE_INVALID');
    const binding = await this.binding(input.tenantKey);
    const cupDevAuthentication = this.isCupDevAuthentication(phoneE164, input.accessAudience);
    const now = this.now();
    const challengeId = this.deriveUuid('auth-challenge', [input.tenantKey, input.idempotencyKey]);
    const existing = await this.options.challengeStore.get(challengeId);
    if (existing) {
      if (existing.tenantId !== binding.tenantId || existing.phoneE164 !== phoneE164) {
        throw new AuthServiceError('IDEMPOTENCY_KEY_CONFLICT');
      }
      return {
        challengeId: existing.id,
        expiresAt: existing.expiresAt,
        resendAfterSeconds: Math.max(
          0,
          Math.ceil((Date.parse(existing.resendAt) - now.getTime()) / 1000),
        ),
      };
    }
    const challenge: AuthChallenge = {
      id: challengeId,
      tenantId: binding.tenantId,
      tenantKey: binding.tenantKey,
      provider: binding.provider,
      providerTenantKey: binding.providerTenantKey,
      phoneE164,
      attempts: 0,
      expiresAt: new Date(
        now.getTime() + this.options.config.AUTH_CHALLENGE_TTL_SECONDS * 1000,
      ).toISOString(),
      resendAt: new Date(
        now.getTime() + this.options.config.AUTH_CHALLENGE_RESEND_SECONDS * 1000,
      ).toISOString(),
    };

    const reserved = await this.options.challengeStore.put(
      challenge,
      this.options.config.AUTH_CHALLENGE_TTL_SECONDS,
      this.options.config.AUTH_CHALLENGE_RESEND_SECONDS,
    );
    if (!reserved) throw new AuthServiceError('AUTH_RATE_LIMITED');
    if (cupDevAuthentication) {
      return {
        challengeId: challenge.id,
        expiresAt: challenge.expiresAt,
        resendAfterSeconds: this.options.config.AUTH_CHALLENGE_RESEND_SECONDS,
      };
    }
    try {
      await this.provider(binding.provider).requestPhoneCode({
        phoneE164,
        providerTenantKey: binding.providerTenantKey,
        correlationId: input.correlationId,
      });
    } catch (error) {
      await this.options.challengeStore.delete(challenge.id);
      if (error instanceof IdentityProviderError && error.code === 'AUTH_CODE_INVALID') {
        throw new AuthServiceError('AUTH_PHONE_INVALID');
      }
      this.mapProviderError(error);
    }
    return {
      challengeId: challenge.id,
      expiresAt: challenge.expiresAt,
      resendAfterSeconds: this.options.config.AUTH_CHALLENGE_RESEND_SECONDS,
    };
  }

  public async verifyPhoneChallenge(input: {
    readonly tenantKey: string;
    readonly challengeId: string;
    readonly code: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly accessAudience?: AccessTokenAudience;
    readonly acceptance?: {
      readonly publicOfferAccepted: boolean;
      readonly personalDataPolicyAccepted: boolean;
    };
  }): Promise<AuthSessionResult> {
    if (!OTP_PATTERN.test(input.code)) throw new AuthServiceError('AUTH_CODE_INVALID');
    const audience = input.accessAudience ?? 'client';
    if (
      audience === 'client' &&
      (!input.acceptance?.publicOfferAccepted || !input.acceptance.personalDataPolicyAccepted)
    ) {
      throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    }
    const sessionId = this.deriveUuid('auth-login-session', [
      input.tenantKey,
      input.challengeId,
      input.idempotencyKey,
    ]);
    const replay = await this.options.repository.findRefreshSessionById(input.tenantKey, sessionId);
    if (replay) {
      return this.sessionResult(
        replay,
        this.deriveRefreshToken('auth-login-refresh', [
          input.tenantKey,
          input.challengeId,
          input.idempotencyKey,
        ]),
        input.correlationId,
        input.accessAudience,
      );
    }
    const currentBinding = await this.binding(input.tenantKey);
    const challenge = await this.options.challengeStore.get(input.challengeId);
    if (!challenge || challenge.tenantKey !== input.tenantKey) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    if (
      currentBinding.tenantId !== challenge.tenantId ||
      currentBinding.provider !== challenge.provider ||
      currentBinding.providerTenantKey !== challenge.providerTenantKey
    ) {
      await this.options.challengeStore.delete(challenge.id);
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    if (
      Date.parse(challenge.expiresAt) <= this.now().getTime() ||
      challenge.attempts >= this.options.config.AUTH_CHALLENGE_MAX_ATTEMPTS
    ) {
      await this.options.challengeStore.delete(challenge.id);
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }

    const claimId = randomUUID();
    const claimed = await this.options.challengeStore.claim(challenge.id, claimId, 30);
    if (!claimed) throw new AuthServiceError('AUTH_CHALLENGE_IN_PROGRESS');

    const cupDevAuthentication = this.isCupDevAuthentication(
      challenge.phoneE164,
      input.accessAudience,
    );
    let user: AuthUser;
    let phoneDelegation: VerifiedPhoneAuthentication['delegation'];
    // Set only from a provider-verified identity whose phone equals the challenged phone.
    let verifiedVivaPhone: string | undefined;
    if (cupDevAuthentication) {
      if (input.code !== this.options.config.CUP_DEV_AUTH_OTP_CODE) {
        const attempts = await this.options.challengeStore.incrementAttempts(challenge.id);
        if (attempts !== undefined && attempts >= this.options.config.AUTH_CHALLENGE_MAX_ATTEMPTS) {
          await this.options.challengeStore.delete(challenge.id);
        } else {
          await this.options.challengeStore.release(challenge.id, claimId);
        }
        throw new AuthServiceError('AUTH_CODE_INVALID');
      }
      const localUser = await this.options.repository.getUserByPhone?.(
        challenge.tenantId,
        challenge.phoneE164,
      );
      if (!localUser) {
        await this.options.challengeStore.release(challenge.id, claimId);
        throw new AuthServiceError('AUTH_ADMIN_ACCESS_DENIED');
      }
      user = localUser;
    } else {
      let externalIdentity: VerifiedExternalIdentity;
      try {
        const verification = await this.provider(challenge.provider).verifyPhoneCode({
          phoneE164: challenge.phoneE164,
          code: input.code,
          providerTenantKey: challenge.providerTenantKey,
          correlationId: input.correlationId,
        });
        if ('identity' in verification) {
          externalIdentity = verification.identity;
          phoneDelegation = verification.delegation;
        } else {
          externalIdentity = verification;
        }
      } catch (error) {
        if (error instanceof IdentityProviderError && error.code === 'AUTH_CODE_INVALID') {
          const attempts = await this.options.challengeStore.incrementAttempts(challenge.id);
          if (
            attempts !== undefined &&
            attempts >= this.options.config.AUTH_CHALLENGE_MAX_ATTEMPTS
          ) {
            await this.options.challengeStore.delete(challenge.id);
          } else {
            await this.options.challengeStore.release(challenge.id, claimId);
          }
        } else {
          await this.options.challengeStore.release(challenge.id, claimId);
        }
        this.mapProviderError(error);
      }
      if (challenge.provider === 'VIVA' && externalIdentity.phoneE164 === challenge.phoneE164) {
        verifiedVivaPhone = challenge.phoneE164;
      }
      const identityBinding: TenantAuthBinding = {
        tenantId: challenge.tenantId,
        tenantKey: challenge.tenantKey,
        provider: challenge.provider,
        providerTenantKey: challenge.providerTenantKey,
      };
      try {
        if (externalIdentity.phoneE164 !== challenge.phoneE164) {
          throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
        }
        if (audience === 'admin') {
          // CUP authentication is lookup-only. The ordinary subject resolver
          // records a successful login even before the two owners can be compared.
          const owner = await this.options.repository.getUserByPhone?.(
            challenge.tenantId,
            challenge.phoneE164,
          );
          if (!owner || owner.tenantId !== challenge.tenantId) {
            throw new AuthServiceError('AUTH_ADMIN_ACCESS_DENIED');
          }
          await this.assertUserAudienceAccess(challenge.tenantId, owner.id, audience);
          const linked = await this.options.repository.matchesAdminPhoneIdentity?.({
            binding: identityBinding,
            userId: owner.id,
            phoneE164: challenge.phoneE164,
            issuer: externalIdentity.issuer,
            subject: externalIdentity.subject,
          });
          if (!linked) throw new AuthServiceError('AUTH_ADMIN_ACCESS_DENIED');
          user = owner;
        } else {
          user = await this.options.repository.upsertExternalIdentity({
            binding: identityBinding,
            identity: externalIdentity,
            correlationId: input.correlationId,
          });
        }
      } catch (error) {
        await this.options.challengeStore.release(challenge.id, claimId);
        if (error instanceof AuthServiceError) throw error;
        this.mapIdentityRepositoryError(error);
      }
      if (audience === 'client') {
        await this.options.repository.recordPhoneLegalAcceptances({
          tenantId: challenge.tenantId,
          userId: user.id,
          correlationId: input.correlationId,
          publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
          personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
        });
      }
      if (audience === 'client' && challenge.provider === 'VIVA' && phoneDelegation) {
        await this.options.repository.saveVivaDelegation({
          tenantId: challenge.tenantId,
          userId: user.id,
          issuer: externalIdentity.issuer,
          subject: externalIdentity.subject,
          refreshTokenCiphertext: this.encryptVivaRefreshToken(phoneDelegation.refreshToken),
          encryptionKeyVersion: this.options.config.VIVA_DELEGATION_KEY_VERSION,
          grantedScopes: this.options.config.VIVA_OAUTH_SCOPES.split(/\s+/).filter(Boolean),
          ...(phoneDelegation.refreshExpiresIn
            ? {
                refreshExpiresAt: new Date(
                  this.now().getTime() + phoneDelegation.refreshExpiresIn * 1000,
                ),
              }
            : {}),
          correlationId: input.correlationId,
        });
      }
    }
    try {
      await this.assertUserAudienceAccess(challenge.tenantId, user.id, audience);
      const refreshToken = this.deriveRefreshToken('auth-login-refresh', [
        input.tenantKey,
        input.challengeId,
        input.idempotencyKey,
      ]);
      const refreshExpiresAt = new Date(
        this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
      );
      await this.options.repository.createRefreshSession({
        sessionId,
        tenantId: challenge.tenantId,
        userId: user.id,
        tokenHash: this.refreshTokenHash(refreshToken),
        expiresAt: refreshExpiresAt,
        correlationId: input.correlationId,
      });
      await this.options.challengeStore.delete(challenge.id);
      if (audience === 'client' && verifiedVivaPhone) {
        const profileLink = await this.linkVivaProfileByPhone({
          tenantId: challenge.tenantId,
          userId: user.id,
          phoneE164: verifiedVivaPhone,
          correlationId: input.correlationId,
        });
        await this.syncVivaSubscriptionMappings({
          tenantId: challenge.tenantId,
          userId: user.id,
          correlationId: input.correlationId,
          profileLink,
        });
      }
      return this.sessionResult(
        { sessionId, tenantId: challenge.tenantId, tenantKey: challenge.tenantKey, user },
        refreshToken,
        input.correlationId,
        input.accessAudience,
      );
    } catch (error) {
      await this.options.challengeStore.release(challenge.id, claimId);
      throw error;
    }
  }

  public async refreshSession(
    tenantKey: string,
    currentRefreshToken: string,
    correlationId: string,
    idempotencyKey: string,
    accessAudience: AccessTokenAudience = 'client',
  ): Promise<AuthSessionResult> {
    const binding = await this.binding(tenantKey);
    if (accessAudience === 'admin' && this.options.repository.getRefreshSessionPrincipal) {
      const principal = await this.options.repository.getRefreshSessionPrincipal(
        tenantKey,
        this.refreshTokenHash(currentRefreshToken),
      );
      if (!principal) throw new AuthServiceError('AUTH_SESSION_REVOKED');
      await this.assertUserAudienceAccess(principal.tenantId, principal.userId, accessAudience);
    }
    const nextRefreshToken = this.deriveRefreshToken('auth-session-refresh', [
      tenantKey,
      currentRefreshToken,
      idempotencyKey,
    ]);
    const nextSessionId = this.deriveUuid('auth-refresh-session', [
      tenantKey,
      currentRefreshToken,
      idempotencyKey,
    ]);
    const nextExpiresAt = new Date(
      this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
    );
    const rotation = await this.options.repository.rotateRefreshSession({
      tenantKey,
      currentTokenHash: this.refreshTokenHash(currentRefreshToken),
      nextTokenHash: this.refreshTokenHash(nextRefreshToken),
      nextExpiresAt,
      correlationId,
      nextSessionId,
    });
    if (rotation.outcome === 'race') throw new AuthServiceError('AUTH_REFRESH_RACE');
    if (rotation.outcome === 'invalid') throw new AuthServiceError('AUTH_SESSION_REVOKED');
    if (accessAudience === 'client' && rotation.identity.tenantId === binding.tenantId) {
      await this.confirmPlayer(
        binding,
        rotation.identity.user,
        rotation.identity.sessionId,
        correlationId,
        undefined,
        rotation.identity.familyId,
      );
    }
    return this.sessionResult(rotation.identity, nextRefreshToken, correlationId, accessAudience);
  }

  public async revokeSession(
    tenantKey: string,
    refreshToken: string,
    correlationId: string,
    revokeVivaDelegation = true,
  ): Promise<void> {
    await this.binding(tenantKey);
    const tokenHash = this.refreshTokenHash(refreshToken);
    if (revokeVivaDelegation) {
      await this.options.repository.revokeSessionAndVivaDelegation(
        tenantKey,
        tokenHash,
        correlationId,
      );
      return;
    }
    await this.options.repository.revokeRefreshSession(tenantKey, tokenHash, correlationId);
  }

  private botAuthStore(): BotAuthAttemptStore {
    if (!this.options.config.BOT_AUTH_ENABLED || !this.options.botAuthAttemptStore) {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    return this.options.botAuthAttemptStore;
  }

  private botAuthCode(label: string, tenantKey: string, attemptId: string): string {
    const digest = createHmac('sha256', this.options.config.JWT_REFRESH_SECRET)
      .update(label)
      .update('\0')
      .update(tenantKey)
      .update('\0')
      .update(attemptId)
      .digest();
    return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
  }

  private botAuthBrowserSecret(tenantKey: string, attemptId: string): string {
    return this.deriveRefreshToken('bot-auth-browser-v1', [tenantKey, attemptId]);
  }

  private botPhoneTag(tenantId: string, phone: string) {
    return this.deriveRefreshToken('bot-contact-phone-v1', [tenantId, phone]);
  }

  private botAuthPresenceCode(tenantKey: string, attemptId: string): string {
    return this.botAuthCode('bot-auth-presence-v1', tenantKey, attemptId);
  }

  // The integration alone receives these independent proofs. A duplicate contact must
  // reproduce the same secrets without extending their deadline or storing them in Redis.
  private botAuthProofs(attempt: BotAuthAttempt) {
    if (!attempt.proofNonce || !attempt.returnExpiresAt)
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    const values = [attempt.tenantKey, attempt.provider, attempt.id, attempt.proofNonce];
    return {
      completionCode: this.botAuthCode(
        'bot-auth-completion-v2',
        attempt.tenantKey,
        attempt.proofNonce,
      ),
      returnToken: this.deriveRefreshToken('bot-auth-return-v1', values),
    };
  }

  private botAuthDigest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private botAuthDigestMatches(value: string, expected: string): boolean {
    const actual = Buffer.from(this.botAuthDigest(value), 'hex');
    const wanted = Buffer.from(expected, 'hex');
    return actual.length === wanted.length && timingSafeEqual(actual, wanted);
  }

  private botAuthAttemptTtlSeconds(attempt: BotAuthAttempt): number {
    const remainingMs = Date.parse(attempt.expiresAt) - this.now().getTime();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    return Math.max(1, Math.ceil(remainingMs / 1000));
  }

  private botAuthBotUrl(
    provider: BotAuthProvider,
    attemptId: string,
    presenceCode: string,
  ): string {
    const raw =
      provider === 'MAX'
        ? this.options.config.BOT_AUTH_MAX_BOT_URL
        : this.options.config.BOT_AUTH_TELEGRAM_BOT_URL;
    if (!raw) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    }
    // The bot receives the presence code together with the attempt id, so it
    // can verify the browser's code immediately instead of asking the user to type it.
    url.searchParams.set('start', `auth_${attemptId}_${presenceCode}`);
    return url.toString();
  }

  private async botAuthVivaLookup(
    phoneE164: string,
    correlationId: string,
  ): Promise<string | undefined> {
    const link = this.options.vivaProfilePhoneLink;
    if (!link?.enabled) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: Awaited<ReturnType<VivaProfilePhoneLink['lookup']>>;
    try {
      result = await Promise.race([
        link.lookup({ phoneE164, correlationId, requireActive: true }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('BOT_AUTH_VIVA_LOOKUP_TIMEOUT')),
            link.lookupDeadlineMs ?? 3_000,
          );
        }),
      ]);
    } catch {
      throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (result.kind === 'AMBIGUOUS') throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
    return result.kind === 'MATCHED' ? result.providerClientId : undefined;
  }

  public async startBotAuthAttempt(input: {
    readonly tenantKey: string;
    readonly provider: BotAuthProvider;
    readonly phoneE164?: string;
    readonly publicOfferAccepted: boolean;
    readonly personalDataPolicyAccepted: boolean;
    readonly idempotencyKey: string;
    readonly correlationId: string;
  }): Promise<{
    readonly attemptId: string;
    readonly botUrl: string;
    readonly maxBotUrl?: string;
    readonly presenceCode: string;
    readonly expiresAt: string;
    readonly browserSecret: string;
  }> {
    const store = this.botAuthStore();
    if (!input.publicOfferAccepted || !input.personalDataPolicyAccepted) {
      throw new AuthServiceError('LEGAL_ACCEPTANCE_REQUIRED');
    }
    const requestedPhone = input.phoneE164;
    if (requestedPhone !== undefined && !/^\+7[0-9]{10}$/.test(requestedPhone))
      throw new AuthServiceError('AUTH_PHONE_INVALID');
    const binding = await this.binding(input.tenantKey);
    const attemptId = this.deriveUuid('bot-auth-attempt-v1', [
      binding.tenantKey,
      input.idempotencyKey,
    ]);
    const requestHash = this.deriveRefreshToken('bot-auth-request-v1', [
      binding.tenantKey,
      input.provider,
      ...(requestedPhone ? [requestedPhone] : []),
      this.options.config.PUBLIC_OFFER_VERSION,
      this.options.config.PERSONAL_DATA_POLICY_VERSION,
    ]);
    const browserResponse = (attempt: BotAuthAttempt) => {
      const presenceCode = this.botAuthPresenceCode(attempt.tenantKey, attempt.id);
      return {
        attemptId: attempt.id,
        botUrl: this.botAuthBotUrl(input.provider, attempt.id, presenceCode),
        ...(requestedPhone && input.provider === 'TELEGRAM'
          ? { maxBotUrl: this.botAuthBotUrl('MAX', attempt.id, presenceCode) }
          : {}),
        presenceCode,
        expiresAt: attempt.expiresAt,
        browserSecret: this.botAuthBrowserSecret(attempt.tenantKey, attempt.id),
      };
    };
    const existing = await store.get(attemptId);
    if (existing) {
      if (existing.tenantId !== binding.tenantId || existing.requestHash !== requestHash) {
        throw new AuthServiceError('IDEMPOTENCY_KEY_CONFLICT');
      }
      if (Date.parse(existing.expiresAt) > this.now().getTime()) {
        return browserResponse(existing);
      }
      await store.remove(existing.id);
    }
    const now = this.now();
    const expiresAt = new Date(
      now.getTime() + this.options.config.BOT_AUTH_ATTEMPT_TTL_SECONDS * 1000,
    ).toISOString();
    const browserSecret = this.botAuthBrowserSecret(binding.tenantKey, attemptId);
    const presenceCode = this.botAuthPresenceCode(binding.tenantKey, attemptId);
    const directLogin = requestedPhone
      ? await this.options.repository.getBotLoginBinding?.(
          binding.tenantId,
          requestedPhone,
          this.botPhoneTag(binding.tenantId, requestedPhone),
        )
      : undefined;
    const attempt: BotAuthAttempt = {
      ...(requestedPhone
        ? {
            requestedPhone,
            proofNonce: randomBytes(32).toString('base64url'),
            // A phone request can only be completed manually. The verified contact issues fresh proofs.
            returnExpiresAt: new Date(0).toISOString(),
            ...(directLogin ? { directLogin } : {}),
          }
        : {}),
      id: attemptId,
      tenantId: binding.tenantId,
      tenantKey: binding.tenantKey,
      provider: input.provider,
      state: 'CREATED',
      revision: 0,
      browserSecretHash: this.botAuthDigest(browserSecret),
      requestHash,
      presenceCodeHash: this.botAuthDigest(presenceCode),
      presenceAttempts: 0,
      expiresAt,
      publicOfferVersion: this.options.config.PUBLIC_OFFER_VERSION,
      personalDataPolicyVersion: this.options.config.PERSONAL_DATA_POLICY_VERSION,
    };
    const created = await store.create(
      attempt,
      this.options.config.BOT_AUTH_ATTEMPT_TTL_SECONDS,
      requestedPhone
        ? this.deriveRefreshToken('bot-phone-limit-v1', [binding.tenantId, requestedPhone])
        : undefined,
    );
    if (created === 'limited') throw new AuthServiceError('AUTH_RATE_LIMITED');
    if (!created) {
      const raced = await store.get(attemptId);
      if (!raced || raced.requestHash !== requestHash || raced.tenantId !== binding.tenantId) {
        throw new AuthServiceError('IDEMPOTENCY_KEY_CONFLICT');
      }
      return browserResponse(raced);
    }
    if (requestedPhone && directLogin && attempt.proofNonce) {
      this.options.dispatchBotLogin?.({
        tenantId: binding.tenantId,
        attemptId,
        phone: requestedPhone,
        fingerprint: directLogin.fingerprint,
        phoneTag: directLogin.phoneTag,
        userId: directLogin.userId,
        nonce: attempt.proofNonce,
        code: this.botAuthProofs(attempt).completionCode,
        deadline: now.getTime() + 30_000,
      });
    }
    return browserResponse(attempt);
  }

  public async getBotAuthAttemptStatus(input: {
    readonly tenantKey: string;
    readonly attemptId: string;
    readonly browserSecret: string;
  }): Promise<{ readonly state: BotAuthAttempt['state'] | 'EXPIRED'; readonly expiresAt: string }> {
    const store = this.botAuthStore();
    const attempt = await store.get(input.attemptId);
    if (
      !attempt ||
      attempt.tenantKey !== input.tenantKey ||
      !this.botAuthDigestMatches(input.browserSecret, attempt.browserSecretHash)
    ) {
      throw new AuthServiceError('AUTH_CODE_EXPIRED');
    }
    if (Date.parse(attempt.expiresAt) <= this.now().getTime()) {
      return { state: 'EXPIRED', expiresAt: attempt.expiresAt };
    }
    return { state: attempt.state, expiresAt: attempt.expiresAt };
  }

  public async verifyBotAuthPresence(input: {
    readonly tenantKey: string;
    readonly attemptId: string;
    readonly provider: BotAuthProvider;
    readonly providerSubject: string;
    readonly providerChatId?: string;
    readonly providerDisplayName?: string;
    readonly presenceCode: string;
    readonly correlationId: string;
  }): Promise<{ readonly state: BotAuthAttempt['state'] }> {
    const store = this.botAuthStore();
    for (let attemptNumber = 0; attemptNumber < 5; attemptNumber += 1) {
      const current = await store.get(input.attemptId);
      if (!current || current.tenantKey !== input.tenantKey) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      // A phone-bound Telegram start also offers MAX. The first valid presence pins the
      // channel and subject atomically. Legacy links cannot change provider.
      if (
        current.provider !== input.provider &&
        !(
          current.state === 'CREATED' &&
          current.requestedPhone &&
          current.provider === 'TELEGRAM' &&
          input.provider === 'MAX'
        )
      )
        throw new AuthServiceError('AUTH_CODE_INVALID');
      if (Date.parse(current.expiresAt) <= this.now().getTime()) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      if (
        current.state === 'PRESENCE_VERIFIED' &&
        current.providerSubject === input.providerSubject
      ) {
        return { state: current.state };
      }
      if (current.state !== 'CREATED') throw new AuthServiceError('AUTH_CODE_INVALID');
      const matches = this.botAuthDigestMatches(input.presenceCode, current.presenceCodeHash);
      if (!matches) {
        const attempts = current.presenceAttempts + 1;
        const next: BotAuthAttempt = {
          ...current,
          revision: current.revision + 1,
          presenceAttempts: attempts,
          state:
            attempts >= this.options.config.BOT_AUTH_PRESENCE_MAX_ATTEMPTS
              ? 'FAILED'
              : current.state,
        };
        if (await store.save(next, current.revision, this.botAuthAttemptTtlSeconds(current))) {
          throw new AuthServiceError(
            attempts >= this.options.config.BOT_AUTH_PRESENCE_MAX_ATTEMPTS
              ? 'AUTH_RATE_LIMITED'
              : 'AUTH_CODE_INVALID',
          );
        }
        continue;
      }
      const next: BotAuthAttempt = {
        ...current,
        revision: current.revision + 1,
        state: 'PRESENCE_VERIFIED',
        provider: input.provider,
        providerSubject: input.providerSubject,
        ...(input.providerChatId ? { providerChatId: input.providerChatId } : {}),
        ...(input.providerDisplayName ? { providerDisplayName: input.providerDisplayName } : {}),
      };
      if (await store.save(next, current.revision, this.botAuthAttemptTtlSeconds(current))) {
        return { state: next.state };
      }
    }
    throw new AuthServiceError('AUTH_CHALLENGE_IN_PROGRESS');
  }

  public async confirmBotAuthPhone(input: {
    readonly tenantKey: string;
    readonly attemptId: string;
    readonly provider: BotAuthProvider;
    readonly providerSubject: string;
    readonly phoneE164: string;
    readonly correlationId: string;
    readonly providerDisplayName?: string;
  }): Promise<{
    readonly state: BotAuthAttempt['state'];
    readonly completionCode?: string;
    readonly returnToken?: string;
  }> {
    const store = this.botAuthStore();
    const phone = normalizePhoneE164(input.phoneE164);
    if (!phone) throw new AuthServiceError('AUTH_PHONE_INVALID');
    for (let attemptNumber = 0; attemptNumber < 5; attemptNumber += 1) {
      const current = await store.get(input.attemptId);
      if (!current || current.tenantKey !== input.tenantKey) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      if (
        current.provider !== input.provider ||
        current.providerSubject !== input.providerSubject
      ) {
        throw new AuthServiceError('AUTH_CODE_INVALID');
      }
      if (Date.parse(current.expiresAt) <= this.now().getTime()) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      if (current.requestedPhone && current.requestedPhone !== phone)
        throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
      if (current.state === 'APPROVED' || current.state === 'CONSUMED') {
        if (current.phoneE164 !== phone) throw new AuthServiceError('AUTH_IDENTITY_CONFLICT');
        if (current.state === 'CONSUMED') return { state: current.state };
        const proofs = this.botAuthProofs(current);
        return {
          state: current.state,
          completionCode: proofs.completionCode,
          ...(Date.parse(current.returnExpiresAt ?? '') > this.now().getTime()
            ? { returnToken: proofs.returnToken }
            : {}),
        };
      }
      if (current.state !== 'PRESENCE_VERIFIED') throw new AuthServiceError('AUTH_CODE_INVALID');
      const binding = await this.binding(input.tenantKey);
      if (binding.tenantId !== current.tenantId) throw new AuthServiceError('AUTH_CODE_EXPIRED');
      const displayNameSource =
        input.providerDisplayName ?? current.providerDisplayName ?? 'Игрок ПадлХАБ';
      const displayName = Array.from(displayNameSource.trim() || 'Игрок ПадлХАБ')
        .slice(0, 200)
        .join('');
      let user: AuthUser | undefined;
      try {
        const phoneOwner = await this.options.repository.getUserByPhone?.(binding.tenantId, phone);
        const vivaProfileClientId = phoneOwner
          ? undefined
          : await this.botAuthVivaLookup(phone, input.correlationId);
        if (!this.options.repository.resolveBotAuthUser) {
          throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
        }
        user = await this.options.repository.resolveBotAuthUser({
          tenantId: binding.tenantId,
          provider: input.provider,
          issuer: BOT_AUTH_ISSUER[input.provider],
          phoneTag: this.botPhoneTag(binding.tenantId, phone),
          subject: input.providerSubject,
          phoneE164: phone,
          displayName,
          correlationId: input.correlationId,
          publicOfferVersion: current.publicOfferVersion,
          personalDataPolicyVersion: current.personalDataPolicyVersion,
          legalSource: input.provider === 'MAX' ? 'MAX_BOT' : 'TELEGRAM_BOT',
          ...(vivaProfileClientId ? { vivaProfileClientId } : {}),
        });
        if (phoneOwner) {
          // The phone owner is already canonical, so user selection does not carry a Viva
          // client id. Link it through the Admin lookup now that the phone is proven, and
          // never fail the login on lookup conflict/unavailability.
          await this.linkVivaProfileByPhone({
            tenantId: binding.tenantId,
            userId: user.id,
            phoneE164: phone,
            correlationId: input.correlationId,
          });
        }
      } catch (error) {
        if (error instanceof AuthServiceError) throw error;
        this.mapIdentityRepositoryError(error);
      }
      if (!user) throw new AuthServiceError('AUTH_PROVIDER_UNAVAILABLE');
      const { directLogin, ...contactAttempt } = current;
      void directLogin;
      const next: BotAuthAttempt = {
        ...contactAttempt,
        completionAttempts: 0,
        revision: current.revision + 1,
        state: 'APPROVED',
        proofNonce: randomBytes(32).toString('base64url'),
        returnExpiresAt: new Date(
          Math.min(Date.parse(current.expiresAt), this.now().getTime() + 120_000),
        ).toISOString(),
        phoneE164: phone,
        userId: user.id,
      };
      if (await store.save(next, current.revision, this.botAuthAttemptTtlSeconds(current))) {
        return {
          state: next.state,
          ...this.botAuthProofs(next),
        };
      }
    }
    throw new AuthServiceError('AUTH_CHALLENGE_IN_PROGRESS');
  }

  public async completeBotAuthAttempt(input: {
    readonly tenantKey: string;
    readonly attemptId: string;
    readonly browserSecret: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly completionCode?: string;
    readonly returnToken?: string;
  }): Promise<AuthSessionResult> {
    const store = this.botAuthStore();
    const requestKeyHash = this.deriveRefreshToken('bot-auth-receipt-v2', [
      input.idempotencyKey,
      input.returnToken ?? input.completionCode ?? '',
    ]);
    let attempt: BotAuthAttempt | undefined;
    for (let attemptNumber = 0; attemptNumber < 5; attemptNumber += 1) {
      const current = await store.get(input.attemptId);
      if (
        !current ||
        current.tenantKey !== input.tenantKey ||
        !this.botAuthDigestMatches(input.browserSecret, current.browserSecretHash)
      ) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      if (Date.parse(current.expiresAt) <= this.now().getTime()) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      const phoneEntry =
        current.requestedPhone &&
        (current.state === 'CREATED' || current.state === 'PRESENCE_VERIFIED');
      if (!phoneEntry && current.state !== 'APPROVED' && current.state !== 'CONSUMED') {
        throw new AuthServiceError('AUTH_CODE_INVALID');
      }
      const manual = input.completionCode !== undefined;
      if (manual === (input.returnToken !== undefined))
        throw new AuthServiceError('AUTH_CODE_INVALID');
      const proofs = this.botAuthProofs(current);
      if (!manual && !(Date.parse(current.returnExpiresAt ?? '') > this.now().getTime())) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      const supplied = input.completionCode ?? input.returnToken ?? '';
      const proofHash = this.botAuthDigest(manual ? proofs.completionCode : proofs.returnToken);
      if (current.state === 'CONSUMED') {
        if (
          current.consumedByIdempotencyHash !== requestKeyHash ||
          !this.botAuthDigestMatches(supplied, proofHash)
        ) {
          throw new AuthServiceError('AUTH_SESSION_REVOKED');
        }
        attempt = current;
        break;
      }
      const limit = this.options.config.BOT_AUTH_COMPLETION_CODE_MAX_ATTEMPTS;
      const used = current.completionAttempts ?? 0;
      if (manual && used >= limit) throw new AuthServiceError('AUTH_RATE_LIMITED');
      if (!this.botAuthDigestMatches(supplied, proofHash) || (phoneEntry && !current.directLogin)) {
        if (!manual) throw new AuthServiceError('AUTH_CODE_INVALID');
        const failed = { ...current, revision: current.revision + 1, completionAttempts: used + 1 };
        if (!(await store.save(failed, current.revision, this.botAuthAttemptTtlSeconds(current))))
          continue;
        throw new AuthServiceError(used + 1 >= limit ? 'AUTH_RATE_LIMITED' : 'AUTH_CODE_INVALID');
      }
      const next: BotAuthAttempt = {
        ...current,
        revision: current.revision + 1,
        state: 'CONSUMED',
        ...(phoneEntry && current.directLogin ? { userId: current.directLogin.userId } : {}),
        consumedByIdempotencyHash: requestKeyHash,
      };
      if (await store.save(next, current.revision, this.botAuthAttemptTtlSeconds(current))) {
        attempt = next;
        break;
      }
    }
    if (!attempt) throw new AuthServiceError('AUTH_CHALLENGE_IN_PROGRESS');
    if (!attempt.userId) throw new AuthServiceError('AUTH_CODE_INVALID');
    const user = await this.options.repository.getUserContext(attempt.tenantId, attempt.userId);
    if (!user) throw new AuthServiceError('AUTH_SESSION_REVOKED');
    const sessionId = this.deriveUuid('bot-auth-session-v2', [
      attempt.proofNonce ?? '',
      attempt.tenantKey,
      attempt.id,
      input.idempotencyKey,
    ]);
    const refreshToken = this.deriveRefreshToken('bot-auth-refresh-v2', [
      attempt.proofNonce ?? '',
      attempt.tenantKey,
      attempt.id,
      input.idempotencyKey,
    ]);
    const existingSession = await this.options.repository.findRefreshSessionById(
      attempt.tenantKey,
      sessionId,
    );
    if (existingSession) {
      if (existingSession.user.id !== attempt.userId) {
        throw new AuthServiceError('AUTH_SESSION_REVOKED');
      }
      return this.sessionResult(existingSession, refreshToken, input.correlationId);
    }
    const refreshExpiresAt = new Date(
      this.now().getTime() + this.options.config.AUTH_REFRESH_TTL_SECONDS * 1000,
    );
    try {
      await this.options.repository.createRefreshSession({
        ...(attempt.directLogin && attempt.requestedPhone
          ? {
              botLogin: {
                ...attempt.directLogin,
                phoneE164: attempt.requestedPhone,
                publicOfferVersion: attempt.publicOfferVersion,
                personalDataPolicyVersion: attempt.personalDataPolicyVersion,
              },
            }
          : {}),
        sessionId,
        tenantId: attempt.tenantId,
        userId: attempt.userId,
        tokenHash: this.refreshTokenHash(refreshToken),
        expiresAt: refreshExpiresAt,
        correlationId: input.correlationId,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'AUTH_BOT_BINDING_CHANGED')
        throw new AuthServiceError('AUTH_SESSION_REVOKED');
      const replay = await this.options.repository.findRefreshSessionById(
        attempt.tenantKey,
        sessionId,
      );
      if (!replay || replay.user.id !== attempt.userId) throw error;
      return this.sessionResult(replay, refreshToken, input.correlationId);
    }
    return this.sessionResult(
      {
        sessionId,
        tenantId: attempt.tenantId,
        tenantKey: attempt.tenantKey,
        user,
      },
      refreshToken,
      input.correlationId,
    );
  }

  public async cancelBotAuthAttempt(input: {
    readonly tenantKey: string;
    readonly attemptId: string;
    readonly browserSecret: string;
  }): Promise<{ readonly state: BotAuthAttempt['state'] }> {
    const store = this.botAuthStore();
    for (let attemptNumber = 0; attemptNumber < 5; attemptNumber += 1) {
      const current = await store.get(input.attemptId);
      if (
        !current ||
        current.tenantKey !== input.tenantKey ||
        !this.botAuthDigestMatches(input.browserSecret, current.browserSecretHash)
      ) {
        throw new AuthServiceError('AUTH_CODE_EXPIRED');
      }
      if (current.state === 'CONSUMED' || current.state === 'CANCELLED') {
        return { state: current.state };
      }
      const next: BotAuthAttempt = {
        ...current,
        revision: current.revision + 1,
        state: 'CANCELLED',
      };
      if (await store.save(next, current.revision, this.botAuthAttemptTtlSeconds(current))) {
        return { state: next.state };
      }
    }
    throw new AuthServiceError('AUTH_CHALLENGE_IN_PROGRESS');
  }

  public isAccessSessionActive(input: AccessSessionIdentity): Promise<boolean> {
    if (!this.options.repository.isAccessSessionActive) {
      throw new AuthServiceError('AUTH_SESSION_CHECK_UNAVAILABLE');
    }
    return this.options.repository.isAccessSessionActive(input);
  }

  public getUserContext(tenantId: string, userId: string): Promise<AuthUser | undefined> {
    return this.options.repository.getUserContext(tenantId, userId);
  }
}
