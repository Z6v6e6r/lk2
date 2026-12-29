import type { Pool, PoolClient } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import {
  GameOrderTransaction,
  type OrderActor,
  type OrderCommand,
} from './game-order-repository.js';

export type RefundState =
  'requested' | 'approved' | 'pending' | 'unknown' | 'confirmed' | 'rejected';
export type RefundRow = {
  refundId: string;
  orderId: string;
  attemptId: string;
  amountMinor: number;
  version: number;
  reason: 'cancellation' | 'overpayment' | 'service_adjustment';
  state: RefundState;
  requestedBy: string;
  decidedBy: string | null;
  recordedBy: string | null;
  verifiedBy: string | null;
  recordedEvidenceId: string | null;
  verifiedEvidenceId: string | null;
  claimedBy: string | null;
  claimDigest: string | null;
  recordDigest: string | null;
  closed: boolean;
};
type Balance = {
  stationId: string;
  sellerId: string;
  profileId: string;
  profileVersion: number;
  serviceId: string;
  serviceVersion: number;
  routeId: string;
  refundedMinor: number;
  reservedMinor: number;
};
export type RefundReceipt = {
  kind: 'prepayment' | 'refund';
  refundId: string | null;
  documentId: string;
  state: 'pending' | 'unknown' | 'failed' | 'issued';
  originalId: string | null;
  jobId: string | null;
  journal: unknown;
};

function ensure(value: unknown): asserts value {
  if (!value) throw new Error('SALE_VERSION_CONFLICT');
}

export class GameRefundRepository {
  constructor(private readonly pool: Pool) {}
  run<T>(actor: OrderActor, fn: (tx: GameRefundTransaction) => Promise<T>) {
    return withTenantTransaction(this.pool, actor.tenantId, async (db) => {
      await db.query("set local lock_timeout='3s'");
      return fn(new GameRefundTransaction(db, actor));
    });
  }
}

// Reuse the L08 command lock and captured attempt lookup. The parent order
// serializes refunds with payment observations, L14 cancellations and L13 claims.
export class GameRefundTransaction {
  readonly orders: GameOrderTransaction;
  constructor(
    private readonly db: PoolClient,
    private readonly actor: OrderActor,
  ) {
    this.orders = new GameOrderTransaction(db, actor);
  }
  private get tenant() {
    return this.actor.tenantId;
  }

