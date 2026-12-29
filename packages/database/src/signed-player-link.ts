import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './connection.js';
import { PlayerConflict, type CardProof } from './verified-player-card.js';

// A claim is a level-only reference to the mapping UUID. Never add the
// canonical Viva mapping or the phone login to the social account.
interface Witness {
  actor_identity: string;
  issuer: string;
  subject: string;
  provider_tenant_key: string;
  mapping: string;
  player_id: string;
  external_id: string;
}
function fingerprint(tenant: string, actor: string, row: Witness, claim: string) {
  return (
    claim +
    ':' +
    createHash('sha256')
      .update(
        JSON.stringify([
          'level-claim-v1',
          tenant,
          actor,
          row.actor_identity,
          row.issuer,
          row.subject,
          row.provider_tenant_key,
          row.mapping,
          row.player_id,
          row.external_id,
          claim,
        ]),
      )
      .digest('hex')
  );
}
const verified = `select i.id actor_identity,i.issuer,i.subject,b.provider_tenant_key,m.id mapping,m.internal_id player_id,m.external_id
 from integration.external_identity_map i
 join integration.identity_provider_bindings b on b.tenant_id=i.tenant_id and b.provider=i.provider
 join identity.users a on a.tenant_id=i.tenant_id and a.id=i.user_id and a.status='ACTIVE'
 join profile.user_summaries s on s.tenant_id=a.tenant_id and s.user_id=a.id and s.phone_e164 is null
 join integration.external_entity_map m on m.tenant_id=i.tenant_id and m.external_system='VIVA' and m.entity_type='viva_profile'
 join identity.users u on u.tenant_id=m.tenant_id and u.id=m.internal_id and u.status='ACTIVE' and u.id<>a.id
 where i.tenant_id=$1 and i.user_id=$2 and i.provider='VIVA' and b.provider_tenant_key is not null
 and m.sync_status='synced' and m.last_synced_at is not null and m.sync_error_code is null
 and not exists(select 1 from integration.external_identity_map z where z.tenant_id=i.tenant_id and z.user_id=a.id and z.provider='VIVA' and z.id<>i.id)
 and not exists(select 1 from integration.external_entity_map x where x.tenant_id=m.tenant_id and x.external_system=m.external_system
 and x.entity_type=m.entity_type and x.id<>m.id and (x.internal_id in (u.id,a.id) or lower(x.external_id)=lower(m.external_id)))
 and not exists(select 1 from identity.player_identity_links l where l.tenant_id=i.tenant_id
 and (l.actor_id in(a.id,u.id) or l.player_id in(a.id,u.id)))
 and not exists(select 1 from eligibility.cup_player_level_projections p where p.tenant_id=i.tenant_id and p.sport_code='PADEL'
 and (p.player_id=a.id or (p.player_id=u.id and p.external_mapping_id<>m.id) or (p.external_mapping_id=m.id and p.player_id<>u.id)))`;

export async function readSignedPlayer(c: PoolClient, tenant: string, actor: string) {
  const result = await c.query<Witness & { external_version: string }>(
    `select w.*,g.external_version from integration.external_entity_map g
 join lateral (${verified} and m.id::text=g.external_id) w on true
 where g.tenant_id=$1 and g.internal_id=$2 and g.external_system='VIVA' and g.entity_type='viva_player_claim'
 and g.sync_status='synced' and g.sync_error_code is null and g.last_synced_at between now()-interval '1 hour' and now()`,
    [tenant, actor],
  );
  const row = result.rows[0];
  const claim = row?.external_version?.split(':')[0];
  return row &&
    result.rowCount === 1 &&
    claim &&
    ['viva_client_id', 'vivaClientId', 'clientId'].includes(claim) &&
    fingerprint(tenant, actor, row, claim) === row.external_version
    ? row.player_id
    : undefined;
}

export async function storeSignedPlayer(
  c: PoolClient,
  input: CardProof,
  owner: string,
  claim: string,
) {
  const { tenantId: t, actorUserId: a } = input;
  const checked = await c.query<Witness>(
    verified +
      ` and m.internal_id=$3 and lower(m.external_id)=lower($4)
 and i.issuer=$5 and i.subject=$6 and b.provider_tenant_key=$7 and clock_timestamp()<$8::timestamptz for update of u,m,i`,
    [
      t,
      a,
      owner,
      input.providerClientId,
      input.issuer,
      input.subject,
      input.providerTenantKey,
      input.expiresAt,
    ],
  );
  const row = checked.rows[0];
  if (!row || checked.rowCount !== 1) throw new PlayerConflict();
  const version = fingerprint(t, a, row, claim);
  const saved = await c.query(
    `insert into integration.external_entity_map as g
 (tenant_id,external_system,entity_type,internal_id,external_id,external_version,last_synced_at,sync_status)
 values($1,'VIVA','viva_player_claim',$2,$3,$4,now(),'synced')
 on conflict(tenant_id,external_system,entity_type,external_id)
 do update set last_synced_at=now(),sync_status='synced'
 where g.internal_id=excluded.internal_id and g.external_version=excluded.external_version and g.sync_error_code is null and g.sync_status in ('pending','synced')`,
    [t, a, row.mapping, version],
  );
  if (saved.rowCount !== 1) throw new PlayerConflict();
  await c.query(
    `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id)
 values($1,$2,'PLAYER_CLAIM_CONFIRMED','PLAYER_IDENTITY',$3,'SUCCESS',$4)`,
    [t, a, owner, input.correlationId],
  );
}

export function suspendClaim(pool: Pool, tenant: string, actor: string, correlationId: string) {
  return withTenantTransaction(pool, tenant, async (c) => {
    await c.query("set local lock_timeout='2s'");
    const changed = await c.query(
      `update integration.external_entity_map set sync_status='pending'
    where tenant_id=$1 and internal_id=$2 and external_system='VIVA' and entity_type='viva_player_claim'
    and sync_status='synced' and sync_error_code is null`,
      [tenant, actor],
    );
    if (changed.rowCount)
      await c.query(
        `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id)
   values($1,$2,'PLAYER_CLAIM_SUSPENDED','PLAYER_IDENTITY',$2,'SUCCESS',$3)`,
        [tenant, actor, correlationId],
      );
  });
}
