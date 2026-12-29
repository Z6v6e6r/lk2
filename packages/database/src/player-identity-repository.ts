import { readSignedPlayer, storeSignedPlayer, suspendClaim } from './signed-player-link.js';
import { createHash } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { queryOne, withTenantTransaction } from './connection.js';
import {
  activeSessionContext,
  inspectWithClient,
  type SubjectLinkCommandResult,
  type PhoneSubjectLinkRepository,
  type SubjectLinkCommandIdentity,
  type SubjectLinkCommandInspection,
} from './phone-subject-link-repository.js';

import {
  directYandexActorSql,
  lockProof,
  preparePlayer,
  PlayerConflict,
  type CardProof,
} from './verified-player-card.js';

interface Pair extends QueryResultRow {
  actor_id: string;
  player_id: string;
  actor_identity_id: string;
  owner_identity_id: string;
  projection_mapping_id: string;
  external_id: string;
  phone_e164: string;
  actor_provider: 'VIVA' | 'YANDEX';
  actor_issuer: string;
  actor_subject: string;
  owner_subject: string;
  issuer: string;
  provider_tenant_key: string;
}

// Provider values are proof witnesses only. Neither external ID is a player key.
function witness(tenant: string, row: Pair): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        // Keep the original byte sequence for existing Viva confirmations.
        ...(row.actor_provider === 'YANDEX'
          ? ['player-identity-v2', row.actor_provider, row.actor_issuer, 'VIVA']
          : ['player-identity-v1']),
        tenant,
        row.actor_id,
        row.player_id,
        row.actor_identity_id,
        row.owner_identity_id,
        row.projection_mapping_id,
        row.external_id,
        row.phone_e164,
        row.issuer,
        row.provider_tenant_key,
        row.actor_subject,
        row.owner_subject,
      ]),
    )
    .digest('hex');
}

const pairSql = `select actor.id as actor_id, owner.id as player_id, a.id as actor_identity_id,
  o.id as owner_identity_id, m.id as projection_mapping_id, m.external_id, p.phone_e164,
  a.provider as actor_provider, a.issuer as actor_issuer, a.subject as actor_subject, o.subject as owner_subject, o.issuer, b.provider_tenant_key
 from identity.users actor
 join integration.identity_provider_bindings b on b.tenant_id=actor.tenant_id and b.provider='VIVA' and b.provider_tenant_key is not null
 join profile.user_summaries ap on ap.tenant_id=actor.tenant_id and ap.user_id=actor.id and ap.phone_e164 is null
 join integration.external_identity_map a on a.tenant_id=actor.tenant_id and a.user_id=actor.id
 join integration.external_identity_map o on o.tenant_id=actor.tenant_id and o.provider='VIVA'
 join identity.users owner on owner.tenant_id=o.tenant_id and owner.id=o.user_id and owner.status='ACTIVE' and owner.id<>actor.id
 join profile.user_summaries p on p.tenant_id=owner.tenant_id and p.user_id=owner.id and p.phone_e164 is not null
 join integration.external_entity_map m on m.tenant_id=owner.tenant_id and m.internal_id=owner.id
  and m.external_system='VIVA' and m.entity_type='viva_profile'
  and m.sync_status='synced' and m.sync_error_code is null and m.last_synced_at is not null
 where actor.tenant_id=$1 and actor.id=$2 and actor.status='ACTIVE'
  and ((a.provider='VIVA' and o.issuer=a.issuer and
    (select count(*) from integration.external_identity_map z where z.tenant_id=actor.tenant_id and z.user_id=actor.id and z.provider='VIVA')=1)
    or (${directYandexActorSql}))
  and not exists(select 1 from eligibility.cup_player_level_projections projection
   where projection.tenant_id=owner.tenant_id and projection.sport_code='PADEL'
    and ((projection.player_id=owner.id and projection.external_mapping_id<>m.id)
      or (projection.external_mapping_id=m.id and projection.player_id<>owner.id)))
  and not exists(select 1 from integration.external_entity_map x where x.tenant_id=actor.tenant_id
   and x.external_system='VIVA' and x.entity_type='viva_profile'
   and (x.internal_id=actor.id or (x.id<>m.id and lower(x.external_id)=lower(m.external_id))))
  and not exists(select 1 from eligibility.cup_player_level_projections x
   where x.tenant_id=actor.tenant_id and x.player_id=actor.id and x.sport_code='PADEL')`;

