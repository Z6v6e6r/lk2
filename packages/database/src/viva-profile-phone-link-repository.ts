import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { withTenantTransaction } from './connection.js';

/**
 * ADR 0029 D5: writes the canonical `VIVA/viva_profile` mapping from a server Viva Admin lookup by
 * the OTP-verified phone.
 *
 * The mapping is never overwritten:
 * - the Viva client already belongs to another PadlHub user -> `client_conflict`;
 * - this user is already mapped to a different Viva client -> `user_conflict`;
 * - the same pair already exists -> `unchanged` (freshness touched only).
 *
 * Both outcomes are decided on the current rows under the same canonical advisory lock that
 * `upsertExternalUser` takes for this provider client, so login and this link serialize. The two
 * live unique guarantees on `integration.external_entity_map` (external id, and the partial
 * canonical internal-id index of migration 0042) still catch a concurrent writer; that unique
 * violation is reported as `client_conflict` and changes nothing.
 *
 * Each linked or conflicting decision writes an audit row without phone or provider identifiers.
 */
export type VivaProfilePhoneLinkOutcome =
  'linked' | 'unchanged' | 'user_conflict' | 'client_conflict';

const AUDIT_ACTION: Record<Exclude<VivaProfilePhoneLinkOutcome, 'unchanged'>, string> = {
  linked: 'VIVA_PROFILE_LINKED_BY_PHONE',
  user_conflict: 'VIVA_PROFILE_PHONE_LINK_USER_CONFLICT',
  client_conflict: 'VIVA_PROFILE_PHONE_LINK_CLIENT_CONFLICT',
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Migration 0042 partial unique index: one canonical row per (tenant, system, type, user). */
const CANONICAL_INTERNAL_INDEX = 'external_entity_map_canonical_internal_idx';

function uniqueViolationOutcome(error: unknown): 'user_conflict' | 'client_conflict' | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const failure = error as { readonly code?: unknown; readonly constraint?: unknown };
  if (failure.code !== '23505') return null;
  return failure.constraint === CANONICAL_INTERNAL_INDEX ? 'user_conflict' : 'client_conflict';
}

async function audit(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly correlationId: string;
    readonly outcome: Exclude<VivaProfilePhoneLinkOutcome, 'unchanged'>;
    readonly recovering?: boolean;
  },
): Promise<void> {
  await client.query(
    `insert into audit.audit_log (
       tenant_id, actor_id, action, resource_type, resource_id, result, reason, correlation_id
     ) values ($1, $7, $3, 'EXTERNAL_IDENTITY', $2, $4, $5, $6)`,
    [
      input.tenantId,
      input.userId,
      input.recovering && input.outcome === 'linked'
        ? 'VIVA_PROFILE_RECOVERED'
        : AUDIT_ACTION[input.outcome],
      input.outcome === 'linked' ? 'SUCCESS' : 'DENIED',
      input.outcome === 'linked' ? null : input.outcome.toUpperCase(),
      input.correlationId,
      input.recovering ? null : input.userId,
    ],
  );
}

export type RecoveryRefusal = 'NOT_FOUND' | 'AMBIGUOUS' | 'LK1_CONFLICT' | 'LK1_INCOMPLETE';
export function recordRecoveryRefusal(
  pool: Pool,
  input: { tenantId: string; userId: string; correlationId: string; reason: RecoveryRefusal },
) {
  return withTenantTransaction(pool, input.tenantId, async (client) => {
    await client.query("set local statement_timeout='2s'");
    await client.query(
      `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,reason,correlation_id)
      select tenant_id,'VIVA_PROFILE_RECOVERY_DECLINED','EXTERNAL_IDENTITY',id,'DENIED',$3,$4
        from identity.users where tenant_id=$1 and id=$2 and status='ACTIVE'`,
      [input.tenantId, input.userId, input.reason, input.correlationId],
    );
  });
}

// Only the server-verified login phone (0091) is an identity proof. LK1 roster
// aliases and browser-assisted viewer phones can never establish ownership.
export interface RecoveryCandidate {
  tenantId: string;
  userId: string;
  phoneE164: string;
}

