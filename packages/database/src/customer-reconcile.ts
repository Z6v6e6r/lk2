import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { createCustomerCardWriter, hashCustomerCardFact } from './customer-card.js';
import { current } from './customer-events-common.js';
import {
  createCustomerEventWriter,
  hashCustomerEvent,
  recordCustomerGap,
} from './customer-events.js';

interface Binding {
  participant: 'PLAYER' | 'LOGIN_ACTOR';
  source_id: string;
  user_id: string;
}
interface Observation {
  kind: 'LEVEL' | 'TICKET' | 'BOOKING';
  owner: string | null;
  revision: string;
  status: string;
  occurred: Date | null;
  checked: Date;
  source_event: string | null;
}

// Deterministic UUIDv8 names for derived worker observations, not authentication tokens.
function key(...parts: string[]) {
  const h = createHash('sha256')
    .update(JSON.stringify(['customer.reconcile.v1', ...parts]))
    .digest('hex');
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    '8' + h.slice(13, 16),
    'a' + h.slice(17, 20),
    h.slice(20, 32),
  ].join('-');
}

// Caller owns the trusted station/object mapping. Each projection commits independently;
// a redelivery resumes the missing part without rewriting the authoritative record.
export async function reconcileCustomerObject(
  pool: Pool,
  input: {
    tenant: string;
    station: string;
    objectId: string;
    stillCurrent: () => Promise<boolean>;
  },
) {
  const { tenant, station, objectId, stillCurrent } = input;
  const uuid = z.uuid().regex(/^[0-9a-f-]+$/);
  const check = async () => {
    if (!(await current(stillCurrent))) throw new Error('CUSTOMER_RECONCILE_DENIED');
  };
  if (![tenant, station, objectId].every((value) => uuid.safeParse(value).success))
    throw new Error('CUSTOMER_RECONCILE_DENIED');
  await check();
  const { facts, observations } = await withTenantTransaction(
    pool,
    tenant,
    async (client) => {
      await client.query("set local statement_timeout='5s'");
      const facts = await client.query<Binding>(
        `select f.participant,f.source_id,l.user_id from integration.customer_facts f
       join integration.customer_links l using(tenant_id,station_id,source_id)
       join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
       where f.tenant_id=$1 and f.station_id=$2 and f.object_id=$3 and l.state='LINKED'
         and u.status='ACTIVE' and f.candidate_id=l.user_id and f.participant in ('LOGIN_ACTOR','PLAYER')
         and not exists(select 1 from integration.customer_facts x
           where (x.tenant_id,x.station_id,x.object_id,x.participant)=(f.tenant_id,f.station_id,f.object_id,f.participant)
             and x.candidate_id<>f.candidate_id)
       limit 3`,
        [tenant, station, objectId],
      );
      // The reminder recipient list is intentionally not read. Two reminder kinds
      // must describe the same lifecycle event. A later reminder can touch updated_at
      // without changing the revision, so preserve the first projection timestamp.
      const observations = await client.query<Observation>(
        `select 'LEVEL' kind,user_id as owner,'1' as revision,level_label as status,
         changed_at as occurred,recorded_at as checked,null::uuid as source_event
       from profile.level_history where tenant_id=$1 and id=$3
       union all
       select 'TICKET',owner_user_id,version::text,status,created_at,updated_at,null::uuid
       from support.tickets where tenant_id=$1 and id=$3 and not internal_only
       union all
       select distinct 'BOOKING',null::uuid,b.lifecycle_revision::text,b.lifecycle_event_type,
         s.starts_at,coalesce(
           (select e.occurred_at from integration.customer_events e
             where e.tenant_id=b.tenant_id and e.station_id=$2 and e.object_id=b.booking_id
               and e.source='WORKER' and e.source_event_id=s.source_event_id),
           (select min(c.checked_at) from integration.customer_card_facts c
             where c.tenant_id=b.tenant_id and c.station_id=$2 and c.object_id=b.booking_id
               and c.kind='BOOKING' and c.origin='LK2' and c.channel='WORKER' and c.revision=b.lifecycle_revision),
           b.updated_at),case when s.lifecycle_revision=b.lifecycle_revision
           and s.lifecycle_event_type=b.lifecycle_event_type then s.source_event_id end
       from notifications.booking_notification_projection_fences b
       left join notifications.booking_reminder_schedules s
         on s.tenant_id=b.tenant_id and s.booking_id=b.booking_id
       where b.tenant_id=$1 and b.booking_id=$3`,
        [tenant, station, objectId],
      );
      return { facts: facts.rows, observations: observations.rows };
    },
    'read-snapshot',
  );
  await check();
  const counts = { cards: 0, events: 0, gaps: 0, replayed: 0 };
  const add = (kind: 'cards' | 'events' | 'gaps', result: { replayed: boolean }) => {
    if (result.replayed) counts.replayed++;
    else counts[kind]++;
  };
  const gap = async (reason: string, revision: string, category = 'UNBOUND') => {
    await check();
    add(
      'gaps',
      await recordCustomerGap(pool, {
        tenant,
        station,
        source: 'WORKER',
        channel: 'WORKER',
        category,
        sourceEventId: key(tenant, station, objectId, reason, revision),
      }),
    );
    return counts;
  };
  if (!observations.length) return counts;
  const observation = observations[0]!;
  const { kind, owner, status, occurred, checked, source_event } = observation;
  const revision = Number(observation.revision);
  if (
    observations.length !== 1 ||
    facts.length > 2 ||
    !occurred ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    revision > 2147483647 ||
    (kind === 'BOOKING' && !source_event)
  )
    return gap('SOURCE', observation.revision, 'DROPPED');
  const unique = (role: Binding['participant']) => {
    const candidates = facts.filter((f) => f.participant === role);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const participant = kind === 'TICKET' ? 'LOGIN_ACTOR' : 'PLAYER';
  const binding = unique(participant);
  const cancelled = status === 'booking.cancelled.v1';
  const authorize = (expected: string) => (digest: string) =>
    digest === expected ? current(stillCurrent) : Promise.resolve(false);
  if (binding && (!owner || owner === binding.user_id)) {
    const card = {
      tenant,
      station,
      id: objectId,
      sourceId: binding.source_id,
      userId: binding.user_id,
      participant,
      channel: 'WORKER',
      origin: 'LK2',
      kind,
      revision,
      occurredAt: occurred.toISOString(),
      checkedAt: checked.toISOString(),
      ...(kind === 'LEVEL'
        ? { status: 'RECORDED', level: status }
        : { status: kind === 'BOOKING' ? (cancelled ? 'CANCELLED' : 'CONFIRMED') : status }),
    };
    add(
      'cards',
      await createCustomerCardWriter(pool, {
        tenant,
        station,
        origin: 'LK2',
        authorize: authorize(hashCustomerCardFact(card)),
      })(card),
    );
  } else await gap(participant, observation.revision);

  if (kind === 'BOOKING' && source_event) {
    const actor = unique('LOGIN_ACTOR');
    if (!actor) return gap('LOGIN_ACTOR', observation.revision);
    const event = {
      schemaVersion: 1,
      source: 'WORKER',
      channel: 'WORKER',
      appVersion: 'UNKNOWN',
      tenantId: tenant,
      stationId: station,
      actorId: actor.user_id,
      customerId: actor.user_id,
      objectType: 'BOOKING',
      objectId,
      objectVersion: revision,
      sourceEventId: source_event,
      eventId: key(tenant, station, 'event', source_event),
      operationId: key(tenant, station, 'operation', objectId),
      requestId: key(tenant, station, 'request', source_event),
      occurredAt: checked.toISOString(),
      receivedAt: new Date().toISOString(),
      eventType: 'DECISION',
      code: cancelled ? 'CANCELLED' : 'BOOKED',
      subjects: [{ role: 'REQUESTER', sourceId: actor.source_id, customerId: actor.user_id }],
    };
    add(
      'events',
      await createCustomerEventWriter(pool, {
        tenant,
        station,
        source: 'WORKER',
        authorize: authorize(hashCustomerEvent(event)),
      })(event),
    );
  }
  return counts;
}
