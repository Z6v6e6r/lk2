import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { currentSaleProof } from './sale-protection-sql.js';

import { releaseHistory, canReuseCourt } from './local-court-release.js';

const id = z.uuid().refine((v) => !v.startsWith('00000000-0000-0000-0000-'));
const version = z.int().min(1).max(2147483647);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
const instant = z.iso
  .datetime({ offset: true })
  .refine(
    (v) => Number.isFinite(Date.parse(v)) && Date.parse(v) % 60000 === 0 && !/\.\d*[1-9]/.test(v),
  );
const windowShape = { startsAt: instant, endsAt: instant };
const publication = z.strictObject({
  stationId: id,
  courtId: id,
  poolVersion: version,
  mode: z.literal('PREBLOCKED'),
  serviceId: id,
  serviceVersion: version,
  categoryId: id,
  directionId: id,
  expectedVersion: z.int().min(0).max(2147483646),
  timeZone: z.string().min(1).max(64),
  slots: z
    .array(
      z.strictObject({
        ...windowShape,
        priceVersion: version,
        amountMinor: z.int().min(1).max(10000000),
        currency: z.literal('RUB'),
      }),
    )
    .min(1)
    .max(250),
});
const desk = z.strictObject({ stationId: id, courtId: id, poolVersion: version, ...windowShape });
const customer = z.strictObject({ quoteId: id });
const change = z.strictObject({
  holdId: id,
  expectedVersion: version,
  decision: z.enum(['expire', 'release', 'confirm']),
});
const holdResult = z.strictObject({
  holdId: id,
  quoteId: id,
  expiresAt: z.iso.datetime(),
  version,
});
const publishResult = z.strictObject({
  stationId: id,
  courtId: id,
  version,
  publishedAt: z.iso.datetime(),
});
const changed = z.strictObject({ holdId: id, version, state: z.enum(['confirmed', 'released']) });

// Scope is resolved by the authenticated server. It is never read from a request body.
// The trusted catalog resolver binds a single physical court and all its external exclusions.
const scopeSchema = z.strictObject({
  tenantId: id,
  actorId: id,
  stationId: id,
  courtId: id,
  mappingVersion: version,
  // Supplied only by L03's server-side resolver, independently of the CUP request.
  // L17 must never copy the request body or a client claim into this scope.
  approvedSchedule: publication.optional(),
  correlationId: key,
  grant: z.enum([
    'game_sales.schedule.write',
    'game_sales.schedule.hold',
    'customer',
    'capacity_worker',
  ]),
  validUntil: z.iso.datetime({ offset: true }),
  holdSeconds: z.int().min(1).max(3600),
  bufferMinutes: z.int().min(0).max(1440),
  exclusions: z.array(
    z.strictObject(windowShape).refine((v) => Date.parse(v.startsAt) < Date.parse(v.endsAt)),
  ),
  // Area covered by the server's isolation evidence, including any turnover buffer.
  covered: z.strictObject({ ...windowShape, poolVersion: version }),
  environment: z.enum(['test', 'production']),
});
export type CourtScope = z.infer<typeof scopeSchema>;
type Op =
  'publishGameSaleSchedule' | 'holdGameSaleAtDesk' | 'holdQuotedSlot' | 'changeGameSaleHold';