const recoveryCandidate = `
 select u.tenant_id as "tenantId", u.id as "userId", p.phone_e164 as "phoneE164"
 from identity.users u
 join identity.tenants t on t.id=u.tenant_id and t.active and t.tenant_key='local-padel'
 join integration.identity_provider_bindings b on b.tenant_id=t.id and b.provider='VIVA'
  and b.provider_tenant_key='iSkq6G'
 join profile.user_summaries p on p.tenant_id=u.tenant_id and p.user_id=u.id
 where u.tenant_id=$1 and u.status='ACTIVE' and p.phone_e164 ~ '^[+]7[0-9]{10}$'
 and exists(select from integration.external_identity_map i where i.tenant_id=u.tenant_id
   and i.user_id=u.id and ((i.provider='VIVA' and i.issuer='https://kc.vivacrm.ru/realms/clients')
     or (i.provider='YANDEX' and i.issuer='https://login.yandex.ru') or i.provider in ('MAX','TELEGRAM')))
 and not exists(select from integration.external_identity_map dev where dev.tenant_id=u.tenant_id
   and dev.user_id=u.id and dev.provider='LOCAL')
 and not exists(select from integration.external_entity_map m where m.tenant_id=u.tenant_id
   and m.internal_id=u.id and m.external_system='VIVA' and m.entity_type='viva_player_claim')
 and not exists(select from identity.player_identity_links l where l.tenant_id=u.tenant_id
   and (l.actor_id=u.id or l.player_id=u.id))`;

export async function nextRecoveryCandidate(pool: Pool, after: string | null) {
  const tenant = (
    await pool.query<{ id: string }>(
      "select id from identity.tenants where active and tenant_key='local-padel'",
    )
  ).rows[0];
  if (!tenant) return undefined;
  return withTenantTransaction(pool, tenant.id, async (client) => {
    await client.query("set local statement_timeout='2s'");
    return (
      await client.query<RecoveryCandidate>(
        recoveryCandidate +
          ` and ($2::uuid is null or u.id>$2) and not exists(select from integration.external_entity_map m
      where m.tenant_id=u.tenant_id and m.internal_id=u.id and m.external_system='VIVA' and m.entity_type='viva_profile')
      order by u.id limit 1`,
        [tenant.id, after],
      )
    ).rows[0];
  });
}

interface PhoneLink {
  readonly pool: Pool;
  readonly tenantId: string;
  readonly userId: string;
  /** Viva client UUID from `VivaClientPhoneLookupAdapter` `MATCHED`; never from a request. */
  readonly providerClientId: string;
  readonly correlationId: string;
}
export function linkVivaProfileByVerifiedPhone(
  input: PhoneLink,
): Promise<VivaProfilePhoneLinkOutcome> {
  return linkPhone(input);
}

export function recoverVivaProfile(input: PhoneLink & RecoveryCandidate) {
  if (!input.phoneE164) return Promise.reject(new Error('RECOVERY_PHONE_MISSING'));
  return linkPhone(input, input.phoneE164);
}

