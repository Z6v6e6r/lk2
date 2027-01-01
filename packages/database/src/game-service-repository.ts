import { randomUUID } from 'node:crypto';
import { gameDomainEventSchema } from '@phub/games';
import type { Pool, PoolClient } from 'pg';
import { queryOne, withTenantTransaction } from './connection.js';

export type FactActor = Readonly<{
  tenantId: string;
  actorId: string;
  stationId: string;
  courtId: string;
  correlationId: string;
}>;
export type FactCommand = {
  operation: 'recordGameSaleAttendance' | 'cancelGameSale';
  keyDigest: string;
  payloadDigest: string;
};
export type SaleSource = {
  orderId: string;
  version: number;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  reservedMinor: number;
  payerId: string;
  bookingId: string;
  gameId: string;
  sellerId: string;
  sellerProfileId: string;
  sellerProfileVersion: number;
  termsVersion: number;
  serviceId: string;
  serviceVersion: number;
  priceVersion: number;
};
type LockedGame = {
  gameState: string;
  gameVersion: number;
  bookingState: string;
  bookingVersion: number;
  startsAt: string;
  endsAt: string;
};
type Member = { participantId: string; userId: string; role: string };
export type ServiceRecord = {
  orderId: string;
  bookingId: string;
  participantId: string;
  version: number;
  actorId: string;
  recordedAt: string;
  axis: 'attendance' | 'service';
  attendanceStatus: 'present' | 'absent' | 'not_marked';
  serviceStatus: 'provided' | 'not_provided';
  correctionEvidenceId: string | null;
};
type ServiceProjection = Pick<
  ServiceRecord,
  'serviceStatus' | 'correctionEvidenceId' | 'actorId'
> & { revision: number };
export type LockedSale = SaleSource &
  LockedGame & {
    members: Member[];
    settled: boolean;
    history: unknown[];
    projection: ServiceProjection[];
    cancellation: boolean;
    receiptPending: boolean;
    now: string;
  };
export class FactConflict extends Error {}
function requireRow(value: unknown): asserts value {
  if (!value) throw new FactConflict();
}