  async orderFor(refundId: string) {
    const row = await queryOne<{ orderId: string }>(
      this.db,
      `select order_id "orderId" from games.sale_refunds where tenant_id=$1 and id=$2`,
      [this.tenant, refundId],
    );
    return row?.orderId;
  }
  async ledger(orderId: string) {
    const values = [this.tenant, orderId];
    const balance = await queryOne<Balance>(
      this.db,
      `select o.refunded_minor "refundedMinor",o.refund_reserved_minor "reservedMinor",
      q.station_id "stationId",p.profile_id "profileId",p.profile_version "profileVersion",
      p.service_id "serviceId",p.service_version "serviceVersion",p.seller_id "sellerId",p.acquiring_route_id "routeId"
      from games.sale_orders o join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
      join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
      where o.tenant_id=$1 and o.id=$2 and q.currency='RUB' and p.environment='test' and p.channel='lk2_web'
      for share of q,p`,
      values,
    );
    ensure(balance);
    const refunds = (
      await this.db.query<RefundRow>(
        `select f.id "refundId",f.order_id "orderId",f.attempt_id "attemptId",f.amount_minor "amountMinor",
       f.revision version,f.reason,f.state,f.requested_by "requestedBy",f.decided_by "decidedBy",
       f.recorded_by "recordedBy",f.verified_by "verifiedBy",f.recorded_evidence_id "recordedEvidenceId",
       f.verified_evidence_id "verifiedEvidenceId",
       (select k.actor_id from games.sale_commands k where k.tenant_id=f.tenant_id
        and k.operation='claimGameSaleRefund' and k.aggregate_id=f.id) "claimedBy",
       (select a.new_value->>'claimDigest' from games.sale_commands k join audit.audit_log a
        on a.tenant_id=k.tenant_id and a.id=k.id where k.tenant_id=f.tenant_id
        and k.operation='claimGameSaleRefund' and k.aggregate_id=f.id) "claimDigest",
       (select a.new_value->>'recordDigest' from games.sale_commands k join audit.audit_log a
        on a.tenant_id=k.tenant_id and a.id=k.id where k.tenant_id=f.tenant_id
        and k.operation='recordGameSaleRefundEvidence' and k.aggregate_id=f.id) "recordDigest",
       exists(select from games.sale_commands k where k.tenant_id=f.tenant_id and k.aggregate_id=f.id
         and k.aggregate_version=f.revision and k.operation='closeGameSaleRefund') closed
       from games.sale_refunds f where f.tenant_id=$1 and f.order_id=$2 order by f.id for update of f`,
        values,
      )
    ).rows;
    const receipts = (
      await this.db.query<RefundReceipt>(
        `select d.id "documentId",d.kind,d.refund_id "refundId",d.state,j.external_id "jobId",r.external_id "originalId",
        (select a.new_value from games.sale_commands k join audit.audit_log a on a.tenant_id=k.tenant_id and a.id=k.id
         where k.tenant_id=d.tenant_id and k.aggregate_id=d.id and k.operation='gameFiscalTransition'
         order by k.aggregate_version desc limit 1) journal
       from games.sale_documents d
       left join integration.external_entity_map j on j.tenant_id=d.tenant_id and j.internal_id=d.id
         and j.external_system='GAME_KKT_TEST' and j.entity_type='receipt_job'
       left join integration.external_entity_map r on r.tenant_id=d.tenant_id and r.internal_id=d.id
         and r.external_system='GAME_KKT_TEST' and r.entity_type='receipt_original'
       where d.tenant_id=$1 and d.order_id=$2 and d.kind in ('prepayment','refund') for share of d`,
        values,
      )
    ).rows;
    return { balance, refunds, receipts };
  }
  async cancellation(orderId: string, version: number) {
    // The order is already locked. Never look up the obligation by a caller's
    // key alone: a competing adjustment could otherwise consume its revision.
    const result = await this.db.query<{ decision: unknown }>(
      `select a.new_value decision from games.sale_commands c left join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
      and a.actor_id=c.actor_id and a.action=c.operation and a.result='success'
      and a.resource_type='game_sale_cancellation' and a.resource_id=c.aggregate_id
      and (a.new_value->>'decisionId')=c.id::text
      where c.tenant_id=$1 and c.aggregate_id=$2 and c.aggregate_version=$3 and c.operation='cancelGameSale'`,
      [this.tenant, orderId, version],
    );
    if (result.rowCount === 0) return;
    ensure(result.rowCount === 1 && result.rows[0]?.decision);
    return result.rows[0].decision;
  }
  async uniqueEvidence(evidenceId: string) {
    await this.db.query('select pg_advisory_xact_lock(hashtextextended($1, 2))', [
      this.tenant + '/' + evidenceId,
    ]);
    const used = await this.db.query(
      `select id from games.sale_refunds where tenant_id=$1
      and (recorded_evidence_id=$2 or verified_evidence_id=$2) limit 1`,
      [this.tenant, evidenceId],
    );
    ensure(used.rowCount === 0);
  }
  private async write(sql: string, params: unknown[]) {
    const changed = await this.db.query(sql, params);
    ensure(changed.rowCount === 1);
  }
  async persist(
    previous: RefundRow | undefined,
    row: RefundRow,
    orderVersion: number,
    bankRefundId: string | null,
  ) {
    const values = [this.tenant, row.refundId, row.orderId, row.attemptId, row.amountMinor];
    if (!previous) {
      ensure(row.version === 1 && row.state === 'requested');
      await this.write(
        `insert into games.sale_refunds(tenant_id,id,order_id,attempt_id,amount_minor,requested_by,reason,state)
        values($1,$2,$3,$4,$5,$6,$7,'requested')`,
        [...values, row.requestedBy, row.reason],
      );
    } else {
      ensure(row.version === previous.version + 1);
      await this.write(
        `update games.sale_refunds set revision=revision+1,state=$7,decided_by=$8,
        recorded_by=$9,verified_by=$10,recorded_evidence_id=$11,verified_evidence_id=$12
        where tenant_id=$1 and id=$2 and order_id=$3 and attempt_id=$4 and amount_minor=$5 and revision=$6 and state=$13`,
        [
          ...values,
          previous.version,
          row.state,
          row.decidedBy,
          row.recordedBy,
          row.verifiedBy,
          row.recordedEvidenceId,
          row.verifiedEvidenceId,
          previous.state,
        ],
      );
    }
    const bankConfirmed = row.state === 'confirmed' && previous?.state !== 'confirmed';
    ensure(bankConfirmed === (bankRefundId !== null));
    // Closing a receipt is a refund-only transition. The financial order
    // revision is also the key to L14's outstanding cancellation obligation.
    if (row.closed) {
      ensure(previous?.state === 'confirmed' && !previous.closed && row.state === 'confirmed');
      return;
    }
    if (bankRefundId) {
      await this.write(
        `insert into integration.external_entity_map
        (tenant_id,external_system,entity_type,internal_id,external_id,last_synced_at,sync_status)
        values($1,'ALFA_TEST','game_refund',$2,$3,clock_timestamp(),'synced') on conflict do nothing`,
        [this.tenant, row.refundId, bankRefundId],
      );
    }
    const reserved = !previous
      ? row.amountMinor
      : bankConfirmed || row.state === 'rejected'
        ? -row.amountMinor
        : 0;
    await this.write(
      `update games.sale_orders set revision=revision+1,
      refund_reserved_minor=refund_reserved_minor+$4,refunded_minor=refunded_minor+$5
      where tenant_id=$1 and id=$2 and revision=$3 and captured_minor=amount_minor
      and refund_reserved_minor+$4>=0 and refunded_minor+$5+refund_reserved_minor+$4<=captured_minor`,
      [this.tenant, row.orderId, orderVersion, reserved, bankConfirmed ? row.amountMinor : 0],
    );
  }
  async record(
    cmd: OrderCommand,
    outcome: object,
    facts: Parameters<GameOrderTransaction['record']>[2],
  ) {
    const first = facts[0];
    const { actorId, correlationId } = this.actor;
    await this.write(
      `insert into games.sale_commands
      (tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        this.tenant,
        first.commandId,
        actorId,
        cmd.operation,
        cmd.keyDigest,
        cmd.payloadDigest,
        first.aggregateId,
        first.aggregateVersion,
        first.eventId,
      ],
    );
    await this.write(
      `insert into audit.audit_log
      (tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
      values ($1,$2,$3,$4,'game_sale_refund',$5,'success',$6,$7)`,
      [
        this.tenant,
        first.commandId,
        actorId,
        cmd.operation,
        first.aggregateId,
        correlationId,
        outcome,
      ],
    );
    for (const fact of facts)
      await this.write(
        `insert into audit.outbox_events
      (tenant_id,id,event_type,aggregate_id,correlation_id,payload) values($1,$2,$3,$4,$5,$6)`,
        [this.tenant, fact.eventId, fact.type, fact.aggregateId, correlationId, fact],
      );
  }
}
