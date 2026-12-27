import { createHash, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { profilePhotoDeliveryUrl } from '@phub/domain';
import type { Pool, PoolClient } from 'pg';
import { queryOne, withTenantTransaction } from './connection.js';
import { onboardingNames } from './profile-onboarding-repository.js';

type Fields = {
  firstName: string;
  lastName: string;
  gender: 'M' | 'F';
  birthDate: string;
  telegram: string | null;
  hand: 'RIGHT' | 'LEFT' | null;
  side: 'RIGHT' | 'LEFT' | 'BOTH' | null;
  style: 'ATTACK' | 'DEFENCE' | 'BALANCED' | null;
};
type Update = { userId: string; version: number } & (
  | { action: 'save'; fields: Fields }
  | { action: 'request'; email: string }
  | { action: 'confirm'; challengeId: string; code: string }
);
type Editor = Omit<Fields, 'firstName' | 'lastName' | 'gender' | 'birthDate'> & {
  userId: string;
  version: number;
  firstName: string | null;
  lastName: string | null;
  gender: Fields['gender'] | null;
  birthDate: string | null;
  email: string | null;
  verified: boolean;
  pendingEmail: string | null;
  challengeId: string | null;
  avatarUrl: string | null;
};
export interface ProfileEditorRepository {
  read(tenant: string, user: string): Promise<Editor>;
  apply(
    tenant: string,
    input: Update,
    key: string,
    correlation: string,
  ): Promise<Editor | 'disabled' | 'invalid_code' | 'limited' | 'conflict'>;
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const derive = promisify(scrypt);
async function proof(code: string, salt: string) {
  return ((await derive(code, salt, 32)) as Buffer).toString('hex');
}
async function read(
  client: PoolClient,
  tenant: string,
  user: string,
  lock = false,
): Promise<Editor> {
  const row = await queryOne<
    {
      first_name: string | null;
      last_name: string | null;
      display_name: string;
      delivery_id: string | null;
    } & Omit<Editor, 'firstName' | 'lastName' | 'avatarUrl'>
  >(
    client,
    `
 select s.user_id as "userId", s.editor_version as version,s.display_name,
 s.onboarding_first_name as first_name,s.onboarding_last_name as last_name,
 s.onboarding_gender as gender,to_char(s.onboarding_birth_date,'YYYY-MM-DD') as "birthDate",
 s.telegram_handle as telegram,s.playing_hand as hand,s.playing_side as side,s.playing_style as style,
 s.email,coalesce(s.email=s.profile_verified_email,false) as verified,
 c.pending_email as "pendingEmail",c.command_id as "challengeId",p.delivery_id
 from profile.user_summaries s join identity.users u on u.tenant_id=s.tenant_id and u.id=s.user_id and u.status='ACTIVE'
 left join profile.editor_commands c on c.tenant_id=s.tenant_id and c.user_id=s.user_id
 and c.pending_email is not null and c.expires_at>now() and c.attempts<5
 left join integration.user_profile_photo_sync p on p.tenant_id=s.tenant_id and p.user_id=s.user_id and p.owner_selected
 where s.tenant_id=$1 and s.user_id=$2 ${lock ? 'for update of s' : ''}`,
    [tenant, user],
  );
  if (!row) throw new Error('PROFILE_EDITOR_MISSING');
  const { display_name, first_name, last_name, delivery_id, ...state } = row;
  return {
    ...state,
    ...onboardingNames({ display_name, first_name, last_name }),
    avatarUrl: delivery_id ? profilePhotoDeliveryUrl(tenant, delivery_id) : null,
  };
}
export function createProfileEditorRepository(pool: Pool): ProfileEditorRepository {
  return {
    read: (tenant, user) =>
      withTenantTransaction(pool, tenant, (c) => read(c, tenant, user), 'read-snapshot'),
    async apply(tenant, input, key, correlation) {
      const user = input.userId;
      const hash = digest(JSON.stringify([tenant, user, key, input]));
      return withTenantTransaction(pool, tenant, async (client) => {
        const state = await read(client, tenant, user, true);
        const previous = await queryOne<{ request_hash: string; outcome: string }>(
          client,
          'select request_hash,outcome from profile.editor_commands where tenant_id=$1 and user_id=$2 and command_id=$3',
          [tenant, user, key],
        );
        if (previous)
          return previous.request_hash !== hash
            ? 'conflict'
            : previous.outcome === 'invalid_code'
              ? 'invalid_code'
              : read(client, tenant, user);
        if (input.version !== state.version) return 'conflict';
        let address: string | null = null;
        let target: string | null = null;
        let invalid = false;
        if (input.action === 'save') {
          const f = input.fields;
          await client.query(
            `update profile.user_summaries set onboarding_first_name=$3,onboarding_last_name=$4,
 display_name=$3 || ' ' || $4,onboarding_gender=$5,onboarding_birth_date=$6::date,telegram_handle=$7,
 playing_hand=$8,playing_side=$9,playing_style=$10 where tenant_id=$1 and user_id=$2`,
            [
              tenant,
              user,
              f.firstName,
              f.lastName,
              f.gender,
              f.birthDate,
              f.telegram,
              f.hand,
              f.side,
              f.style,
            ],
          );
        } else if (input.action === 'request') {
          const ready = await queryOne(
            client,
            "select 1 from profile.editor_mail_worker where tenant_id=$1 and ready_at>now()-interval '90 seconds'",
            [tenant],
          );
          if (!ready) return 'disabled';
          address = input.email;
          target = digest(tenant + ':' + address.toLowerCase());
          await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [target]);
          const rate = await queryOne<{ limited: boolean }>(
            client,
            `select count(*)>=5 or coalesce(max(created_at)>now()-interval '60 seconds',false) as limited
 from profile.editor_commands where tenant_id=$1 and destination_hash is not null
 and (user_id=$2 or destination_hash=$3) and created_at>now()-interval '1 hour'`,
            [tenant, user, target],
          );
          if (rate?.limited) return 'limited';
          await client.query(
            'update profile.editor_commands set pending_email=null,code_hash=null where tenant_id=$1 and user_id=$2 and pending_email is not null',
            [tenant, user],
          );
        } else {
          const challenge = await queryOne<{
            pending_email: string;
            code_hash: string;
            attempts: number;
          }>(
            client,
            `select pending_email,code_hash,attempts from profile.editor_commands
 where tenant_id=$1 and user_id=$2 and command_id=$3 and pending_email is not null and code_hash is not null
 and attempts<5 and expires_at>clock_timestamp() for update`,
            [tenant, user, input.challengeId],
          );
          if (!challenge) return 'invalid_code';
          invalid = !timingSafeEqual(
            Buffer.from(challenge.code_hash),
            Buffer.from(await proof(input.code, input.challengeId)),
          );
          if (!invalid)
            await client.query(
              'update profile.user_summaries set email=$3,profile_verified_email=$3 where tenant_id=$1 and user_id=$2',
              [tenant, user, challenge.pending_email],
            );
          await client.query(
            `update profile.editor_commands set attempts=attempts+1,
 pending_email=case when $4 then pending_email end,code_hash=case when $4 then code_hash end
 where tenant_id=$1 and user_id=$2 and command_id=$3`,
            [tenant, user, input.challengeId, invalid && challenge.attempts < 4],
          );
        }
        await client.query(
          `insert into profile.editor_commands(tenant_id,user_id,command_id,request_hash,outcome,destination_hash,pending_email)
 values($1,$2,$3,$4,$5,$6,$7)`,
          [tenant, user, key, hash, invalid ? 'invalid_code' : 'saved', target, address],
        );
        if (!invalid)
          await client.query(
            'update profile.user_summaries set editor_version=editor_version+1,updated_at=now() where tenant_id=$1 and user_id=$2',
            [tenant, user],
          );
        const event = JSON.stringify({ userId: user, action: input.action, success: !invalid });
        await client.query(
          `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,'PROFILE_EDITOR','PROFILE',$2,$3,$4,$5::jsonb)`,
          [tenant, user, invalid ? 'FAILURE' : 'SUCCESS', correlation, event],
        );
        await client.query(
          `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values($1,'profile.editor.processed.v1',$2,$3,$4::jsonb)`,
          [tenant, user, correlation, event],
        );
        return invalid ? 'invalid_code' : read(client, tenant, user);
      });
    },
  };
}

// Claim before SMTP. A crash or uncertain provider outcome requires an explicit resend.
export async function claimProfileEmail(pool: Pool, tenant: string, enabled: boolean) {
  return withTenantTransaction(pool, tenant, async (client) => {
    await client.query(
      `delete from profile.editor_commands where tenant_id=$1 and ctid in
 (select ctid from profile.editor_commands where tenant_id=$1 and created_at<now()-interval '24 hours' limit 100 for update skip locked)`,
      [tenant],
    );
    await client.query(
      `update profile.editor_commands set pending_email=null,code_hash=null
 where tenant_id=$1 and pending_email is not null and expires_at<=now()`,
      [tenant],
    );
    if (!enabled) return;
    await client.query(
      'insert into profile.editor_mail_worker(tenant_id,ready_at) values($1,now()) on conflict(tenant_id) do update set ready_at=excluded.ready_at',
      [tenant],
    );
    const row = await queryOne<{ command_id: string; user_id: string; pending_email: string }>(
      client,
      `
 select c.command_id,c.user_id,c.pending_email from profile.editor_commands c
 join identity.users u on u.tenant_id=c.tenant_id and u.id=c.user_id and u.status='ACTIVE'
 where c.tenant_id=$1 and c.pending_email is not null and c.claimed_at is null
 and c.expires_at>now()+interval '1 minute' order by c.created_at limit 1 for update of c skip locked`,
      [tenant],
    );
    if (!row) return;
    const code = String(randomInt(100000000)).padStart(8, '0');
    await client.query(
      `update profile.editor_commands set claimed_at=now(),delivery='CLAIMED',code_hash=$4
 where tenant_id=$1 and user_id=$2 and command_id=$3`,
      [tenant, row.user_id, row.command_id, await proof(code, row.command_id)],
    );
    return { address: row.pending_email, deliveryId: row.command_id, userId: row.user_id, code };
  });
}

export async function recordProfileDelivery(
  pool: Pool,
  tenant: string,
  message: { userId: string; deliveryId: string },
  outcome: 'ACCEPTED' | 'FAILED' | 'UNKNOWN',
) {
  await withTenantTransaction(pool, tenant, async (client) => {
    await client.query(
      `update profile.editor_commands set delivery=$4,
 pending_email=case when $4='FAILED' then null else pending_email end,
 code_hash=case when $4='FAILED' then null else code_hash end
 where tenant_id=$1 and user_id=$2 and command_id=$3 and delivery='CLAIMED'`,
      [tenant, message.userId, message.deliveryId, outcome],
    );
  });
}
