import { GAME_RESULT_PUSH_ELIGIBILITY_SQL } from './game-result-notification-policy.js';
import { withTenantTransaction } from '@phub/database';
import { quietHoursActive } from '@phub/notifications';
import type { Pool, PoolClient } from 'pg';
import {
  resolveNotificationIntentState,
  type ClaimedNotificationDelivery,
} from './notification-delivery-finalizer.js';

type Job = Pick<
  ClaimedNotificationDelivery,
  | 'tenantId'
  | 'deliveryId'
  | 'intentId'
  | 'endpointId'
  | 'providerAccountId'
  | 'attemptNo'
  | 'station'
  | 'tournament'
>;
export type OrdinaryPushDecision =
  | { outcome: 'SEND'; endpoint: NonNullable<ClaimedNotificationDelivery['dispatchedEndpoint']> }
  | { outcome: 'SCENARIO' }
  | { outcome: 'BUSY' }
  | { outcome: 'STALE' }
  | { outcome: 'SUPPRESSED' };
interface PolicyRow {
  live_lease: boolean;
  game_result_eligible?: boolean;
  source_event_type: string | null;
  scenario_marked: boolean;
  scenario_run_id: string | null;
  recipient_user_id: string;
  endpoint_user_id: string;
  endpoint_status: string;
  endpoint_channel: string;
  provider_account_id: string;
  address_ciphertext: Buffer;
  encryption_key_id: string;
  provider: string;
  platform: string;
  provider_channel: string;
  app_id: string;
  environment: string;
  provider_status: string;
  credential_ref: string;
  user_status: string;
  runtime_enabled: boolean | null;
  trigger_rule_id: string | null;
  rule_active: boolean | null;
  mandatory: boolean | null;
  template_active: boolean | null;
  category: string | null;
  preference_enabled: boolean | null;
  quiet_from: string | null;
  quiet_until: string | null;
  timezone: string | null;
  database_now: Date;
}

// A request may have been settled after projection or while a push was queued.
// Check again after the delivery and endpoint locks. Acceptance has a separate rule.
export async function friendRequestPushEligible(
  client: PoolClient,
  tenant: string,
  intent: string,
  source: string | null,
) {
  if (source !== 'profile.friend_request.created.v1') return true;
  const active = await client.query(
    `select 1 from notifications.intents i
           join profile.friend_requests f on f.tenant_id=i.tenant_id and f.target_user_id=i.recipient_user_id
            and f.id::text=i.render_data->>'aggregateId'
            and f.requester_user_id::text=i.render_data->>'requesterUserId'
          where i.tenant_id=$1 and i.id=$2 and f.state='PENDING'
            and not exists(select 1 from messaging.user_blocks b where b.tenant_id=f.tenant_id
              and ((b.blocker_user_id=f.target_user_id and b.blocked_user_id=f.requester_user_id)
                or (b.blocked_user_id=f.target_user_id and b.blocker_user_id=f.requester_user_id)))`,
    [tenant, intent],
  );
  return active.rowCount === 1;
}

