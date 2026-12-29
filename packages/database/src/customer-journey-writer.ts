import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './connection.js';
import { current } from './customer-events-common.js';
import {
  parseJourneyFact,
  hashCustomerJourneyFact,
  type JourneyFact,
  type Right,
} from './customer-journey-facts.js';

async function verifyBookings(db: PoolClient, f: Right) {
  if (!f.data.bookings.length) return;
  const visible = await db.query(
    `select 1 from integration.customer_journey_visible j
 join unnest($4::uuid[],$5::integer[]) r(id,rev) on (j.entry_id,j.revision)=(r.id,r.rev)
 where j.tenant_id=$1 and j.station_id=$2 and j.user_id=$3 and j.kind='ACTIVITY'
 and j.occurred_at<=$6 and (j.payload->>'start')::timestamptz>$6
 and j.payload->>'state' in ('CONFIRMED','MOVED','CANCEL_PENDING')
 and not exists(select 1 from integration.customer_journey newer
 where newer.tenant_id=j.tenant_id and newer.station_id=j.station_id and newer.user_id=j.user_id
 and newer.kind=j.kind and newer.entry_id=j.entry_id and newer.revision>j.revision and newer.occurred_at<=$6)`,
    [
      f.tenant,
      f.station,
      f.userId,
      f.data.bookings.map((b) => b.id),
      f.data.bookings.map((b) => b.revision),
      f.occurredAt,
    ],
  );
  if (visible.rowCount !== f.data.bookings.length) throw new Error('CUSTOMER_JOURNEY_UNBOUND');
}

async function verifyOwner(db: PoolClient, f: JourneyFact) {
  const key = [f.tenant, f.station, f.userId, f.id, f.sourceId, f.participant];
  const linked = await db.query(
    `select 1 from integration.customer_links l
 join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where l.tenant_id=$1 and l.station_id=$2 and l.user_id=$3 and l.source_id=$5 and l.state='LINKED' and u.status='ACTIVE'
 and exists(select 1 from integration.customer_facts x where x.tenant_id=$1 and x.station_id=$2 and x.source_id=$5
 and x.object_id=$4 and x.participant=$6 and x.candidate_id=$3)
 and not exists(select 1 from integration.customer_facts x where x.tenant_id=$1 and x.station_id=$2 and x.source_id=$5
 and x.object_id=$4 and x.participant=$6 and x.candidate_id<>$3)`,
    key,
  );
  if (!linked.rowCount) throw new Error('CUSTOMER_JOURNEY_UNBOUND');
  if (f.kind === 'MONEY' || f.kind === 'ORDER') {
    const order = await db.query<{ same: boolean }>(
      `select (station_id=$2 and user_id=$3 and source_id=$5 and participant=$6
 and account_id=$7 and seller=$8 and origin=$9 and ($10::text is null or reference=$10)) as same
 from integration.customer_journey where tenant_id=$1 and object_id=$4 and kind='ORDER' limit 1`,
      [...key, f.accountId, f.seller, f.origin, f.kind === 'ORDER' ? f.ref : null],
    );
    if (order.rows[0]?.same === false || (!order.rowCount && f.kind === 'MONEY'))
      throw new Error('CUSTOMER_JOURNEY_UNBOUND');
    if (f.kind === 'MONEY') {
      const collision = await db.query(
        `select 1 from integration.customer_journey where tenant_id=$1 and station_id=$2
 and user_id=$3 and object_id=$4 and kind='MONEY' and reference=$5 and operation_id<>$6`,
        [...key.slice(0, 4), f.ref, f.operationId],
      );
      if (collision.rowCount) throw new Error('CUSTOMER_JOURNEY_CONFLICT');
    }
  }
}

// No browser route. The authority authenticates a canonical source fact, including the subject and version.
export function createCustomerJourneyWriter(
  pool: Pool,
  authority: {
    tenant: string;
    station: string;
    origin: JourneyFact['origin'];
    authorize: (digest: string) => Promise<boolean>;
  },
) {
  const { tenant, station, origin, authorize } = authority;
  return async (input: unknown) => {
    const f = parseJourneyFact(input);
    const digest = hashCustomerJourneyFact(f);
    const fresh = async () => {
      if (!(await current(() => authorize(digest)))) throw new Error('CUSTOMER_JOURNEY_DENIED');
    };
    if (f.tenant !== tenant || f.station !== station || f.origin !== origin)
      throw new Error('CUSTOMER_JOURNEY_DENIED');
    await fresh();
    return withTenantTransaction(pool, tenant, async (db) => {
      await db.query("set local statement_timeout='5s'");
      await db.query("set local lock_timeout='2s'");
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,4))', [tenant + ':' + f.id]);
      await verifyOwner(db, f);
      const entry = f.kind === 'MONEY' ? f.operationId : f.id;
      const key = [tenant, station, f.userId, f.kind, f.id, entry, f.revision];
      const known = await db.query<{ digest: string }>(
        `select digest from integration.customer_journey
 where tenant_id=$1 and station_id=$2 and user_id=$3 and kind=$4 and object_id=$5 and entry_id=$6 and revision=$7`,
        key,
      );
      if (known.rowCount) {
        if (known.rows[0]?.digest !== digest) throw new Error('CUSTOMER_JOURNEY_CONFLICT');
        await fresh();
        return { replayed: true };
      }
      if (f.kind === 'RIGHT') await verifyBookings(db, f);
      const saved = await db.query(
        `insert into integration.customer_journey
 (tenant_id,station_id,user_id,kind,object_id,entry_id,revision,source_id,participant,origin,channel,reference,
 seller,account_id,operation_id,occurred_at,checked_at,payload,digest)
 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
 on conflict do nothing`,
        [
          ...key,
          f.sourceId,
          f.participant,
          origin,
          f.channel,
          f.ref,
          'seller' in f ? f.seller : null,
          'accountId' in f ? f.accountId : null,
          f.operationId,
          f.occurredAt,
          f.checkedAt,
          f.data,
          digest,
        ],
      );
      if (!saved.rowCount) throw new Error('CUSTOMER_JOURNEY_CONFLICT');
      await db.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.journey.recorded','customer_fact',$2,'success',$3,$4)`,
        [
          tenant,
          f.id,
          f.operationId ?? f.sourceId,
          { station, kind: f.kind, revision: f.revision },
        ],
      );
      await fresh();
      return { replayed: false };
    });
  };
}
