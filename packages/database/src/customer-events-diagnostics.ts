import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { current, eligible, lockTimeline } from './customer-events-common.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const gap = z.strictObject({
  tenant: id,
  station: id,
  source: z.enum(['NODE_RED', 'LK2_API', 'CUP', 'WORKER']),
  channel: z.enum(['LK1', 'WIDGET', 'LK2_WEB', 'IOS', 'ANDROID', 'CUP', 'WORKER']),
  appVersion: z
    .string()
    .regex(/^(UNKNOWN|[0-9]{1,4}(\.[0-9]{1,4}){2})$/)
    .default('UNKNOWN'),
  category: z.enum(['UNBOUND', 'DROPPED', 'TECHNICAL', 'OUTCOME_UNKNOWN']),
  sourceEventId: id.optional(),
});

// Server telemetry only. A producer can supply a stable delivery ID, never a profile or payload.
export async function recordCustomerGap(
  pool: Pool,
  scope: {
    tenant: string;
    station: string;
    channel: string;
    source: string;
    category: string;
    appVersion?: string;
    sourceEventId?: string;
  },
) {
  const validated = gap.safeParse(scope);
  if (!validated.success) throw new Error('CUSTOMER_GAP_INVALID');
  const {
    tenant,
    station,
    source,
    channel,
    appVersion,
    category,
    sourceEventId = randomUUID(),
  } = validated.data;
  const args = [tenant, station, source, sourceEventId, channel, appVersion, category];
  return withTenantTransaction(pool, tenant, async (client) => {
    await client.query("set local statement_timeout='5s'");
    const row = await client.query(
      `insert into integration.customer_diagnostic_gaps
       (tenant_id,station_id,source,source_event_id,channel,app_version,reason)
       values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
      args,
    );
    if (!row.rowCount) {
      const match = await client.query(
        `select 1 from integration.customer_diagnostic_gaps
         where tenant_id=$1 and station_id=$2 and source=$3 and source_event_id=$4
           and channel=$5 and app_version=$6 and reason=$7`,
        args,
      );
      if (!match.rowCount) throw new Error('CUSTOMER_GAP_CONFLICT');
    }
    return { id: sourceEventId, replayed: !row.rowCount };
  });
}

const ticketLink = z.strictObject({ eventId: id, ticketId: id });
type TicketLink = z.infer<typeof ticketLink>;

// A ticket may be opened after the failed operation. The support adapter checks the
// employee's rights to this ticket and event on both sides of the lock.
export function createCustomerIncidentBinder(
  pool: Pool,
  scope: {
    tenant: string;
    station: string;
    customerId: string;
    stillCurrent: (link: Readonly<TicketLink>) => Promise<boolean>;
  },
) {
  const { tenant, station, customerId, stillCurrent } = scope;
  return async (input: TicketLink) => {
    const parsed = ticketLink.safeParse(input);
    if (
      !parsed.success ||
      ![tenant, station, customerId].every((value) => id.safeParse(value).success)
    )
      throw new Error('CUSTOMER_INCIDENT_DENIED');
    const link = Object.freeze(parsed.data);
    const authorized = () => current(() => stillCurrent(link));
    if (!(await authorized())) throw new Error('CUSTOMER_INCIDENT_DENIED');
    return withTenantTransaction(pool, tenant, async (client) => {
      await lockTimeline(client, tenant);
      if (!(await authorized())) throw new Error('CUSTOMER_INCIDENT_DENIED');
      const matched = await client.query<{ object_id: string; ticket_id: string | null }>(
        `select e.object_id,i.ticket_id from integration.customer_event_subjects s
         join integration.customer_events e on e.tenant_id=s.tenant_id and e.id=s.event_id
         join support.tickets t on t.tenant_id=e.tenant_id and t.owner_user_id=e.requester_id and t.id=$5 and not t.internal_only
         left join integration.customer_incident_links i on i.tenant_id=e.tenant_id and i.event_id=e.id
         ${eligible}
         and s.tenant_id=$1 and s.station_id=$2 and s.user_id=$3 and s.event_id=$4
         and s.participant='LOGIN_ACTOR' and s.user_id=e.requester_id
         and e.code in ('TECHNICAL','OUTCOME_UNKNOWN','ACTIVE_SERVICES_LIMIT_REACHED','BANK_DECLINED','SLOT_TAKEN','INVALID_INPUT')`,
        [tenant, station, customerId, link.eventId, link.ticketId],
      );
      const row = matched.rows[0];
      if (!row || (row.ticket_id && row.ticket_id !== link.ticketId))
        throw new Error('CUSTOMER_INCIDENT_DENIED');
      if (row.ticket_id) return { eventId: link.eventId, replayed: true };
      await client.query(
        'insert into integration.customer_incident_links(tenant_id,station_id,event_id,object_id,ticket_id) values ($1,$2,$3,$4,$5)',
        [tenant, station, link.eventId, row.object_id, link.ticketId],
      );
      await client.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
        values ($1,'customer.incident.linked','customer_event',$2,'success',gen_random_uuid(),$3)`,
        [tenant, link.eventId, { station, ticket: link.ticketId }],
      );
      return { eventId: link.eventId, replayed: false };
    });
  };
}

export interface Coverage {
  operations: number;
  attempts: number;
  decisions: number;
  shown: number;
  missingDecision: number;
  missingAttempt: number;
  missingDisplay: number;
}
export interface Incident {
  operationId: string;
  eventId: string;
  code: string;
  category: string;
  owner: string;
  occurredAt: string;
  attempts: number;
  recovered: boolean;
  objectType: string;
  objectId: string;
  ticketId: string | null;
}

