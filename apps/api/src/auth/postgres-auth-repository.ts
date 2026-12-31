import {
  createIdentityAuthRepository,
  readBotLoginRecipient,
  type BotLoginProof,
  type IdentityAuthRepository,
} from '@phub/database';
import type { Pool, PoolClient } from 'pg';

import type {
  AccessSessionIdentity,
  AuthRepository,
  AuthUser,
  RefreshSessionRotation,
  SaveVivaDelegationInput,
  TenantAuthBinding,
  UserAccessProfile,
} from './auth-service.js';

export class PostgresAuthRepository implements AuthRepository {
  private readonly repository: IdentityAuthRepository;

  public constructor(private readonly pool: Pool) {
    this.repository = createIdentityAuthRepository(pool);
  }

  private async withTenant<T>(
    tenantId: string,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await operation(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  public async resolveTenantAuthBinding(tenantKey: string): Promise<TenantAuthBinding | undefined> {
    const context = await this.repository.resolveTenantAuthConfig(tenantKey);
    if (!context) return undefined;
    return {
      tenantId: context.tenantId,
      tenantKey: context.tenantKey,
      provider: context.provider,
      providerTenantKey: context.providerTenantKey ?? context.tenantKey,
    };
  }

  public upsertExternalIdentity(input: {
    readonly binding: TenantAuthBinding;
    readonly identity: {
      readonly issuer: string;
      readonly subject: string;
      readonly providerUserId?: string;
      readonly displayName: string;
      readonly phoneE164?: string;
    };
    readonly correlationId: string;
    readonly provider?: 'YANDEX' | 'MAX' | 'TELEGRAM';
    readonly linkToUserId?: string;
  }): Promise<AuthUser> {
    return this.repository.upsertExternalUser({
      tenantId: input.binding.tenantId,
      provider: input.provider ?? input.binding.provider,
      issuer: input.identity.issuer,
      subject: input.identity.subject,
      ...(input.identity.providerUserId ? { providerUserId: input.identity.providerUserId } : {}),
      displayName: input.identity.displayName,
      ...(input.identity.phoneE164 ? { phoneE164: input.identity.phoneE164 } : {}),
      correlationId: input.correlationId,
      ...(input.linkToUserId ? { linkToUserId: input.linkToUserId } : {}),
    });
  }

  public resolveExistingExternalIdentity(input: {
    readonly binding: TenantAuthBinding;
    readonly identity: {
      readonly issuer: string;
      readonly subject: string;
    };
    readonly correlationId: string;
    readonly provider?: 'YANDEX' | 'MAX' | 'TELEGRAM';
  }): Promise<AuthUser | undefined> {
    return this.repository.resolveExistingExternalUser({
      tenantId: input.binding.tenantId,
      provider: input.provider ?? input.binding.provider,
      issuer: input.identity.issuer,
      subject: input.identity.subject,
      correlationId: input.correlationId,
    });
  }

  public resolveBotAuthUser(input: {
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
  }): Promise<AuthUser> {
    return this.repository.resolveBotAuthUser(input);
  }

  public getBotLoginBinding(tenantId: string, phone: string, phoneTag: string) {
    return this.withTenant(
      tenantId,
      async (client) => (await readBotLoginRecipient(client, tenantId, phone, phoneTag))?.binding,
    );
  }

  public async createRefreshSession(input: {
    readonly botLogin?: BotLoginProof;
    readonly sessionId: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly tokenHash: string;
    readonly expiresAt: Date;
    readonly correlationId: string;
  }): Promise<void> {
    await this.repository.createRefreshSession({
      ...(input.botLogin ? { botLogin: input.botLogin } : {}),
      sessionId: input.sessionId,
      tenantId: input.tenantId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      correlationId: input.correlationId,
    });
  }

  public async rotateRefreshSession(input: {
    readonly tenantKey: string;
    readonly currentTokenHash: string;
    readonly nextTokenHash: string;
    readonly nextExpiresAt: Date;
    readonly correlationId: string;
    readonly nextSessionId: string;
  }): Promise<RefreshSessionRotation> {
    const context = await this.repository.resolveTenantAuthConfig(input.tenantKey);
    if (!context) return { outcome: 'invalid' };
    const result = await this.repository.rotateRefreshSession({
      tenantId: context.tenantId,
      currentTokenHash: input.currentTokenHash,
      nextTokenHash: input.nextTokenHash,
      nextExpiresAt: input.nextExpiresAt,
      correlationId: input.correlationId,
      nextSessionId: input.nextSessionId,
    });
    if (result.outcome === 'recent_replay') return { outcome: 'race' };
    if (result.outcome !== 'rotated') return { outcome: 'invalid' };
    return {
      outcome: 'rotated',
      identity: {
        sessionId: result.session.id,
        familyId: result.session.familyId,
        tenantId: result.session.tenantId,
        tenantKey: context.tenantKey,
        user: result.user,
      },
    };
  }

  public async revokeRefreshSession(
    tenantKey: string,
    tokenHash: string,
    correlationId: string,
  ): Promise<boolean> {
    const context = await this.repository.resolveTenantAuthConfig(tenantKey);
    if (!context) return false;
    return this.repository.revokeRefreshSession({
      tenantId: context.tenantId,
      tokenHash,
      reason: 'USER_LOGOUT',
      correlationId,
    });
  }

  public async revokeSessionAndVivaDelegation(
    tenantKey: string,
    tokenHash: string,
    correlationId: string,
  ): Promise<boolean> {
    const context = await this.repository.resolveTenantAuthConfig(tenantKey);
    if (!context) return false;
    return this.withTenant(context.tenantId, async (client) => {
      // Same user lock as refresh rotation, acquired before any session row lock.
      // This prevents logout through an ancestor from missing a concurrently inserted successor.
      await client.query(
        `select u.id from identity.users u
         join identity.refresh_sessions rs on rs.tenant_id = u.tenant_id and rs.user_id = u.id
         where rs.tenant_id = $1 and rs.token_hash = $2 for update of u`,
        [context.tenantId, tokenHash],
      );
      const current = await client.query<{ family_id: string; user_id: string }>(
        `select family_id, user_id
           from identity.refresh_sessions
          where tenant_id = $1 and token_hash = $2
          for update`,
        [context.tenantId, tokenHash],
      );
      const session = current.rows[0];
      if (!session) return false;
      await client.query(
        `update identity.refresh_sessions
            set revoked_at = coalesce(revoked_at, now()),
                revoke_reason = coalesce(revoke_reason, 'USER_LOGOUT')
          where tenant_id = $1 and family_id = $2`,
        [context.tenantId, session.family_id],
      );
      const delegation = await client.query(
        `update integration.user_delegations
            set revoked_at = coalesce(revoked_at, now()),
                revoke_reason = coalesce(revoke_reason, 'USER_LOGOUT'),
                updated_at = now()
          where tenant_id = $1 and user_id = $2 and revoked_at is null`,
        [context.tenantId, session.user_id],
      );
      await client.query(
        `insert into audit.audit_log (
           tenant_id, actor_id, action, resource_type, resource_id, result, correlation_id
         ) values ($1, $2, 'AUTH_SESSION_REVOKED', 'AUTH_SESSION', $3, 'SUCCESS', $4)`,
        [context.tenantId, session.user_id, session.family_id, correlationId],
      );
      if (delegation.rowCount) {
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, result, correlation_id
           ) values ($1, $2, 'VIVA_DELEGATION_REVOKED', 'VIVA_DELEGATION', 'SUCCESS', $3)`,
          [context.tenantId, session.user_id, correlationId],
        );
      }
      return true;
    });
  }

  public isAccessSessionActive(input: AccessSessionIdentity): Promise<boolean> {
    return this.withTenant(input.tenantId, async (client) => {
      await client.query("set local statement_timeout = '3s'");
      const result = await client.query<{ active: boolean }>(
        `select exists (
           select 1 from identity.refresh_sessions original
           join identity.users u on u.tenant_id = original.tenant_id and u.id = original.user_id
           where original.tenant_id = $1 and original.user_id = $2 and original.id = $3
             and original.revoked_at is null
             and u.status = 'ACTIVE'
             and exists (
               select 1 from identity.refresh_sessions current
               where current.tenant_id = original.tenant_id and current.user_id = original.user_id
                 and current.family_id = original.family_id
                 and current.revoked_at is null and current.rotated_at is null
                 and current.expires_at > now()
             )
             and not exists (
               select 1 from identity.refresh_sessions revoked
               where revoked.tenant_id = original.tenant_id and revoked.family_id = original.family_id
                 and revoked.revoked_at is not null
             )
         ) as active`,
        [input.tenantId, input.userId, input.sessionId],
      );
      return result.rows[0]?.active === true;
    });
  }

  public getUserContext(tenantId: string, userId: string): Promise<AuthUser | undefined> {
    return this.repository.getAuthUser(tenantId, userId);
  }

  public getUserAccessProfile(
    tenantId: string,
    userId: string,
  ): Promise<UserAccessProfile | undefined> {
    return this.withTenant(tenantId, async (client) => {
      const result = await client.query<{
        roles: string[];
        permissions: string[];
      }>(
        `select
           coalesce(a.roles, array['client']::text[]) as roles,
           coalesce(a.permissions, array['profile.read']::text[]) as permissions
         from identity.users u
         left join identity.user_access_profiles a
           on a.tenant_id = u.tenant_id and a.user_id = u.id
        where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'`,
        [tenantId, userId],
      );
      const row = result.rows[0];
      return row ? { roles: row.roles, permissions: row.permissions } : undefined;
    });
  }

  /**
   * Adds permissions to the stored profile and returns the profile the account now holds. The
   * advisory lock is the one both operator writers (`scripts/grant-beta-full-client-access.ts` and
   * `scripts/set-user-access.ts`) already take for the same key, so the read-union-write below cannot
   * silently drop a concurrent operator grant. Roles and permissions are only ever added, and an
   * account that is not `ACTIVE` keeps the non-enumerating `undefined`.
   */
  public ensureClientPermissions(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly permissions: readonly string[];
    readonly correlationId: string;
  }): Promise<UserAccessProfile | undefined> {
    return this.withTenant(input.tenantId, async (client) => {
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `user-access:${input.tenantId}:${input.userId}`,
      ]);
      const result = await client.query<{
        roles: string[];
        permissions: string[];
        has_profile: boolean;
      }>(
        `select
           coalesce(a.roles, array['client']::text[]) as roles,
           coalesce(a.permissions, array['profile.read']::text[]) as permissions,
           a.user_id is not null as has_profile
         from identity.users u
         left join identity.user_access_profiles a
           on a.tenant_id = u.tenant_id and a.user_id = u.id
        where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'`,
        [input.tenantId, input.userId],
      );
      const row = result.rows[0];
      if (!row) return undefined;
      const roles = [...new Set(row.roles)].sort();
      const permissions = [...new Set([...row.permissions, ...input.permissions])].sort();
      const stored = new Set(row.permissions);
      if (row.has_profile && !input.permissions.some((permission) => !stored.has(permission))) {
        return { roles, permissions };
      }
      await client.query(
        `insert into identity.user_access_profiles (
           tenant_id, user_id, roles, permissions, updated_by
         ) values ($1, $2, $3::text[], $4::text[], null)
         on conflict (tenant_id, user_id) do update set
           roles = excluded.roles,
           permissions = excluded.permissions,
           updated_by = excluded.updated_by,
           updated_at = now()`,
        [input.tenantId, input.userId, roles, permissions],
      );
      await client.query(
        `insert into audit.audit_log (
           tenant_id, actor_id, action, resource_type, resource_id,
           result, reason, correlation_id, old_value, new_value
         ) values ($1, null, 'USER_ACCESS_CHANGED', 'USER_ACCESS', $2,
                   'SUCCESS', 'BETA_CLIENT_ACCESS_CONVERGENCE', $3, $4::jsonb, $5::jsonb)`,
        [
          input.tenantId,
          input.userId,
          input.correlationId,
          // An account without a row had no stored grant, not the read fallback's defaults.
          JSON.stringify({
            roles: row.has_profile ? row.roles : [],
            permissions: row.has_profile ? row.permissions : [],
          }),
          JSON.stringify({ roles, permissions }),
        ],
      );
      return { roles, permissions };
    });
  }

  public matchesAdminPhoneIdentity(
    input: Parameters<NonNullable<AuthRepository['matchesAdminPhoneIdentity']>>[0],
  ): Promise<boolean> {
    return this.withTenant(input.binding.tenantId, async (client) => {
      const result = await client.query(
        `select 1 from identity.users u
          join profile.user_summaries p on p.tenant_id = u.tenant_id and p.user_id = u.id
          join integration.external_identity_map e on e.tenant_id = u.tenant_id and e.user_id = u.id
         where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'
           and p.phone_e164 = $3 and e.provider = $4 and e.issuer = $5 and e.subject = $6`,
        [
          input.binding.tenantId,
          input.userId,
          input.phoneE164,
          input.binding.provider,
          input.issuer,
          input.subject,
        ],
      );
      return result.rowCount === 1;
    });
  }

  public getUserByPhone(tenantId: string, phoneE164: string): Promise<AuthUser | undefined> {
    return this.withTenant(tenantId, async (client) => {
      const result = await client.query<{
        id: string;
        tenant_id: string;
        display_name: string;
        phone_last_4: string;
      }>(
        `select u.id, u.tenant_id, p.display_name, right(p.phone_e164, 4) as phone_last_4
           from identity.users u
           join profile.user_summaries p
             on p.tenant_id = u.tenant_id and p.user_id = u.id
          where u.tenant_id = $1
            and u.status = 'ACTIVE'
            and p.phone_e164 = $2
          order by u.id
          limit 2`,
        [tenantId, phoneE164],
      );
      if (result.rows.length !== 1) return undefined;
      const row = result.rows[0];
      return row
        ? {
            id: row.id,
            tenantId: row.tenant_id,
            displayName: row.display_name,
            phoneLast4: row.phone_last_4,
          }
        : undefined;
    });
  }

  public async getRefreshSessionPrincipal(
    tenantKey: string,
    tokenHash: string,
  ): Promise<{ readonly tenantId: string; readonly userId: string } | undefined> {
    const context = await this.repository.resolveTenantAuthConfig(tenantKey);
    if (!context) return undefined;
    return this.withTenant(context.tenantId, async (client) => {
      const result = await client.query<{ tenant_id: string; user_id: string }>(
        `select rs.tenant_id, rs.user_id
           from identity.refresh_sessions rs
           join identity.users u
             on u.tenant_id = rs.tenant_id and u.id = rs.user_id
          where rs.tenant_id = $1
            and rs.token_hash = $2
            and rs.revoked_at is null
            and rs.expires_at > now()
            and u.status = 'ACTIVE'`,
        [context.tenantId, tokenHash],
      );
      const row = result.rows[0];
      return row ? { tenantId: row.tenant_id, userId: row.user_id } : undefined;
    });
  }

  private async persistVivaDelegation(
    client: PoolClient,
    input: SaveVivaDelegationInput,
  ): Promise<void> {
    // A canonical Viva profile can become linked to a newer OAuth subject/user
    // after legacy duplicate users are reconciled. Serialize all delegation
    // replacements for the canonical PadlHub user, remove an obsolete subject
    // already attached to that user, then transfer the subject-owned row.
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${input.tenantId}\u001f${input.userId}\u001fVIVA\u001f${input.issuer}`,
    ]);
    await client.query(
      `
        delete from integration.user_delegations
        where tenant_id = $1
          and user_id = $2
          and provider = 'VIVA'
          and issuer = $3
          and subject <> $4
      `,
      [input.tenantId, input.userId, input.issuer, input.subject],
    );
    await client.query(
      `
        insert into integration.user_delegations (
          tenant_id, user_id, provider, issuer, subject, refresh_token_ciphertext,
          encryption_key_version, granted_scopes, refresh_expires_at, last_refreshed_at
        ) values ($1, $2, 'VIVA', $3, $4, $5, $6, $7, $8, now())
        on conflict (tenant_id, issuer, subject)
        do update set
          user_id = excluded.user_id,
          provider = excluded.provider,
          refresh_token_ciphertext = excluded.refresh_token_ciphertext,
          encryption_key_version = excluded.encryption_key_version,
          granted_scopes = excluded.granted_scopes,
          refresh_expires_at = excluded.refresh_expires_at,
          last_refreshed_at = now(),
          refresh_failed_at = null,
          refresh_failure_code = null,
          revoked_at = null,
          revoke_reason = null,
          updated_at = now()
      `,
      [
        input.tenantId,
        input.userId,
        input.issuer,
        input.subject,
        input.refreshTokenCiphertext,
        input.encryptionKeyVersion,
        input.grantedScopes,
        input.refreshExpiresAt ?? null,
      ],
    );
    await client.query(
      `insert into audit.audit_log (tenant_id, actor_id, action, resource_type, result, correlation_id)
       values ($1, $2, 'VIVA_DELEGATION_SAVED', 'VIVA_DELEGATION', 'SUCCESS', $3)`,
      [input.tenantId, input.userId, input.correlationId],
    );
  }

  public saveVivaDelegation(input: SaveVivaDelegationInput): Promise<void> {
    return this.withTenant(input.tenantId, (client) => this.persistVivaDelegation(client, input));
  }

  public saveVivaDelegationForActiveSession(
    input: SaveVivaDelegationInput & { readonly sessionFamilyId: string },
  ): Promise<boolean> {
    return this.withTenant(input.tenantId, async (client) => {
      await client.query(
        'select id from identity.users where tenant_id = $1 and id = $2 for update',
        [input.tenantId, input.userId],
      );
      const active = await client.query(
        `select 1
           from identity.refresh_sessions rs
           join identity.users u
             on u.tenant_id = rs.tenant_id and u.id = rs.user_id
           join integration.external_identity_map e
             on e.tenant_id = u.tenant_id and e.user_id = u.id
          where rs.tenant_id = $1
            and rs.family_id = $2
            and rs.user_id = $3
            and rs.revoked_at is null
            and rs.rotated_at is null
            and rs.expires_at > now()
            and u.status = 'ACTIVE'
            and e.provider = 'VIVA'
            and e.issuer = $4
            and e.subject = $5
          for update of rs, e`,
        [input.tenantId, input.sessionFamilyId, input.userId, input.issuer, input.subject],
      );
      if (active.rowCount !== 1) return false;
      await this.persistVivaDelegation(client, input);
      return true;
    });
  }

  public getVivaDelegation(input: { readonly tenantId: string; readonly userId: string }): Promise<
    | {
        readonly issuer: string;
        readonly subject: string;
        readonly refreshTokenCiphertext: string;
        readonly encryptionKeyVersion: string;
        readonly refreshExpiresAt?: string;
      }
    | undefined
  > {
    return this.withTenant(input.tenantId, async (client) => {
      const row = (
        await client.query<{
          issuer: string;
          subject: string;
          refresh_token_ciphertext: string;
          encryption_key_version: string;
          refresh_expires_at: Date | string | null;
        }>(
          `
            select issuer, subject, refresh_token_ciphertext, encryption_key_version, refresh_expires_at
            from integration.user_delegations
            where tenant_id = $1 and user_id = $2 and provider = 'VIVA' and revoked_at is null
            order by updated_at desc
            limit 1
          `,
          [input.tenantId, input.userId],
        )
      ).rows[0];
      if (!row) return undefined;
      return {
        issuer: row.issuer,
        subject: row.subject,
        refreshTokenCiphertext: row.refresh_token_ciphertext,
        encryptionKeyVersion: row.encryption_key_version,
        ...(row.refresh_expires_at
          ? { refreshExpiresAt: new Date(row.refresh_expires_at).toISOString() }
          : {}),
      };
    });
  }

  public recordLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly source: 'VIVA_OAUTH' | 'YANDEX_OAUTH';
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
    readonly oauthStateHash: string;
  }): Promise<void> {
    return this.withTenant(input.tenantId, async (client) => {
      const intent = await client.query(
        `
          update legal.document_acceptance_intents
          set user_id = $2, completed_at = now()
          where tenant_id = $1 and state_hash = $3 and completed_at is null
        `,
        [input.tenantId, input.userId, input.oauthStateHash],
      );
      if (intent.rowCount !== 1) throw new Error('LEGAL_ACCEPTANCE_INTENT_NOT_FOUND');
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
    });
  }

  public recordPhoneLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<void> {
    return this.withTenant(input.tenantId, async (client) => {
      await client.query(
        `
          insert into legal.document_acceptances (
            tenant_id, user_id, document_kind, document_version, correlation_id, source
          ) values
            ($1, $2, 'PUBLIC_OFFER', $3, $5, 'PHONE_OTP'),
            ($1, $2, 'PERSONAL_DATA_POLICY', $4, $5, 'PHONE_OTP')
          on conflict (tenant_id, user_id, document_kind, document_version) do nothing
        `,
        [
          input.tenantId,
          input.userId,
          input.publicOfferVersion,
          input.personalDataPolicyVersion,
          input.correlationId,
        ],
      );
      await client.query(
        `insert into audit.audit_log (
           tenant_id, actor_id, action, resource_type, result, correlation_id
         ) values ($1, $2, 'PHONE_OTP_LEGAL_ACCEPTANCE_RECORDED', 'LEGAL_ACCEPTANCE',
                   'SUCCESS', $3)`,
        [input.tenantId, input.userId, input.correlationId],
      );
    });
  }

  public recordLegalAcceptanceIntent(input: {
    readonly tenantId: string;
    readonly provider: 'vkid' | 'yandex';
    readonly stateHash: string;
    readonly correlationId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<void> {
    return this.withTenant(input.tenantId, async (client) => {
      await client.query(
        `
          insert into legal.document_acceptance_intents (
            tenant_id, state_hash, provider, public_offer_version,
            personal_data_policy_version, correlation_id
          ) values ($1, $2, $3, $4, $5, $6)
          on conflict (tenant_id, state_hash) do nothing
        `,
        [
          input.tenantId,
          input.stateHash,
          input.provider,
          input.publicOfferVersion,
          input.personalDataPolicyVersion,
          input.correlationId,
        ],
      );
      await client.query(
        `insert into audit.audit_log (tenant_id, action, resource_type, result, correlation_id)
         values ($1, 'LEGAL_ACCEPTANCE_INTENT_RECORDED', 'LEGAL_ACCEPTANCE', 'SUCCESS', $2)`,
        [input.tenantId, input.correlationId],
      );
    });
  }

  public async hasCurrentLegalAcceptances(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly publicOfferVersion: string;
    readonly personalDataPolicyVersion: string;
  }): Promise<boolean> {
    return this.withTenant(input.tenantId, async (client) => {
      const result = await client.query<{ accepted: boolean }>(
        `select count(distinct document_kind) = 2 as accepted
           from legal.document_acceptances
          where tenant_id = $1 and user_id = $2
            and ((document_kind = 'PUBLIC_OFFER' and document_version = $3)
              or (document_kind = 'PERSONAL_DATA_POLICY' and document_version = $4))`,
        [input.tenantId, input.userId, input.publicOfferVersion, input.personalDataPolicyVersion],
      );
      return result.rows[0]?.accepted === true;
    });
  }

  public async findRefreshSessionById(
    tenantKey: string,
    sessionId: string,
  ): Promise<
    | {
        readonly sessionId: string;
        readonly familyId: string;
        readonly tenantId: string;
        readonly tenantKey: string;
        readonly user: AuthUser;
      }
    | undefined
  > {
    const context = await this.repository.resolveTenantAuthConfig(tenantKey);
    if (!context) return undefined;
    const result = await this.repository.findActiveRefreshSessionById({
      tenantId: context.tenantId,
      sessionId,
    });
    if (!result) return undefined;
    return {
      sessionId: result.session.id,
      familyId: result.session.familyId,
      tenantId: result.session.tenantId,
      tenantKey: context.tenantKey,
      user: result.user,
    };
  }
}
