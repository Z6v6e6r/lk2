import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { current } from './customer-events-common.js';
import { withTenantTransaction } from './connection.js';
import {
  createCustomerEventWriter,
  hashCustomerEvent,
  recordCustomerGap,
  createCustomerDisplay,
} from './customer-events.js';

interface Actor {
  tenantId: string;
  userId: string;
  sessionId: string;
  stillCurrent: () => Promise<boolean>;
  channel: 'IOS' | 'ANDROID' | 'LK2_WEB';
}
function eventId(id: string, kind: string) {
  const hex = createHash('sha256')
    .update('customer.monthly.v1/' + id + '/' + kind)
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    'b' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

// Reconstruct the original dispatch from the durable journal, never a new purchase on read or retry.
// No access to provider credentials, receipt JSON, pricing, launch codes or consent is required.
export function createCustomerPurchaseObserver(
  pool: Pool,
  scope: { tenant: string; station: string },
) {
  const { tenant, station } = scope;
  async function observe(actor: Actor, operationId: string) {
    const { userId, sessionId, channel, stillCurrent } = actor;
    if (actor.tenantId !== tenant || !(await current(stillCurrent))) return;
    const row = await withTenantTransaction(
      pool,
      tenant,
      async (db) =>
        (
          await db.query<{
            dispatch: Date;
            updated: Date;
            state: string;
            source: string | null;
            existing: string | null;
          }>(
            `select a.dispatch_started_at dispatch,a.updated_at updated,a.state,
 (select case when count(*)=1 then min(f.source_id::text) end
 from integration.customer_facts f join integration.customer_links l using(tenant_id,station_id,source_id)
 where f.tenant_id=a.tenant_id and f.station_id=$2 and f.object_id=a.id and f.participant='LOGIN_ACTOR'
 and f.candidate_id=a.actor_user_id and l.user_id=f.candidate_id and l.state='LINKED'
 and not exists(select 1 from integration.customer_facts x where
 (x.tenant_id,x.station_id,x.source_id,x.object_id,x.participant)=(f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant)
 and x.candidate_id<>f.candidate_id)) as source,
 (select channel from integration.customer_events where tenant_id=$1 and station_id=$2 and id=$6) as existing
 from commerce.monthly_purchase_attempts a where a.tenant_id=$1 and a.id=$3 and a.actor_user_id=$4
 and a.originating_session_id=$5 and a.dispatch_started_at is not null`,
            [tenant, station, operationId, userId, sessionId, eventId(operationId, 'STARTED')],
          )
        ).rows[0],
    );
    if (!row || !(await current(stillCurrent))) return;
    const sourceId = row.source;
    if (!sourceId) {
      await recordCustomerGap(pool, {
        tenant,
        station,
        channel,
        source: 'LK2_API',
        category: 'UNBOUND',
        sourceEventId: eventId(operationId, 'unbound'),
      });
      return;
    }
    const requestId = eventId(operationId, 'request');
    const record = async (code: 'STARTED' | 'PAID' | 'OUTCOME_UNKNOWN', time: Date) => {
      const id = eventId(operationId, code);
      const fact = {
        schemaVersion: 1,
        source: 'LK2_API',
        eventId: id,
        sourceEventId: id,
        tenantId: tenant,
        stationId: station,
        actorId: userId,
        customerId: userId,
        operationId,
        requestId,
        objectId: operationId,
        objectType: 'PAYMENT',
        objectVersion: 1,
        occurredAt: time.toISOString(),
        receivedAt: new Date().toISOString(),
        channel: row.existing ?? channel,
        appVersion: 'UNKNOWN',
        eventType: code === 'STARTED' ? 'ATTEMPT' : code === 'PAID' ? 'DECISION' : 'FAILURE',
        code,
        subjects: [{ sourceId, customerId: userId, role: 'REQUESTER' }],
      };
      const digest = hashCustomerEvent(fact);
      await createCustomerEventWriter(pool, {
        tenant,
        station,
        source: 'LK2_API',
        authorize: async (d) => d === digest && (await stillCurrent()),
      })(fact);
      return id;
    };
    await record('STARTED', row.dispatch);
    if (row.state === 'UNKNOWN' || row.state === 'DISPATCH_STARTED')
      await record('OUTCOME_UNKNOWN', row.dispatch);
    if (row.state !== 'PAID') return;
    return { decisionId: await record('PAID', row.updated), operationId, requestId };
  }
  function display(actor: Actor) {
    if (actor.tenantId !== tenant) throw new Error('CUSTOMER_DISPLAY_DENIED');
    return createCustomerDisplay(pool, {
      tenant,
      station,
      actorId: actor.userId,
      customerId: actor.userId,
      sessionId: actor.sessionId,
      stillCurrent: actor.stillCurrent,
    });
  }
  return {
    observe,
    async issue(actor: Actor, id: string) {
      const decision = await observe(actor, id);
      if (!decision) throw new Error('CUSTOMER_DISPLAY_DENIED');
      return display(actor).issue({ ...decision, locale: 'ru-RU' });
    },
    async confirm(
      actor: Actor,
      input: { receiptId: string; templateCode: string; locale: string },
    ) {
      return display(actor).confirm(input);
    },
  };
}