// Only the login role owns incident details. Group on the operation, never on a retry
// or a ticket. The latest authoritative object version wins over a late delivery.
function operations(stationReport: boolean) {
  return `with facts as (
    select e.operation_id,e.requester_id,e.event_type,e.id,e.code,e.object_id,e.object_type,e.object_version,
      e.occurred_at,e.received_at,e.ordinal,d.id is not null as shown,
      ${stationReport ? 'null::uuid' : 'i.ticket_id'} as ticket_id,
      e.code in ('TECHNICAL','OUTCOME_UNKNOWN','ACTIVE_SERVICES_LIMIT_REACHED','BANK_DECLINED','SLOT_TAKEN','INVALID_INPUT') as failure
    from integration.customer_event_subjects s
    join integration.customer_events e on e.tenant_id=s.tenant_id and e.id=s.event_id
    left join integration.customer_displays d on d.tenant_id=e.tenant_id and d.decision_id=e.id
    ${stationReport ? '' : 'left join integration.customer_incident_links i on i.tenant_id=e.tenant_id and i.event_id=e.id'}
    ${eligible}
    and s.tenant_id=$1 and s.station_id=$2 and s.participant='LOGIN_ACTOR' and s.user_id=e.requester_id
    ${stationReport ? '' : 'and s.user_id=$3'}
  ), summary as (
    select operation_id,requester_id,
      count(*) filter(where event_type='ATTEMPT')::int as attempts,
      count(*) filter(where event_type='DECISION')::int as decisions,
      count(*) filter(where shown)::int as shown,
      count(*) filter(where event_type='DECISION' and not shown)::int as missing_display,
      bool_or(code='TECHNICAL') as technical,
      bool_or(failure) as incident,
      (array_agg(ticket_id order by occurred_at desc,ordinal desc) filter(where ticket_id is not null))[1] as ticket_id,
      (array_agg(code order by object_version desc) filter(where event_type='DECISION'))[1] as result,
      (array_agg(occurred_at order by object_version desc) filter(where event_type='DECISION'))[1] as resolved_at,
      max(occurred_at) filter(where failure) as failed_at
    from facts group by operation_id,requester_id
    ${stationReport ? "having max(received_at)>=current_timestamp-interval '24 hours' and max(received_at)<=current_timestamp" : ''}
  ), outcomes as (
    select *,coalesce(incident and result in ('PAID','BOOKED','DISCOUNT_APPLIED') and resolved_at>=failed_at,false) recovered
    from summary
  )`;
}
const coverage = `count(*)::int as operations,
 coalesce(sum(attempts),0)::int as attempts,coalesce(sum(decisions),0)::int as decisions,
 coalesce(sum(shown),0)::int as shown,
 count(*) filter(where decisions=0)::int as "missingDecision",
 count(*) filter(where attempts=0)::int as "missingAttempt",
 coalesce(sum(missing_display),0)::int as "missingDisplay"`;

export async function listCustomerIncidents(
  client: PoolClient,
  tenant: string,
  station: string,
  userId: string,
) {
  const result = await client.query<{ items: Incident[]; total: number; coverage: Coverage }>(
    `${operations(false)}, recent as (
       select distinct on (operation_id) * from facts where failure
       order by operation_id,occurred_at desc,ordinal desc
     ), page as (
       select f.operation_id as "operationId",f.id as "eventId",f.code,
         case f.code when 'TECHNICAL' then 'TECHNICAL' when 'OUTCOME_UNKNOWN' then 'UNKNOWN'
           when 'BANK_DECLINED' then 'BANK' when 'ACTIVE_SERVICES_LIMIT_REACHED' then 'LIMIT'
           when 'INVALID_INPUT' then 'INPUT' else 'CONFLICT' end as category,
         case when f.code='TECHNICAL' then 'ENGINEERING' when f.code='BANK_DECLINED'
           or (f.code='OUTCOME_UNKNOWN' and f.object_type='PAYMENT') then 'PAYMENTS'
           when f.code='SLOT_TAKEN' then 'OPERATIONS' else 'SUPPORT' end as owner,
         to_char(f.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
         a.attempts,a.recovered,f.object_type as "objectType",f.object_id as "objectId",a.ticket_id as "ticketId"
       from recent f join outcomes a using(operation_id)
       order by f.occurred_at desc,f.id desc limit 50
     )
     select coalesce((select json_agg(page order by "occurredAt" desc,"eventId" desc) from page),'[]') as items,
       (select count(*)::int from recent) as total,
       (select row_to_json(stats) from (select ${coverage} from outcomes) stats) as coverage`,
    [tenant, station, userId],
  );
  return result.rows[0]!;
}

export interface StationDiagnostics extends Coverage {
  items: { channel: string; source: string; appVersion: string; category: string; count: number }[];
  affectedCustomers: number;
  technicalOperations: number;
  recovered: number;
}
// Separate station permission required. Do not mix this aggregate into a customer response.
export async function listStationDiagnostics(client: PoolClient, tenant: string, station: string) {
  const result = await client.query<StationDiagnostics>(
    `${operations(true)}, gaps as (
      select channel,source,app_version as "appVersion",reason as category,count(*)::int as count
      from integration.customer_diagnostic_gaps where tenant_id=$1 and station_id=$2
      and observed_at>=current_timestamp-interval '24 hours' and observed_at<=current_timestamp
      group by channel,source,app_version,reason order by count desc,channel,source,app_version,reason limit 100
    )
    select ${coverage},count(distinct requester_id) filter(where incident)::int as "affectedCustomers",
      count(*) filter(where technical)::int as "technicalOperations",
      count(*) filter(where recovered)::int as recovered,
      coalesce((select json_agg(gaps order by count desc,channel,source,"appVersion",category) from gaps),'[]') as items
    from outcomes`,
    [tenant, station],
  );
  return result.rows[0]!;
}
