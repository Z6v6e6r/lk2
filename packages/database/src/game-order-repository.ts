import type { Pool, PoolClient } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export type OrderActor = { tenantId: string; actorId: string; correlationId: string };
export type OrderCommand = { operation: string; keyDigest: string; payloadDigest: string };
type Receipt = { aggregateId: string; version: number; payloadDigest: string; outcome: unknown };
type Event = {
  tenantId: string;
  aggregateId: string;
  aggregateVersion: number;
  eventId: string;
  commandId: string;
  occurredAt: string;
  type: string;
};

export type BookingContext = {
  bookingId: string;
  bookingState: string;
  holdExpiresAt: Date;
  quoteExpiresAt: Date;
  gameId: string;
  gameEligible: boolean;
  contactId: string;
  contactVersion: number;
  payerId: string;
  intervalId: string;
  stationId: string;
  courtId: string;
  serviceId: string;
  serviceVersion: number;
  startsAt: Date;
  endsAt: Date;
  poolVersion: number;
  mappingVersion: number;
  enabled: boolean;
  priceVersion: number;
  termsVersion: number;
  amountMinor: number;
  currency: 'RUB';
  profile: unknown;
  revoked: boolean;
  protectionRevision: number;
};
export type ProtectionRow = {
  revision: number;
  evidenceId: string;
  verifiedAt: Date;
  validUntil: Date;
  state: 'PENDING' | 'VERIFIED' | 'UNKNOWN' | 'CONFLICT' | 'LOST';
};
export type OrderRow = {
  orderId: string;
  gameId: string;
  bookingId: string;
  payerId: string;
  contactId: string;
  amountMinor: number;
  capturedMinor: number;
  version: number;
  snapshot: unknown;
};
export type AttemptRow = {
  attemptId: string;
  state: string;
  amountMinor: number;
  bankId: string | null;
  observation: unknown;
};
export type OrderLookup = { holdId: string; quoteId: string; contactId: string; gameId: string };
export type ReceiptBinding = Readonly<{
  tenantId: string;
  payerId: string;
  contactId: string;
  version: number;
}>;
export type ResolveReceiptContact = (
  client: PoolClient,
  binding: ReceiptBinding,
) => Promise<ReceiptBinding | null>;

export class GameOrderRepository {
  constructor(private readonly pool: Pool) {}
  run<T>(actor: OrderActor, execute: (tx: GameOrderTransaction) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, actor.tenantId, (client) =>
      execute(new GameOrderTransaction(client, actor)),
    );
  }
}

