import { eligible } from './customer-events-common.js';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  journeyMoney,
  parseJourneyFact,
  explainRight,
  type Money,
  type Order,
} from './customer-journey-facts.js';

const sections = {
  activities: 'ACTIVITY',
  sport: 'SPORT',
  rights: 'RIGHT',
  finance: 'ORDER',
} as const;
type Section = keyof typeof sections;
const uuid = z.uuid().regex(/^[0-9a-f-]+$/);
const cursor = z.strictObject({
  scope: z.string().regex(/^[0-9a-f]{64}$/),
  section: z.enum(['activities', 'sport', 'rights', 'finance']),
  at: z.iso.datetime({ precision: 3 }),
  id: uuid,
  revision: z.int().positive().max(2147483647),
});
function position(section: Section, scope: string, after?: string) {
  if (!after) return;
  try {
    const page = cursor.parse(JSON.parse(Buffer.from(after, 'base64url').toString()));
    if (page.section === section && page.scope === scope) return page;
  } catch {
    /* no input reflected */
  }
  throw new Error('CUSTOMER_JOURNEY_CURSOR_INVALID');
}

export type Movement = Money['data'] & {
  ref: string;
  at: string;
  operationId: string;
};

function movement(input: Movement): Movement {
  const { at, operationId, ref, ...fields } = input;
  return {
    ...journeyMoney.parse(fields),
    at: z.iso.datetime({ precision: 3 }).parse(at),
    operationId: uuid.parse(operationId),
    ref: z
      .string()
      .regex(/^(P|R|TRY)-[0-9]{1,9}$/)
      .parse(ref),
  };
}

export function reviewCustomerOrder(
  order: Pick<Order, 'data' | 'seller'>,
  operations: Movement[],
  truncated: boolean,
) {
  const { beneficiary, lines, certificate, service, reconciled } = order.data;
  const flags = new Set<string>();
  const payments = new Map<string, number | null>();
  const refunds = new Map<string, number>();
  let received = 0,
    refunded = 0;
  const expected = lines.reduce((sum, line) => sum + line.priceMinor - line.discountMinor, 0);
  if (truncated || (!operations.length && expected > 0)) flags.add('INCOMPLETE');
  for (const op of operations) {
    if (op.type === 'DECLINED') continue;
    if (op.type === 'UNKNOWN') {
      flags.add('PAYMENT_UNKNOWN');
      continue;
    }
    if (!op.receipt) flags.add('RECEIPT_MISSING');
    if (op.amountMinor === null) flags.add('PAYMENT_UNKNOWN');
    if (op.type === 'CAPTURE') {
      payments.set(op.ref, op.amountMinor);
      received += op.amountMinor ?? 0;
    } else if (op.payment) {
      refunds.set(op.payment, (refunds.get(op.payment) ?? 0) + (op.amountMinor ?? 0));
      refunded += op.amountMinor ?? 0;
    }
  }
  for (const [payment, sum] of refunds) {
    const original = payments.get(payment);
    if (original === undefined) flags.add('REFUND_UNBOUND');
    else if (original !== null && sum > original) flags.add('EXCESS_REFUND');
  }
  const unknown =
    flags.has('INCOMPLETE') ||
    ['PAYMENT_UNKNOWN', 'REFUND_UNBOUND', 'EXCESS_REFUND'].some((code) => flags.has(code));
  if (!unknown && received !== expected) flags.add('AMOUNT_MISMATCH');
  if (received > refunded && (service === 'MISSING' || service === 'REVOKED'))
    flags.add('PAID_WITHOUT_SERVICE');
  if (service === 'PENDING') flags.add('ENTITLEMENT_PENDING');
  return {
    beneficiary,
    lines,
    certificate,
    service,
    seller: order.seller,
    operations,
    receivedMinor: unknown ? null : received,
    refundedMinor: unknown ? null : refunded,
    netMinor: unknown ? null : received - refunded,
    flags: [...flags],
    review: flags.size ? 'OPEN' : reconciled ? 'RESOLVED' : 'CLEAR',
    owner:
      order.seller === 'LUNDA'
        ? 'LUNDA'
        : flags.size === 1 && flags.has('ENTITLEMENT_PENDING')
          ? 'SUPPORT'
          : 'FINANCE',
  };
}

