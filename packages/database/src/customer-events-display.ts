import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { current, eligible, lockTimeline, nextOrdinal } from './customer-events-common.js';

const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
const locale = z.enum(['ru-RU', 'en-US']);
const context = z.strictObject({
  tenant: uuid,
  station: uuid,
  actorId: uuid,
  customerId: uuid,
  sessionId: uuid,
});
const issueSchema = z.strictObject({
  decisionId: uuid,
  operationId: uuid,
  requestId: uuid,
  locale,
});
const signalSchema = z.strictObject({
  receiptId: uuid,
  templateCode: z.string().regex(/^[A-Z_]{1,64}$/),
  locale,
});
const denied = () => new Error('CUSTOMER_DISPLAY_DENIED');

const decision = `from integration.customer_events e
  join integration.customer_event_subjects s on (s.tenant_id,s.event_id)=(e.tenant_id,e.id)
  join identity.users a on a.tenant_id=e.tenant_id and a.id=e.actor_id and a.status='ACTIVE'
  ${eligible}
  and e.tenant_id=$1 and e.station_id=$2 and e.actor_id=$3 and e.requester_id=$4
  and e.event_type='DECISION' and s.user_id=$4 and s.participant='LOGIN_ACTOR'
  and e.received_at<=clock_timestamp()`;

async function audit(
  client: PoolClient,
  tenant: string,
  station: string,
  id: string,
  action: string,
) {
  await client.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
     values ($1,$2,'customer_event',$3,'success',gen_random_uuid(),$4)`,
    [tenant, action, id, { station }],
  );
}

// Only the authenticated decision producer calls issue. The UI can supply only the signal.
export function createCustomerDisplay(
  pool: Pool,
  scope: z.infer<typeof context> & { stillCurrent: () => Promise<boolean> },
) {
  const { stillCurrent, ...values } = scope;
  const parsed = context.safeParse(values);
  if (!parsed.success) throw denied();
  const { tenant, station, actorId, customerId, sessionId } = parsed.data;
  const digest = createHash('sha256')
    .update(
      JSON.stringify(['customer.display.v1', tenant, station, actorId, customerId, sessionId]),
    )
    .digest('hex');
  const args = [tenant, station, actorId, customerId, digest];
  const run = async <T>(callback: (client: PoolClient) => Promise<T>) => {
    if (!(await current(stillCurrent))) throw denied();
    return withTenantTransaction(pool, tenant, async (client) => {
      await lockTimeline(client, tenant);
      if (!(await current(stillCurrent))) throw denied();
      return callback(client);
    });
  };
  return {
    async issue(input: {
      decisionId: string;
      operationId: string;
      requestId: string;
      locale: 'ru-RU' | 'en-US';
    }) {
      const result = issueSchema.safeParse(input);
      if (!result.success) throw denied();
      const { decisionId, operationId, requestId, locale } = result.data;
      return run(async (client) => {
        const bind = [...args, decisionId, operationId, requestId, locale];
        const matched = `${decision} and e.id=$6 and e.operation_id=$7 and e.request_id=$8`;
        const created = await client.query(
          `with instant as (select date_trunc('milliseconds',clock_timestamp()) as at)
           insert into integration.customer_display_grants
           (tenant_id,station_id,decision_id,object_id,session_digest,locale,issued_at,expires_at)
           select e.tenant_id,e.station_id,e.id,e.object_id,$5,$9,(select at from instant),
             (select at from instant)+interval '15 minutes' ${matched}
           on conflict do nothing`,
          bind,
        );
        const receipt = await client.query<{
          receiptId: string;
          templateCode: string;
          locale: 'ru-RU' | 'en-US';
          expiresAt: string;
        }>(
          `with known as (select e.id,e.code ${matched})
           select g.receipt_id as "receiptId",k.code as "templateCode",g.locale,
           to_char(g.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "expiresAt"
           from known k join integration.customer_display_grants g on g.tenant_id=$1 and g.decision_id=k.id
           where g.station_id=$2 and g.session_digest=$5 and g.locale=$9 and g.expires_at>clock_timestamp()`,
          bind,
        );
        if (!receipt.rows[0]) throw denied();
        if (created.rowCount)
          await audit(client, tenant, station, decisionId, 'customer.display.issued');
        return receipt.rows[0];
      });
    },
    async confirm(input: { receiptId: string; templateCode: string; locale: string }) {
      const result = signalSchema.safeParse(input);
      if (!result.success) throw denied();
      const { receiptId, templateCode, locale } = result.data;
      return run(async (client) => {
        const bind = [...args, receiptId, templateCode, locale];
        const match = `with known as (select e.id ${decision} and e.code=$7),
          valid as (select g.* from integration.customer_display_grants g join known k on k.id=g.decision_id
           where g.tenant_id=$1 and g.station_id=$2 and g.session_digest=$5 and g.receipt_id=$6 and g.locale=$8
             and g.issued_at<=clock_timestamp() and g.expires_at>clock_timestamp())`;
        const created = await client.query<{ id: string }>(
          `${match}
           insert into integration.customer_displays(tenant_id,station_id,decision_id,object_id,ordinal,locale,shown_at)
           select tenant_id,station_id,decision_id,object_id,${nextOrdinal},locale,clock_timestamp()
           from valid on conflict do nothing returning id`,
          bind,
        );
        const row = created.rows[0];
        if (row) {
          await audit(client, tenant, station, row.id, 'customer.display.shown');
          return { id: row.id, replayed: false };
        }
        const previous = await client.query<{ id: string }>(
          `${match} select d.id from valid g join integration.customer_displays d
           using(tenant_id,station_id,decision_id,object_id,locale)`,
          bind,
        );
        if (!previous.rows[0]) throw denied();
        return { id: previous.rows[0].id, replayed: true };
      });
    },
  };
}
