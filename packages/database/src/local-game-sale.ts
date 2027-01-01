import { randomUUID } from 'node:crypto';
import { gameDomainEventSchema } from '@phub/games';
import type { Pool, PoolClient } from 'pg';
import { queryOne, withTenantTransaction } from './connection.js';
import { currentSaleProof } from './sale-protection-sql.js';
import { lockGameFriendPair } from './game-repository.js';

export type LocalGameScope = Readonly<{
  tenantId: string;
  actorId: string;
  stationId: string;
  courtId: string;
  correlationId: string;
  audience: 'user' | 'worker';
}>;
export type LocalGameCommand = { operation: string; keyDigest: string; payloadDigest: string };
export type LocalGameResult = {
  gameId: string;
  version: number;
  state: 'DRAFT' | 'SCHEDULED' | 'CANCELLED';
};

type Order = {
  id: string;
  gameId: string;
  bookingId: string;
  quoteId: string;
  payerId: string;
  amountMinor: number;
  capturedMinor: number;
  reservedMinor: number;
  refundedMinor: number;
  version: number;
};
type Attempt = {
  id: string;
  amountMinor: number;
  state: string;
  merchantReference: string;
  observedId: string | null;
  observedState: string | null;
  finalDeclineEvidence: string | null;
  review: boolean | null;
};
type Booking = {
  id: string;
  state: string;
  version: number;
  payerId: string;
  quoteId: string;
  intervalId: string;
  amountMinor: number;
  startsAt: Date;
  endsAt: Date;
  blockedUntil: Date;
  expiresAt: Date;
  quoteExpiresAt: Date;
  timeZone: string;
  poolVersion: number;
  mappingVersion: number;
  protectionRevision: number;
  active: boolean;
  published: boolean;
};
type Game = {
  id: string;
  version: number;
  state: string;
  correct: boolean;
};
type Receipt = { digest: string; result: unknown };

export class LocalGameConflict extends Error {
  constructor() {
    super('SALE_VERSION_CONFLICT');
  }
}

export function inLocalGameTransaction<T>(
  pool: Pool,
  scope: LocalGameScope,
  run: (tx: LocalGameTx) => Promise<T>,
) {
  return withTenantTransaction(pool, scope.tenantId, async (db) => {
    await db.query("set local lock_timeout='3s'");
    return run(new LocalGameTx(db, scope));
  });
}

export class LocalGameTx {
  constructor(
    private readonly db: PoolClient,
    private readonly scope: LocalGameScope,
  ) {}
  private async write(sql: string, args: unknown[], count = 1) {
    const changed = await this.db.query(sql, args);
    if (changed.rowCount !== count) throw new LocalGameConflict();
  }