export class GameOrderTransaction {
  constructor(
    private readonly client: PoolClient,
    private readonly actor: OrderActor,
  ) {}
  private get tenant() {
    return this.actor.tenantId;
  }
  resolveContact(resolve: ResolveReceiptContact, binding: ReceiptBinding) {
    return resolve(this.client, binding);
  }
  private async write(sql: string, values: unknown[]) {
    const result = await this.client.query(sql, values);
    if (result.rowCount !== 1) throw new Error('SALE_VERSION_CONFLICT');
  }
  async activePayer() {
    return !!(await queryOne(
      this.client,
      `select u.id from identity.users u join identity.tenants t on t.id=u.tenant_id
      where u.tenant_id=$1 and u.id=$2 and u.status='ACTIVE' and t.active for share of u,t`,
      [this.tenant, this.actor.actorId],
    ));
  }
  async receipt(command: OrderCommand) {
    const args = [this.tenant, this.actor.actorId, command.operation, command.keyDigest];
    // Serialize even identical keys targeting different holds/orders. No transport
    // calls or transactions spanning a provider request.
    await this.client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      args.join('/'),
    ]);
    return queryOne<Receipt>(
      this.client,
      `select c.aggregate_id "aggregateId", c.aggregate_version version,
      c.payload_digest "payloadDigest", a.new_value outcome
      from games.sale_commands c join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
      where c.tenant_id=$1 and c.actor_id=$2 and c.operation=$3 and c.key_digest=$4`,
      args,
    );
  }
  lockOrder(orderId: string) {
    return queryOne<OrderRow>(
      this.client,
      `select o.id "orderId",o.game_id "gameId", o.booking_id "bookingId",
      o.payer_id "payerId",o.receipt_contact_id "contactId", o.amount_minor "amountMinor",
      o.captured_minor "capturedMinor",o.revision version, a.new_value snapshot
      from games.sale_orders o
      join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.operation='createGameOrder'
      join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
      where o.tenant_id=$1 and o.id=$2 for update of o`,
      [this.tenant, orderId],
    );
  }
  lockBooking(key: OrderLookup | OrderRow) {
    const create = 'holdId' in key;
    // The quote, resource, interval and seller version are joined through the
    // composite keys in 0146. An interval lock fences concurrent protection appends.
    return queryOne<BookingContext>(
      this.client,
      `select b.id "bookingId", b.state "bookingState",
      b.expires_at "holdExpiresAt", q.expires_at "quoteExpiresAt", b.payer_id "payerId", g.id "gameId",
      (g.organizer_user_id=b.payer_id and g.station_id=i.station_id and g.court_id=b.court_id and
       g.starts_at=b.starts_at and g.ends_at=b.ends_at and g.kind='PRIVATE' and g.visibility='PRIVATE'
       and g.payment_mode='ORGANIZER_PAYS' and g.lifecycle_state in ('DRAFT','PROVISIONING')
       and (g.booking_id is null or g.booking_id=b.id)) "gameEligible",
      c.id "contactId", c.version "contactVersion",
      i.id "intervalId",i.station_id "stationId", i.court_id "courtId",i.service_id "serviceId",
      i.service_version "serviceVersion",i.starts_at "startsAt",i.ends_at "endsAt",
      i.pool_version "poolVersion",i.mapping_version "mappingVersion",
      (r.enabled and i.archived_at is null and r.mapping_version=i.mapping_version) enabled,
      i.price_version "priceVersion",q.terms_version "termsVersion",q.amount_minor "amountMinor",q.currency,
      q.protection_revision "protectionRevision", p.revoked_at is not null revoked,
      jsonb_build_object('tenantId',p.tenant_id,'stationId',p.station_id,'sellerProfileId',p.profile_id,
        'sellerProfileVersion',p.profile_version,'serviceId',p.service_id,'serviceVersion',p.service_version,
        'sellerId',p.seller_id,'sellerKind',p.seller_kind,'environment',p.environment,'channel',p.channel,
        'state','published','validFrom',p.valid_from,'validUntil',p.valid_until,
        'acquiringRouteId',p.acquiring_route_id,'fiscalRouteId',p.fiscal_route_id,
        'fiscalIssuer',p.fiscal_issuer,'fiscalPolicyVersion',p.fiscal_policy_version) profile
      from games.sale_bookings b
      join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id
      join games.sale_intervals i on i.tenant_id=b.tenant_id and i.id=b.interval_id
      join games.sale_resources r on r.tenant_id=b.tenant_id and r.court_id=i.court_id
      join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
      join games.games g on g.tenant_id=b.tenant_id and g.id=$2
      join profile.contacts c on c.tenant_id=b.tenant_id and c.id=$3 and c.user_id=b.payer_id and c.type in ('EMAIL','PHONE')
      where b.tenant_id=$1 and b.source='customer' and
        (($4::uuid is not null and b.id=$4) or (b.hold_id=$5 and b.quote_id=$6 and b.payer_id=$7))
      for update of b,i for share of p,q,r,g,c`,
      [
        this.tenant,
        key.gameId,
        key.contactId,
        create ? null : key.bookingId,
        create ? key.holdId : null,
        create ? key.quoteId : null,
        this.actor.actorId,
      ],
    );
  }
  async coverage(intervalId: string) {
    const proof = await queryOne<ProtectionRow>(
      this.client,
      `select revision, evidence_id "evidenceId",verified_at "verifiedAt",
      valid_until "validUntil", state from games.sale_protection where tenant_id=$1 and interval_id=$2
      order by revision desc limit 1 for share`,
      [this.tenant, intervalId],
    );
    const now = await queryOne<{ now: Date }>(this.client, 'select clock_timestamp() as now');
    if (!now) throw new Error('SALE_VERSION_CONFLICT');
    return { proof, now: now.now };
  }
  async insertOrder(orderId: string, booking: BookingContext, quoteId: string) {
    await this.write(
      `insert into games.sale_orders(tenant_id,id,game_id,booking_id,quote_id,payer_id,receipt_contact_id,amount_minor)
      values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
      [
        this.tenant,
        orderId,
        booking.gameId,
        booking.bookingId,
        quoteId,
        booking.payerId,
        booking.contactId,
        booking.amountMinor,
      ],
    );
  }
  attempt(orderId: string, attemptId?: string) {
    return queryOne<AttemptRow>(
      this.client,
      `select t.id "attemptId", t.state,t.amount_minor "amountMinor",m.external_id "bankId",
      (select a.new_value from games.sale_commands c
        join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
        where c.tenant_id=t.tenant_id and c.aggregate_id=t.order_id and a.resource_id=t.id and a.resource_type='game_sale_attempt'
        order by c.aggregate_version desc limit 1) observation
      from games.sale_attempts t left join integration.external_entity_map m
      on m.tenant_id=t.tenant_id and m.external_system='ALFA_TEST' and m.entity_type='game_payment' and m.internal_id=t.id
      where t.tenant_id=$1 and t.order_id=$2 and t.merchant_reference=t.id
      and (($3::uuid is null and t.state<>'declined') or t.id=$3) for update of t`,
      [this.tenant, orderId, attemptId ?? null],
    );
  }
  async saveAttempt(
    order: OrderRow,
    attemptId: string,
    state: string,
    previous: AttemptRow | undefined,
    bankId: string | null,
  ) {
    if (!previous) {
      await this.write(
        `insert into games.sale_attempts(tenant_id,id,order_id,merchant_reference,amount_minor,state)
        values ($1,$2,$3,$2,$4,$5) on conflict do nothing`,
        [this.tenant, attemptId, order.orderId, order.amountMinor, state],
      );
    } else {
      await this.write(
        `update games.sale_attempts set state=$4 where tenant_id=$1 and id=$2 and order_id=$3
        and state not in ('declined','captured')`,
        [this.tenant, attemptId, order.orderId, state],
      );
    }
    if (bankId !== null && !previous?.bankId) {
      await this.write(
        `insert into integration.external_entity_map
        (tenant_id,external_system,entity_type,internal_id,external_id,last_synced_at,sync_status)
        values ($1,'ALFA_TEST','game_payment',$2,$3,clock_timestamp(),'synced') on conflict do nothing`,
        [this.tenant, attemptId, bankId],
      );
    }
    const capture = state === 'captured';
    await this.write(
      `update games.sale_orders set revision=revision+1,
      captured_minor=case when $4 then amount_minor else 0 end
      where tenant_id=$1 and id=$2 and revision=$3 and captured_minor=0`,
      [this.tenant, order.orderId, order.version, capture],
    );
    if (capture) {
      await this.write(
        `insert into games.sale_documents(tenant_id,id,order_id,kind,state)
        values ($1,gen_random_uuid(),$2,'prepayment','pending')`,
        [this.tenant, order.orderId],
      );
    }
  }
  // The parent order and booking were locked before saveAttempt recorded the
  // money. Keep those locks through a late change from confirmation to review.
  // An SQL error still aborts the entire transaction, including the capture.
  async confirmOrReview(confirm: () => Promise<boolean>, review: () => Promise<void>) {
    await this.client.query('savepoint sale_confirmation');
    if (!(await confirm())) {
      await this.client.query('rollback to savepoint sale_confirmation');
      await review();
    }
    await this.client.query('release savepoint sale_confirmation');
  }

  async move(booking: BookingContext, state: string) {
    if (booking.bookingState === state) return;
    await this.write(
      `update games.sale_bookings set state=$4, revision=revision+1
      where tenant_id=$1 and id=$2 and state=$3 and state in ('held','payment_pending','unknown')`,
      [this.tenant, booking.bookingId, booking.bookingState, state],
    );
  }
  async record(
    command: OrderCommand,
    outcome: object,
    events: readonly [Event, ...Event[]],
    attemptId?: string,
  ) {
    const { actorId, correlationId } = this.actor;
    const event = events[0];
    await this.write(
      `insert into games.sale_commands
      (tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        this.tenant,
        event.commandId,
        actorId,
        command.operation,
        command.keyDigest,
        command.payloadDigest,
        event.aggregateId,
        event.aggregateVersion,
        event.eventId,
      ],
    );
    await this.write(
      `insert into audit.audit_log
      (tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
      values($1,$2,$3,$4,$5,$6,'success',$7,$8)`,
      [
        this.tenant,
        event.commandId,
        actorId,
        command.operation,
        attemptId ? 'game_sale_attempt' : 'game_sale_order',
        attemptId ?? event.aggregateId,
        correlationId,
        outcome,
      ],
    );
    for (const fact of events)
      await this.write(
        `insert into audit.outbox_events
      (tenant_id,id,event_type,aggregate_id,correlation_id,payload) values($1,$2,$3,$4,$5,$6)`,
        [this.tenant, fact.eventId, fact.type, fact.aggregateId, correlationId, fact],
      );
  }
  async status(orderId: string) {
    return queryOne<{
      bookingState: string;
      updatedAt: Date;
      paymentStatus: string;
      receiptStatus: string;
      serviceStatus: string;
      refundStatus: string;
    }>(
      this.client,
      `select b.state "bookingState",
      (select max(a.occurred_at) from games.sale_commands c join audit.audit_log a
       on c.tenant_id=a.tenant_id and c.id=a.id where c.tenant_id=o.tenant_id and c.aggregate_id=o.id) "updatedAt",
      coalesce((select t.state from games.sale_attempts t where t.tenant_id=o.tenant_id and t.order_id=o.id
        order by (t.state='declined') limit 1),'not_started') "paymentStatus",
      coalesce((select d.state from games.sale_documents d where d.tenant_id=o.tenant_id and d.order_id=o.id
          and d.kind='prepayment'),'not_started') "receiptStatus",
      coalesce((select s.service_status from games.sale_attendance s where s.tenant_id=o.tenant_id and s.order_id=o.id
        order by s.revision desc limit 1),'not_provided') "serviceStatus",
      case when exists(select from games.sale_refunds f where f.tenant_id=o.tenant_id and f.order_id=o.id and f.state='unknown') then 'unknown'
        when o.refund_reserved_minor>0 or exists(select from games.sale_refunds f
          where f.tenant_id=o.tenant_id and f.order_id=o.id and f.state='confirmed'
          and not exists(select from games.sale_commands k where k.tenant_id=f.tenant_id and k.aggregate_id=f.id
            and k.aggregate_version=f.revision and k.operation='closeGameSaleRefund')) then 'pending'
        when o.refunded_minor=o.amount_minor then 'refunded'
        when o.refunded_minor>0 then 'partial'
        when exists(select from games.sale_refunds f where f.tenant_id=o.tenant_id and f.order_id=o.id and f.state='requested') then 'review'
        else 'none' end "refundStatus"
      from games.sale_orders o join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id
      where o.tenant_id=$1 and o.id=$2 and o.payer_id=$3`,
      [this.tenant, orderId, this.actor.actorId],
    );
  }
  async receive(eventId: string) {
    const result = await this.client.query(
      `insert into audit.inbox_events(tenant_id,consumer_name,event_id)
      values ($1,'game_payment:'||$1::uuid::text,$2) on conflict do nothing`,
      [this.tenant, eventId],
    );
    return result.rowCount === 1;
  }
  async pending(
    limit: number,
    scope: {
      stationId: string;
      sellerProfileId: string;
      sellerProfileVersion: number;
      merchantId: string;
      sellerId: string;
      acquiringRouteId: string;
    },
  ) {
    return (
      await this.client.query<{ orderId: string; attemptId: string }>(
        `select t.id "attemptId",t.order_id "orderId"
      from games.sale_attempts t
      join games.sale_orders o on o.tenant_id=t.tenant_id and o.id=t.order_id
      join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
      join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
      join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.operation='createGameOrder'
      join audit.audit_log origin on origin.tenant_id=c.tenant_id and origin.id=c.id
      where t.tenant_id=$1 and t.state not in ('captured','declined')
        and q.station_id=$3 and q.profile_id=$4 and q.profile_version=$5
        and origin.new_value #>> '{order,seller,merchantId}'=$6
        and p.seller_id=$7 and p.acquiring_route_id=$8 and p.environment='test'
      order by (select max(a.occurred_at) from audit.audit_log a where a.tenant_id=t.tenant_id
        and a.resource_type='game_sale_attempt' and a.resource_id=t.id) nulls first,t.id limit $2`,
        [
          this.tenant,
          limit,
          scope.stationId,
          scope.sellerProfileId,
          scope.sellerProfileVersion,
          scope.merchantId,
          scope.sellerId,
          scope.acquiringRouteId,
        ],
      )
    ).rows;
  }
  // A transient failure must advance the per-profile poll rotation too.
  // Only command-linked observations can change the financial state.
  async recordPollFailure(orderId: string, attemptId: string) {
    await this.client.query(
      `insert into audit.audit_log
      (tenant_id,actor_id,action,resource_type,resource_id,result,reason,correlation_id,occurred_at)
      select t.tenant_id,$4,'gameSalePollFailed','game_sale_attempt',t.id,'failed','RECONCILE_RETRY',$5,clock_timestamp()
      from games.sale_attempts t where t.tenant_id=$1 and t.order_id=$2 and t.id=$3
        and t.state not in ('declined','captured')`,
      [this.tenant, orderId, attemptId, this.actor.actorId, this.actor.correlationId],
    );
  }
}
