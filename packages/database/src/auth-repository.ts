import { randomUUID } from 'node:crypto';
import { attestBotLoginContact, readBotLoginRecipient, type BotLoginBinding } from './bot-login.js';

export interface BotLoginProof extends BotLoginBinding {
  phoneE164: string;
  publicOfferVersion: string;
  personalDataPolicyVersion: string;
}

// `profile.user_summaries (tenant_id, phone_e164)` is unique since migration 0091: a phone that a
// phone login verified can belong to one account per tenant. The provider profile sync is the only
// writer, so its violation is mapped to a stable code instead of leaking a raw 23505 to the caller.
const VERIFIED_PHONE_INDEX = 'user_summaries_phone_lookup_idx';

function isVerifiedPhoneConflict(error: unknown): boolean {
  const candidate = error as { readonly code?: unknown; readonly constraint?: unknown };
  return candidate?.code === '23505' && candidate?.constraint === VERIFIED_PHONE_INDEX;
}

import type { Pool, PoolClient, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export type TenantAuthProvider = 'VIVA' | 'LOCAL';
export type ExternalIdentityProvider = TenantAuthProvider | 'YANDEX' | 'MAX' | 'TELEGRAM';

export interface TenantAuthContext {
  readonly tenantId: string;
  readonly tenantKey: string;
  readonly provider: TenantAuthProvider;
  readonly providerTenantKey?: string;
}

export interface AuthUser {
  readonly id: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly phoneLast4?: string;
}

export interface RefreshSession {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly familyId: string;
  readonly expiresAt: string;
}

export interface RefreshSessionWithUser {
  readonly session: RefreshSession;
  readonly user: AuthUser;
}

export interface UpsertExternalUserInput {
  readonly tenantId: string;
  readonly provider: ExternalIdentityProvider;
  readonly issuer: string;
  readonly subject: string;
  readonly providerUserId?: string;
  readonly displayName: string;
  readonly phoneE164?: string;
  readonly email?: string;
  readonly photoUrl?: string;
  readonly correlationId: string;
  /** Only after an independent verified-phone check; binds this subject to that existing user. */
  readonly linkToUserId?: string;
}

export interface ResolveBotAuthUserInput {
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
  /** A unique active Viva client matched by the server-side phone lookup, if any. */
  readonly vivaProfileClientId?: string;
}

export interface ResolveExistingExternalUserInput {
  readonly tenantId: string;
  readonly provider: ExternalIdentityProvider;
  readonly issuer: string;
  readonly subject: string;
  readonly correlationId: string;
}

export interface CreateRefreshSessionInput {
  readonly botLogin?: BotLoginProof;
  readonly tenantId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly sessionId?: string;
  readonly familyId?: string;
  readonly correlationId: string;
}

export interface RotateRefreshSessionInput {
  readonly tenantId: string;
  readonly currentTokenHash: string;
  readonly nextTokenHash: string;
  readonly nextExpiresAt: Date;
  readonly nextSessionId?: string;
  readonly correlationId: string;
}

export type RefreshSessionRotationResult =
  | {
      readonly outcome: 'rotated';
      readonly session: RefreshSession;
      readonly user: AuthUser;
    }
  | { readonly outcome: 'recent_replay' }
  | { readonly outcome: 'invalid' }
  | { readonly outcome: 'reuse_detected' };

export interface IdentityAuthRepository {
  resolveTenantAuthConfig(tenantKey: string): Promise<TenantAuthContext | undefined>;
  getAuthUser(tenantId: string, userId: string): Promise<AuthUser | undefined>;
  resolveExistingExternalUser(
    input: ResolveExistingExternalUserInput,
  ): Promise<AuthUser | undefined>;
  upsertExternalUser(input: UpsertExternalUserInput): Promise<AuthUser>;
  /** Phone/Viva-aware bot account resolution. Never merges two existing user UUIDs. */
  resolveBotAuthUser(input: ResolveBotAuthUserInput): Promise<AuthUser>;
  createRefreshSession(input: CreateRefreshSessionInput): Promise<RefreshSession>;
  findActiveRefreshSession(input: {
    readonly tenantId: string;
    readonly tokenHash: string;
  }): Promise<RefreshSession | undefined>;
  findActiveRefreshSessionById(input: {
    readonly tenantId: string;
    readonly sessionId: string;
  }): Promise<RefreshSessionWithUser | undefined>;
  rotateRefreshSession(input: RotateRefreshSessionInput): Promise<RefreshSessionRotationResult>;
  revokeRefreshSession(input: {
    readonly tenantId: string;
    readonly tokenHash: string;
    readonly reason?: string;
    readonly correlationId: string;
  }): Promise<boolean>;
}

interface TenantRow extends QueryResultRow {
  readonly id: string;
  readonly tenant_key: string;
}

interface TenantAuthRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly tenant_key: string;
  readonly provider: TenantAuthProvider;
  readonly provider_tenant_key: string | null;
}