async function linkPhone(
  input: PhoneLink,
  recoveryPhone?: string,
): Promise<VivaProfilePhoneLinkOutcome> {
  // Stored exactly as Viva returned it (like the other viva_profile writers); compared case-insensitively.
  const providerClientId = input.providerClientId;
  const clientKey = providerClientId.toLowerCase();
  if (!UUID_PATTERN.test(providerClientId)) {
    return Promise.reject(new Error('VIVA_PROFILE_PHONE_LINK_CLIENT_ID_INVALID'));
  }
  return withTenantTransaction(input.pool, input.tenantId, async (client) => {
    const recovering = recoveryPhone !== undefined;
    if (recovering) {
      await client.query("set local statement_timeout='3s'");
      await client.query("set local lock_timeout='1s'");
    }
    // Same key and lock as the canonical provider-user lock in upsertExternalUser.
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${input.tenantId}\u001fVIVA\u001f${clientKey}`,
    ]);
    if (recovering) {
      // The provider reads took place outside the transaction. Revalidate under
      // row locks, including the user before checking for concurrent player links.
      await client.query('select id from identity.users where tenant_id=$1 and id=$2 for update', [
        input.tenantId,
        input.userId,
      ]);
      const proof = await client.query(
        recoveryCandidate +
          `
        and u.id=$2 and p.phone_e164=$3
        and not exists(select from integration.legacy_game_player_bindings l
          where l.tenant_id=u.tenant_id and (
           (l.user_id=u.id and l.proof_kind='VIVA_PROFILE' and l.source_player_association_id<>$4)
           or (l.user_id<>u.id and l.source_player_association_id=$4)))
        and not exists(select from integration.external_entity_map a where a.tenant_id=u.tenant_id
          and a.external_system='LK_LEGACY_SNAPSHOT' and a.entity_type='game_player'
          and a.internal_id<>u.id and (a.external_id=$4 or lower(a.external_id)=lower($5)))
        for share of t,b,p`,
        [
          input.tenantId,
          input.userId,
          recoveryPhone,
          createHash('sha256')
            .update('phub-local-public-clone-v1:player:' + providerClientId)
            .digest('hex'),
          providerClientId,
        ],
      );
      if (proof.rowCount !== 1) {
        await audit(client, { ...input, outcome: 'user_conflict', recovering });
        return 'user_conflict';
      }
    }
    const owner = await client.query<{ internal_id: string }>(
      `select internal_id
         from integration.external_entity_map
        where tenant_id = $1 and external_system = 'VIVA' and entity_type = 'viva_profile'
          and lower(external_id) = $2
        limit 2`,
      [input.tenantId, clientKey],
    );
    if (owner.rows.some((row) => row.internal_id !== input.userId)) {
      await audit(client, { ...input, outcome: 'client_conflict', recovering });
      return 'client_conflict';
    }
    const current = await client.query<{ id: string; external_id: string }>(
      `select id, external_id
         from integration.external_entity_map
        where tenant_id = $1 and external_system = 'VIVA' and entity_type = 'viva_profile'
          and internal_id = $2
        limit 2`,
      [input.tenantId, input.userId],
    );
    if (current.rows.some((row) => row.external_id.toLowerCase() !== clientKey)) {
      await audit(client, { ...input, outcome: 'user_conflict', recovering });
      return 'user_conflict';
    }
    const existing = current.rows[0];
    if (existing) {
      if (recovering) return 'unchanged';
      await client.query(
        `update integration.external_entity_map
            set last_synced_at = now(), sync_status = 'synced', sync_error_code = null
          where tenant_id = $1 and id = $2`,
        [input.tenantId, existing.id],
      );
      return 'unchanged';
    }
    await client.query(
      `insert into integration.external_entity_map (
         tenant_id, external_system, entity_type, internal_id, external_id,
         last_synced_at, sync_status, sync_error_code
       ) values ($1, 'VIVA', 'viva_profile', $2, $3, now(), 'synced', null)`,
      [input.tenantId, input.userId, providerClientId],
    );
    await audit(client, { ...input, outcome: 'linked', recovering });
    return 'linked';
  }).catch((error: unknown) => {
    // A concurrent writer claimed the client or the user first: keep both rows untouched. The
    // rolled-back transaction carries no audit row; the caller logs the outcome label.
    const outcome = uniqueViolationOutcome(error);
    if (outcome) return outcome;
    throw error;
  });
}

/** True when the user already has a canonical Viva profile mapping; lets login skip the lookup. */
export function hasVivaProfileMapping(input: {
  readonly pool: Pool;
  readonly tenantId: string;
  readonly userId: string;
}): Promise<boolean> {
  return withTenantTransaction(input.pool, input.tenantId, async (client) => {
    const result = await client.query(
      `select 1
         from integration.external_entity_map
        where tenant_id = $1 and external_system = 'VIVA' and entity_type = 'viva_profile'
          and internal_id = $2
        limit 1`,
      [input.tenantId, input.userId],
    );
    return result.rows.length > 0;
  });
}