interface JourneyRow {
  source_id: string;
  participant: string;
  object_id: string;
  revision: number;
  kind: string;
  origin: string;
  channel: string;
  reference: string;
  operation_id: string | null;
  occurred_at: Date;
  checked_at: Date;
  seller: string | null;
  account_id: string | null;
  payload: unknown;
  bookings: Array<{ ref: string; start: string; revision: number }>;
  movements: Movement[];
  traced: boolean | null;
}
const cardKinds = {
  activities: ['BOOKING', 'VISIT', 'TOURNAMENT'],
  sport: ['LEVEL', 'TOURNAMENT'],
  rights: ['SUBSCRIPTION'],
  finance: ['PAYMENT', 'REFUND'],
};
export interface CustomerJourneyPage {
  existing?: Record<string, unknown>[];
  items: Array<{
    id: string;
    ref: string;
    revision: number;
    origin: string;
    channel: string;
    operationId: string | null;
    occurredAt: string;
    checkedAt: string;
    data: unknown;
  }>;
  next: string | null;
  partial: boolean;
}

// The nested evidence and its parent share one statement snapshot. Recheck every participant,
// including those referenced by an earlier quote. Cross-station references are never expanded.
export async function customerJourney(
  db: PoolClient,
  tenant: string,
  station: string,
  userId: string,
  command: { action: Section; after?: string | undefined; checkEvents?: boolean | undefined },
): Promise<CustomerJourneyPage> {
  const scope = createHash('sha256')
    .update(JSON.stringify([tenant, station, userId]))
    .digest('hex');
  const page = position(command.action, scope, command.after);
  const result = await db.query<JourneyRow>(
    `with page as (
 select j.* from integration.customer_journey_visible j
 where j.tenant_id=$1 and j.station_id=$2 and j.user_id=$3 and j.kind=$4
 and ($5::timestamptz is null or (j.occurred_at,j.entry_id,j.revision)<($5,$6,$7))
 and (j.kind<>'ORDER' or not exists(select 1 from integration.customer_journey n
 where n.tenant_id=j.tenant_id and n.station_id=j.station_id and n.user_id=j.user_id
 and n.kind=j.kind and n.entry_id=j.entry_id and n.revision>j.revision))
 order by j.occurred_at desc,j.entry_id desc,j.revision desc limit 7)
 select p.*,case when $8::boolean and p.kind='RIGHT' and p.operation_id is not null and p.payload->'quote'->>'code' in ('ACTIVE_SERVICES_LIMIT_REACHED','DISCOUNT_APPLIED') then exists(
 select 1 from integration.customer_event_subjects s
 join integration.customer_events ev on ev.tenant_id=s.tenant_id and ev.id=s.event_id
 ${eligible}
 and s.tenant_id=p.tenant_id and s.station_id=p.station_id and s.user_id=p.user_id
 and s.participant='LOGIN_ACTOR' and ev.requester_id=s.user_id and ev.operation_id=p.operation_id
 and ev.object_type='QUOTE' and ev.object_id=p.object_id and ev.event_type='DECISION' and ev.code=p.payload->'quote'->>'code'
 ) end as traced,coalesce((
 select json_agg(json_build_object('ref',a.reference,'start',a.payload->>'start','revision',a.revision) order by a.reference,a.entry_id)
 from jsonb_to_recordset(p.payload->'bookings') b(id uuid,revision integer)
 join integration.customer_journey_visible a on a.entry_id=b.id and a.revision=b.revision
 and a.kind='ACTIVITY' and a.tenant_id=p.tenant_id and a.station_id=p.station_id and a.user_id=p.user_id
 where p.kind='RIGHT'),'[]') bookings,
 coalesce((select json_agg(x.entry order by x.at,x.id) from (
 select jsonb_build_object('type',m.payload->'type','attempt',m.payload->'attempt',
 'amountMinor',m.payload->'amountMinor','receipt',m.payload->'receipt','payment',m.payload->'payment',
 'ref',m.reference,'operationId',m.operation_id,
 'at',to_char(m.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) entry,m.occurred_at at,m.entry_id id
 from integration.customer_journey_visible m where p.kind='ORDER' and m.kind='MONEY'
 and m.tenant_id=p.tenant_id and m.station_id=p.station_id and m.user_id=p.user_id
 and m.object_id=p.object_id and m.seller=p.seller and m.account_id=p.account_id and m.source_id=p.source_id
 order by m.occurred_at,m.entry_id limit 33) x),'[]') movements
 from page p order by p.occurred_at desc,p.entry_id desc,p.revision desc`,
    [
      tenant,
      station,
      userId,
      sections[command.action],
      page?.at ?? null,
      page?.id ?? null,
      page?.revision ?? null,
      !!command.checkEvents,
    ],
  );
  let partial = false;
  const items = result.rows.slice(0, 6).map((row) => {
    const item = {
      id: row.object_id,
      ref: row.reference,
      origin: row.origin,
      channel: row.channel,
      revision: row.revision,
      operationId: row.operation_id,
      occurredAt: row.occurred_at.toISOString(),
      checkedAt: row.checked_at.toISOString(),
    };
    const fact = parseJourneyFact({
      ...item,
      kind: row.kind,
      sourceId: row.source_id,
      participant: row.participant,
      tenant,
      station,
      userId,
      data: row.payload,
      ...(row.seller ? { seller: row.seller, accountId: row.account_id } : {}),
    });
    if (fact.kind === 'RIGHT') {
      const { used, free } = explainRight(fact.data);
      const bookings = z
        .array(
          z.strictObject({
            ref: z.string().regex(/^(B|TRN)-[0-9]{1,9}$/),
            start: z.iso.datetime({ precision: 3 }),
            revision: z.int().positive(),
          }),
        )
        .max(32)
        .parse(row.bookings);
      const hidden = used - bookings.length;
      if (hidden || free === null) partial = true;
      const {
        product,
        version,
        validFrom,
        validUntil,
        total,
        spent,
        restored,
        reserved,
        limit,
        frozen,
        quote,
      } = fact.data;
      return {
        ...item,
        data: {
          product,
          version,
          validFrom,
          validUntil,
          total,
          spent,
          restored,
          reserved,
          limit,
          frozen,
          quote,
          ...(row.traced === null ? {} : { traced: row.traced }),
          used,
          free,
          bookings,
          hidden,
        },
      };
    }
    if (fact.kind === 'ORDER') {
      const data = reviewCustomerOrder(
        fact,
        row.movements.slice(0, 32).map(movement),
        row.movements.length > 32,
      );
      if (data.netMinor === null) partial = true;
      return { ...item, data };
    }
    return { ...item, data: fact.data };
  });
  const last = items.at(-1);
  const next =
    last && result.rows.length > 6
      ? Buffer.from(
          JSON.stringify({
            scope,
            section: command.action,
            at: last.occurredAt,
            id: last.id,
            revision: last.revision,
          }),
        ).toString('base64url')
      : null;
  if (page) return { items, next, partial };
  // Keep old, less detailed sources usable. Never sum their amounts with the ledger.
  const legacy = await db.query<Record<string, unknown>>(
    `select c.object_id id,c.ref,c.kind,c.status,c.occurred_at "occurredAt",
 c.checked_at "checkedAt",c.origin,c.channel,c.level_label level,c.entitlement,c.remaining,
 c.seller,c.amount_minor::float8 "amountMinor" from integration.customer_card_current c
 where c.tenant_id=$1 and c.station_id=$2 and c.user_id=$3 and c.kind=any($4::text[])
 and not exists(select 1 from integration.customer_journey_visible j where j.tenant_id=c.tenant_id
 and j.station_id=c.station_id and j.user_id=c.user_id and j.kind=$5 and j.object_id=c.object_id)
 order by c.occurred_at desc,c.object_id limit 20`,
    [tenant, station, userId, cardKinds[command.action], sections[command.action]],
  );
  return { items, next, partial: partial || legacy.rows.length > 0, existing: legacy.rows };
}