/** Policy snapshot after claim and row-lock waits, not an exactly-once external dispatch fence. */
export async function checkOrdinaryPushPolicy(options: {
  pool: Pool;
  job: Job;
  provider: 'FCM' | 'WEB_PUSH' | 'APNS';
  credentialRef?: string;
  tournamentFresh?: () => boolean;
  tournamentValidate?: (client: PoolClient) => Promise<void>;
  stationFresh?: () => boolean;
  stationValidate?: (client: PoolClient) => Promise<void>;
  appId: string;
  environment: 'SANDBOX' | 'PRODUCTION';
}): Promise<OrdinaryPushDecision> {
  const { job } = options;
  return withTenantTransaction(options.pool, job.tenantId, async (client) => {
    await client.query(
      "select set_config('statement_timeout','5s',true),set_config('lock_timeout','3s',true)",
    );
    if (options.provider === 'FCM') {
      // Same order as rollout/admin writers and the FCM claim. Never take these after row locks.
      for (const key of [
        `notification-runtime:${job.tenantId}`,
        `android-push-provider:${job.tenantId}:${options.appId}:${options.environment}`,
      ]) {
        const lock = await client.query<{ acquired: boolean }>(
          'select pg_try_advisory_xact_lock(hashtextextended($1,0)) acquired',
          [key],
        );
        if (lock.rows[0]?.acquired !== true) return { outcome: 'BUSY' };
      }
    }
    if (job.station && job.tournament) return { outcome: 'STALE' };
    const station = job.station ?? job.tournament;
    const kind = job.tournament ? 'tournament' : 'station';
    const sending = job.tournament ? 'TOURNAMENT_SENDING' : 'STATION_SENDING';
    const fresh = job.tournament ? options.tournamentFresh : options.stationFresh;
    const validate = job.tournament ? options.tournamentValidate : options.stationValidate;
    const delivery = await client.query(
      `select id from notifications.deliveries where tenant_id=$1 and id=$2 and intent_id=$3
         and endpoint_id=$4 and state='${station ? sending : 'SENDING'}' and attempt_count=$5 and channel='PUSH' ${station ? `and ${kind}_notification_context_id=$6 and ${kind}_claim_generation=$7 and ${kind}_dispatch_started_at is null` : ''} for update`,
      [
        job.tenantId,
        job.deliveryId,
        job.intentId,
        job.endpointId,
        job.attemptNo,
        ...(station ? [station.contextId, station.generation] : []),
      ],
    );
    if (delivery.rowCount !== 1) return { outcome: 'STALE' };
    const endpoint = await client.query(
      'select id from integration.notification_endpoints where tenant_id=$1 and id=$2 for update',
      [job.tenantId, job.endpointId],
    );
    if (endpoint.rowCount !== 1) return { outcome: 'STALE' };
    if (station) {
      if (!validate) return { outcome: 'STALE' };
      await validate(client);
      if (!fresh?.()) return { outcome: 'STALE' };
    }
    // Separate statement AFTER lock waits: READ COMMITTED sees policies committed while waiting.
    // Preferences are a decision-time snapshot, not a lock held across the provider call.
    const result = await client.query<PolicyRow>(
      `select d.lease_expires_at>clock_timestamp() live_lease,
         (d.scenario_available_at is not null or d.scenario_v2_available_at is not null
          or d.scenario_dispatch_started_at is not null or i.render_data ? 'scenarioRunId') scenario_marked,
         i.render_data->>'scenarioRunId' scenario_run_id,
         ${GAME_RESULT_PUSH_ELIGIBILITY_SQL} game_result_eligible,
         tr.source_event_type,
         i.recipient_user_id,e.user_id endpoint_user_id,e.status endpoint_status,e.channel endpoint_channel,
         e.provider_account_id,e.address_ciphertext,e.encryption_key_id,
         a.provider,a.platform,a.channel provider_channel,a.app_id,a.environment,a.status provider_status,a.credential_ref,
         u.status user_status,${options.provider === 'FCM' ? 'r.android_push_enabled' : options.provider === 'APNS' ? 'r.ios_push_enabled' : 'r.web_push_enabled'} runtime_enabled,
         i.trigger_rule_id,tr.active rule_active,tr.mandatory,t.active template_active,t.category,
         p.enabled preference_enabled,left(p.quiet_from::text,5) quiet_from,
         left(p.quiet_until::text,5) quiet_until,p.timezone,clock_timestamp() database_now
       from notifications.deliveries d
       join notifications.intents i on i.tenant_id=d.tenant_id and i.id=d.intent_id
       join integration.notification_endpoints e on e.tenant_id=d.tenant_id and e.id=d.endpoint_id
       left join integration.notification_provider_accounts a on a.tenant_id=e.tenant_id and a.id=e.provider_account_id
       left join identity.users u on u.tenant_id=i.tenant_id and u.id=i.recipient_user_id
       left join notifications.templates t on t.tenant_id=i.tenant_id and t.id=i.template_id
       left join notifications.trigger_rules tr on tr.tenant_id=i.tenant_id and tr.id=i.trigger_rule_id
       left join notifications.tenant_runtime_settings r on r.tenant_id=d.tenant_id
       left join notifications.user_preferences p on p.tenant_id=i.tenant_id and p.user_id=i.recipient_user_id
         and p.category=t.category and p.channel='PUSH'
       where d.tenant_id=$1 and d.id=$2`,
      [job.tenantId, job.deliveryId],
    );
    const row = result.rows[0];
    if (!row || row.live_lease !== true) return { outcome: 'STALE' };
    if (row.scenario_marked) {
      return {
        outcome:
          typeof row.scenario_run_id === 'string' && row.scenario_run_id.length > 0
            ? 'SCENARIO'
            : 'STALE',
      };
    }
    const ruleAllowed =
      row.trigger_rule_id === null
        ? row.category === 'ADMIN_MESSAGE'
        : row.rule_active === true && typeof row.mandatory === 'boolean';
    const requestEligible = await friendRequestPushEligible(
      client,
      job.tenantId,
      job.intentId,
      row.source_event_type,
    );
    let reason =
      row.provider_account_id !== job.providerAccountId ||
      row.endpoint_user_id !== row.recipient_user_id ||
      row.endpoint_status !== 'ACTIVE' ||
      row.endpoint_channel !== 'PUSH' ||
      row.provider !== options.provider ||
      row.platform !==
        (options.provider === 'FCM' ? 'ANDROID' : options.provider === 'APNS' ? 'IOS' : 'WEB') ||
      row.provider_channel !== 'PUSH' ||
      row.app_id !== options.appId ||
      row.environment !== options.environment ||
      row.provider_status !== 'ACTIVE' ||
      row.user_status !== 'ACTIVE' ||
      (options.credentialRef !== undefined && row.credential_ref !== options.credentialRef) ||
      (station &&
        (row.category !== 'MESSAGING' ||
          row.mandatory !== false ||
          row.trigger_rule_id === null)) ||
      !requestEligible ||
      (row.category === 'GAME_RESULT' && row.game_result_eligible !== true) ||
      row.runtime_enabled !== true ||
      row.template_active !== true ||
      !ruleAllowed
        ? `${options.provider}_DELIVERY_NOT_ELIGIBLE`
        : null;
    if (!reason && !(row.trigger_rule_id !== null && row.mandatory === true)) {
      if (row.preference_enabled === false) reason = 'OPTED_OUT';
      else if (
        row.quiet_from &&
        row.quiet_until &&
        row.timezone &&
        quietHoursActive({
          now: row.database_now,
          quietFrom: row.quiet_from,
          quietUntil: row.quiet_until,
          timezone: row.timezone,
        })
      )
        reason = 'QUIET_HOURS';
    }
    if (reason) {
      await client.query(
        `update notifications.deliveries set state='SUPPRESSED',attempt_count=attempt_count-1,
         lease_expires_at=null,completed_at=clock_timestamp(),last_error_code=$3,updated_at=clock_timestamp()
         where tenant_id=$1 and id=$2`,
        [job.tenantId, job.deliveryId, reason],
      );
      // Delivery -> endpoint -> intent. Sibling states must be read after intent lock acquisition.
      await client.query(
        'select id from notifications.intents where tenant_id=$1 and id=$2 for update',
        [job.tenantId, job.intentId],
      );
      const states = await client.query<{ state: string }>(
        'select state from notifications.deliveries where tenant_id=$1 and intent_id=$2',
        [job.tenantId, job.intentId],
      );
      const resolved = resolveNotificationIntentState(states.rows.map((item) => item.state));
      await client.query(
        `update notifications.intents set state=$3,completed_at=case when $4 then coalesce(completed_at,clock_timestamp()) else null end where tenant_id=$1 and id=$2`,
        [job.tenantId, job.intentId, resolved.state, resolved.completed],
      );
      await client.query(
        `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
         values($1,'notifications.delivery.changed.v1',$2,$3,$4::jsonb)`,
        [
          job.tenantId,
          job.deliveryId,
          `ordinary-push-${job.deliveryId}`,
          JSON.stringify({ deliveryId: job.deliveryId, state: 'SUPPRESSED', errorCode: reason }),
        ],
      );
      return { outcome: 'SUPPRESSED' };
    }
    if (station) {
      if (!fresh?.()) return { outcome: 'STALE' };
      const marked = await client.query(
        `update notifications.deliveries set ${kind}_dispatch_started_at=clock_timestamp() where tenant_id=$1 and id=$2 and ${kind}_claim_generation=$3 and ${kind}_notification_context_id=$4 and state='${sending}' and ${kind}_dispatch_started_at is null and lease_expires_at>clock_timestamp() returning id`,
        [job.tenantId, job.deliveryId, station.generation, station.contextId],
      );
      if (marked.rowCount !== 1) return { outcome: 'STALE' };
    }
    return {
      outcome: 'SEND',
      endpoint: {
        ciphertext: row.address_ciphertext,
        encryptionKeyId: row.encryption_key_id,
        recipientUserId: row.recipient_user_id,
      },
    };
  });
}
