import type { PoolClient } from 'pg';
import { externalSubjectAdvisoryKey } from './auth-repository.js';

// A direct Yandex identity identifies the viewer only. The phone owner must
// independently prove a Viva subject. Never use an OAuth contact as that proof.
export const directYandexActorSql = `a.provider='YANDEX' and a.issuer='https://login.yandex.ru'
 and btrim(a.subject)<>''
 and not exists(select 1 from integration.external_identity_map other
   where other.tenant_id=a.tenant_id and other.user_id=a.user_id and other.id<>a.id)
 and not exists(select 1 from integration.external_entity_map claim where claim.tenant_id=a.tenant_id
   and claim.internal_id=a.user_id and claim.external_system='VIVA' and claim.entity_type='viva_player_claim')`;

export class PlayerConflict extends Error {}
export interface CardProof {
  tenantId: string;
  actorUserId: string;
  issuer: string;
  subject: string;
  providerClientId: string;
  providerTenantKey: string;
  expiresAt: string;
  correlationId: string;
  // Present only for a successful Viva OTP exchange.
  phoneE164?: string;
}

export async function lockProof(c: PoolClient, input: CardProof) {
  if (
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.providerClientId) ||
    !input.issuer ||
    !input.subject ||
    !input.providerTenantKey ||
    !Number.isFinite(Date.parse(input.expiresAt))
  )
    throw new PlayerConflict();
  // Same order as upsertExternalUser. Take both locks before locking either user.
  for (const key of [
    externalSubjectAdvisoryKey(input),
    [input.tenantId, 'VIVA', input.providerClientId.toLowerCase()].join('\u001f'),
  ]) {
    await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
  }
}

