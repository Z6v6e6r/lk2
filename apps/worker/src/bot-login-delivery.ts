import { metrics } from '@opentelemetry/api';
import { readBotLoginRecipient, withTenantTransaction } from '@phub/database';
import { BOT_LOGIN_CHANNEL, botLoginEnvelope, type BotLoginMessage } from '@phub/notifications';
import Redis from 'ioredis';
import type { Pool } from 'pg';
import { sendBotNotification, type Sender } from './bot-notifications.js';

const counter = metrics.getMeter('phub.worker').createCounter('auth.bot.deliveries');

// Claim once per provider before the external write, including across worker replicas.
// Ambiguous outcomes are never replayed. A new browser request gets an independent code.
const claim = `
local raw = redis.call('GET',KEYS[1])
if not raw then return 0 end
local a = cjson.decode(raw)
if a.tenantId ~= ARGV[1] or a.proofNonce ~= ARGV[2] or
   (a.state ~= 'CREATED' and a.state ~= 'PRESENCE_VERIFIED') then return 0 end
if not redis.call('SET',KEYS[2],'1','NX','EX',120) then return 0 end
return 1`;

export async function deliverBotLogin(
  pool: Pool,
  redis: Pick<Redis, 'eval'>,
  sender: Sender,
  message: BotLoginMessage,
  transport?: typeof fetch,
) {
  const { tenantId, attemptId, phone, nonce, deadline, userId, fingerprint, code } = message;
  if (sender.tenantId !== tenantId || deadline <= Date.now() || deadline > Date.now() + 35_000)
    return 'SUPPRESSED' as const;
  return withTenantTransaction(pool, tenantId, async (client) => {
    await client.query("set local statement_timeout='5s'");
    const current = await readBotLoginRecipient(client, tenantId, phone, message.phoneTag, true);
    const subject = current?.subjects[sender.provider];
    if (
      !current ||
      !subject ||
      current.binding.userId !== userId ||
      current.binding.fingerprint !== fingerprint
    )
      return 'SUPPRESSED' as const;
    const reserved = await redis.eval(
      claim,
      2,
      'phub:auth:bot:attempt:' + attemptId,
      'phub:auth:bot:claim:' + attemptId + ':' + sender.provider,
      tenantId,
      nonce,
    );
    if (reserved !== 1 || deadline <= Date.now()) return 'SUPPRESSED' as const;
    return sendBotNotification(sender, subject, transport, code);
  });
}

export function startBotLoginDelivery(
  pool: Pool,
  senders: Sender[],
  redisUrl: string,
  keys: string,
  keyId: string,
  report: () => void,
) {
  const envelope = botLoginEnvelope(keys, keyId);
  const claims = new Redis(redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 1500,
  });
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  claims.on('error', report);
  subscriber.on('error', report);
  const channels = senders.map((sender) => ({ sender, failures: 0, pausedUntil: 0, active: 0 }));
  subscriber.on('message', (channel, raw) => {
    if (channel !== BOT_LOGIN_CHANNEL) return;
    let message: BotLoginMessage;
    try {
      message = envelope.open(raw);
    } catch {
      report();
      return;
    }
    for (const state of channels) {
      const { sender } = state;
      if (sender.tenantId !== message.tenantId) continue;
      const provider = sender.provider;
      if (state.pausedUntil > Date.now() || state.active >= 3) {
        counter.add(1, { provider, outcome: 'HELD' });
        continue;
      }
      state.active++;
      void deliverBotLogin(pool, claims, sender, message)
        .catch(() => 'UNKNOWN' as const)
        .then((outcome) => {
          state.active--;
          counter.add(1, { provider, outcome });
          if (outcome === 'SENT') state.failures = 0;
          if ((outcome === 'UNKNOWN' || outcome === 'REJECTED') && ++state.failures >= 3) {
            state.pausedUntil = Date.now() + 60_000;
            state.failures = 0;
            report();
          }
        });
    }
  });
  void subscriber.subscribe(BOT_LOGIN_CHANNEL).catch(report);
  return () => {
    subscriber.disconnect();
    claims.disconnect();
  };
}