// Keep the original PostgreSQL microseconds. C05 must be able to compare an
// event timestamp to endsAt, including at the first instant of eligibility.
const utc = (field: string) =>
  `to_char(${field} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export function withGameFacts<T>(
  pool: Pool,
  actor: FactActor,
  run: (tx: GameFactsTx) => Promise<T>,
) {
  return withTenantTransaction(pool, actor.tenantId, async (db) => {
    await db.query("set local lock_timeout='3s'");
    return run(new GameFactsTx(db, actor));
  });
}

export class GameFactsTx {
  constructor(
    private readonly db: PoolClient,
    private readonly actor: FactActor,
  ) {}

  private async write(sql: string, values: unknown[]) {
    const result = await this.db.query(sql, values);
    requireRow(result.rowCount === 1);
  }

  async receipt(command: FactCommand) {
    const { tenantId, actorId } = this.actor;
    const values = [tenantId, actorId, command.operation, command.keyDigest];
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(values),
    ]);
    return queryOne<{
      digest: string;
      result: unknown;
      orderId: string;
      version: number;
      id: string;
    }>(
      this.db,
      `select c.payload_digest digest,c.aggregate_id "orderId",c.aggregate_version version,c.id,a.new_value result
      from games.sale_commands c left join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
        and a.actor_id=c.actor_id and a.action=c.operation and a.resource_id=c.aggregate_id and a.result='success'
        and a.resource_type=(case c.operation when 'cancelGameSale' then 'game_sale_cancellation' else 'game_service_fact' end)
      where c.tenant_id=$1 and c.actor_id=$2 and c.operation=$3 and c.key_digest=$4`,
      values,
    );
  }

  // Match L06/L11 and L08 lock order. Never switch to a newly published seller
  // or consider a legacy game with no original LK2 sale and command receipt.
  async lock(orderId: string): Promise<LockedSale | undefined> {
    const { tenantId, stationId, courtId } = this.actor;
    const args = [tenantId, orderId];
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [
      (tenantId + ':' + courtId).toLowerCase(),
    ]);
    const orders = (
      await this.db.query<SaleSource>(
        `select o.id "orderId",o.revision version,o.amount_minor "amountMinor",o.captured_minor "capturedMinor",
       o.refunded_minor "refundedMinor",o.refund_reserved_minor "reservedMinor",o.payer_id "payerId",
       o.game_id "gameId",o.booking_id "bookingId",p.seller_id "sellerId",q.profile_id "sellerProfileId",
       q.profile_version "sellerProfileVersion",q.terms_version "termsVersion",q.service_id "serviceId",
       q.service_version "serviceVersion",i.price_version "priceVersion"
       from games.sale_orders o
       join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id and q.payer_id=o.payer_id
       join games.sale_intervals i on i.tenant_id=q.tenant_id and i.id=q.interval_id
       join games.sale_protection h on h.tenant_id=q.tenant_id and h.interval_id=q.interval_id
         and h.revision=q.protection_revision and h.mode='PREBLOCKED' and h.state='VERIFIED'
       join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id
         and p.profile_version=q.profile_version and p.environment='test'
       join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.actor_id=o.payer_id
         and c.operation='createGameOrder' and c.aggregate_version=1
       join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
         and a.action=c.operation and a.resource_type='game_sale_order' and a.resource_id=o.id and a.result='success'
       where o.tenant_id=$1 and o.id=$2 and q.station_id=$3 and i.court_id=$4
         and a.new_value @> jsonb_build_object('gameId',o.game_id,'bookingId',o.booking_id,
          'termsVersion',q.terms_version,'priceVersion',i.price_version,'order',jsonb_build_object(
            'tenantId',o.tenant_id,'orderId',o.id,'stationId',q.station_id,'courtId',i.court_id,
            'serviceId',q.service_id,'serviceVersion',q.service_version,'amountMinor',o.amount_minor,
            'currency','RUB','saleScope','NEW_SALE_PREBLOCKED','seller',jsonb_build_object('profile',
              jsonb_build_object('tenantId',o.tenant_id,'stationId',q.station_id,'sellerId',p.seller_id,
              'sellerProfileId',q.profile_id,'sellerProfileVersion',q.profile_version,'environment','test',
              'serviceId',p.service_id,'serviceVersion',p.service_version,'channel',p.channel,
              'fiscalIssuer',p.fiscal_issuer,'fiscalPolicyVersion',p.fiscal_policy_version,
              'acquiringRouteId',p.acquiring_route_id,'fiscalRouteId',p.fiscal_route_id))))
         and (a.new_value#>>'{order,startsAt}')::timestamptz=i.starts_at
         and (a.new_value#>>'{order,endsAt}')::timestamptz=i.ends_at
       for update of o for share of q,p,h`,
        [...args, stationId, courtId],
      )
    ).rows;
    const order = orders[0];
    if (!order || orders.length !== 1) return;
    const attempts = (
      await this.db.query<{ valid: boolean; state: string }>(
        `select t.state,(t.id=t.merchant_reference and t.amount_minor=$3 and
        f.observation @> jsonb_build_object('attemptId',t.id,'paymentStatus',t.state,'review',false) and
        ((t.state='captured' and f.observation->'finalDeclineEvidence'='null'::jsonb) or
        (t.state='declined' and (f.observation->>'finalDeclineEvidence')::uuid is not null))) valid
       from games.sale_attempts t left join lateral (
         select a.new_value observation from games.sale_commands c join audit.audit_log a
           on a.tenant_id=c.tenant_id and a.id=c.id and a.resource_id=t.id and a.result='success'
         where c.tenant_id=t.tenant_id and c.aggregate_id=t.order_id and a.resource_type='game_sale_attempt'
         order by c.aggregate_version desc limit 1
       ) f on true where t.tenant_id=$1 and t.order_id=$2 order by t.id for update of t`,
        [...args, order.amountMinor],
      )
    ).rows;
    const game = await queryOne<LockedGame>(
      this.db,
      `select b.state "bookingState",b.revision "bookingVersion",g.lifecycle_state "gameState",
       g.revision::integer "gameVersion",${utc('b.starts_at')} "startsAt",${utc('b.ends_at')} "endsAt"
       from games.sale_bookings b join games.games g on g.tenant_id=b.tenant_id and g.booking_id=b.id
       where b.tenant_id=$1 and b.id=$2 and b.source='customer' and b.court_id=$3 and b.payer_id=$4
         and g.id=$5 and g.station_id=$6 and g.court_id=b.court_id and g.organizer_user_id=b.payer_id
         and g.starts_at=b.starts_at and g.ends_at=b.ends_at and g.kind='PRIVATE' and g.visibility='PRIVATE'
         and g.payment_mode='ORGANIZER_PAYS' and g.capacity=4
         and exists(select from games.sale_commands c where c.tenant_id=g.tenant_id
           and c.aggregate_id=g.id and c.operation='localGame.confirm')
       for update of b,g`,
      [tenantId, order.bookingId, courtId, order.payerId, order.gameId, stationId],
    );
    if (!game) return;
    const members = (
      await this.db.query<Member>(
        `select id "participantId",user_id "userId",role from games.participations
       where tenant_id=$1 and game_id=$2 and state='ACTIVE' order by id for share`,
        [tenantId, order.gameId],
      )
    ).rows;
    const balances = await queryOne<{
      clear: boolean;
      cancellation: boolean;
      receiptPending: boolean;
    }>(
      this.db,
      `select coalesce(sum(amount_minor) filter(where state='confirmed'),0)=$3
       and count(*) filter(where state not in ('confirmed','rejected') or
        (state='confirmed' and recorded_evidence_id=verified_evidence_id))=0 as clear,
       exists(select from games.sale_commands c where c.tenant_id=$1 and c.aggregate_id=$2
         and c.operation='cancelGameSale') as cancellation,
       exists(select from games.sale_refunds f where f.tenant_id=$1 and f.order_id=$2 and f.state='confirmed'
         and not exists(select from games.sale_commands k where k.tenant_id=f.tenant_id and k.aggregate_id=f.id
           and k.aggregate_version=f.revision and k.operation='closeGameSaleRefund')) as "receiptPending"
       from games.sale_refunds where tenant_id=$1 and order_id=$2`,
      [...args, order.refundedMinor],
    );
    requireRow(balances);
    const history = (
      await this.db.query<{ fact: unknown }>(
        `select a.new_value fact from games.sale_commands c left join audit.audit_log a on a.id=c.id
        and a.tenant_id=c.tenant_id and a.actor_id=c.actor_id and a.action=c.operation and a.result='success'
        and a.resource_type='game_service_fact' and a.resource_id=c.aggregate_id
        and a.new_value @> jsonb_build_object('actorId',c.actor_id,'version',c.aggregate_version)
       where c.tenant_id=$1 and c.aggregate_id=$2 and c.operation='recordGameSaleAttendance'
       order by c.aggregate_version`,
        args,
      )
    ).rows.map((r) => r.fact);
    const projection = (
      await this.db.query<ServiceProjection>(
        `select revision,service_status "serviceStatus",recorded_by "actorId",correction_evidence_id "correctionEvidenceId"
       from games.sale_attendance where tenant_id=$1 and order_id=$2 order by revision for share`,
        args,
      )
    ).rows;
    const clock = await queryOne<{ now: string }>(
      this.db,
      `select ${utc('clock_timestamp()')} as now`,
    );
    requireRow(clock);
    const settled =
      attempts.every((t) => t.valid === true) &&
      attempts.filter((t) => t.state === 'captured').length === 1 &&
      order.capturedMinor === order.amountMinor &&
      order.reservedMinor === 0 &&
      balances.clear === true;
    return {
      ...order,
      ...game,
      members,
      history,
      projection,
      settled,
      cancellation: balances.cancellation,
      receiptPending: balances.receiptPending,
      now: clock.now,
    };
  }

  async claimEvidence(evidenceId: string) {
    const { tenantId } = this.actor;
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 2))', [
      tenantId + ':' + evidenceId,
    ]);
    const used = await queryOne(
      this.db,
      `select id from audit.audit_log where tenant_id=$1
      and resource_type='game_service_fact' and new_value->>'correctionEvidenceId'=$2 limit 1`,
      [tenantId, evidenceId],
    );
    requireRow(!used);
  }

  // 0146 revision is the court service revision only. Per-person attendance
  // lives in the command journal: neither a guest nor a visit consumes revision 1.
  async projectService(s: LockedSale, fact: ServiceRecord) {
    await this.write(
      `insert into games.sale_attendance
      (tenant_id,order_id,revision,attendance_status,service_status,recorded_by,correction_evidence_id)
      values($1,$2,$3,'not_marked',$4,$5,$6)`,
      [
        this.actor.tenantId,
        s.orderId,
        s.projection.length + 1,
        fact.serviceStatus,
        fact.actorId,
        fact.correctionEvidenceId,
      ],
    );
  }

  async cancel(s: LockedSale, commandId: string) {
    const { tenantId, actorId, correlationId } = this.actor;
    await this.write(
      `update games.games set lifecycle_state='CANCELLED',revision=revision+1,updated_at=clock_timestamp(),
       cancelled_at=clock_timestamp(),cancelled_by_user_id=$5,cancellation_reason_code='ORGANIZER_REQUEST'
       where tenant_id=$1 and id=$2 and booking_id=$3 and revision=$4 and organizer_user_id=$5
         and lifecycle_state='SCHEDULED' and starts_at>clock_timestamp()`,
      [tenantId, s.gameId, s.bookingId, s.gameVersion, actorId],
    );
    await this.write(
      `update games.sale_bookings set state='released',revision=revision+1
      where tenant_id=$1 and id=$2 and revision=$3 and source='customer' and payer_id=$4
        and state='confirmed' and starts_at>clock_timestamp()`,
      [tenantId, s.bookingId, s.bookingVersion, actorId],
    );
    const event = gameDomainEventSchema.parse({
      id: randomUUID(),
      type: 'game.cancelled.v1',
      tenantId,
      aggregateId: s.gameId,
      correlationId,
      occurredAt: new Date(s.now).toISOString(),
      payload: {
        gameId: s.gameId,
        aggregateRevision: String(s.gameVersion + 1),
        causationId: commandId,
        actorUserId: actorId,
        participantUserIds: s.members.map((m) => m.userId),
        reasonCode: 'ORGANIZER_REQUEST',
      },
    });
    await this.outbox(event.id, event.type, s.gameId, event.payload, s.now);
  }

  private outbox(id: string, type: string, aggregateId: string, payload: object, at: string) {
    return this.write(
      `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload,occurred_at)
      values($1,$2,$3,$4,$5,$6,$7)`,
      [this.actor.tenantId, id, type, aggregateId, this.actor.correlationId, payload, at],
    );
  }

  async record(
    s: LockedSale,
    command: FactCommand,
    commandId: string,
    decision: object,
    kind: 'booking.cancelled' | 'attendance.recorded' | 'reconciliation.required',
    review = false,
  ) {
    const { tenantId, actorId, correlationId } = this.actor;
    const version = s.version + 1;
    const eventId = randomUUID();
    await this.write(
      `update games.sale_orders set revision=revision+1 where tenant_id=$1 and id=$2 and revision=$3`,
      [tenantId, s.orderId, s.version],
    );
    await this.write(
      `insert into games.sale_commands
      (tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        tenantId,
        commandId,
        actorId,
        command.operation,
        command.keyDigest,
        command.payloadDigest,
        s.orderId,
        version,
        eventId,
      ],
    );
    await this.write(
      `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value,occurred_at)
      values($1,$2,$3,$4,$5,$6,'success',$7,$8,$9)`,
      [
        tenantId,
        commandId,
        actorId,
        command.operation,
        command.operation === 'cancelGameSale' ? 'game_sale_cancellation' : 'game_service_fact',
        s.orderId,
        correlationId,
        decision,
        s.now,
      ],
    );
    const event = {
      eventId,
      tenantId,
      type: kind,
      commandId,
      schemaVersion: 1,
      occurredAt: s.now,
      aggregateId: kind === 'booking.cancelled' ? s.bookingId : s.orderId,
      aggregateVersion: kind === 'booking.cancelled' ? s.bookingVersion + 1 : version,
    };
    await this.outbox(eventId, kind, event.aggregateId, event, s.now);
    if (review) {
      const follow = {
        ...event,
        eventId: randomUUID(),
        type: 'reconciliation.required',
        aggregateId: s.orderId,
        aggregateVersion: version,
      };
      await this.outbox(follow.eventId, follow.type, s.orderId, follow, s.now);
    }
  }
}