interface AuthUserRow extends QueryResultRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly display_name: string;
  readonly phone_last_4: string | null;
}

interface AuthUserStatusRow extends AuthUserRow {
  readonly status: 'ACTIVE' | 'DISABLED';
}

interface AuthUserWithStatus {
  readonly user: AuthUser;
  readonly status: AuthUserStatusRow['status'];
}

interface RefreshSessionRow extends QueryResultRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly family_id: string;
  readonly expires_at: Date | string;
  readonly rotated_at?: Date | string | null;
  readonly revoked_at?: Date | string | null;
  readonly recently_rotated?: boolean;
  readonly replaced_by_session_id?: string | null;
}

const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;

export function externalSubjectAdvisoryKey(input: {
  readonly tenantId: string;
  readonly issuer: string;
  readonly subject: string;
}): string {
  return `${input.tenantId}\u001f${input.issuer}\u001f${input.subject}`;
}

function assertTokenHash(value: string): void {
  if (!TOKEN_HASH_PATTERN.test(value)) {
    throw new Error('REFRESH_TOKEN_HASH_INVALID');
  }
}

function assertFutureExpiry(value: Date): void {
  if (!Number.isFinite(value.getTime()) || value.getTime() <= Date.now()) {
    throw new Error('REFRESH_SESSION_EXPIRY_INVALID');
  }
}

function mapTenantAuthContext(row: TenantAuthRow): TenantAuthContext {
  return {
    tenantId: row.tenant_id,
    tenantKey: row.tenant_key,
    provider: row.provider,
    ...(row.provider_tenant_key ? { providerTenantKey: row.provider_tenant_key } : {}),
  };
}

function mapAuthUser(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    displayName: row.display_name,
    ...(row.phone_last_4 ? { phoneLast4: row.phone_last_4 } : {}),
  };
}

function mapRefreshSession(row: RefreshSessionRow): RefreshSession {
  const expiresAt =
    row.expires_at instanceof Date
      ? row.expires_at.toISOString()
      : new Date(row.expires_at).toISOString();
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    familyId: row.family_id,
    expiresAt,
  };
}

