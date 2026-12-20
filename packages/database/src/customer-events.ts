import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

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

// Current, unambiguous membership from CL-01, including the participant on this exact object.
// No inference from account, phone, shared game, or the actor paying on behalf of another player.
const eligible = `
  join integration.customer_facts f on (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant,f.candidate_id)
    = (s.tenant_id,s.station_id,s.source_id,s.object_id,s.participant,s.user_id)
  join integration.customer_links l on (l.tenant_id,l.station_id,l.source_id,l.user_id)
    = (s.tenant_id,s.station_id,s.source_id,s.user_id) and l.state='LINKED'
  join identity.users u on u.tenant_id=s.tenant_id and u.id=s.user_id and u.status='ACTIVE'
  where not exists (select 1 from integration.customer_facts other
    where (other.tenant_id,other.station_id,other.source_id,other.object_id,other.participant)
      = (s.tenant_id,s.station_id,s.source_id,s.object_id,s.participant)
      and other.candidate_id<>s.user_id)`;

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
       (select coalesce(max(ordinal),0)+1 from integration.customer_events where tenant_id=$1 and station_id=$2)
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
    const allowed = async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), 1500);
        });
        return (await Promise.race([authorize(digest), deadline])) === true;
      } catch {
        return false;
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    };
    if (
      event.tenantId !== tenant ||
      event.stationId !== station ||
      event.source !== source ||
      !(await allowed())
    )
      throw new Error('CUSTOMER_EVENT_DENIED');
    return withTenantTransaction(pool, tenant, async (client) => {
      // Serialize one tenant's writers through commit, including dedupe and the pagination watermark.
      await client.query("set local lock_timeout='2s'");
      await client.query(
        "select pg_advisory_xact_lock(hashtextextended('customer-event:' || $1::uuid::text,0))",
        [tenant],
      );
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

// Called by the checked staff receiver in its tenant transaction. The cursor is not a permission.
export async function listCustomerEvents(
  client: PoolClient,
  tenant: string,
  station: string,
  userId: string,
  after?: string,
): Promise<CustomerEventPage> {
  const scope = hash([tenant, station, userId]);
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
    ), upper_bound as (
      select e.id,e.ordinal from integration.customer_events e join visible v on v.event_id=e.id
      where e.tenant_id=$1 and e.station_id=$2 and ($4::uuid is null or e.id=$4)
      order by e.ordinal desc limit 1
    )
    select e.id, case when v.participant='LOGIN_ACTOR' then e.operation_id end as "operationId",
      to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
      e.code,case when v.participant='LOGIN_ACTOR' then e.channel else 'HIDDEN' end as channel,
      e.event_type as "eventType",e.object_id as "objectId",e.object_type as "objectType",
      e.object_version as "objectVersion",v.participant,b.id as ceiling
    from visible v join integration.customer_events e on v.event_id=e.id cross join upper_bound b
    where e.tenant_id=$1 and e.station_id=$2 and e.ordinal<=b.ordinal
    and ($5::timestamptz is null or (e.occurred_at,e.id)<($5,$6::uuid))
    order by e.occurred_at desc,e.id desc limit 51`,
    [tenant, station, userId, page?.ceiling ?? null, page?.at ?? null, page?.id ?? null],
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
  }));
  return { items, next };
}