// A confirmed identity survives a delayed first CUP snapshot. The mapping, both subjects,
// phone and tenant must still match the original OTP proof on every read.
// Call only for the authenticated viewer. No substitution for admission, commerce, roster or public reads.
export async function resolveOwnPlayer(client: PoolClient, tenant: string, actor: string) {
  const rows = await client.query<Pair & { proof_hash: string }>(
    `select pair.*, link.proof_hash
 from identity.player_identity_links link
 join lateral (${pairSql} and owner.id=link.player_id and m.id=link.projection_mapping_id
       and a.id=link.actor_identity_id and o.id=link.owner_identity_id) pair on true
 where link.tenant_id=$1 and link.actor_id=$2 and link.revoked_at is null`,
    [tenant, actor],
  );
  if (rows.rowCount === 0) return readSignedPlayer(client, tenant, actor);
  const row = rows.rows[0];
  return row && rows.rowCount === 1 && witness(tenant, row) === row.proof_hash
    ? row.player_id
    : undefined;
}

async function inspect(
  client: PoolClient,
  input: SubjectLinkCommandIdentity,
): Promise<SubjectLinkCommandInspection> {
  const row = await queryOne<{ same: boolean } & QueryResultRow>(
    client,
    `
 select (actor_id=$2 and session_family_id=$3 and challenge_id=$4 and command_key_hash=$5 and request_hash=$6
  and revoked_at is null) as same from identity.player_identity_links
 where tenant_id=$1 and (challenge_id=$4 or command_key_hash=$5)`,
    [
      input.tenantId,
      input.actorUserId,
      input.sessionFamilyId,
      input.challengeId,
      input.commandKeyHash,
      input.requestHash,
    ],
  );
  if (!row) {
    // An OTP for the actor's own Viva subject has a subject-command receipt,
    // since player_identity_links deliberately excludes self-links.
    const self = await hasOwnPlayerCard(client, input.tenantId, input.actorUserId);
    return self ? inspectWithClient(client, input) : { outcome: 'missing' };
  }
  return row.same ? { outcome: 'replayed', result: 'LINKED' } : { outcome: 'conflict' };
}

export async function hasOwnPlayerCard(c: PoolClient, tenant: string, user: string) {
  const cards = await c.query(
    `select 1 from integration.external_entity_map m
 where m.tenant_id=$1 and m.internal_id=$2 and m.external_system='VIVA' and m.entity_type='viva_profile'
 and m.last_synced_at is not null and m.sync_status='synced' and m.sync_error_code is null
 and m.external_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 and not exists(select 1 from integration.external_entity_map x where x.tenant_id=m.tenant_id and x.id<>m.id
   and x.external_system=m.external_system and x.entity_type=m.entity_type and (x.internal_id=m.internal_id or lower(x.external_id)=lower(m.external_id)))
 and not exists(select 1 from identity.player_identity_links l where l.tenant_id=$1 and l.actor_id=$2)
 and not exists(select 1 from eligibility.cup_player_level_projections p where p.tenant_id=$1 and p.sport_code='PADEL'
    and ((p.player_id=$2 and p.external_mapping_id<>m.id) or (p.external_mapping_id=m.id and p.player_id<>$2)))`,
    [tenant, user],
  );
  return cards.rowCount === 1;
}

