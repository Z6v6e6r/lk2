import { randomUUID as uuid } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  queryOne,
  withTenantTransaction,
} from '../../../../../packages/database/src/connection.js';
import type { OrderCommand } from '../../../../../packages/database/src/game-order-repository.js';
import { requireSale } from '../local-orders/order.js';
import { deadlines } from '../open-rules/rules.js';
import type { PersonalOrder, ShareBook } from '../share-settlement/ledger.js';
import { checkMode, Missing, principal, type OpenOptions, type Principal } from './contract.js';

export type Booking = {
  bookingId: string;
  organizerId: string;
  state: string;
  holdExpiresAt: Date;
  quoteId: string;
  intervalId: string;
  courtId: string;
  startsAt: Date;
  endsAt: Date;
  timeZone: string;
  poolVersion: number;
  mappingVersion: number;
  priceVersion: number;
  termsVersion: number;
  amountMinor: number;
  serviceId: string;
  serviceVersion: number;
  profile: unknown;
  enabled: boolean;
  protectionRevision: number;
};
export type Roster = {
  gameId: string;
  revision: number;
  seatVersions: number[];
  state: string;
  closesAt: Date;
  topupUntil: Date;
  declinedOffer: boolean;
  scheduled: boolean;
};
export type Application = {
  id: string;
  playerId: string | null;
  seat: number | null;
  revision: number;
  state: 'queued' | 'invited' | 'held' | 'pending' | 'paid' | 'left' | 'expired' | 'covered';
  position: number | null;
  expiresAt: Date | null;
  coveredBy: string | null;
};
export type OrderRecord = {
  kind: 'seat' | 'topup';
  offerId: string;
  detached: PersonalOrder['detached'];
  paymentRevision: number;
  bankId: string | null;
  id: string;
  payerId: string;
  contactId: string;
  attemptId: string;
  amountMinor: number;
  state: string;
  revision: number;
  snapshot: { order: PersonalOrder; offerId: string; documents: ShareBook['documents'] };
  documentIds: string[];
};

