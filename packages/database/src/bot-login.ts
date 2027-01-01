import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export type LoginChannel = 'TELEGRAM' | 'MAX';
export interface BotLoginBinding {
  userId: string;
  fingerprint: string;
  phoneTag: string;
}

// A phone can change independently of its provider mappings. Pin the verified contact
// to this exact private subject and user. The API supplies a domain-separated phone HMAC.
export async function attestBotLoginContact(
  client: PoolClient,
  userId: string,
  input: {
    tenantId: string;
    provider: LoginChannel;
    subject: string;
    issuer: string;
    phoneTag: string;
  },
) {
  const saved = await client.query(
    `insert into integration.external_entity_map
       (tenant_id,external_system,entity_type,internal_id,external_id,external_version,last_synced_at,sync_status)
     select m.tenant_id,m.provider,'bot_login_contact',m.id,m.id::text,
       encode(sha256(convert_to(m.user_id::text||':'||m.subject||':'||$6,'UTF8')),'hex'),now(),'synced'
     from integration.external_identity_map m
     where m.tenant_id=$1 and m.user_id=$2 and m.provider=$3 and m.issuer=$4 and m.subject=$5
     on conflict (tenant_id,external_system,entity_type,external_id) do update
       set external_version=excluded.external_version,last_synced_at=now(),sync_status='synced'
       where integration.external_entity_map.internal_id=excluded.internal_id`,
    [input.tenantId, userId, input.provider, input.issuer, input.subject, input.phoneTag],
  );
  if (saved.rowCount !== 1) throw new Error('AUTH_CANONICAL_IDENTITY_CONFLICT');
}

// Only identities established by the private bot contact flow can receive a login code.
// A support phone, an inbox subscription or a second mapping is not proof of ownership.
export async function readBotLoginRecipient(
  client: PoolClient,
  tenantId: string,
  phone: string,
  phoneTag: string,
  lock = false,
) {
  const { rows } = await client.query<{
    user_id: string;
    id: string;
    subject: string;
    provider: LoginChannel;
    current_phone: boolean;
  }>(
    `select u.id as user_id, e.id, e.subject, e.provider,
       case when proof.id is not null then
         proof.internal_id=e.id and proof.sync_status='synced' and
         proof.external_version=encode(sha256(convert_to(u.id::text||':'||e.subject||':'||$3,'UTF8')),'hex')
       else
         -- Legacy bot-only profiles cannot have a provider phone replacement: the
         -- replacement writer always attaches its non-bot identity in the same transaction.
         not exists (select 1 from integration.external_identity_map other
           where other.tenant_id=u.tenant_id and other.user_id=u.id
             and other.provider not in ('TELEGRAM','MAX'))
       end as current_phone
     from identity.users u
     join profile.user_summaries p on p.tenant_id=u.tenant_id and p.user_id=u.id
     join integration.external_identity_map e on e.tenant_id=u.tenant_id and e.user_id=u.id
     left join integration.external_entity_map proof on proof.tenant_id=u.tenant_id
       and proof.external_system=e.provider and proof.entity_type='bot_login_contact'
       and proof.external_id=e.id::text
     where u.tenant_id=$1 and u.status='ACTIVE' and p.phone_e164=$2
       and e.provider in ('MAX','TELEGRAM') and e.issuer='padlhub-bot:'||lower(e.provider)
     order by e.provider,e.id ${lock ? 'for share of u,p,e' : ''}`,
    [tenantId, phone, phoneTag],
  );
  const userId = rows[0]?.user_id;
  if (!userId || rows.some((row) => row.user_id !== userId)) return;
  const subjects: Partial<Record<LoginChannel, string>> = {};
  for (const channel of ['TELEGRAM', 'MAX'] as const) {
    const matches = rows.filter((row) => row.provider === channel);
    const subject = matches[0]?.subject;
    // Count duplicate subjects before filtering out stale proofs.
    if (
      matches.length === 1 &&
      matches[0]?.current_phone === true &&
      subject &&
      /^[1-9][0-9]{0,18}$/.test(subject)
    )
      subjects[channel] = subject;
  }
  if (!subjects.TELEGRAM && !subjects.MAX) return;
  const binding: BotLoginBinding = {
    userId,
    phoneTag,
    fingerprint: createHash('sha256')
      .update(
        JSON.stringify(rows.map((row) => [row.provider, row.id, row.subject, row.current_phone])),
      )
      .digest('hex'),
  };
  return { binding, subjects };
}