type PlayerCommand = Parameters<PhoneSubjectLinkRepository['completeCommand']>[0];
export type SignedPlayerCommand = Omit<CardProof, 'phoneE164'> & {
  presentedSessionId: string;
  claim: string;
};
export function createPlayerIdentityRepository(
  pool: Pool,
  { directYandexOtp = false }: { directYandexOtp?: boolean } = {},
): PhoneSubjectLinkRepository & {
  confirmSignedPlayer(input: SignedPlayerCommand): Promise<SubjectLinkCommandResult>;
  suspendSignedPlayer(tenant: string, actor: string, correlationId: string): Promise<void>;
} {
  return {
    canStartPlayerLink(tenant, actor, scopedLookup = false) {
      return withTenantTransaction(pool, tenant, async (c) => {
        const result = await c.query(
          `select 1 from identity.users u join profile.user_summaries s on s.tenant_id=u.tenant_id and s.user_id=u.id
        where u.tenant_id=$1 and u.id=$2 and u.status='ACTIVE' and s.phone_e164 is null
        and ((select count(*) from integration.external_identity_map a where a.tenant_id=$1 and a.user_id=$2 and a.provider='VIVA')=1
          or ($3::boolean and exists(select 1 from integration.external_identity_map a
            where a.tenant_id=$1 and a.user_id=$2 and ${directYandexActorSql})
            and not exists(select 1 from identity.player_identity_links old where old.tenant_id=$1 and (old.actor_id=$2 or old.player_id=$2))))
        and not exists(select 1 from identity.player_identity_links l where l.tenant_id=$1 and l.revoked_at is null and (l.actor_id=$2 or l.player_id=$2))
        and not exists(select 1 from integration.external_entity_map m where m.tenant_id=$1 and m.internal_id=$2 and m.external_system='VIVA' and m.entity_type='viva_profile')
        and not exists(select 1 from eligibility.cup_player_level_projections p where p.tenant_id=$1 and p.player_id=$2 and p.sport_code='PADEL')`,
          [tenant, actor, directYandexOtp && scopedLookup],
        );
        return result.rowCount === 1;
      });
    },
    readSessionContext(input) {
      return withTenantTransaction(pool, input.tenantId, async (c) => {
        const session = await activeSessionContext(c, input, false);
        if (!session || session.phoneE164) return undefined;
        return session;
      });
    },
    inspectCommand(input) {
      return withTenantTransaction(pool, input.tenantId, (c) => inspect(c, input));
    },
    completeCommand(input) {
      return complete(pool, input, directYandexOtp);
    },
    suspendSignedPlayer(tenant, actor, correlationId) {
      return suspendClaim(pool, tenant, actor, correlationId);
    },
    confirmSignedPlayer(input) {
      return complete(pool, input);
    },
  };
}