export async function inStore<T>(
  options: OpenOptions,
  subject: Principal,
  run: (tx: Store) => Promise<T>,
) {
  checkMode(options);
  const actor = principal.parse(subject);
  return withTenantTransaction(options.pool, actor.tenantId, async (db) => {
    await db.query(
      "select set_config('app.open_actor_id',$1,true),set_config('app.open_payer_id',$1,true)",
      [actor.actorId],
    );
    const allowed = await queryOne(
      db,
      `select 1 from identity.tenants t join pg_roles p on p.rolname=current_user
   where t.id=$1 and t.tenant_key=$2 and t.active and not p.rolsuper and not p.rolbypassrls for share of t`,
      [actor.tenantId, actor.tenantKey],
    );
    requireSale(allowed, 'FORBIDDEN');
    return run(new Store(db, actor, options));
  });
}
export class Store {
  constructor(
    readonly db: PoolClient,
    readonly actor: Principal,
    readonly options: OpenOptions,
  ) {}
  get tenant() {
    return this.actor.tenantId;
  }
  async one(sql: string, args: unknown[]) {
    const r = await this.db.query(sql, args);
    requireSale(r.rowCount === 1);
  }
  async active() {
    requireSale(
      await queryOne(
        this.db,
        "select 1 from identity.users where tenant_id=$1 and id=$2 and status='ACTIVE' for share",
        [this.tenant, this.actor.actorId],
      ),
      'FORBIDDEN',
    );
  }
  async now() {
    const t =
      this.options.testNow?.() ??
      (await queryOne<{ now: Date }>(this.db, 'select clock_timestamp() as now'))?.now;
    requireSale(t && Number.isSafeInteger(t.getTime()));
    return t.getTime();
  }
  async prior(c: OrderCommand) {
    const { actorId, stationId } = this.actor;
    const args = [this.tenant, actorId, c.operation, c.keyDigest];
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [args.join('/')]);
    const row = await queryOne<{ digest: string; stationId: string; response: object }>(
      this.db,
      `
   select c.payload_digest digest,r.station_id "stationId",r.response from games.sale_commands c
   left join games.open_command_results r on r.tenant_id=c.tenant_id and r.command_id=c.id and r.actor_id=c.actor_id
   where c.tenant_id=$1 and c.actor_id=$2 and c.operation=$3 and c.key_digest=$4`,
      args,
    );
    if (!row) return;
    requireSale(row.response && row.digest === c.payloadDigest && row.stationId === stationId);
    return row.response;
  }
  async record(
    c: OrderCommand,
    gameId: string,
    version: number,
    response: object,
    correlationId: string,
    invitation?: object,
  ) {
    const { actorId, stationId } = this.actor;
    const commandId = uuid(),
      eventId = uuid();
    const fact = {
      schemaVersion: 1,
      tenantId: this.tenant,
      commandId,
      eventId,
      aggregateId: gameId,
      aggregateVersion: version,
      operation: c.operation,
      requiresReview:
        ('requiresReview' in response && response.requiresReview === true) ||
        ('status' in response && response.status === 'reconciling'),
    };
    await this.one(
      `insert into games.sale_commands(tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        this.tenant,
        commandId,
        actorId,
        c.operation,
        c.keyDigest,
        c.payloadDigest,
        gameId,
        version,
        eventId,
      ],
    );
    await this.one(
      `insert into games.open_command_results(tenant_id,command_id,actor_id,station_id,game_id,response,invitation)
 values($1,$2,$3,$4,$5,$6,$7)`,
      [this.tenant, commandId, actorId, stationId, gameId, response, invitation ?? null],
    );
    await this.one(
      `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,$3,$4,'open_game',$5,'success',$6,$7)`,
      [this.tenant, commandId, actorId, c.operation, gameId, correlationId, fact],
    );
    await this.one(
      `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
 values($1,$2,'open_game.changed',$3,$4,$5)`,
      [this.tenant, eventId, gameId, correlationId, fact],
    );
  }
  async lock(target: { holdId: string } | { gameId: string }) {
    const row = await queryOne<Booking>(
      this.db,
      `select b.id "bookingId",b.payer_id "organizerId",b.state,b.expires_at "holdExpiresAt",
 b.quote_id "quoteId",b.interval_id "intervalId",b.court_id "courtId",b.starts_at "startsAt",b.ends_at "endsAt",r.time_zone "timeZone",
 i.pool_version "poolVersion",i.mapping_version "mappingVersion",i.price_version "priceVersion",
 q.terms_version "termsVersion",q.amount_minor "amountMinor",i.service_id "serviceId",i.service_version "serviceVersion",
 q.protection_revision "protectionRevision",
 (r.enabled and r.mapping_version=i.mapping_version and i.archived_at is null and p.revoked_at is null and l.publication_status='PUBLISHED' and l.timezone=r.time_zone) enabled,
 jsonb_build_object('tenantId',p.tenant_id,'stationId',p.station_id,'sellerProfileId',p.profile_id,
 'sellerProfileVersion',p.profile_version,'serviceId',p.service_id,'serviceVersion',p.service_version,
 'sellerId',p.seller_id,'sellerKind',p.seller_kind,'environment',p.environment,'channel',p.channel,
 'state','published','validFrom',p.valid_from,'validUntil',p.valid_until,
 'acquiringRouteId',p.acquiring_route_id,'fiscalRouteId',p.fiscal_route_id,
 'fiscalIssuer',p.fiscal_issuer,'fiscalPolicyVersion',p.fiscal_policy_version) profile
 from games.sale_bookings b
 join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id
 join games.sale_intervals i on i.tenant_id=b.tenant_id and i.id=b.interval_id
 join games.sale_resources r on r.tenant_id=b.tenant_id and r.court_id=b.court_id
 join locations.profiles l on l.tenant_id=b.tenant_id and l.id=i.station_id
 join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
 where b.tenant_id=$1 and i.station_id=$2 and p.environment='test' and b.source='customer'
 and (b.hold_id=$3 or b.id=(select booking_id from games.open_rosters where tenant_id=$1 and game_id=$4))
 for update of b,i for share of p,q,r,l`,
      [
        this.tenant,
        this.actor.stationId,
        'holdId' in target ? target.holdId : null,
        'gameId' in target ? target.gameId : null,
      ],
    );
    if (!row) throw new Missing();
    return row;
  }
  async create(b: Booking, gameId: string) {
    const { recruitmentClosesAt, topUpExpiresAt } = deadlines(b.startsAt.toISOString());
    await this.one(
      `update games.sale_bookings b set state='payment_pending',revision=revision+1 where tenant_id=$1 and id=$2 and state='held'
 and not exists(select 1 from games.sale_orders where tenant_id=$1 and booking_id=$2)`,
      [this.tenant, b.bookingId],
    );
    await this.one(
      `insert into games.games
 (tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,court_id,booking_id,
 starts_at,ends_at,timezone,capacity,waitlist_enabled,payment_mode,sport_code)
 values($1,$2,$3,'Открытая игра','FRIENDLY','PRIVATE','DRAFT',$4,$5,$6,$7,$8,$9,4,true,'SPLIT','PADEL')`,
      [
        this.tenant,
        gameId,
        b.organizerId,
        this.actor.stationId,
        b.courtId,
        b.bookingId,
        b.startsAt,
        b.endsAt,
        b.timeZone,
      ],
    );
    await this.one(
      `insert into games.open_rosters(tenant_id,game_id,booking_id,organizer_id,quote_id,starts_at,closes_at,topup_until,revision,state)
 values($1,$2,$3,$4,$5,$6,$7,$8,1,'draft')`,
      [
        this.tenant,
        gameId,
        b.bookingId,
        b.organizerId,
        b.quoteId,
        b.startsAt,
        recruitmentClosesAt,
        topUpExpiresAt,
      ],
    );
  }
  async load(gameId: string, b: Booking) {
    const args = [this.tenant, gameId];
    const r = await queryOne<Roster>(
      this.db,
      `select r.game_id "gameId",r.revision,r.seat_versions "seatVersions",r.state,r.closes_at "closesAt",r.topup_until "topupUntil", (g.lifecycle_state='SCHEDULED') scheduled,
 exists(select 1 from games.sale_commands c where c.tenant_id=r.tenant_id and c.aggregate_id=r.game_id
 and c.actor_id=r.organizer_id and c.operation='open.declineTopUp') "declinedOffer"
 from games.open_rosters r join games.games g on g.tenant_id=r.tenant_id and g.id=r.game_id
 where r.tenant_id=$1 and r.game_id=$2 and r.booking_id=$3 and g.booking_id=r.booking_id and g.payment_mode='SPLIT'
 and g.organizer_user_id=r.organizer_id and g.station_id=$4 and g.court_id=$5 and g.starts_at=$6 and g.ends_at=$7
 and g.capacity=4 and (
   (r.state<>'cancelled' and g.lifecycle_state in ('DRAFT','SCHEDULED'))
   or (r.state='cancelled' and g.lifecycle_state='CANCELLED')
 ) for update of r,g`,
      [...args, b.bookingId, this.actor.stationId, b.courtId, b.startsAt, b.endsAt],
    );
    if (!r) throw new Missing();
    const apps = (
      await this.db.query<Application>(
        `select id,player_id "playerId",seat,revision,state,queue_position position,expires_at "expiresAt",covered_by "coveredBy"
 from games.open_applications where tenant_id=$1 and game_id=$2 order by queue_position nulls last,id for update`,
        args,
      )
    ).rows;
    const orders = (
      await this.db.query<OrderRecord>(
        `select o.id,o.payer_id "payerId",o.receipt_contact_id "contactId",o.amount_minor "amountMinor",
 o.state,o.revision,t.attempt_id "attemptId",t.snapshot,
 o.kind,o.offer_id "offerId",t.detached,t.payment_revision "paymentRevision",t.bank_id "bankId",
 array(select d.id from games.open_share_documents d where d.tenant_id=o.tenant_id and d.order_id=o.id and d.payer_id=$3 order by d.id) "documentIds"
 from games.open_share_orders o left join games.open_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id
 where o.tenant_id=$1 and o.game_id=$2 order by o.roster_version,o.id for update of o`,
        [...args, this.actor.actorId],
      )
    ).rows;
    return { r, apps, orders, b };
  }
  async app(r: Roster, a: Application) {
    await this.one(
      `insert into games.open_applications as old(tenant_id,game_id,id,player_id,seat,revision,state,queue_position,expires_at,covered_by,closes_at)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
 on conflict (tenant_id,id) do update set seat=excluded.seat,revision=excluded.revision,state=excluded.state,
 queue_position=excluded.queue_position,expires_at=excluded.expires_at
 where old.game_id=excluded.game_id and old.player_id=excluded.player_id and old.revision+1=excluded.revision`,
      [
        this.tenant,
        r.gameId,
        a.id,
        a.playerId,
        a.seat,
        a.revision,
        a.state,
        a.position,
        a.expiresAt,
        a.coveredBy,
        r.closesAt,
      ],
    );
  }
  async bump(r: Roster, state: string) {
    await this.one(
      `update games.open_rosters set revision=revision+1,state=$4,seat_versions=$5
 where tenant_id=$1 and game_id=$2 and revision=$3`,
      [this.tenant, r.gameId, r.revision, state, r.seatVersions],
    );
  }
}
export type Loaded = Awaited<ReturnType<Store['load']>>;
