import type { Pool, PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

import { current } from './customer-events-common.js';
const id = z.uuid().regex(/^[0-9a-f-]+$/);
const date = z.iso.datetime({ precision: 3 });
export const cardChannel = z.enum(['LK1', 'WIDGET', 'LK2_WEB', 'IOS', 'ANDROID', 'CUP', 'WORKER']);
export const customerLevel = z.enum(['D', 'D+', 'C', 'C+', 'B', 'B+', 'A']);
export const entitlementCode = z.string().regex(/^(?!.*\d{10})[A-Z][A-Z0-9_-]{0,31}$/);
const base = {
  tenant: id,
  station: id,
  sourceId: id,
  userId: id,
  id,
  revision: z.int().positive().max(2147483647),
  ref: z
    .string()
    .regex(/^(?:B|Z|ORD|ORDER|T|TICKET|PAY|REF|SUB|Q|TRN|V)-[0-9]{1,9}$/)
    .optional(),
  channel: cardChannel,
  origin: z.enum(['LK2', 'CUP', 'VIVA', 'LUNDA']),
  occurredAt: date,
  checkedAt: date,
};
const athlete = z.enum(['PLAYER', 'BENEFICIARY']);
const money = {
  participant: z.literal('PAYER'),
  amountMinor: z.int().min(0).max(10000000000),
  seller: z.enum(['PADLHUB', 'LUNDA']),
};
const cardFact = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('BOOKING'),
    participant: z.enum(['PLAYER', 'BENEFICIARY', 'LOGIN_ACTOR']),
    status: z.enum(['CONFIRMED', 'UNCONFIRMED', 'CANCELLED', 'WAITLIST', 'MOVED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('VISIT'),
    participant: athlete,
    status: z.enum(['ATTENDED', 'NO_SHOW', 'REVERSED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('TOURNAMENT'),
    participant: athlete,
    status: z.enum(['CONFIRMED', 'CANCELLED', 'COMPLETED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('TICKET'),
    participant: z.literal('LOGIN_ACTOR'),
    status: z.enum(['OPEN', 'IN_PROGRESS', 'WAITING_USER', 'RESOLVED', 'CLOSED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('LEVEL'),
    participant: z.literal('PLAYER'),
    status: z.literal('RECORDED'),
    level: customerLevel,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('SUBSCRIPTION'),
    participant: z.enum(['PLAYER', 'BENEFICIARY', 'LOGIN_ACTOR']),
    status: z.enum(['ACTIVE', 'EXPIRED', 'FROZEN', 'PENDING']),
    entitlement: entitlementCode,
    remaining: z.int().min(0).max(2147483647).nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('PAYMENT'),
    ...money,
    status: z.enum(['PAID', 'PAID_WITHOUT_SERVICE', 'PENDING', 'FAILED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('REFUND'),
    ...money,
    status: z.enum(['REFUNDED', 'PENDING', 'FAILED']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('LOGIN'),
    participant: z.literal('LOGIN_ACTOR'),
    status: z.enum(['READY', 'SUSPENDED']),
  }),
]);
type CardFact = z.infer<typeof cardFact>;
function parse(input: unknown) {
  const result = cardFact.safeParse(input);
  if (!result.success) throw new Error('CUSTOMER_FACT_INVALID');
  const f = result.data;
  if (
    Date.parse(f.checkedAt) > Date.now() + 60000 ||
    ((f.kind === 'PAYMENT' || f.kind === 'REFUND') &&
      (f.seller === 'LUNDA') !== (f.origin === 'LUNDA')) ||
    (f.origin === 'VIVA' && f.kind !== 'SUBSCRIPTION' && f.kind !== 'LOGIN' && f.kind !== 'LEVEL')
  )
    throw new Error('CUSTOMER_FACT_INVALID');
  return f;
}
export function hashCustomerCardFact(input: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(parse(input)))
    .digest('hex');
}

// Called only by trusted adapters, with an existing CL-01 participant binding.
export function createCustomerCardWriter(
  pool: Pool,
  authority: {
    tenant: string;
    station: string;
    origin: CardFact['origin'];
    authorize: (digest: string) => Promise<boolean>;
  },
) {
  const { tenant, station, origin, authorize } = authority;
  return async (input: unknown) => {
    const f = parse(input);
    const digest = hashCustomerCardFact(f);
    if (
      tenant !== f.tenant ||
      station !== f.station ||
      origin !== f.origin ||
      !(await current(() => authorize(digest)))
    )
      throw new Error('CUSTOMER_FACT_DENIED');
    return withTenantTransaction(pool, tenant, async (db) => {
      await db.query("set local statement_timeout='5s'");
      const verify = async () => {
        if (!(await current(() => authorize(digest)))) throw new Error('CUSTOMER_FACT_DENIED');
      };
      const key = [tenant, station, f.userId, f.kind, f.id, f.revision];
      const inserted = await db.query(
        `insert into integration.customer_card_facts
 (tenant_id,station_id,user_id,kind,object_id,revision,source_id,participant,channel,origin,ref,status,amount_minor,seller,level_label,entitlement,remaining,occurred_at,checked_at,digest)
 select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
 from integration.customer_links l join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where l.tenant_id=$1 and l.station_id=$2 and l.user_id=$3 and l.source_id=$7 and l.state='LINKED' and u.status='ACTIVE'
 and exists(select 1 from integration.customer_facts x where x.tenant_id=$1 and x.station_id=$2 and x.source_id=$7 and x.object_id=$5 and x.participant=$8 and x.candidate_id=$3)
 and not exists(select 1 from integration.customer_facts x where x.tenant_id=$1 and x.station_id=$2 and x.source_id=$7 and x.object_id=$5 and x.participant=$8 and x.candidate_id<>$3)
 on conflict do nothing`,
        [
          ...key,
          f.sourceId,
          f.participant,
          f.channel,
          f.origin,
          f.ref ?? null,
          f.status,
          'amountMinor' in f ? f.amountMinor : null,
          'seller' in f ? f.seller : null,
          'level' in f ? f.level : null,
          'entitlement' in f ? f.entitlement : null,
          'remaining' in f ? f.remaining : null,
          f.occurredAt,
          f.checkedAt,
          digest,
        ],
      );
      if (!inserted.rowCount) {
        const exact = await db.query(
          `select 1 from integration.customer_card_current where tenant_id=$1 and station_id=$2 and user_id=$3 and kind=$4 and object_id=$5 and revision=$6 and digest=$7`,
          [...key, digest],
        );
        if (!exact.rowCount) throw new Error('CUSTOMER_FACT_CONFLICT');
        await verify();
        return { replayed: true };
      }
      await db.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.fact.recorded','customer_fact',$2,'success',$3,$4)`,
        [tenant, f.id, f.sourceId, { station, revision: f.revision, kind: f.kind }],
      );
      await verify();
      return { replayed: false };
    });
  };
}

const scoped = `from integration.customer_card_current where tenant_id=$1 and station_id=$2 and user_id=$3`;
export async function customerFacts(
  db: PoolClient,
  tenant: string,
  station: string,
  user: string,
  days: number,
) {
  const rows = await db.query<{ id: string; kind: string; status: string; occurredAt: Date }>(
    `select object_id id,kind,ref,occurred_at "occurredAt",checked_at "checkedAt",status,
 amount_minor::float8 "amountMinor",seller,channel,origin,revision,level_label level,entitlement,remaining
 ${scoped} and (occurred_at>=now()-$4*interval '1 day' or kind in ('LEVEL','LOGIN','SUBSCRIPTION') or
 (kind='TICKET' and status not in ('RESOLVED','CLOSED')) or status in ('PAID_WITHOUT_SERVICE','UNCONFIRMED'))
 order by (status in ('PAID_WITHOUT_SERVICE','UNCONFIRMED')) desc,occurred_at desc,kind,object_id limit 101`,
    [tenant, station, user, days],
  );
  return { items: rows.rows.slice(0, 100), truncated: rows.rows.length > 100 };
}

export async function customerOverview(
  db: PoolClient,
  tenant: string,
  station: string,
  user: string,
  days: number,
) {
  const result = await db.query<Record<string, unknown>>(
    `with f as (select *,occurred_at between now()-$4*interval '1 day' and now() recent ${scoped}),
 last_right as (select * from f where kind='SUBSCRIPTION' order by (status='ACTIVE') desc,checked_at desc,object_id limit 1)
 select max(checked_at) "checkedAt",max(occurred_at) filter(where occurred_at<=now()) "asOf",
 (select level_label from f where kind='LEVEL' order by occurred_at desc,object_id limit 1) level,
 min(occurred_at) filter(where kind='VISIT' and status='ATTENDED' and occurred_at<=now()) "firstVisit",
 max(occurred_at) filter(where kind='VISIT' and status='ATTENDED' and occurred_at<=now()) "lastVisit",
 max(occurred_at) filter(where kind='LOGIN' and status='READY') "lastLogin",
 (select status='READY' from f where kind='LOGIN' order by occurred_at desc,object_id limit 1) "loginReady",
 min(occurred_at) filter(where kind='BOOKING' and status='CONFIRMED' and occurred_at>=now()) "nextBooking",
 (select entitlement from last_right) entitlement,(select remaining from last_right where status='ACTIVE' and (origin<>'VIVA' or checked_at>=now()-interval '1 day')) remaining,
 (select checked_at from last_right) "entitlementCheckedAt",(select status from last_right) "entitlementStatus",
 coalesce((select case when checked_at<now()-interval '1 day' then 'STALE' else 'OK' end from last_right where origin='VIVA'),'UNKNOWN') viva,
 case when bool_or(kind='VISIT') then count(*) filter(where kind='VISIT' and status='ATTENDED' and recent)::int end visits,
 case when bool_or(kind='BOOKING') then count(*) filter(where kind='BOOKING' and status='CONFIRMED' and recent)::int end bookings,
 case when bool_or(kind='TICKET') then count(*) filter(where kind='TICKET' and status not in ('RESOLVED','CLOSED'))::int end "openTickets",
 case when bool_or(seller='PADLHUB') then coalesce(sum(case when kind='REFUND' then -amount_minor else amount_minor end)
 filter(where seller='PADLHUB' and recent and status in ('PAID','PAID_WITHOUT_SERVICE','REFUNDED')),0)::float8 end "paidMinor",
 case when bool_or(status='PAID_WITHOUT_SERVICE') then 'PAID_WITHOUT_SERVICE'
 when bool_or(status='UNCONFIRMED') then 'BOOKING_UNCONFIRMED' end priority from f`,
    [tenant, station, user, days],
  );
  return result.rows[0]!;
}