// Call only inside the command transaction. A later refusal, timeout or lost
// insert race must roll back every row, including a newly provisioned OTP owner.
export async function preparePlayer(
  c: PoolClient,
  input: CardProof,
  directYandexOtp = false,
): Promise<string> {
  const {
    tenantId: t,
    actorUserId: a,
    providerClientId: id,
    issuer,
    subject,
    phoneE164: phone,
  } = input;
  const actor = await c.query<{ subject: string }>(
    `select a.subject from integration.external_identity_map a
 join integration.identity_provider_bindings b on b.tenant_id=a.tenant_id and b.provider='VIVA'
 where a.tenant_id=$1 and a.user_id=$2
 and b.provider_tenant_key=$4 and clock_timestamp()<$5::timestamptz
 and ((a.provider='VIVA' and a.issuer=$3 and
 (select count(*) from integration.external_identity_map x where x.tenant_id=$1 and x.user_id=$2 and x.provider='VIVA')=1)
 or ($6::boolean and ${directYandexActorSql}))
 and not exists(select 1 from identity.player_identity_links l where l.tenant_id=$1 and (l.actor_id=$2 or l.player_id=$2))
 and not exists(select 1 from eligibility.cup_player_level_projections p where p.tenant_id=$1 and p.player_id=$2 and p.sport_code='PADEL')
 for update of a`,
    [t, a, issuer, input.providerTenantKey, input.expiresAt, directYandexOtp && !!phone],
  );
  if (actor.rowCount !== 1 || (!phone && actor.rows[0]?.subject !== subject))
    throw new PlayerConflict();
  const mapped = await c.query<{
    id: string;
    internal_id: string;
    valid: boolean;
    external_version: string | null;
  }>(
    `select id,internal_id,external_version,
   (lower(external_id)=lower($3) and sync_status='synced' and sync_error_code is null and last_synced_at is not null) valid
   from integration.external_entity_map where tenant_id=$1 and external_system='VIVA' and entity_type='viva_profile'
   and (internal_id=$2 or lower(external_id)=lower($3)) for update`,
    [t, a, id],
  );
  const card = mapped.rows[0];
  if (mapped.rows.length > 1 || (card && (!card.valid || card.internal_id === a)))
    throw new PlayerConflict();
  let owner = card?.internal_id ?? a;
  if (!phone && !card) {
    // Allocate a player for the projection only. No login, phone or session.
    const created = await c.query<{ id: string }>(
      'insert into identity.users(tenant_id) values($1) returning id',
      [t],
    );
    const row = created.rows[0];
    if (!row) throw new PlayerConflict();
    owner = row.id;
    await c.query(
      "insert into profile.user_summaries(tenant_id,user_id,display_name) values($1,$2,'Игрок ПадлхАБ')",
      [t, owner],
    );
  }
  if (phone) {
    const claims = await c.query<{ internal_id: string; external_id: string; valid: boolean }>(
      `select internal_id,external_id,
    (sync_error_code is null and sync_status in ('synced','pending')) valid from integration.external_entity_map
    where tenant_id=$1 and external_system='VIVA' and entity_type='viva_player_claim' and (internal_id=$2 or external_id=$3) for update`,
      [t, a, card?.id ?? null],
    );
    const grant = claims.rows[0];
    if (
      claims.rows.length > 1 ||
      (grant && (!grant.valid || grant.internal_id !== a || grant.external_id !== card?.id))
    )
      throw new PlayerConflict();
    const otp = await c.query<{
      user_id: string;
      phone_e164: string | null;
      status: string;
      provider: string;
    }>(
      `
     select i.user_id,p.phone_e164,u.status,i.provider from integration.external_identity_map i
     join identity.users u on u.tenant_id=i.tenant_id and u.id=i.user_id
     join profile.user_summaries p on p.tenant_id=u.tenant_id and p.user_id=u.id
     where i.tenant_id=$1 and i.issuer=$2 and i.subject=$3 for update of u,i,p`,
      [t, issuer, subject],
    );
    const known = otp.rows[0];
    const byPhone = await c.query<{ user_id: string }>(
      'select user_id from profile.user_summaries where tenant_id=$1 and phone_e164=$2 for update',
      [t, phone],
    );
    if (
      byPhone.rows.some((row) => row.user_id !== known?.user_id) ||
      (card &&
        card.internal_id !== known?.user_id &&
        (known || !grant || card.external_version !== 'level-only-v1'))
    )
      throw new PlayerConflict();
    if (known) {
      if (
        known.status !== 'ACTIVE' ||
        known.provider !== 'VIVA' ||
        (known.user_id !== a && known.phone_e164 !== phone)
      )
        throw new PlayerConflict();
      owner = known.user_id;
    } else {
      // No login is attached to the social account. Reserve the phone subject for
      // its own UUID, without granting a session, legal acceptance or credentials.
      if (card) {
        // The same actor lost its signed claim. Only the exact same card and an
        // otherwise login-free projection owner may be upgraded by a fresh OTP.
        const changed = await c.query(
          `update profile.user_summaries set phone_e164=$3 where tenant_id=$1 and user_id=$2 and phone_e164 is null
        and not exists(select 1 from integration.external_identity_map i where i.tenant_id=$1 and i.user_id=$2)
        and not exists(select 1 from identity.refresh_sessions r where r.tenant_id=$1 and r.user_id=$2)`,
          [t, owner, phone],
        );
        if (changed.rowCount !== 1) throw new PlayerConflict();
      } else {
        const created = await c.query<{ id: string }>(
          'insert into identity.users(tenant_id) values($1) returning id',
          [t],
        );
        const row = created.rows[0];
        if (!row) throw new PlayerConflict();
        owner = row.id;
        await c.query(
          "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values($1,$2,'Игрок ПадлхАБ',$3)",
          [t, owner, phone],
        );
      }
      await c.query(
        "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'VIVA',$3,$4)",
        [t, owner, issuer, subject],
      );
    }
  }
  if (!card) {
    const added = await c.query(
      `insert into integration.external_entity_map(tenant_id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at,external_version)
   select $1::uuid,'VIVA','viva_profile',$2::uuid,$3::text,'synced',now(),$5::text
   where not exists (select 1 from eligibility.cup_player_level_projections p where p.tenant_id=$1 and p.player_id=$2 and p.sport_code='PADEL')
   and not exists(select 1 from identity.player_identity_links l where l.tenant_id=$1 and (l.actor_id=$2 or l.player_id=$2))
   and clock_timestamp()<$4::timestamptz on conflict do nothing`,
      [t, owner, id, input.expiresAt, phone ? null : 'level-only-v1'],
    );
    if (added.rowCount !== 1) throw new PlayerConflict();
    await c.query(
      `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id)
   values($1,$2,$3,'EXTERNAL_IDENTITY',$4,'SUCCESS',$5)`,
      [
        t,
        a,
        phone ? 'VIVA_PROFILE_LINKED_BY_PHONE' : 'VIVA_PROFILE_LINKED_BY_CLAIM',
        owner,
        input.correlationId,
      ],
    );
  }
  return owner;
}
