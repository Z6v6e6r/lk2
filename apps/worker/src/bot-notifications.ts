import { postMaxMessage, readMaxRoot } from './max-bot-transport.js';
import { createHash } from 'node:crypto';
import { metrics } from '@opentelemetry/api';
import { withTenantTransaction } from '@phub/database';
import { botBindingSql, type BotChannel } from '@phub/database/bot-notifications';
import { quietHoursActive } from '@phub/notifications';
import type { Pool } from 'pg';
import { z } from 'zod';
import { readNotificationCredentialFile } from './notification-provider-credentials.js';

type Outcome = 'SENT' | 'UNKNOWN' | 'REJECTED' | 'SUPPRESSED';
export interface Sender {
  tenantId: string;
  provider: BotChannel;
  token: string;
  maxCa?: string;
}
const counter = metrics.getMeter('phub.worker').createCounter('notifications.bot.dispatches');
const credential = z
  .object({
    tenantId: z.string().uuid(),
    MAX: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{20,512}$/)
      .optional(),
    TELEGRAM: z
      .string()
      .regex(/^[0-9]+:[A-Za-z0-9_-]{20,256}$/)
      .optional(),
  })
  .strict();

export function botSenders(value: unknown, environment: NodeJS.ProcessEnv): Sender[] {
  const result = credential.safeParse(value);
  if (!result.success || (!result.data.MAX && !result.data.TELEGRAM))
    throw new Error('BOT_CREDENTIAL_INVALID');
  const config = result.data;
  if (
    environment.APP_ENV !== 'production' ||
    environment.BOT_NOTIFICATIONS_TENANT_ID !== config.tenantId
  )
    throw new Error('BOT_CREDENTIAL_SCOPE_INVALID');
  return (['MAX', 'TELEGRAM'] as const).flatMap((provider) => {
    const token = config[provider];
    if (!token) return [];
    // Independent deployment pins cover the approved bot, environment, provider and tenant.
    const fingerprint = createHash('sha256')
      .update(['production', config.tenantId, provider, token].join('\n'))
      .digest('hex');
    if (fingerprint !== environment[`BOT_NOTIFICATIONS_${provider}_SHA256`])
      throw new Error('BOT_CREDENTIAL_PIN_INVALID');
    return [{ provider, tenantId: config.tenantId, token }];
  });
}

export async function readBotSenders(file: string) {
  try {
    const senders = botSenders(await readNotificationCredentialFile(file), process.env);
    const max = senders.find((sender) => sender.provider === 'MAX');
    if (max) max.maxCa = await readMaxRoot();
    return senders;
  } catch {
    throw new Error('BOT_CREDENTIAL_INVALID');
  }
}

const text =
  'В ПадлхАБ новое уведомление. Откройте личный кабинет, чтобы посмотреть его.\nhttps://lk2.padlhub.su/notifications';