export class LocalCourtError extends Error {
  constructor(
    readonly code:
      | 'SALE_SLOT_UNAVAILABLE'
      | 'SALE_PROTECTION_UNVERIFIED'
      | 'SALE_VERSION_CONFLICT'
      | 'SALE_HOLD_EXPIRED'
      | 'SALE_PAYMENT_UNRESOLVED'
      | 'IDEMPOTENCY_KEY_REUSED'
      | 'FORBIDDEN'
      | 'INVALID_COMMAND',
  ) {
    super(code);
  }
}
function requireThat(
  value: unknown,
  code: LocalCourtError['code'] = 'SALE_SLOT_UNAVAILABLE',
): asserts value {
  if (!value) throw new LocalCourtError(code);
}
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  requireThat(result.success, 'INVALID_COMMAND');
  return result.data;
}
function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
const grants: Record<Op, CourtScope['grant']> = {
  publishGameSaleSchedule: 'game_sales.schedule.write',
  holdGameSaleAtDesk: 'game_sales.schedule.hold',
  holdQuotedSlot: 'customer',
  changeGameSaleHold: 'capacity_worker',
};
type Result<T> = {
  aggregateId: string;
  receipt: T & { version: number };
  fact: string;
  beforeCommit?: () => Promise<void>;
};
function covered(scope: CourtScope, start: number, end: number, poolVersion: number) {
  const until = end + scope.bufferMinutes * 60000;
  return (
    scope.covered.poolVersion === poolVersion &&
    Date.parse(scope.covered.startsAt) <= start &&
    Date.parse(scope.covered.endsAt) >= until &&
    !scope.exclusions.some((v) => Date.parse(v.startsAt) < until && Date.parse(v.endsAt) > start)
  );
}
// The interval is still locked. After waiting on the ledger, check both
// deadlines on the database clock. A fresh observation cannot extend a hold.
async function assertActiveHold(db: PoolClient, tenantId: string, bookingId: string) {
  const active = await db.query(
    // The proof row may itself be locked. Materialize the locked values
    // before comparing either deadline so a scan cannot test expiry early.
    `with locked_hold as materialized (
 select b.expires_at,p.* from games.sale_bookings b
 join lateral (
   select state,mode,verified_at,valid_until from games.sale_protection
   where tenant_id=b.tenant_id and interval_id=b.interval_id
   order by revision desc limit 1 for share
 ) p on true
 where b.tenant_id=$1 and b.id=$2
 ) select 1 from locked_hold p where isfinite(p.expires_at) and p.expires_at>clock_timestamp()
 and p.state='VERIFIED' and p.mode='PREBLOCKED' and ${currentSaleProof}`,
    [tenantId, bookingId],
  );
  requireThat(active.rowCount === 1, 'SALE_HOLD_EXPIRED');
}

