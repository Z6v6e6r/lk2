import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './connection.js';

export type BotChannel = 'MAX' | 'TELEGRAM';
interface Owner {
  tenantId: string;
  userId: string;
}
export interface BotChange extends Owner {
  provider: BotChannel;
  enabled: boolean;
  idempotencyKey: string;
  correlationId: string;
}
interface BotState {
  provider: BotChannel;
  available: boolean;
  linked: boolean;
  enabled: boolean;
}
export interface BotNotificationRepository {
  list(owner: Owner): Promise<BotState[]>;
  change(input: BotChange): Promise<BotState[] | 'conflict'>;
}

// A login links an identity, never an opt-in. Pin consent to exactly one verified mapping.
// A replacement, an additional account or a changed subject must never inherit delivery.
export const botBindingSql = `
 select case when count(*)=1 and min(e.subject) ~ '^[1-9][0-9]{0,18}$'
          then encode(sha256(convert_to(min(e.id::text)||':'||min(e.subject),'UTF8')),'hex') end as fingerprint,
        min(e.subject) as subject
 from integration.external_identity_map e
 where e.tenant_id=u.tenant_id and e.user_id=u.id and e.provider=b.provider
   and e.issuer='padlhub-bot:'||lower(b.provider)`;

async function readBots(client: PoolClient, owner: Owner) {
  return (
    await client.query<BotState & { fingerprint: string | null; stored: boolean }>(
      `
    select b.provider,coalesce(r.in_app_enabled and s.ready_until>clock_timestamp(),false) as available,
      m.fingerprint is not null as linked, coalesce(p.binding_hash=m.fingerprint,false) as enabled,
      p.binding_hash is not null as stored, m.fingerprint
    from identity.users u cross join (values ('MAX'),('TELEGRAM')) b(provider)
    left join notifications.tenant_runtime_settings r on r.tenant_id=u.tenant_id
    left join notifications.bot_senders s on s.tenant_id=u.tenant_id and s.provider=b.provider
    left join notifications.bot_subscriptions p on p.tenant_id=u.tenant_id and p.user_id=u.id and p.provider=b.provider
    cross join lateral (${botBindingSql}) m
    where u.tenant_id=$1 and u.id=$2 and u.status='ACTIVE'
    order by b.provider`,
      [owner.tenantId, owner.userId],
    )
  ).rows;
}

function view(rows: readonly BotState[]): BotState[] {
  return rows.map(({ provider, available, linked, enabled }) => ({
    provider,
    available,
    linked,
    enabled,
  }));
}

export function createBotNotificationRepository(pool: Pool): BotNotificationRepository {
  return {
    list(owner) {
      return withTenantTransaction(pool, owner.tenantId, async (client) =>
        view(await readBots(client, owner)),
      );
    },
    change(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const { tenantId, userId, provider, enabled } = input;
        await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
          `${tenantId}:NOTIFICATION_PREFERENCES:${userId}`,
        ]);
        const rows = await readBots(client, input);
        const row = rows.find((item) => item.provider === provider);
        const key = createHash('sha256').update(input.idempotencyKey).digest('hex');
        const prior = (
          await client.query<{ provider: string; enabled: boolean }>(
            'select provider,enabled from notifications.bot_commands where tenant_id=$1 and user_id=$2 and key_hash=$3',
            [tenantId, userId, key],
          )
        ).rows[0];
        if (prior)
          return prior.provider === provider && prior.enabled === enabled ? view(rows) : 'conflict';
        if (!row || (enabled && (!row.available || !row.fingerprint))) return 'conflict';
        await client.query(
          `insert into notifications.bot_commands(tenant_id,user_id,key_hash,provider,enabled)
          values($1,$2,$3,$4,$5)`,
          [tenantId, userId, key, provider, enabled],
        );
        if (enabled ? row.enabled : !row.stored) return view(rows);
        await client.query(
          `insert into notifications.bot_subscriptions(tenant_id,user_id,provider,binding_hash)
          values($1,$2,$3,$4) on conflict(tenant_id,user_id,provider)
          do update set binding_hash=excluded.binding_hash,changed_at=clock_timestamp()`,
          [tenantId, userId, provider, enabled ? row.fingerprint : null],
        );
        const args = [tenantId, userId, input.correlationId, JSON.stringify({ provider, enabled })];
        await client.query(
          `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
          values($1,$2,'BOT_NOTIFICATIONS_UPDATED','NOTIFICATION_PREFERENCE',$2,'SUCCESS',$3,$4::jsonb)`,
          args,
        );
        await client.query(
          `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
          values($1,'notifications.bot.updated.v1',$2,$3,$4::jsonb)`,
          args,
        );
        return view(await readBots(client, input));
      });
    },
  };
}
