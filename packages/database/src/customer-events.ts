import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

import { current, eligible, lockTimeline, nextOrdinal } from './customer-events-common.js';
export { createCustomerDisplay } from './customer-events-display.js';
export {
  createCustomerIncidentBinder,
  listCustomerIncidents,
  listStationDiagnostics,
  recordCustomerGap,
} from './customer-events-diagnostics.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const timestamp = z.iso
  .datetime({ precision: 3 })
  .refine((value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const decisionCodes = {
  QUOTE: ['ACTIVE_SERVICES_LIMIT_REACHED', 'DISCOUNT_APPLIED'],
  BOOKING: ['BOOKED', 'CANCELLED', 'SLOT_TAKEN', 'INVALID_INPUT'],
  PAYMENT: ['PAID', 'BANK_DECLINED'],
};
const eventSchema = z.strictObject({
  schemaVersion: z.literal(1),
  eventId: id,
  source: z.enum(['NODE_RED', 'LK2_API', 'CUP', 'WORKER']),
  sourceEventId: id,
  tenantId: id,
  stationId: id,
  actorId: id,
  customerId: id,
  operationId: id,
  requestId: id,
  objectId: id,
  objectType: z.enum(['QUOTE', 'BOOKING', 'PAYMENT']),
  objectVersion: z.int().positive().max(2147483647),
  occurredAt: timestamp,
  receivedAt: timestamp,
  channel: z.enum(['LK1', 'WIDGET', 'LK2_WEB', 'IOS', 'ANDROID', 'CUP', 'WORKER']),
  appVersion: z.string().regex(/^(UNKNOWN|[0-9]{1,4}(\.[0-9]{1,4}){2})$/),
  eventType: z.enum(['ATTEMPT', 'FAILURE', 'DECISION']),
  code: z.string().max(64),
  ticketId: id.optional(),
  subjects: z
    .array(
      z.strictObject({
        sourceId: id,
        customerId: id,
        role: z.enum(['REQUESTER', 'PLAYER', 'PAYER']),
      }),
    )
    .min(1)
    .max(16),
});
type Fact = z.infer<typeof eventSchema>;

function parse(input: unknown): Fact {
  const result = eventSchema.safeParse(input);
  if (!result.success) throw new Error('CUSTOMER_EVENT_INVALID');
  const e = result.data;
  const validCode =
    e.eventType === 'ATTEMPT'
      ? e.code === 'STARTED'
      : e.eventType === 'FAILURE'
        ? ['TECHNICAL', 'OUTCOME_UNKNOWN'].includes(e.code)
        : decisionCodes[e.objectType].includes(e.code);
  const owners = e.subjects.filter((s) => s.role === 'REQUESTER');
  const key = (s: Fact['subjects'][number]) => s.customerId + ':' + s.role;
  if (
    !validCode ||
    (e.ticketId &&
      ![
        'TECHNICAL',
        'OUTCOME_UNKNOWN',
        'BANK_DECLINED',
        'INVALID_INPUT',
        'ACTIVE_SERVICES_LIMIT_REACHED',
        'SLOT_TAKEN',
      ].includes(e.code)) ||
    e.occurredAt > e.receivedAt ||
    owners.length !== 1 ||
    owners[0]?.customerId !== e.customerId ||
    new Set(e.subjects.map(key)).size !== e.subjects.length
  )
    throw new Error('CUSTOMER_EVENT_INVALID');
  e.subjects.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return e;
}

function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

// Bind the trusted producer's authorization to the whole normalized envelope.
export function hashCustomerEvent(input: unknown): string {
  return hash(parse(input));
}

interface EventAuthority {
  readonly tenant: string;
  readonly station: string;
  readonly source: Fact['source'];
  readonly authorize: (digest: string) => Promise<boolean>;
}

async function persist(client: PoolClient, e: Fact) {
  const { tenantId, stationId, operationId, actorId, customerId, objectType, objectId, subjects } =
    e;
  const context = [tenantId, stationId, operationId, actorId, customerId, objectType, objectId];
  const operationDigest = hash([...context, subjects]);
  const digest = hash({ ...e, receivedAt: undefined }); // Same delivery may be observed again later.
  const key = [tenantId, e.eventId, e.source, e.sourceEventId];
  const previous = await client.query<{ id: string; digest: string }>(
    `select id,digest from integration.customer_events where tenant_id=$1
      and (id=$2 or (source=$3 and source_event_id=$4))`,
    key,
  );
  if (previous.rows.length) {
    if (previous.rows.length !== 1 || previous.rows[0]?.digest !== digest)
      throw new Error('CUSTOMER_EVENT_CONFLICT');
    return { id: e.eventId, replayed: true };
  }
  const shown = await client.query(
    'select 1 from integration.customer_displays where tenant_id=$1 and id=$2',
    [tenantId, e.eventId],
  );
  if (shown.rowCount) throw new Error('CUSTOMER_EVENT_CONFLICT');
  const op = await client.query<{ operation_digest: string }>(
    'select operation_digest from integration.customer_events where tenant_id=$1 and operation_id=$2 limit 1',
    [tenantId, operationId],
  );
  if (op.rows.length && op.rows[0]?.operation_digest !== operationDigest)
    throw new Error('CUSTOMER_EVENT_CONFLICT');

  const inserted = await client.query(
    `insert into integration.customer_events
      (tenant_id,station_id,operation_id,actor_id,requester_id,object_type,object_id,id,source,source_event_id,
       request_id,object_version,occurred_at,received_at,channel,app_version,event_type,code,digest,operation_digest,schema_version,ordinal)
    select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,1,
       ${nextOrdinal}
    where exists (select 1 from identity.users where tenant_id=$1 and id=$4 and status='ACTIVE')
    on conflict do nothing`,
    [
      ...context,
      e.eventId,
      e.source,
      e.sourceEventId,
      e.requestId,
      e.objectVersion,
      e.occurredAt,
      e.receivedAt,
      e.channel,
      e.appVersion,
      e.eventType,
      e.code,
      digest,
      operationDigest,
    ],
  );
  if (!inserted.rowCount) throw new Error('CUSTOMER_EVENT_CONFLICT');

  const linked = await client.query(
    `insert into integration.customer_event_subjects
      (tenant_id,station_id,event_id,object_id,source_id,participant,user_id)
    select s.tenant_id,s.station_id,$3,s.object_id,s.source_id,s.participant,s.user_id
    from (select $1::uuid tenant_id,$2::uuid station_id,$4::uuid object_id, a.*
       from unnest($5::uuid[],$6::text[],$7::uuid[]) a(source_id,participant,user_id)) s
    ${eligible}`,
    [
      tenantId,
      stationId,
      e.eventId,
      objectId,
      subjects.map((s) => s.sourceId),
      subjects.map((s) => (s.role === 'REQUESTER' ? 'LOGIN_ACTOR' : s.role)),
      subjects.map((s) => s.customerId),
    ],
  );
  if (linked.rowCount !== subjects.length) throw new Error('CUSTOMER_EVENT_UNBOUND');
  if (e.ticketId) {
    const ticket = await client.query(
      `insert into integration.customer_incident_links (tenant_id,station_id,event_id,object_id,ticket_id)
       select $1,$2,$3,$4,t.id from support.tickets t
       where t.tenant_id=$1 and t.id=$5 and t.owner_user_id=$6 and not t.internal_only`,
      [tenantId, stationId, e.eventId, objectId, e.ticketId, customerId],
    );
    if (!ticket.rowCount) throw new Error('CUSTOMER_EVENT_UNBOUND');
  }
  await client.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
     values ($1,'customer.event.recorded','customer_event',$2,'success',$3,$4)`,
    [tenantId, e.eventId, e.requestId, { station: stationId, source: e.source }],
  );
  return { id: e.eventId, replayed: false };
}

// Internal service only. The authority is injected by the host, never read from a request.
export function createCustomerEventWriter(pool: Pool, authority: EventAuthority) {
  const { tenant, station, source, authorize } = authority;
  return async (input: unknown) => {
    const event = parse(input);
    const digest = hash(event);
    const allowed = () => current(() => authorize(digest));
    if (
      event.tenantId !== tenant ||
      event.stationId !== station ||
      event.source !== source ||
      !(await allowed())
    )
      throw new Error('CUSTOMER_EVENT_DENIED');
    return withTenantTransaction(pool, tenant, async (client) => {
      await lockTimeline(client, tenant);
      if (!(await allowed())) throw new Error('CUSTOMER_EVENT_DENIED');
      return persist(client, event);
    });
  };
}

export interface CustomerEventItem {
  id: string;
  operationId: string | null;
  occurredAt: string;
  code: string;
  channel: string;
  eventType: string;
  objectId: string;
  objectType: string;
  objectVersion: number;
  participant: string;
  requestId: string | null;
  receivedAt: string | null;
  appVersion: string | null;
  source: string | null;
  decisionId: string | null;
  locale: string | null;
  shown: boolean | null;
  retry: boolean;
  late: boolean;
  correction: boolean;
}
export interface CustomerEventPage {
  items: CustomerEventItem[];
  next: string | null;
}

const cursor = z.strictObject({
  scope: z.string().regex(/^[a-f0-9]{64}$/),
  at: timestamp,
  id,
  ceiling: id,
});
function decode(value: string, scope: string) {
  try {
    if (value.length <= 512 && /^[A-Za-z0-9_-]+$/.test(value)) {
      const buffer = Buffer.from(value, 'base64url');
      const parsed = cursor.safeParse(JSON.parse(buffer.toString()));
      if (buffer.toString('base64url') === value && parsed.success && parsed.data.scope === scope)
        return parsed.data;
    }
  } catch {
    /* No caller values in the error. */
  }
  throw new Error('CUSTOMER_EVENT_CURSOR_INVALID');
}

const filterTime = z.iso
  .datetime()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
      Number.isFinite(Date.parse(value)),
  );
export const customerEventFilters = z
  .strictObject({
    from: filterTime.optional(),
    to: filterTime.optional(),
    channel: eventSchema.shape.channel.optional(),
    objectType: eventSchema.shape.objectType.optional(),
    code: z
      .enum([
        'STARTED',
        'TECHNICAL',
        'OUTCOME_UNKNOWN',
        'ACTIVE_SERVICES_LIMIT_REACHED',
        'DISCOUNT_APPLIED',
        'BOOKED',
        'CANCELLED',
        'SLOT_TAKEN',
        'INVALID_INPUT',
        'PAID',
        'BANK_DECLINED',
      ])
      .optional(),
    operationId: id.optional(),
    eventId: id.optional(),
  })
  .refine((value) => !value.from || !value.to || Date.parse(value.from) < Date.parse(value.to));

// Called by the checked staff receiver in its tenant transaction. The cursor is not a permission.
export async function listCustomerEvents(
  client: PoolClient,
  tenant: string,
  station: string,
  userId: string,
  after?: string,
  filters?: unknown,
): Promise<CustomerEventPage> {
  const validated = customerEventFilters.safeParse(filters === undefined ? {} : filters);
  if (!validated.success) throw new Error('CUSTOMER_EVENT_FILTER_INVALID');
  const filter = validated.data;
  const scope = hash([tenant, station, userId, filter]);
  const page = after === undefined ? undefined : decode(after, scope);
  const result = await client.query<CustomerEventItem & { ceiling: string }>(
    `with visible as (
      select s.event_id, min(s.participant) participant
      from integration.customer_event_subjects s
      join integration.customer_events ev on (ev.tenant_id,ev.id)=(s.tenant_id,s.event_id)
      ${eligible}
      and s.tenant_id=$1 and s.station_id=$2 and s.user_id=$3
      and ((s.participant='LOGIN_ACTOR' and ev.requester_id=s.user_id)
        or (ev.event_type='DECISION' and ((s.participant='PLAYER' and ev.object_type='BOOKING')
         or (s.participant='PAYER' and ev.object_type='PAYMENT'))))
      group by s.event_id

    ), facts as (
      select e.id,e.operation_id,e.occurred_at,e.received_at,e.ordinal,e.request_id,e.event_type,e.code,
      e.object_id,e.object_type,e.object_version,e.channel,e.app_version,e.source,v.participant,
      d.id as shown_id,d.ordinal as shown_ordinal,d.shown_at,d.locale
      from visible v join integration.customer_events e on e.id=v.event_id and e.tenant_id=$1 and e.station_id=$2
      left join integration.customer_displays d on d.tenant_id=e.tenant_id and d.decision_id=e.id
        and v.participant='LOGIN_ACTOR'
    ), stream as (
      select f.*,f.id as step_id,f.ordinal as seq,f.occurred_at as at,f.received_at as received,f.event_type as kind from facts f
      union all
      select f.*,f.shown_id,f.shown_ordinal,f.shown_at,f.shown_at,'SHOWN' from facts f where f.shown_id is not null
    ), upper_bound as (
      select step_id,seq from stream where $4::uuid is null or step_id=$4 order by seq desc limit 1
    ), steps as (
      select t.*,b.step_id as ceiling,b.seq as cutoff,
      min(case when t.kind='DECISION' then t.object_version end) over op as first_version,
      first_value(t.request_id) over(partition by t.operation_id
        order by (t.kind='ATTEMPT') desc,t.at,t.step_id) as first_request,
      bool_or(t.kind='ATTEMPT') over(partition by t.operation_id,t.request_id) as has_attempt,
      min(t.received) over(partition by t.operation_id order by t.at desc,t.step_id desc
        rows between unbounded preceding and 1 preceding) as prior_received
      from stream t cross join upper_bound b where t.seq<=b.seq
      window op as (partition by t.operation_id)
    )
    select step_id as id, case when participant='LOGIN_ACTOR' then operation_id end as "operationId",
      to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
      code,case when participant='LOGIN_ACTOR' then channel else 'HIDDEN' end as channel,
      kind as "eventType",object_id as "objectId",object_type as "objectType",
      object_version as "objectVersion",participant,ceiling,
      case when participant='LOGIN_ACTOR' then request_id end as "requestId",
      case when participant='LOGIN_ACTOR' then to_char(received at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as "receivedAt",
      case when participant='LOGIN_ACTOR' then app_version end as "appVersion",
      case when participant='LOGIN_ACTOR' then case when kind='SHOWN' then 'DISPLAY' else source end end as source,
      case when kind='SHOWN' then id end as "decisionId",
      case when kind='SHOWN' then locale end as locale,
      case when participant='LOGIN_ACTOR' and kind in ('DECISION','SHOWN') then coalesce(shown_ordinal<=cutoff,false) end as shown,
      participant='LOGIN_ACTOR' and has_attempt and request_id<>first_request as retry,
      participant='LOGIN_ACTOR' and coalesce(received>prior_received,false) as late,
      participant='LOGIN_ACTOR' and kind='DECISION' and object_version>first_version as correction
    from steps
    where ($5::timestamptz is null or (at,step_id)<($5,$6::uuid))
    and ($7::timestamptz is null or at>=$7) and ($8::timestamptz is null or at<$8)
    and ($9::text is null or (participant='LOGIN_ACTOR' and channel=$9))
    and ($10::text is null or object_type=$10) and ($11::text is null or code=$11)
    and ($12::uuid is null or (participant='LOGIN_ACTOR' and operation_id=$12))
    and ($13::uuid is null or step_id=$13)
    order by at desc,step_id desc limit 51`,
    [
      tenant,
      station,
      userId,
      page?.ceiling ?? null,
      page?.at ?? null,
      page?.id ?? null,
      filter.from ?? null,
      filter.to ?? null,
      filter.channel ?? null,
      filter.objectType ?? null,
      filter.code ?? null,
      filter.operationId ?? null,
      filter.eventId ?? null,
    ],
  );
  // We issue a cursor only when another row was visible. A disappeared watermark
  // or revoked remainder is a stale page, not an ordinary end of history.
  if (page && !result.rows.length) throw new Error('CUSTOMER_EVENT_CURSOR_INVALID');
  const last = result.rows[49];
  const next =
    last && result.rows.length > 50
      ? Buffer.from(
          JSON.stringify({ scope, at: last.occurredAt, id: last.id, ceiling: last.ceiling }),
        ).toString('base64url')
      : null;
  const items = result.rows.slice(0, 50).map((row) => ({
    id: row.id,
    operationId: row.operationId,
    occurredAt: row.occurredAt,
    code: row.code,
    channel: row.channel,
    eventType: row.eventType,
    objectId: row.objectId,
    objectType: row.objectType,
    objectVersion: row.objectVersion,
    participant: row.participant,
    requestId: row.requestId,
    receivedAt: row.receivedAt,
    source: row.source,
    appVersion: row.appVersion,
    decisionId: row.decisionId,
    locale: row.locale,
    shown: row.shown,
    retry: row.retry,
    late: row.late,
    correction: row.correction,
  }));
  return { items, next };
}