async function command<T extends { version: number }>(
  pool: Pool,
  scope: CourtScope,
  op: Op,
  requestKey: string,
  input: unknown,
  schema: z.ZodType<T>,
  apply: (db: PoolClient) => Promise<Result<T>>,
): Promise<T> {
  const s = parse(scopeSchema, scope);
  requireThat(s.grant === grants[op] && Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
  const token = hash(parse(key, requestKey));
  const message = hash(JSON.stringify([s.stationId, s.courtId, input]));
  const subject = [s.tenantId, s.actorId, op, token];
  try {
    return await withTenantTransaction(pool, s.tenantId, async (db) => {
      await db.query("set local lock_timeout='3s'");
      // Re-evaluate the exact key after waiting for any concurrent attempt, before looking at versions.
      await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify(subject),
      ]);
      const prev = await db.query<{ payload_digest: string; receipt: unknown }>(
        `select c.payload_digest,a.new_value as receipt
 from games.sale_commands c join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
 where c.tenant_id=$1 and c.actor_id=$2 and c.operation=$3 and c.key_digest=$4`,
        subject,
      );
      requireThat(Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
      const first = prev.rows[0];
      if (first) {
        requireThat(first.payload_digest === message, 'IDEMPOTENCY_KEY_REUSED');
        return parse(schema, first.receipt);
      }
      // A single lock also protects first publication where no resource row exists yet.
      await db.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [
        (s.tenantId + ':' + s.courtId).toLowerCase(),
      ]);
      requireThat(Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
      const { aggregateId, receipt, fact, beforeCommit } = await apply(db);
      requireThat(Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
      const commandId = randomUUID(),
        eventId = randomUUID();
      const result = parse(schema, receipt);
      await db.query(
        `insert into games.sale_commands(tenant_id,actor_id,operation,key_digest,payload_digest,id,aggregate_id,aggregate_version,event_id)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [...subject, message, commandId, aggregateId, result.version, eventId],
      );
      await db.query(
        `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,$3,$4,'game_sale_capacity',$5,'success',$6,$7)`,
        [s.tenantId, commandId, s.actorId, op, aggregateId, s.correlationId, result],
      );
      await db.query(
        `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
 values($1,$2,$3,$4,$5,$6)`,
        [
          s.tenantId,
          eventId,
          fact,
          aggregateId,
          s.correlationId,
          {
            schemaVersion: 1,
            eventId,
            tenantId: s.tenantId,
            aggregateId,
            aggregateVersion: result.version,
            commandId,
            occurredAt: new Date().toISOString(),
            type: fact,
          },
        ],
      );
      // All three ledger writes can wait. A revoked grant must roll back the
      // receipt, outbox event and capacity together, even after the last INSERT.
      requireThat(Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
      if (beforeCommit) {
        await beforeCommit();
        requireThat(Date.parse(s.validUntil) > Date.now(), 'FORBIDDEN');
      }
      return result;
    });
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['23P01', '23505', '55P03'].includes(String(error.code))
    )
      throw new LocalCourtError('SALE_SLOT_UNAVAILABLE');
    throw error;
  }
}
export function validateCourtPublication(scope: CourtScope, body: unknown) {
  const s = parse(publication, body);
  requireThat(s.courtId === scope.courtId && s.stationId === scope.stationId, 'FORBIDDEN');
  const seen = new Set<number>();
  for (const slot of s.slots) {
    const start = Date.parse(slot.startsAt),
      end = Date.parse(slot.endsAt);
    requireThat(
      !seen.has(start) && [60, 90, 120].includes((end - start) / 60000),
      'INVALID_COMMAND',
    );
    seen.add(start);
  }
  return s;
}
export async function publishCourtSchedule(
  pool: Pool,
  scope: CourtScope,
  requestKey: string,
  body: unknown,
) {
  scope = parse(scopeSchema, scope);
  const input = validateCourtPublication(scope, body);
  requireThat(
    scope.approvedSchedule && JSON.stringify(scope.approvedSchedule) === JSON.stringify(input),
    'SALE_VERSION_CONFLICT',
  );
  return command(
    pool,
    scope,
    'publishGameSaleSchedule',
    requestKey,
    input,
    publishResult,
    async (db) => {
      const values = [
        scope.tenantId,
        input.courtId,
        input.stationId,
        input.timeZone,
        scope.mappingVersion,
      ];
      const station = await db.query(
        `select id from locations.profiles where tenant_id=$1 and id=$2 and timezone=$3 and publication_status='PUBLISHED' for share`,
        [scope.tenantId, input.stationId, input.timeZone],
      );
      requireThat(station.rowCount === 1);
      await db.query(
        `insert into games.sale_resources(tenant_id,court_id,station_id,time_zone,mapping_version,enabled) values($1,$2,$3,$4,$5,true)
 on conflict (tenant_id,court_id) do nothing`,
        values,
      );
      const locked = await db.query(
        `select court_id from games.sale_resources where tenant_id=$1 and court_id=$2 and station_id=$3 and time_zone=$4 and mapping_version=$5 and enabled for update`,
        values,
      );
      requireThat(locked.rowCount === 1, 'SALE_VERSION_CONFLICT');
      const current = await db.query<{ revision: number }>(
        `select coalesce(max(aggregate_version),0) revision from games.sale_commands where tenant_id=$1 and aggregate_id=$2 and operation='publishGameSaleSchedule'`,
        values.slice(0, 2),
      );
      requireThat(current.rows[0]?.revision === input.expectedVersion, 'SALE_VERSION_CONFLICT');
      const busy = await db.query(
        `select 1 from games.sale_bookings where tenant_id=$1 and court_id=$2 and state not in ('released','completed') limit 1`,
        values.slice(0, 2),
      );
      requireThat(!busy.rowCount);
      requireThat(
        input.slots.every((slot) => Date.parse(slot.startsAt) > Date.now()),
        'INVALID_COMMAND',
      );
      await db.query(
        `update games.sale_intervals set archived_at=clock_timestamp() where tenant_id=$1 and court_id=$2 and archived_at is null`,
        values.slice(0, 2),
      );
      for (const slot of input.slots) {
        await db.query(
          `insert into games.sale_intervals(tenant_id,id,station_id,court_id,service_id,service_version,category_id,direction_id,pool_version,mapping_version,price_version,amount_minor,starts_at,ends_at)
 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            scope.tenantId,
            randomUUID(),
            input.stationId,
            input.courtId,
            input.serviceId,
            input.serviceVersion,
            input.categoryId,
            input.directionId,
            input.poolVersion,
            scope.mappingVersion,
            slot.priceVersion,
            slot.amountMinor,
            slot.startsAt,
            slot.endsAt,
          ],
        );
      }
      return {
        aggregateId: input.courtId,
        // Internal invalidation only. Not a public L01 GameSaleEvent.
        fact: 'internal.capacity.schedule_published',
        receipt: {
          stationId: input.stationId,
          courtId: input.courtId,
          version: input.expectedVersion + 1,
          publishedAt: new Date().toISOString(),
        },
      };
    },
  );
}