  async receipt(cmd: LocalGameCommand) {
    const { tenantId, actorId } = this.scope;
    const args = [tenantId, actorId, cmd.operation, cmd.keyDigest];
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(args),
    ]);
    return queryOne<Receipt>(
      this.db,
      `select c.payload_digest digest,a.new_value result
      from games.sale_commands c join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
      where c.tenant_id=$1 and c.actor_id=$2 and c.operation=$3 and c.key_digest=$4
      and a.resource_type='local_game' and a.resource_id=c.aggregate_id`,
      args,
    );
  }

  // L06 court lock first. L08 locks order -> attempt -> booking/interval -> game.
  // Never wait for an order lock after taking the booking lock.
  async lock(holdId: string) {
    const { tenantId, stationId, courtId } = this.scope;
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [
      (tenantId + ':' + courtId).toLowerCase(),
    ]);
    const order = await queryOne<Order>(
      this.db,
      `select o.id,o.revision version,o.game_id "gameId",
      o.booking_id "bookingId",o.quote_id "quoteId",o.payer_id "payerId",o.amount_minor "amountMinor",
      o.captured_minor "capturedMinor",o.refund_reserved_minor "reservedMinor",o.refunded_minor "refundedMinor"
      from games.sale_orders o join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id
      where o.tenant_id=$1 and b.hold_id=$2 and b.court_id=$3 for update of o`,
      [tenantId, holdId, courtId],
    );
    const attempts = order
      ? (
          await this.db.query<Attempt>(
            `select t.id,t.amount_minor "amountMinor",t.state,
        t.merchant_reference "merchantReference",f.observation->>'attemptId' "observedId",
        f.observation->>'paymentStatus' "observedState",f.observation->>'finalDeclineEvidence' "finalDeclineEvidence",
        f.observation->'review' "review"
      from games.sale_attempts t left join lateral (
        select a.new_value observation from games.sale_commands c
        join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
        where c.tenant_id=t.tenant_id and c.aggregate_id=t.order_id and a.resource_type='game_sale_attempt'
        and a.resource_id=t.id order by c.aggregate_version desc limit 1
      ) f on true where t.tenant_id=$1 and t.order_id=$2 order by t.id for update of t`,
            [tenantId, order.id],
          )
        ).rows
      : [];
    const booking = await queryOne<Booking>(
      this.db,
      `select b.id,b.state,b.revision version,
      b.payer_id "payerId",b.quote_id "quoteId",i.id "intervalId",q.amount_minor "amountMinor",
      b.starts_at "startsAt",b.ends_at "endsAt",b.blocked_until "blockedUntil",b.expires_at "expiresAt",
      q.expires_at "quoteExpiresAt",r.time_zone "timeZone",i.pool_version "poolVersion",i.mapping_version "mappingVersion",
      q.protection_revision "protectionRevision",
      (r.enabled and i.archived_at is null and i.mapping_version=r.mapping_version and
       l.publication_status='PUBLISHED' and l.timezone=r.time_zone and u.status='ACTIVE' and t.active) active,
      (p.revoked_at is null and p.environment='test' and p.valid_from<=clock_timestamp() and p.valid_until>=i.ends_at) published
      from games.sale_bookings b
      join games.sale_quotes q on q.tenant_id=b.tenant_id and q.id=b.quote_id
      join games.sale_intervals i on i.tenant_id=b.tenant_id and i.id=b.interval_id
      join games.sale_resources r on r.tenant_id=b.tenant_id and r.court_id=b.court_id and r.station_id=i.station_id
      join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
      join locations.profiles l on l.tenant_id=r.tenant_id and l.id=r.station_id
      join identity.users u on u.tenant_id=b.tenant_id and u.id=b.payer_id
      join identity.tenants t on t.id=b.tenant_id
      where b.tenant_id=$1 and b.hold_id=$2 and b.source='customer' and b.court_id=$3 and i.station_id=$4
      for update of b,i for share of q,r,p,l,u,t`,
      [tenantId, holdId, courtId, stationId],
    );
    if (!booking) return null;
    // L08 may have created an order while we were waiting for a previously orderless hold.
    const current = await queryOne<{ id: string }>(
      this.db,
      'select id from games.sale_orders where tenant_id=$1 and booking_id=$2',
      [tenantId, booking.id],
    );
    if (current?.id !== order?.id) throw new LocalGameConflict();
    const games = await this.db.query<Game>(
      `select g.id,g.revision::integer version,g.lifecycle_state state,
      (g.organizer_user_id=$3 and g.station_id=$4 and g.court_id=$5 and g.starts_at=$6 and g.ends_at=$7
       and g.kind='PRIVATE' and g.visibility='PRIVATE' and g.payment_mode='ORGANIZER_PAYS' and g.capacity=4
       and exists(select from games.participations x where x.tenant_id=g.tenant_id and x.game_id=g.id
         and x.role='ORGANIZER' and x.user_id=$3 and x.state='ACTIVE')
       and exists(select from games.sale_commands c where c.tenant_id=g.tenant_id and c.aggregate_id=g.id
         and c.actor_id=$3 and c.operation='localGame.draft')) correct
      from games.games g where g.tenant_id=$1 and g.booking_id=$2 for update of g`,
      [tenantId, booking.id, booking.payerId, stationId, courtId, booking.startsAt, booking.endsAt],
    );
    if (games.rows.length > 1) throw new LocalGameConflict();
    return { booking, game: games.rows[0], order, attempts };
  }

  // Read only after locking the interval. A newer protection row fences the earlier quote.
  async proof(booking: Booking) {
    const row = await queryOne<{ now: Date; valid: boolean }>(
      this.db,
      `select clock_timestamp() as now,
      coalesce((select p.mode='PREBLOCKED' and p.state='VERIFIED' and p.revision >= $3
        and ${currentSaleProof}
        from games.sale_protection p where p.tenant_id=$1 and p.interval_id=$2
        order by p.revision desc limit 1 for share),false) valid`,
      [this.scope.tenantId, booking.intervalId, booking.protectionRevision],
    );
    if (!row) throw new LocalGameConflict();
    return row;
  }

  async friends(owner: string, gameId: string, requested?: readonly string[]) {
    const { tenantId } = this.scope;
    const ids =
      requested ??
      (
        await this.db.query<{ id: string }>(
          `select recipient_user_id id from games.friend_invitations
      where tenant_id=$1 and game_id=$2 and issued_at is null order by recipient_user_id`,
          [tenantId, gameId],
        )
      ).rows.map((r) => r.id);
    if (!ids.length) return [];
    for (const id of [...ids].sort()) await lockGameFriendPair(this.db, tenantId, owner, id);
    const allowed = await this.db.query<{ id: string }>(
      `select u.id from identity.users u
      join profile.friendships f on f.tenant_id=u.tenant_id and f.left_user_id=least($2::uuid,u.id)
       and f.right_user_id=greatest($2::uuid,u.id)
      where u.tenant_id=$1 and u.status='ACTIVE' and u.id<>$2 and u.id=any($3::uuid[])
        and not exists(select from messaging.user_blocks b where b.tenant_id=$1 and
        ((b.blocker_user_id=$2 and b.blocked_user_id=u.id) or (b.blocked_user_id=$2 and b.blocker_user_id=u.id)))
      order by u.id for share of u`,
      [tenantId, owner, ids],
    );
    return allowed.rows.map((r) => r.id);
  }

  async draft(gameId: string, b: Booking, friends: readonly string[]) {
    const { tenantId, stationId, courtId } = this.scope;
    await this.write(
      `insert into games.games
      (tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,court_id,booking_id,
       starts_at,ends_at,timezone,capacity,waitlist_enabled,payment_mode,sport_code)
      values($1,$2,$3,'Закрытая игра','PRIVATE','PRIVATE','DRAFT',$4,$5,$6,$7,$8,$9,4,false,'ORGANIZER_PAYS','PADEL')`,
      [tenantId, gameId, b.payerId, stationId, courtId, b.id, b.startsAt, b.endsAt, b.timeZone],
    );
    await this.write(
      `insert into games.participations (tenant_id,game_id,user_id,role,state,payment_state)
      values($1,$2,$3,'ORGANIZER','ACTIVE','NOT_REQUIRED')`,
      [tenantId, gameId, b.payerId],
    );
    if (friends.length)
      await this.write(
        `insert into games.friend_invitations (tenant_id,game_id,recipient_user_id)
      select $1,$2,unnest($3::uuid[])`,
        [tenantId, gameId, friends],
        friends.length,
      );
  }

  async schedule(game: Game, b: Booking, friends: readonly string[]) {
    const { tenantId } = this.scope;
    await this.write(
      `update games.games set lifecycle_state='SCHEDULED',revision=revision+1,updated_at=clock_timestamp()
      where tenant_id=$1 and id=$2 and booking_id=$3 and revision=$4 and lifecycle_state='DRAFT'
      and starts_at>clock_timestamp()`,
      [tenantId, game.id, b.id, game.version],
    );
    await this.write(
      `update games.participations set payment_state='PAID',updated_at=clock_timestamp()
      where tenant_id=$1 and game_id=$2 and user_id=$3 and role='ORGANIZER' and state='ACTIVE'`,
      [tenantId, game.id, b.payerId],
    );
    if (friends.length)
      await this.write(
        `update games.friend_invitations set issued_at=clock_timestamp()
      where tenant_id=$1 and game_id=$2 and recipient_user_id=any($3::uuid[]) and issued_at is null`,
        [tenantId, game.id, friends],
        friends.length,
      );
    await this.write(
      `insert into games.scheduled_commands(tenant_id,game_id,command_type,due_at,expected_revision,payload)
      values($1,$2,'game.lifecycle.start.v1',$3,$5,$6),($1,$2,'game.lifecycle.finish.v1',$4,$5,$6)`,
      [
        tenantId,
        game.id,
        b.startsAt,
        b.endsAt,
        game.version + 1,
        { gameId: game.id, expectedRevision: String(game.version + 1) },
      ],
      2,
    );
  }

  async cancel(game: Game, b: Booking, expired: boolean) {
    const { tenantId } = this.scope;
    if (b.state === 'held')
      await this.write(
        `update games.sale_bookings set state='released',revision=revision+1
      where tenant_id=$1 and id=$2 and revision=$3 and state='held'`,
        [tenantId, b.id, b.version],
      );
    await this.write(
      `update games.games set lifecycle_state='CANCELLED',revision=revision+1,updated_at=clock_timestamp(),
      cancelled_at=clock_timestamp(),cancelled_by_user_id=$5,cancellation_reason_code=$6
      where tenant_id=$1 and id=$2 and booking_id=$3 and revision=$4 and lifecycle_state='DRAFT'`,
      [
        tenantId,
        game.id,
        b.id,
        game.version,
        expired ? null : b.payerId,
        expired ? 'PROVISIONING_FAILED' : 'ORGANIZER_REQUEST',
      ],
    );
    await this.write(
      `update games.participations set state='LEFT',left_at=clock_timestamp(),updated_at=clock_timestamp()
      where tenant_id=$1 and game_id=$2 and user_id=$3 and role='ORGANIZER' and state='ACTIVE'`,
      [tenantId, game.id, b.payerId],
    );
  }

  async record(cmd: LocalGameCommand, result: LocalGameResult, booking: Booking, now: Date) {
    const { tenantId, actorId, correlationId, audience } = this.scope;
    const { gameId, version, state } = result;
    const commandId = randomUUID();
    const payload = {
      gameId,
      aggregateRevision: String(version),
      causationId: commandId,
      actorUserId: audience === 'user' ? actorId : null,
    };
    const fact = gameDomainEventSchema.parse({
      id: randomUUID(),
      tenantId,
      aggregateId: gameId,
      correlationId,
      occurredAt: now.toISOString(),
      ...(state === 'DRAFT'
        ? {
            type: 'game.created.v1',
            payload: {
              ...payload,
              organizerUserId: booking.payerId,
              kind: 'PRIVATE',
              visibility: 'PRIVATE',
            },
          }
        : state === 'SCHEDULED'
          ? { type: 'game.scheduled.v1', payload: { ...payload, organizerUserId: booking.payerId } }
          : {
              type: 'game.cancelled.v1',
              payload: {
                ...payload,
                participantUserIds: [booking.payerId],
                reasonCode: audience === 'user' ? 'ORGANIZER_REQUEST' : 'PROVISIONING_FAILED',
              },
            }),
    });
    await this.write(
      `insert into games.sale_commands(tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        tenantId,
        commandId,
        actorId,
        cmd.operation,
        cmd.keyDigest,
        cmd.payloadDigest,
        gameId,
        version,
        fact.id,
      ],
    );
    await this.write(
      `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
      values($1,$2,$3,$4,'local_game',$5,'success',$6,$7)`,
      [tenantId, commandId, actorId, cmd.operation, gameId, correlationId, result],
    );
    await this.write(
      `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload,occurred_at)
      values($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, fact.id, fact.type, gameId, correlationId, fact.payload, now],
    );
    if (state === 'CANCELLED' && booking.state === 'held') {
      const id = randomUUID();
      const type = audience === 'user' ? 'booking.cancelled' : 'hold.expired';
      await this.write(
        `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload,occurred_at)
        values($1,$2,$3,$4,$5,$6,$7)`,
        [
          tenantId,
          id,
          type,
          booking.id,
          correlationId,
          {
            eventId: id,
            tenantId,
            type,
            aggregateId: booking.id,
            aggregateVersion: booking.version + 1,
            commandId,
            schemaVersion: 1,
            occurredAt: now.toISOString(),
          },
          now,
        ],
      );
    }
  }
}