async function boundedJson(response: Response): Promise<unknown> {
  if (
    Number(response.headers.get('content-length')) > 16_384 ||
    !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')
  ) {
    await response.body?.cancel();
    throw new Error('BOT_RESPONSE_INVALID');
  }
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 16_384) throw new Error('BOT_RESPONSE_INVALID');
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// Never export inbox text, identifiers, dynamic links or provider error bodies.
export async function sendBotNotification(
  sender: Sender,
  subject: string,
  transport?: typeof fetch,
  loginCode?: string,
): Promise<Outcome> {
  if (loginCode !== undefined && !/^\d{6}$/.test(loginCode)) return 'SUPPRESSED';
  const message = loginCode
    ? 'Код входа ' +
      loginCode +
      '\n\nВведите его в личном кабинете ПадлХАБ. Никому не передавайте код. Если вы не начинали вход, проигнорируйте сообщение.'
    : text;
  if (!/^[1-9][0-9]{0,18}$/.test(subject)) return 'SUPPRESSED';
  const telegram = sender.provider === 'TELEGRAM';
  try {
    const post =
      transport ??
      (telegram
        ? fetch
        : (url: string, init: RequestInit) => postMaxMessage(url, init, sender.maxCa ?? ''));
    const response = await post(
      telegram
        ? `https://api.telegram.org/bot${sender.token}/sendMessage`
        : `https://platform-api2.max.ru/messages?user_id=${subject}&disable_link_preview=true`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
        headers: {
          'Content-Type': 'application/json',
          ...(!telegram ? { Authorization: sender.token } : {}),
        },
        body: JSON.stringify(
          telegram
            ? {
                chat_id: subject,
                text: message,
                link_preview_options: { is_disabled: true },
                ...(loginCode
                  ? {
                      protect_content: true,
                      reply_markup: {
                        inline_keyboard: [
                          [{ text: 'Скопировать код', copy_text: { text: loginCode } }],
                        ],
                      },
                    }
                  : {}),
              }
            : { text: message },
        ),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return response.status >= 400 && response.status < 500 ? 'REJECTED' : 'UNKNOWN';
    }
    const value: unknown = await boundedJson(response);
    const valid = telegram
      ? z.object({ ok: z.literal(true), result: z.object({ message_id: z.number() }) })
      : z.object({ message: z.object({ body: z.object({ mid: z.string().min(1) }) }) });
    return valid.safeParse(value).success ? 'SENT' : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

interface Job {
  id: string;
  subject: string;
  quiet_from: string | null;
  quiet_until: string | null;
  timezone: string;
  now: Date;
}

// A committed reservation is the point of no automatic retry, including process death.
// Lock the subscription before checking the final policy so a completed opt-out wins.
async function reserve(pool: Pool, { tenantId, provider }: Sender) {
  return withTenantTransaction(pool, tenantId, async (client) => {
    await client.query("set local statement_timeout='3s'");
    const candidate = (
      await client.query<{ id: string; user_id: string }>(
        `
     select i.id,i.user_id from notifications.bot_subscriptions b
     join notifications.inbox_items i on i.tenant_id=b.tenant_id and i.user_id=b.user_id
       and i.created_at>b.changed_at and i.created_at>now()-interval '15 minutes'
     where b.tenant_id=$1 and b.provider=$2 and b.binding_hash is not null
       and i.read_at is null and i.dismissed_at is null
       and not exists(select 1 from notifications.bot_dispatches d
         where d.tenant_id=i.tenant_id and d.inbox_id=i.id and d.provider=b.provider)
     order by i.created_at,i.id limit 1 for update of b skip locked`,
        [tenantId, provider],
      )
    ).rows[0];
    if (!candidate) return;
    const args = [tenantId, provider, candidate.id];
    const claimed = await client.query(
      `insert into notifications.bot_dispatches(tenant_id,provider,inbox_id,state)
      values($1,$2,$3,'RESERVED') on conflict do nothing returning inbox_id`,
      args,
    );
    if (claimed.rowCount !== 1) return;
    return candidate;
  });
}

export async function dispatchBotNotification(
  pool: Pool,
  sender: Sender,
  transport?: typeof fetch,
) {
  const candidate = await reserve(pool, sender);
  if (!candidate) return;
  const { tenantId, provider } = sender;
  const args = [tenantId, provider, candidate.id];
  // Reserve durably first. Then serialize revocation and the bounded provider call.
  // A failed commit after dispatch leaves RESERVED, never a second send.
  return withTenantTransaction(pool, tenantId, async (client) => {
    await client.query("set local statement_timeout='5s'");
    const receipt = await client.query(
      `select inbox_id from notifications.bot_dispatches where tenant_id=$1
       and provider=$2 and inbox_id=$3 and state='RESERVED' and created_at>clock_timestamp()-interval '30 seconds'
       for update`,
      args,
    );
    if (receipt.rowCount !== 1) return;
    await client.query(
      `select user_id from notifications.bot_subscriptions where tenant_id=$1
         and provider=$2 and user_id=$3 for update`,
      [tenantId, provider, candidate.user_id],
    );
    await client.query(
      `select id from integration.external_identity_map where tenant_id=$1 and provider=$2
         and user_id=$3 for share`,
      [tenantId, provider, candidate.user_id],
    );
    // An additional identity has no row to lock yet. Its FK must acquire KEY SHARE on this
    // same owner before a new binding can commit. Keep the order used by bot login.
    await client.query('select id from identity.users where tenant_id=$1 and id=$2 for update', [
      tenantId,
      candidate.user_id,
    ]);
    const job = (
      await client.query<Job>(
        `
    select i.id,m.subject,left(q.quiet_from::text,5) quiet_from,left(q.quiet_until::text,5) quiet_until,
      q.timezone,clock_timestamp() as now
    from notifications.bot_subscriptions b
    join identity.tenants t on t.id=b.tenant_id and t.active
    join identity.users u on u.tenant_id=b.tenant_id and u.id=b.user_id and u.status='ACTIVE'
    join notifications.tenant_runtime_settings r on r.tenant_id=b.tenant_id and r.in_app_enabled
    join notifications.inbox_items i on i.tenant_id=b.tenant_id and i.user_id=b.user_id and i.id=$3
    cross join lateral (${botBindingSql}) m
    left join notifications.user_preferences q on q.tenant_id=b.tenant_id and q.user_id=b.user_id
      and q.channel='PUSH' and q.category=i.category
    left join notifications.user_preferences p on p.tenant_id=b.tenant_id and p.user_id=b.user_id
      and p.channel='IN_APP' and p.category=i.category
    where b.tenant_id=$1 and b.provider=$2 and b.user_id=$4 and b.binding_hash=m.fingerprint
      and i.created_at>b.changed_at and i.created_at>clock_timestamp()-interval '15 minutes'
      and i.read_at is null and i.dismissed_at is null and p.enabled is not false`,
        [...args, candidate.user_id],
      )
    ).rows[0];
    if (
      !job ||
      (job.quiet_from &&
        job.quiet_until &&
        quietHoursActive({
          now: job.now,
          quietFrom: job.quiet_from,
          quietUntil: job.quiet_until,
          timezone: job.timezone,
        }))
    ) {
      await client.query(
        `update notifications.bot_dispatches set state='SUPPRESSED'
       where tenant_id=$1 and provider=$2 and inbox_id=$3`,
        args,
      );
      return 'SUPPRESSED' as const;
    }
    const outcome = await sendBotNotification(sender, job.subject, transport);
    await client.query(
      `update notifications.bot_dispatches set state=$4
      where tenant_id=$1 and provider=$2 and inbox_id=$3 and state='RESERVED'`,
      [...args, outcome],
    );
    return outcome;
  });
}

export function startBotSender(
  pool: Pool,
  sender: Sender,
  stopping: () => boolean,
  reportFailure: () => void,
) {
  let heartbeat = 0;
  let failures = 0;
  async function cycle() {
    if (stopping()) return;
    let delay = 2000;
    try {
      if (Date.now() >= heartbeat) {
        await withTenantTransaction(pool, sender.tenantId, async (client) => {
          // A crash cannot tell us whether the provider accepted the call. Reconcile without replay.
          await client.query(
            `update notifications.bot_dispatches set state='UNKNOWN'
        where tenant_id=$1 and provider=$2 and state='RESERVED' and created_at<now()-interval '2 minutes'`,
            [sender.tenantId, sender.provider],
          );
          await client.query(
            `insert into notifications.bot_senders(tenant_id,provider,ready_until)
        values($1,$2,now()+interval '60 seconds') on conflict(tenant_id,provider)
        do update set ready_until=excluded.ready_until`,
            [sender.tenantId, sender.provider],
          );
        });
        heartbeat = Date.now() + 20000;
      }
      const outcome = await dispatchBotNotification(pool, sender);
      if (outcome) {
        counter.add(1, { provider: sender.provider, outcome });
        failures = outcome === 'UNKNOWN' || outcome === 'REJECTED' ? failures + 1 : 0;
        delay = 200;
      }
    } catch {
      failures++;
      reportFailure();
    }
    if (failures >= 3) {
      delay = 90000;
      failures = 0;
      reportFailure();
    }
    if (!stopping()) setTimeout(() => void cycle(), delay).unref();
  }
  void cycle();
}