// A GET never creates a quote. In the isolated pilot materialize the offer
// on the first hold, under the same resource lock, receipt and rollback.
export interface TestCourtOffer {
  intervalId: string;
  evidenceId: string;
  proofRevision: number;
  sellerProfileId: string;
  sellerProfileVersion: number;
  sellerId: string;
  serviceId: string;
  serviceVersion: number;
  amountMinor: number;
  termsVersion: number;
  priceVersion: number;
  expiresAt: string;
  startsAt: string;
  endsAt: string;
  assertCurrent(): void;
}
async function materialize(db: PoolClient, s: CourtScope, quoteId: string, q: TestCourtOffer) {
  q.assertCurrent();
  const result = await db.query(
    `insert into games.sale_quotes(tenant_id,id,payer_id,interval_id,protection_revision,station_id,service_id,service_version,
      profile_id,profile_version,amount_minor,currency,terms_version,expires_at)
     select i.tenant_id,$2,$3,i.id,p.revision,i.station_id,i.service_id,i.service_version,
      f.profile_id,f.profile_version,i.amount_minor,'RUB',$4,$5
     from games.sale_intervals i join games.sale_protection p on p.tenant_id=i.tenant_id and p.interval_id=i.id
     join games.sale_profiles f on f.tenant_id=i.tenant_id and f.station_id=i.station_id
      and f.service_id=i.service_id and f.service_version=i.service_version
     where i.tenant_id=$1 and i.id=$6 and i.court_id=$7 and i.station_id=$8 and i.pool_version=$9 and i.mapping_version=$10
       and i.service_id=$11 and i.service_version=$12 and i.starts_at=$13 and i.ends_at=$14
       and i.amount_minor=$15 and i.price_version=$16 and i.archived_at is null
       and p.evidence_id=$17 and p.revision=$18 and p.state='VERIFIED' and ${currentSaleProof} and p.valid_until>=$5::timestamptz
       and f.profile_id=$19 and f.profile_version=$20 and f.seller_id=$21 and f.environment='test'
       and f.revoked_at is null and $5::timestamptz>clock_timestamp()
     on conflict (tenant_id,id) do nothing`,
    [
      s.tenantId,
      quoteId,
      s.actorId,
      q.termsVersion,
      q.expiresAt,
      q.intervalId,
      s.courtId,
      s.stationId,
      s.covered.poolVersion,
      s.mappingVersion,
      q.serviceId,
      q.serviceVersion,
      q.startsAt,
      q.endsAt,
      q.amountMinor,
      q.priceVersion,
      q.evidenceId,
      q.proofRevision,
      q.sellerProfileId,
      q.sellerProfileVersion,
      q.sellerId,
    ],
  );
  requireThat(result.rowCount === 1, 'SALE_VERSION_CONFLICT');
}
export async function holdCourt(
  pool: Pool,
  scope: CourtScope,
  requestKey: string,
  body: unknown,
  offer?: TestCourtOffer,
) {
  scope = parse(scopeSchema, scope);
  const isDesk = scope.grant === 'game_sales.schedule.hold';
  const input = isDesk ? parse(desk, body) : parse(customer, body);
  if ('courtId' in input)
    requireThat(
      input.courtId === scope.courtId && input.stationId === scope.stationId,
      'FORBIDDEN',
    );
  return command(
    pool,
    scope,
    isDesk ? 'holdGameSaleAtDesk' : 'holdQuotedSlot',
    requestKey,
    input,
    holdResult,
    async (db) => {
      const values = [scope.tenantId, scope.courtId, scope.stationId, scope.mappingVersion];
      const lock = await db.query(
        `select r.court_id from games.sale_resources r join locations.profiles l
 on l.tenant_id=r.tenant_id and l.id=r.station_id and l.timezone=r.time_zone
 where r.tenant_id=$1 and r.court_id=$2 and r.station_id=$3 and r.mapping_version=$4 and r.enabled
 and l.publication_status='PUBLISHED' for update of r for share of l`,
        values,
      );
      requireThat(lock.rowCount === 1);
      const byQuote = 'quoteId' in input;
      if (offer) {
        requireThat(
          byQuote && scope.grant === 'customer' && scope.environment === 'test',
          'FORBIDDEN',
        );
        await materialize(db, scope, input.quoteId, offer);
      }
      const query = byQuote
        ? `join games.sale_quotes q on q.tenant_id=i.tenant_id and q.interval_id=i.id
 join games.sale_profiles f on f.tenant_id=q.tenant_id and f.profile_id=q.profile_id and f.profile_version=q.profile_version`
        : '';
      const restriction = byQuote
        ? `q.id=$5 and q.payer_id=$6 and f.environment=$7 and q.expires_at>clock_timestamp() and f.revoked_at is null
 and f.valid_from<=clock_timestamp() and f.valid_until>=i.ends_at and q.protection_revision=p.revision`
        : 'i.starts_at=$5 and i.ends_at=$6 and i.pool_version=$7';
      const args = byQuote
        ? [input.quoteId, scope.actorId, scope.environment]
        : [input.startsAt, input.endsAt, input.poolVersion];
      // FK checks on newly appended protection revisions take a key-share lock.
      // Wait first, then read the latest proof in a fresh READ COMMITTED statement.
      const interval = await db.query(
        `select i.id from games.sale_intervals i ${query}
 where i.tenant_id=$1 and i.court_id=$2 and i.station_id=$3 and i.mapping_version=$4
 and i.archived_at is null and ${byQuote ? 'q.id=$5 and q.payer_id=$6 and f.environment=$7' : restriction}
 for update of i`,
        [...values, ...args],
      );
      requireThat(interval.rowCount === 1, 'SALE_PROTECTION_UNVERIFIED');
      const selected = await db.query<{
        busy: boolean;
        id: string;
        expires_at: Date;
        starts_at: Date;
        ends_at: Date;
        pool_version: number;
      }>(
        `select i.id,i.starts_at,i.ends_at,i.pool_version,
 exists(select 1 from games.sale_bookings b where b.tenant_id=i.tenant_id and b.court_id=i.court_id
 and b.state<>'released' and b.starts_at<i.ends_at+$9::int*interval '1 minute' and b.blocked_until>i.starts_at) as busy,
 least(clock_timestamp()+$8::int*interval '1 second',p.valid_until,i.starts_at${byQuote ? ',q.expires_at' : ''}) expires_at
 from games.sale_intervals i ${query}
 join games.sale_protection p on p.tenant_id=i.tenant_id and p.interval_id=i.id
 cross join (select $9::int as minutes) span
 ${releaseHistory}
 where i.tenant_id=$1 and i.court_id=$2 and i.station_id=$3 and i.mapping_version=$4
 ${canReuseCourt}
 and i.starts_at>clock_timestamp() and i.archived_at is null and ${restriction}
 and p.state='VERIFIED' and p.mode='PREBLOCKED' and ${currentSaleProof}
 and not exists(select 1 from games.sale_protection x where x.tenant_id=p.tenant_id and x.interval_id=p.interval_id and x.revision>p.revision)
 for update of i,p ${byQuote ? 'for share of q,f' : ''}`,
        [...values, ...args, scope.holdSeconds, scope.bufferMinutes],
      );
      const row = selected.rows[0];
      requireThat(row && selected.rowCount === 1, 'SALE_PROTECTION_UNVERIFIED');
      requireThat(
        covered(scope, row.starts_at.getTime(), row.ends_at.getTime(), row.pool_version),
        'SALE_PROTECTION_UNVERIFIED',
      );
      // A release between this snapshot and INSERT could otherwise make the
      // exclusion constraint succeed against an already superseded proof.
      requireThat(!row.busy, 'SALE_SLOT_UNAVAILABLE');
      const bookingId = randomUUID(),
        holdId = randomUUID();
      const inserted = await db.query(
        `insert into games.sale_bookings(tenant_id,id,hold_id,interval_id,court_id,source,quote_id,payer_id,starts_at,ends_at,blocked_until,expires_at,state)
 select tenant_id,$2,$3,id,court_id,$5,$6,$7,starts_at,ends_at,ends_at+$8::int*interval '1 minute',$9,'held'
 from games.sale_intervals where tenant_id=$1 and id=$4 and $9::timestamptz>clock_timestamp()`,
        [
          scope.tenantId,
          bookingId,
          holdId,
          row.id,
          isDesk ? 'desk' : 'customer',
          byQuote ? input.quoteId : null,
          byQuote ? scope.actorId : null,
          scope.bufferMinutes,
          row.expires_at,
        ],
      );
      requireThat(inserted.rowCount === 1, 'SALE_HOLD_EXPIRED');
      offer?.assertCurrent();
      // Desk holds have no payable sale_quote. Their opaque reference cannot be used at checkout.
      return {
        aggregateId: bookingId,
        fact: 'hold.created',
        async beforeCommit() {
          await assertActiveHold(db, scope.tenantId, bookingId);
          offer?.assertCurrent();
          requireThat(row.expires_at.getTime() > Date.now(), 'SALE_HOLD_EXPIRED');
        },
        receipt: {
          holdId,
          quoteId: byQuote ? input.quoteId : bookingId,
          expiresAt: row.expires_at.toISOString(),
          version: 1,
        },
      };
    },
  );
}