async function getAuthUserWithClient(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<AuthUser | undefined> {
  const row = await queryOne<AuthUserRow>(
    client,
    `
      select
        u.id,
        u.tenant_id,
        p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from identity.users u
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'
    `,
    [tenantId, userId],
  );
  return row ? mapAuthUser(row) : undefined;
}

async function writeBotLegalAcceptancesInTransaction(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly source: 'MAX_BOT' | 'TELEGRAM_BOT' | 'PHONE_OTP';
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  },
): Promise<void> {
  await client.query(
    `
      insert into legal.document_acceptances (
        tenant_id, user_id, document_kind, document_version, correlation_id, source
      ) values
        ($1, $2, 'PUBLIC_OFFER', $3, $5, $6),
        ($1, $2, 'PERSONAL_DATA_POLICY', $4, $5, $6)
      on conflict (tenant_id, user_id, document_kind, document_version) do nothing
    `,
    [
      input.tenantId,
      input.userId,
      input.publicOfferVersion,
      input.personalDataPolicyVersion,
      input.correlationId,
      input.source,
    ],
  );
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, result, correlation_id
     ) values ($1, $2, 'BOT_AUTH_LEGAL_ACCEPTANCE_RECORDED', 'LEGAL_ACCEPTANCE',
               'SUCCESS', $3)`,
    [input.tenantId, input.userId, input.correlationId],
  );
}

async function writeSecurityAudit(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly action: string;
    readonly resourceType?: 'AUTH_SESSION' | 'EXTERNAL_IDENTITY';
    readonly resourceId: string;
    readonly correlationId: string;
  },
): Promise<void> {
  await client.query(
    `
      insert into audit.audit_log (
        tenant_id, actor_id, action, resource_type, resource_id, result, correlation_id
      ) values ($1, $2, $3, $4, $5, 'SUCCESS', $6)
    `,
    [
      input.tenantId,
      input.actorId,
      input.action,
      input.resourceType ?? 'AUTH_SESSION',
      input.resourceId,
      input.correlationId,
    ],
  );
}

export interface RevokeAllRefreshSessionsInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly reason: 'CREDENTIAL_RESET' | 'SECURITY_REVOKE_ALL';
  readonly correlationId: string;
}

export type RevokeAllRefreshSessionsResult =
  | { readonly outcome: 'revoked'; readonly revokedSessionCount: number }
  | { readonly outcome: 'not_found' };

/**
 * Internal self/recovered-account persistence primitive, NOT an authorization boundary or command.
 * Caller owns verified account-specific proof, idempotency and the surrounding tenant transaction.
 * Never begin/commit here: future proof consumption and credential changes must share this client.
 */
export async function revokeAllRefreshSessionsForUserInTransaction(
  client: PoolClient,
  input: RevokeAllRefreshSessionsInput,
): Promise<RevokeAllRefreshSessionsResult> {
  if (!['CREDENTIAL_RESET', 'SECURITY_REVOKE_ALL'].includes(input.reason)) {
    throw new Error('AUTH_SESSION_REVOKE_REASON_INVALID');
  }
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(input.correlationId)) {
    throw new Error('AUTH_SESSION_CORRELATION_INVALID');
  }
  // SAVEPOINT fails outside an explicit transaction; it prevents accidental autocommit use.
  await client.query('savepoint phub_revoke_all_sessions');
  const context = await queryOne<{ tenant_id: string | null } & QueryResultRow>(
    client,
    "select current_setting('app.tenant_id', true) as tenant_id",
  );
  if (context?.tenant_id !== input.tenantId) {
    throw new Error('AUTH_SESSION_TRANSACTION_CONTEXT_INVALID');
  }
  // Disabled accounts also need revocation. Never take a session lock before this user lock.
  const user = await queryOne<{ id: string } & QueryResultRow>(
    client,
    'select id from identity.users where tenant_id = $1 and id = $2 for update',
    [input.tenantId, input.userId],
  );
  if (!user) {
    await client.query('release savepoint phub_revoke_all_sessions');
    return { outcome: 'not_found' };
  }
  const changed = await client.query(
    `update identity.refresh_sessions
     set revoked_at = now(), revoke_reason = $3
     where tenant_id = $1 and user_id = $2 and revoked_at is null`,
    [input.tenantId, input.userId, input.reason],
  );
  const revokedSessionCount = changed.rowCount ?? 0;
  if (revokedSessionCount > 0) {
    await client.query(
      `insert into audit.audit_log (
         tenant_id, actor_id, action, resource_type, resource_id, result, reason, correlation_id
       ) values ($1, null, 'AUTH_ALL_SESSIONS_REVOKED', 'AUTH_USER_SESSIONS', $2, 'SUCCESS', $3, $4)`,
      [input.tenantId, input.userId, input.reason, input.correlationId],
    );
  }
  await client.query('release savepoint phub_revoke_all_sessions');
  return { outcome: 'revoked', revokedSessionCount };
}

async function selectExternalUserForUpdate(
  client: PoolClient,
  input: Pick<UpsertExternalUserInput, 'tenantId' | 'provider' | 'issuer' | 'subject'>,
): Promise<AuthUserWithStatus | undefined> {
  const row = await queryOne<AuthUserStatusRow>(
    client,
    `
      select
        u.id,
        u.tenant_id,
        u.status,
        p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from integration.external_identity_map e
      join identity.users u
        on u.tenant_id = e.tenant_id and u.id = e.user_id
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where e.tenant_id = $1
        and e.provider = $2
        and e.issuer = $3
        and e.subject = $4
      for update of e, u, p
    `,
    [input.tenantId, input.provider, input.issuer, input.subject],
  );
  return row ? { user: mapAuthUser(row), status: row.status } : undefined;
}

async function selectCanonicalProviderUserForUpdate(
  client: PoolClient,
  input: UpsertExternalUserInput,
): Promise<AuthUserWithStatus | undefined> {
  if (!input.providerUserId) return undefined;
  const row = await queryOne<AuthUserStatusRow>(
    client,
    `
      select
        u.id,
        u.tenant_id,
        u.status,
        p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from integration.external_entity_map e
      join identity.users u
        on u.tenant_id = e.tenant_id and u.id = e.internal_id
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where e.tenant_id = $1
        and e.external_system = $2
        and e.entity_type = 'viva_profile'
        and e.external_id = $3
      for update of e, u, p
    `,
    [input.tenantId, input.provider, input.providerUserId],
  );
  return row ? { user: mapAuthUser(row), status: row.status } : undefined;
}

async function selectLinkedPhoneOwnerForUpdate(
  client: PoolClient,
  input: UpsertExternalUserInput,
): Promise<AuthUserWithStatus | undefined> {
  if (!input.linkToUserId || !input.phoneE164) return undefined;
  const row = await queryOne<AuthUserStatusRow>(
    client,
    `
      select
        u.id,
        u.tenant_id,
        u.status,
        p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from identity.users u
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where u.tenant_id = $1
        and u.id = $2
        and u.status = 'ACTIVE'
        and p.phone_e164 = $3
      for update of u, p
    `,
    [input.tenantId, input.linkToUserId, input.phoneE164],
  );
  return row ? { user: mapAuthUser(row), status: row.status } : undefined;
}

async function selectVerifiedPhoneOwnerForUpdate(
  client: PoolClient,
  tenantId: string,
  phoneE164: string,
): Promise<AuthUserWithStatus | undefined> {
  const result = await client.query<AuthUserStatusRow>(
    `
      select
        u.id, u.tenant_id, u.status, p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from identity.users u
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where u.tenant_id = $1 and p.phone_e164 = $2
      order by u.id
      limit 2
      for update of u, p
    `,
    [tenantId, phoneE164],
  );
  if (result.rows.length > 1) throw new Error('AUTH_PHONE_ALREADY_BOUND');
  const row = result.rows[0];
  return row ? { user: mapAuthUser(row), status: row.status } : undefined;
}

async function selectVivaProfileOwnerForUpdate(
  client: PoolClient,
  tenantId: string,
  providerClientId: string,
): Promise<AuthUserWithStatus | undefined> {
  const result = await client.query<AuthUserStatusRow>(
    `
      select
        u.id, u.tenant_id, u.status, p.display_name,
        case when p.phone_e164 is null then null else right(p.phone_e164, 4) end as phone_last_4
      from integration.external_entity_map e
      join identity.users u
        on u.tenant_id = e.tenant_id and u.id = e.internal_id
      join profile.user_summaries p
        on p.tenant_id = u.tenant_id and p.user_id = u.id
      where e.tenant_id = $1
        and e.external_system = 'VIVA'
        and e.entity_type = 'viva_profile'
        and lower(e.external_id) = lower($2)
      order by u.id
      limit 2
      for update of e, u, p
    `,
    [tenantId, providerClientId],
  );
  if (result.rows.length > 1) throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
  const row = result.rows[0];
  return row ? { user: mapAuthUser(row), status: row.status } : undefined;
}

async function ensureVivaProfileForUser(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly providerClientId: string;
  },
): Promise<void> {
  const current = await client.query<{ external_id: string }>(
    `
      select external_id
        from integration.external_entity_map
       where tenant_id = $1 and external_system = 'VIVA' and entity_type = 'viva_profile'
         and internal_id = $2
       limit 2
    `,
    [input.tenantId, input.userId],
  );
  if (
    current.rows.some(
      (row) => row.external_id.toLowerCase() !== input.providerClientId.toLowerCase(),
    )
  ) {
    throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
  }
  if (current.rows.length > 0) return;
  const inserted = await queryOne<{ internal_id: string } & QueryResultRow>(
    client,
    `
      insert into integration.external_entity_map (
        tenant_id, external_system, entity_type, internal_id, external_id,
        last_synced_at, sync_status, sync_error_code
      ) values ($1, 'VIVA', 'viva_profile', $2, $3, now(), 'synced', null)
      on conflict (tenant_id, external_system, entity_type, external_id)
      do update set last_synced_at = now(), sync_status = 'synced', sync_error_code = null
      returning internal_id
    `,
    [input.tenantId, input.userId, input.providerClientId],
  );
  if (!inserted || inserted.internal_id !== input.userId) {
    throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
  }
}

async function linkExternalIdentity(
  client: PoolClient,
  input: UpsertExternalUserInput,
  userId: string,
): Promise<void> {
  const row = await queryOne<{ user_id: string } & QueryResultRow>(
    client,
    `
      insert into integration.external_identity_map (
        tenant_id, user_id, provider, issuer, subject
      ) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id, issuer, subject)
      do update set provider = excluded.provider, last_seen_at = now()
      returning user_id
    `,
    [input.tenantId, userId, input.provider, input.issuer, input.subject],
  );
  if (!row || row.user_id !== userId) throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
}

async function ensureCanonicalProviderMapping(
  client: PoolClient,
  input: UpsertExternalUserInput,
  userId: string,
): Promise<void> {
  if (!input.providerUserId) return;
  const row = await queryOne<{ internal_id: string } & QueryResultRow>(
    client,
    `
      insert into integration.external_entity_map (
        tenant_id, external_system, entity_type, internal_id, external_id,
        last_synced_at, sync_status, sync_error_code
      ) values ($1, $2, 'viva_profile', $3, $4, now(), 'synced', null)
      on conflict (tenant_id, external_system, entity_type, external_id)
      do update set last_synced_at = now(), sync_status = 'synced', sync_error_code = null
      returning internal_id
    `,
    [input.tenantId, input.provider, userId, input.providerUserId],
  );
  if (!row || row.internal_id !== userId) throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
}

export function createIdentityAuthRepository(pool: Pool): IdentityAuthRepository {
  return {
    async resolveTenantAuthConfig(tenantKey) {
      const tenant = (
        await pool.query<TenantRow>(
          'select id, tenant_key from identity.tenants where tenant_key = $1 and active = true',
          [tenantKey],
        )
      ).rows[0];
      if (!tenant) return undefined;

      return withTenantTransaction(pool, tenant.id, async (client) => {
        const row = await queryOne<TenantAuthRow>(
          client,
          `
            select c.tenant_id, t.tenant_key, c.provider, c.provider_tenant_key
            from integration.identity_provider_bindings c
            join identity.tenants t on t.id = c.tenant_id
            where c.tenant_id = $1 and t.active = true
          `,
          [tenant.id],
        );
        return row ? mapTenantAuthContext(row) : undefined;
      });
    },

    getAuthUser(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, (client) =>
        getAuthUserWithClient(client, tenantId, userId),
      );
    },

    resolveExistingExternalUser(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `${input.tenantId}\u001f${input.issuer}\u001f${input.subject}`,
        ]);
        const identity = await selectExternalUserForUpdate(client, input);
        if (!identity) return undefined;
        if (identity.status !== 'ACTIVE') throw new Error('AUTH_USER_NOT_ACTIVE');
        const { user } = identity;
        await client.query(
          `
            update integration.external_identity_map
            set last_seen_at = now()
            where tenant_id = $1 and issuer = $2 and subject = $3
          `,
          [input.tenantId, input.issuer, input.subject],
        );
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: user.id,
          action: 'AUTH_EXISTING_SUBJECT_RESOLVED',
          resourceType: 'EXTERNAL_IDENTITY',
          resourceId: user.id,
          correlationId: input.correlationId,
        });
        return user;
      });
    },

    upsertExternalUser(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        // Every flow that can attach a provider subject takes this exact lock first. The
        // authenticated subject-link command reuses it, so login and link cannot race one subject
        // onto different users. Phone and email remain non-identity lookup fields.
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          externalSubjectAdvisoryKey(input),
        ]);
        // The canonical provider-user lock additionally serializes different subjects returned for
        // the same provider profile. It is always second, giving all writers one lock order.
        if (input.providerUserId) {
          await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
            `${input.tenantId}\u001f${input.provider}\u001f${input.providerUserId}`,
          ]);
        }

        const identityUser = await selectExternalUserForUpdate(client, input);
        const canonicalUser = await selectCanonicalProviderUserForUpdate(client, input);
        if (identityUser && identityUser.status !== 'ACTIVE') {
          throw new Error('AUTH_USER_NOT_ACTIVE');
        }
        if (canonicalUser && canonicalUser.status !== 'ACTIVE') {
          throw new Error('AUTH_USER_NOT_ACTIVE');
        }
        if (identityUser && canonicalUser && identityUser.user.id !== canonicalUser.user.id) {
          throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
        }
        const linkedPhoneOwner = input.linkToUserId
          ? await selectLinkedPhoneOwnerForUpdate(client, input)
          : undefined;
        if (input.linkToUserId && !linkedPhoneOwner) {
          throw new Error('AUTH_PHONE_ALREADY_BOUND');
        }
        if (
          linkedPhoneOwner &&
          ((identityUser && identityUser.user.id !== linkedPhoneOwner.user.id) ||
            (canonicalUser && canonicalUser.user.id !== linkedPhoneOwner.user.id))
        ) {
          throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
        }
        const existing = (canonicalUser ?? identityUser ?? linkedPhoneOwner)?.user;
        if (existing) {
          await linkExternalIdentity(client, input, existing.id);
          await ensureCanonicalProviderMapping(client, input, existing.id);
          try {
            await client.query(
              `
                update profile.user_summaries
                set
                  display_name = case
                    when onboarding_first_name is not null and onboarding_last_name is not null
                      then onboarding_first_name || ' ' || onboarding_last_name
                    when $3 = 'Игрок ПадлхАБ' then display_name
                    else $3 end,
                  phone_e164 = coalesce($4, phone_e164),
                  email = coalesce(email, $5),
                  photo_url = coalesce($6, photo_url),
                  updated_at = now()
                where tenant_id = $1 and user_id = $2
              `,
              [
                input.tenantId,
                existing.id,
                input.displayName,
                input.phoneE164 ?? null,
                input.email ?? null,
                input.photoUrl ?? null,
              ],
            );
          } catch (error) {
            if (isVerifiedPhoneConflict(error))
              throw new Error('AUTH_PHONE_ALREADY_BOUND', { cause: error });
            throw error;
          }
          await client.query(
            'update identity.users set updated_at = now() where tenant_id = $1 and id = $2',
            [input.tenantId, existing.id],
          );
          const updated = await getAuthUserWithClient(client, input.tenantId, existing.id);
          if (!updated) throw new Error('AUTH_USER_NOT_ACTIVE');
          await writeSecurityAudit(client, {
            tenantId: input.tenantId,
            actorId: existing.id,
            action: 'AUTH_IDENTITY_SYNCED',
            resourceType: 'EXTERNAL_IDENTITY',
            resourceId: existing.id,
            correlationId: input.correlationId,
          });
          if (input.linkToUserId) {
            await writeSecurityAudit(client, {
              tenantId: input.tenantId,
              actorId: existing.id,
              action: 'AUTH_PHONE_VERIFIED_IDENTITY_LINKED',
              resourceType: 'EXTERNAL_IDENTITY',
              resourceId: existing.id,
              correlationId: input.correlationId,
            });
          }
          return updated;
        }

        const user = await queryOne<{ id: string } & QueryResultRow>(
          client,
          `
            insert into identity.users (tenant_id)
            values ($1)
            returning id
          `,
          [input.tenantId],
        );
        if (!user) throw new Error('AUTH_USER_CREATE_FAILED');

        try {
          await client.query(
            `
              insert into profile.user_summaries (
                tenant_id, user_id, display_name, phone_e164, email, photo_url
              ) values ($1, $2, $3, $4, $5, $6)
            `,
            [
              input.tenantId,
              user.id,
              input.displayName,
              input.phoneE164 ?? null,
              input.email ?? null,
              input.photoUrl ?? null,
            ],
          );
        } catch (error) {
          if (isVerifiedPhoneConflict(error))
            throw new Error('AUTH_PHONE_ALREADY_BOUND', { cause: error });
          throw error;
        }
        await linkExternalIdentity(client, input, user.id);
        await ensureCanonicalProviderMapping(client, input, user.id);

        const created = await getAuthUserWithClient(client, input.tenantId, user.id);
        if (!created) throw new Error('AUTH_USER_CREATE_FAILED');
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: user.id,
          action: 'AUTH_IDENTITY_LINKED',
          resourceType: 'EXTERNAL_IDENTITY',
          resourceId: user.id,
          correlationId: input.correlationId,
        });
        return created;
      });
    },

    resolveBotAuthUser(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          externalSubjectAdvisoryKey(input),
        ]);
        if (input.vivaProfileClientId) {
          await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
            `${input.tenantId}\u001fVIVA\u001f${input.vivaProfileClientId.toLowerCase()}`,
          ]);
        }
        const bySubject = await selectExternalUserForUpdate(client, input);
        if (bySubject && bySubject.status !== 'ACTIVE') throw new Error('AUTH_USER_NOT_ACTIVE');
        const byPhone = await selectVerifiedPhoneOwnerForUpdate(
          client,
          input.tenantId,
          input.phoneE164,
        );
        if (byPhone && byPhone.status !== 'ACTIVE') throw new Error('AUTH_USER_NOT_ACTIVE');
        const byViva = input.vivaProfileClientId
          ? await selectVivaProfileOwnerForUpdate(client, input.tenantId, input.vivaProfileClientId)
          : undefined;
        if (byViva && byViva.status !== 'ACTIVE') throw new Error('AUTH_USER_NOT_ACTIVE');
        const candidateIds = new Set(
          [bySubject?.user.id, byPhone?.user.id, byViva?.user.id].filter((id): id is string =>
            Boolean(id),
          ),
        );
        if (candidateIds.size > 1) throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
        const chosen = bySubject ?? byPhone ?? byViva;
        if (chosen) {
          const phone = await queryOne<{ phone_e164: string | null } & QueryResultRow>(
            client,
            `select phone_e164 from profile.user_summaries where tenant_id = $1 and user_id = $2 for update`,
            [input.tenantId, chosen.user.id],
          );
          if (phone?.phone_e164 && phone.phone_e164 !== input.phoneE164) {
            throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
          }
          if (phone && !phone.phone_e164) {
            await client.query(
              `update profile.user_summaries set phone_e164 = $3, updated_at = now() where tenant_id = $1 and user_id = $2`,
              [input.tenantId, chosen.user.id, input.phoneE164],
            );
          }
          if (input.vivaProfileClientId) {
            await ensureVivaProfileForUser(client, {
              tenantId: input.tenantId,
              userId: chosen.user.id,
              providerClientId: input.vivaProfileClientId,
            });
          }
          await linkExternalIdentity(client, input, chosen.user.id);
          await attestBotLoginContact(client, chosen.user.id, input);
          await client.query(
            'update identity.users set updated_at = now() where tenant_id = $1 and id = $2',
            [input.tenantId, chosen.user.id],
          );
          await writeSecurityAudit(client, {
            tenantId: input.tenantId,
            actorId: chosen.user.id,
            action: 'AUTH_IDENTITY_SYNCED',
            resourceType: 'EXTERNAL_IDENTITY',
            resourceId: chosen.user.id,
            correlationId: input.correlationId,
          });
          await writeBotLegalAcceptancesInTransaction(client, {
            tenantId: input.tenantId,
            userId: chosen.user.id,
            correlationId: input.correlationId,
            source: input.legalSource,
            publicOfferVersion: input.publicOfferVersion,
            personalDataPolicyVersion: input.personalDataPolicyVersion,
          });
          const updated = await getAuthUserWithClient(client, input.tenantId, chosen.user.id);
          if (!updated) throw new Error('AUTH_USER_NOT_ACTIVE');
          return updated;
        }

        const user = await queryOne<{ id: string } & QueryResultRow>(
          client,
          'insert into identity.users (tenant_id) values ($1) returning id',
          [input.tenantId],
        );
        if (!user) throw new Error('AUTH_USER_CREATE_FAILED');
        try {
          await client.query(
            `insert into profile.user_summaries (tenant_id, user_id, display_name, phone_e164) values ($1, $2, $3, $4)`,
            [input.tenantId, user.id, input.displayName, input.phoneE164],
          );
        } catch (error) {
          if (isVerifiedPhoneConflict(error)) {
            throw new Error('AUTH_PHONE_ALREADY_BOUND', { cause: error });
          }
          throw error;
        }
        await linkExternalIdentity(client, input, user.id);
        await attestBotLoginContact(client, user.id, input);
        if (input.vivaProfileClientId) {
          await ensureVivaProfileForUser(client, {
            tenantId: input.tenantId,
            userId: user.id,
            providerClientId: input.vivaProfileClientId,
          });
        }
        const created = await getAuthUserWithClient(client, input.tenantId, user.id);
        if (!created) throw new Error('AUTH_USER_CREATE_FAILED');
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: user.id,
          action: 'AUTH_IDENTITY_LINKED',
          resourceType: 'EXTERNAL_IDENTITY',
          resourceId: user.id,
          correlationId: input.correlationId,
        });
        await writeBotLegalAcceptancesInTransaction(client, {
          tenantId: input.tenantId,
          userId: user.id,
          correlationId: input.correlationId,
          source: input.legalSource,
          publicOfferVersion: input.publicOfferVersion,
          personalDataPolicyVersion: input.personalDataPolicyVersion,
        });
        return created;
      }).catch((error: unknown) => {
        if (isVerifiedPhoneConflict(error)) {
          throw new Error('AUTH_PHONE_ALREADY_BOUND', { cause: error });
        }
        const candidate = error as { readonly code?: unknown };
        if (candidate?.code === '23505') {
          throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT', { cause: error });
        }
        throw error;
      });
    },

    createRefreshSession(input) {
      assertTokenHash(input.tokenHash);
      assertFutureExpiry(input.expiresAt);
      const sessionId = input.sessionId ?? randomUUID();
      const familyId = input.familyId ?? sessionId;
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        // Serialize new logins with account-wide revocation, before any session insert/FK lock.
        await client.query(
          'select id from identity.users where tenant_id = $1 and id = $2 for update',
          [input.tenantId, input.userId],
        );
        if (input.botLogin) {
          const proof = input.botLogin;
          const current = await readBotLoginRecipient(
            client,
            input.tenantId,
            proof.phoneE164,
            proof.phoneTag,
            true,
          );
          if (
            !current ||
            current.binding.userId !== input.userId ||
            current.binding.fingerprint !== proof.fingerprint
          )
            throw new Error('AUTH_BOT_BINDING_CHANGED');
          await writeBotLegalAcceptancesInTransaction(client, {
            tenantId: input.tenantId,
            userId: input.userId,
            correlationId: input.correlationId,
            source: 'PHONE_OTP',
            publicOfferVersion: proof.publicOfferVersion,
            personalDataPolicyVersion: proof.personalDataPolicyVersion,
          });
        }
        const row = await queryOne<RefreshSessionRow>(
          client,
          `
            insert into identity.refresh_sessions (
              id, tenant_id, user_id, family_id, token_hash, expires_at
            )
            select $1, u.tenant_id, u.id, $4, $5, $6
            from identity.users u
            where u.tenant_id = $2 and u.id = $3 and u.status = 'ACTIVE'
            returning id, tenant_id, user_id, family_id, expires_at
          `,
          [sessionId, input.tenantId, input.userId, familyId, input.tokenHash, input.expiresAt],
        );
        if (!row) throw new Error('AUTH_USER_NOT_ACTIVE');
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: input.userId,
          action: 'AUTH_SESSION_CREATED',
          resourceId: row.id,
          correlationId: input.correlationId,
        });
        return mapRefreshSession(row);
      });
    },

    findActiveRefreshSession(input) {
      assertTokenHash(input.tokenHash);
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<RefreshSessionRow>(
          client,
          `
            select rs.id, rs.tenant_id, rs.user_id, rs.family_id, rs.expires_at
            from identity.refresh_sessions rs
            join identity.users u
              on u.tenant_id = rs.tenant_id and u.id = rs.user_id
            where
              rs.tenant_id = $1
              and rs.token_hash = $2
              and rs.revoked_at is null
              and rs.rotated_at is null
              and rs.expires_at > now()
              and u.status = 'ACTIVE'
          `,
          [input.tenantId, input.tokenHash],
        );
        return row ? mapRefreshSession(row) : undefined;
      });
    },

    findActiveRefreshSessionById(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = await queryOne<RefreshSessionRow>(
          client,
          `
            select rs.id, rs.tenant_id, rs.user_id, rs.family_id, rs.expires_at
            from identity.refresh_sessions rs
            join identity.users u
              on u.tenant_id = rs.tenant_id and u.id = rs.user_id
            where
              rs.tenant_id = $1
              and rs.id = $2
              and rs.revoked_at is null
              and rs.rotated_at is null
              and rs.expires_at > now()
              and u.status = 'ACTIVE'
          `,
          [input.tenantId, input.sessionId],
        );
        if (!row) return undefined;
        const user = await getAuthUserWithClient(client, row.tenant_id, row.user_id);
        return user ? { session: mapRefreshSession(row), user } : undefined;
      });
    },

    rotateRefreshSession(input) {
      assertTokenHash(input.currentTokenHash);
      assertTokenHash(input.nextTokenHash);
      assertFutureExpiry(input.nextExpiresAt);
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query(
          `select u.id from identity.users u
           join identity.refresh_sessions rs on rs.tenant_id = u.tenant_id and rs.user_id = u.id
           where rs.tenant_id = $1 and rs.token_hash = $2 for update of u`,
          [input.tenantId, input.currentTokenHash],
        );
        const current = await queryOne<RefreshSessionRow>(
          client,
          `
            select
              rs.id,
              rs.tenant_id,
              rs.user_id,
              rs.family_id,
              rs.expires_at,
              rs.rotated_at,
              rs.revoked_at,
              rs.replaced_by_session_id,
              (rs.rotated_at is not null and rs.rotated_at > now() - interval '10 seconds')
                as recently_rotated
            from identity.refresh_sessions rs
            join identity.users u
              on u.tenant_id = rs.tenant_id and u.id = rs.user_id
            where rs.tenant_id = $1 and rs.token_hash = $2 and u.status = 'ACTIVE'
            for update of rs
          `,
          [input.tenantId, input.currentTokenHash],
        );
        if (!current || current.revoked_at) return { outcome: 'invalid' };

        if (current.rotated_at) {
          if (current.replaced_by_session_id) {
            const replay = await queryOne<RefreshSessionRow>(
              client,
              `
                select id, tenant_id, user_id, family_id, expires_at
                from identity.refresh_sessions
                where
                  tenant_id = $1
                  and id = $2
                  and token_hash = $3
                  and revoked_at is null
                  and expires_at > now()
              `,
              [input.tenantId, current.replaced_by_session_id, input.nextTokenHash],
            );
            if (replay) {
              const user = await getAuthUserWithClient(client, replay.tenant_id, replay.user_id);
              if (!user) return { outcome: 'invalid' };
              return { outcome: 'rotated', session: mapRefreshSession(replay), user };
            }
          }
          if (current.recently_rotated) return { outcome: 'recent_replay' };
          await client.query(
            `
              update identity.refresh_sessions
              set
                revoked_at = coalesce(revoked_at, now()),
                revoke_reason = coalesce(revoke_reason, 'TOKEN_REUSE_DETECTED')
              where tenant_id = $1 and family_id = $2
            `,
            [input.tenantId, current.family_id],
          );
          return { outcome: 'reuse_detected' };
        }
        if (new Date(current.expires_at).getTime() <= Date.now()) return { outcome: 'invalid' };

        const nextSessionId = input.nextSessionId ?? randomUUID();
        const next = await queryOne<RefreshSessionRow>(
          client,
          `
            insert into identity.refresh_sessions (
              id,
              tenant_id,
              user_id,
              family_id,
              token_hash,
              parent_session_id,
              expires_at
            ) values ($1, $2, $3, $4, $5, $6, $7)
            returning id, tenant_id, user_id, family_id, expires_at
          `,
          [
            nextSessionId,
            current.tenant_id,
            current.user_id,
            current.family_id,
            input.nextTokenHash,
            current.id,
            input.nextExpiresAt,
          ],
        );
        if (!next) throw new Error('REFRESH_SESSION_ROTATION_FAILED');

        await client.query(
          `
            update identity.refresh_sessions
            set rotated_at = now(), last_used_at = now(), replaced_by_session_id = $3
            where tenant_id = $1 and id = $2
          `,
          [input.tenantId, current.id, next.id],
        );
        const user = await getAuthUserWithClient(client, current.tenant_id, current.user_id);
        if (!user) throw new Error('AUTH_USER_NOT_ACTIVE');
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: current.user_id,
          action: 'AUTH_SESSION_ROTATED',
          resourceId: next.id,
          correlationId: input.correlationId,
        });
        return { outcome: 'rotated', session: mapRefreshSession(next), user };
      });
    },

    revokeRefreshSession(input) {
      assertTokenHash(input.tokenHash);
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query(
          `select u.id from identity.users u
           join identity.refresh_sessions rs on rs.tenant_id = u.tenant_id and rs.user_id = u.id
           where rs.tenant_id = $1 and rs.token_hash = $2 for update of u`,
          [input.tenantId, input.tokenHash],
        );
        const current = await queryOne<{ family_id: string; user_id: string } & QueryResultRow>(
          client,
          `
            select family_id, user_id
            from identity.refresh_sessions
            where tenant_id = $1 and token_hash = $2
            for update
          `,
          [input.tenantId, input.tokenHash],
        );
        if (!current) return false;

        const result = await client.query(
          `
            update identity.refresh_sessions
            set
              revoked_at = coalesce(revoked_at, now()),
              revoke_reason = coalesce(revoke_reason, $3)
            where tenant_id = $1 and family_id = $2
          `,
          [input.tenantId, current.family_id, input.reason ?? 'USER_LOGOUT'],
        );
        await writeSecurityAudit(client, {
          tenantId: input.tenantId,
          actorId: current.user_id,
          action: 'AUTH_SESSION_REVOKED',
          resourceId: current.family_id,
          correlationId: input.correlationId,
        });
        return (result.rowCount ?? 0) > 0;
      });
    },
  };
}