async function complete(
  pool: Pool,
  request: PlayerCommand | SignedPlayerCommand,
  directYandexOtp = false,
): Promise<SubjectLinkCommandResult> {
  try {
    return await withTenantTransaction<SubjectLinkCommandResult>(
      pool,
      request.tenantId,
      async (c) => {
        await c.query("set local lock_timeout='2s'");
        await c.query("set local statement_timeout='5s'");
        const { tenantId, actorUserId } = request;
        const signed = !('phoneE164' in request);
        const card: CardProof | undefined = signed
          ? request
          : request.providerClientId && request.providerTenantKey && request.expiresAt
            ? {
                ...request,
                providerClientId: request.providerClientId,
                providerTenantKey: request.providerTenantKey,
                expiresAt: request.expiresAt,
              }
            : undefined;
        if (card) await lockProof(c, card);
        const session = await activeSessionContext(c, request, true);
        if (
          !session ||
          session.phoneE164 ||
          (!signed &&
            (session.familyId !== request.sessionFamilyId || request.audience !== 'client'))
        )
          return { outcome: 'invalid_session' };
        if (signed) {
          if (!card || !['viva_client_id', 'vivaClientId', 'clientId'].includes(request.claim))
            throw new PlayerConflict();
          const owner = await preparePlayer(c, card);
          await storeSignedPlayer(c, card, owner, request.claim);
          return { outcome: 'completed', result: 'LINKED' };
        }
        const input = request;
        const previous = await inspect(c, input);
        if (previous.outcome !== 'missing') return previous;
        const owner = card ? await preparePlayer(c, card, directYandexOtp) : undefined;
        if (owner === actorUserId) {
          await c.query(
            `insert into identity.external_subject_link_commands(tenant_id,actor_user_id,session_family_id,challenge_id,audience,command_key_hash,request_hash,outcome,completed_at)
          values($1,$2,$3,$4,'client',$5,$6,'LINKED',now())`,
            [
              tenantId,
              actorUserId,
              session.familyId,
              input.challengeId,
              input.commandKeyHash,
              input.requestHash,
            ],
          );
          return { outcome: 'completed', result: 'LINKED' };
        }
        const pairs = await c.query<Pair>(
          `${pairSql}
        and (a.provider='VIVA' or ($10::boolean and $8::uuid is not null and $9::text is not null))
        and o.issuer=$3 and o.subject=$4 and p.phone_e164=$5
        and b.provider_tenant_key=$6 and clock_timestamp()<$7::timestamptz
        and ($8::uuid is null or owner.id=$8) and ($9::text is null or lower(m.external_id)=lower($9))
        limit 2 for update of actor,owner,a,o,ap,p,m`,
          [
            tenantId,
            actorUserId,
            input.issuer,
            request.subject,
            request.phoneE164,
            input.providerTenantKey,
            input.expiresAt,
            owner ?? null,
            card?.providerClientId ?? null,
            directYandexOtp,
          ],
        );
        const pair = pairs.rows[0];
        if (!pair || pairs.rowCount !== 1) throw new PlayerConflict();
        const proof = witness(tenantId, pair);
        const prior = await c.query(
          `select 1
     from identity.player_identity_links where tenant_id=$1 and (revoked_at is null or $4::boolean)
     and (actor_id in ($2,$3) or player_id in ($2,$3))`,
          [tenantId, actorUserId, pair.player_id, pair.actor_provider === 'YANDEX'],
        );
        if (prior.rowCount) throw new PlayerConflict();
        const inserted = await c.query(
          `insert into identity.player_identity_links
     (tenant_id,actor_id,player_id,actor_identity_id,owner_identity_id,projection_mapping_id,proof_hash,challenge_id,session_family_id,command_key_hash,request_hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
          [
            tenantId,
            actorUserId,
            pair.player_id,
            pair.actor_identity_id,
            pair.owner_identity_id,
            pair.projection_mapping_id,
            proof,
            input.challengeId,
            input.sessionFamilyId,
            input.commandKeyHash,
            input.requestHash,
          ],
        );
        if (inserted.rowCount !== 1) throw new PlayerConflict();
        await c.query(
          `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id)
     values($1,$2,'PLAYER_IDENTITY_CONFIRMED','PLAYER_IDENTITY',$3,'SUCCESS',$4)`,
          [tenantId, actorUserId, input.challengeId, input.correlationId],
        );
        return { outcome: 'completed', result: 'LINKED' } as const;
      },
    );
  } catch (error) {
    if (error instanceof PlayerConflict || (error as { code?: string })?.code === '23505') {
      // The failed transaction is fully rolled back before recording the denial.
      await withTenantTransaction(pool, request.tenantId, async (c) => {
        await c.query(
          `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,reason,correlation_id)
        values($1,$2,'PLAYER_IDENTITY_LINK_CONFLICT','PLAYER_IDENTITY',$2,'DENIED','IDENTITY_CONFLICT',$3)`,
          [request.tenantId, request.actorUserId, request.correlationId],
        );
      });
      return { outcome: 'foreign_subject' };
    }
    throw error;
  }
}