// Internal worker only. Customer confirmation is owned by L08 inside its verified capture
// transaction. Neither the clock nor a staff release can displace an attached customer order.
export async function changeCourtHold(
  pool: Pool,
  scope: CourtScope,
  requestKey: string,
  body: unknown,
) {
  scope = parse(scopeSchema, scope);
  const input = parse(change, body);
  return command(pool, scope, 'changeGameSaleHold', requestKey, input, changed, async (db) => {
    const found = await db.query<{
      id: string;
      source: string;
      state: string;
      revision: number;
      starts_at: Date;
      blocked_until: Date;
      pool_version: number;
      mapping_version: number;
    }>(
      `select b.id,b.source,b.state,b.revision,b.starts_at,b.blocked_until,i.pool_version,i.mapping_version from games.sale_bookings b
 join games.sale_intervals i on i.tenant_id=b.tenant_id and i.id=b.interval_id
 where b.tenant_id=$1 and b.hold_id=$2 and b.court_id=$3 and i.station_id=$4 for update of b,i`,
      [scope.tenantId, input.holdId, scope.courtId, scope.stationId],
    );
    const booking = found.rows[0];
    requireThat(booking && booking.revision === input.expectedVersion, 'SALE_VERSION_CONFLICT');
    const confirm = input.decision === 'confirm';
    requireThat(!confirm || booking.source === 'desk', 'FORBIDDEN');
    if (confirm) {
      requireThat(
        booking.mapping_version === scope.mappingVersion &&
          covered(
            { ...scope, bufferMinutes: 0 },
            booking.starts_at.getTime(),
            booking.blocked_until.getTime(),
            booking.pool_version,
          ),
        'SALE_PROTECTION_UNVERIFIED',
      );
      const current = await db.query(
        `select r.court_id from games.sale_resources r join locations.profiles l
 on l.tenant_id=r.tenant_id and l.id=r.station_id and l.timezone=r.time_zone
 where r.tenant_id=$1 and r.court_id=$2 and r.station_id=$3 and r.mapping_version=$4 and r.enabled
 and l.publication_status='PUBLISHED' for share of r,l`,
        [scope.tenantId, scope.courtId, scope.stationId, scope.mappingVersion],
      );
      requireThat(current.rowCount === 1, 'SALE_PROTECTION_UNVERIFIED');
    }
    requireThat(
      booking.state === 'held' ||
        (input.decision === 'release' &&
          booking.source === 'desk' &&
          booking.state === 'confirmed'),
      'SALE_PAYMENT_UNRESOLVED',
    );
    const next: 'confirmed' | 'released' = confirm ? 'confirmed' : 'released';
    const update = await db.query(
      `update games.sale_bookings b set state=$3,revision=revision+1 where tenant_id=$1 and id=$2 and revision=$4
 and not exists(select 1 from games.sale_orders o where o.tenant_id=b.tenant_id and o.booking_id=b.id)
 and ($5<>'expire' or expires_at<=clock_timestamp())
 and ($5<>'confirm' or (expires_at>clock_timestamp() and exists(
 select 1 from games.sale_protection p
 join games.sale_intervals i on i.tenant_id=p.tenant_id and i.id=p.interval_id
 cross join lateral (select extract(epoch from (b.blocked_until-b.ends_at))/60 as minutes) span
 ${releaseHistory}
 where p.tenant_id=b.tenant_id and p.interval_id=b.interval_id and p.mode='PREBLOCKED' and i.archived_at is null
 ${canReuseCourt}
 and p.state='VERIFIED' and ${currentSaleProof}
 and not exists(select 1 from games.sale_protection n where n.tenant_id=p.tenant_id and n.interval_id=p.interval_id and n.revision>p.revision))))`,
      [scope.tenantId, booking.id, next, input.expectedVersion, input.decision],
    );
    requireThat(update.rowCount === 1, 'SALE_HOLD_EXPIRED');
    return {
      aggregateId: booking.id,
      ...(confirm && { beforeCommit: () => assertActiveHold(db, scope.tenantId, booking.id) }),
      fact: confirm
        ? 'booking.confirmed'
        : input.decision === 'expire'
          ? 'hold.expired'
          : 'booking.cancelled',
      receipt: { holdId: input.holdId, version: booking.revision + 1, state: next },
    };
  });
}
