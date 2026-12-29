import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';

export type FiscalScope = Readonly<{
  tenantId: string;
  actorId: string;
  stationId: string;
  sellerProfileId: string;
  sellerProfileVersion: number;
  settlementRequired: boolean;
  merchantId: string;
  correlationId: string;
}>;
export type FiscalTarget = Readonly<{
  orderId: string;
  kind: 'prepayment' | 'settlement' | 'refund';
  refundId: string | null;
}>;
type Status = 'pending' | 'issued' | 'unknown' | 'failed';
export type FiscalState = Readonly<{
  revision: number;
  state: Status;
  intentDigest: string | null;
  startedAt: string;
  checkAfter: string;
  deadline: string;
  reason:
    | 'checking'
    | 'queued'
    | 'template_blocked'
    | 'source_changed'
    | 'provider_rejected'
    | 'unverified'
    | 'overdue'
    | 'issued';
  owner: 'finance';
  review: boolean;
  proofId: string | null;
}>;
type Links = { jobId: string | null; originalId: string | null };
export type FiscalDocument = Links & {
  documentId: string;
  kind: FiscalTarget['kind'];
  state: Status;
  refundId: string | null;
  journal: FiscalState | null;
};
export type FiscalContext = Readonly<{
  tenantId: string;
  orderId: string;
  payerId: string;
  contactId: string;
  contactVersion: number;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  reservedMinor: number;
  snapshot: unknown;
  attemptId: string;
  serviceStatus: 'provided' | 'not_provided';
  attendanceRevision: number | null;
  confirmedRefunds: number;
  refund: { refundId: string; attemptId: string; amountMinor: number; proofId: string } | null;
  prepayment: FiscalDocument | null;
  settlement: FiscalDocument | null;
  document: FiscalDocument;
  now: Date;
}>;
type Change<T> = { result: T; save?: FiscalState & Links };
export interface GameFiscalStore {
  transact<T>(
    scope: FiscalScope,
    target: FiscalTarget,
    transition: (c: FiscalContext) => Change<T>,
  ): Promise<T>;
  pending(scope: FiscalScope, limit: number): Promise<FiscalTarget[]>;
}

function guard(value: unknown): asserts value {
  if (!value) throw new Error('GAME_FISCAL_CONFLICT');
}
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
const binding = `join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
    join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
    join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.operation='createGameOrder'
    join audit.audit_log origin on origin.tenant_id=c.tenant_id and origin.id=c.id`;
const allowed = `o.tenant_id=$1 and q.station_id=$2 and q.profile_id=$3 and q.profile_version=$4
    and p.environment='test' and origin.new_value #>> '{order,seller,merchantId}'=$5
    and o.captured_minor=o.amount_minor`;
const params = (s: FiscalScope) => [
  s.tenantId,
  s.stationId,
  s.sellerProfileId,
  s.sellerProfileVersion,
  s.merchantId,
];

// Reuse the L08 prepayment obligation. A confirmed refund or an actual service
// entry can add a document under the same order lock, never an additional charge.
export class GameFiscalRepository implements GameFiscalStore {
  constructor(private readonly pool: Pool) {}
  pending(scope: FiscalScope, limit: number) {
    return withTenantTransaction(
      this.pool,
      scope.tenantId,
      async (db) =>
        (
          await db.query<FiscalTarget>(
            `
      select o.id "orderId", need.kind, need.refund_id "refundId"
      from games.sale_orders o ${binding}
      join games.sale_documents pre on pre.tenant_id=o.tenant_id and pre.order_id=o.id and pre.kind='prepayment'
      cross join lateral (
        select 'prepayment' kind, null::uuid refund_id
        union all select 'settlement',null::uuid where $7::boolean and pre.state='issued' and (
          exists(select from games.sale_documents prior where prior.tenant_id=o.tenant_id and prior.order_id=o.id and prior.kind='settlement')
          or (select v.service_status from games.sale_attendance v where v.tenant_id=o.tenant_id and v.order_id=o.id
            order by revision desc limit 1)='provided')
        union all select 'refund',f.id from games.sale_refunds f where f.tenant_id=o.tenant_id and f.order_id=o.id
          and f.state='confirmed' and pre.state='issued'
      ) need
      left join games.sale_documents d on d.tenant_id=o.tenant_id and d.order_id=o.id
        and d.kind=need.kind and d.refund_id is not distinct from need.refund_id
      left join lateral (select a.new_value journal,a.occurred_at from games.sale_commands k
        join audit.audit_log a on a.tenant_id=k.tenant_id and a.id=k.id
        where k.tenant_id=d.tenant_id and k.aggregate_id=d.id and k.operation='gameFiscalTransition'
        order by k.aggregate_version desc limit 1) latest on true
      where ${allowed} and (d.id is null or d.state<>'issued') and
       (latest.journal is null or (latest.journal->>'checkAfter')::timestamptz<=clock_timestamp())
      order by latest.occurred_at nulls first,o.id,need.kind,need.refund_id limit $6`,
            [...params(scope), limit, scope.settlementRequired],
          )
        ).rows,
    );
  }
  transact<T>(
    scope: FiscalScope,
    target: FiscalTarget,
    transition: (c: FiscalContext) => Change<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, scope.tenantId, async (db) => {
      await db.query("set local lock_timeout='3s'");
      const order = await queryOne<
        Omit<
          FiscalContext,
          | 'document'
          | 'prepayment'
          | 'settlement'
          | 'refund'
          | 'now'
          | 'serviceStatus'
          | 'attendanceRevision'
          | 'confirmedRefunds'
        >
      >(
        db,
        `
        select o.tenant_id "tenantId",o.id "orderId",o.payer_id "payerId",o.receipt_contact_id "contactId",
          contact.version "contactVersion",o.amount_minor "amountMinor",o.captured_minor "capturedMinor",
          o.refunded_minor "refundedMinor",o.refund_reserved_minor "reservedMinor",origin.new_value snapshot,t.id "attemptId"
        from games.sale_orders o ${binding}
        join profile.contacts contact on contact.tenant_id=o.tenant_id and contact.id=o.receipt_contact_id and contact.user_id=o.payer_id
        join games.sale_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.state='captured' and t.amount_minor=o.amount_minor
        where ${allowed} and o.id=$6 for update of o for share of t,contact`,
        [...params(scope), target.orderId],
      );
      guard(order);
      const values = [scope.tenantId, target.orderId];
      const service = await queryOne<{
        serviceStatus: FiscalContext['serviceStatus'];
        attendanceRevision: number;
      }>(
        db,
        `
        select service_status "serviceStatus",revision "attendanceRevision" from games.sale_attendance
        where tenant_id=$1 and order_id=$2 order by revision desc limit 1 for share`,
        values,
      );
      const refunds = (
        await db.query<NonNullable<FiscalContext['refund']>>(
          `
        select id "refundId",attempt_id "attemptId",amount_minor "amountMinor",verified_evidence_id "proofId"
        from games.sale_refunds where tenant_id=$1 and order_id=$2 and state='confirmed'
          and verified_by<>recorded_by and recorded_evidence_id<>verified_evidence_id for share`,
          values,
        )
      ).rows;
      const refund = refunds.find((f) => f.refundId === target.refundId) ?? null;
      guard(
        (target.kind === 'refund') === (target.refundId !== null) && (!target.refundId || refund),
      );
      const docs = (
        await db.query<FiscalDocument>(
          `
        select d.id "documentId",d.kind,d.refund_id "refundId",d.state,j.external_id "jobId",r.external_id "originalId",
          (select a.new_value from games.sale_commands k join audit.audit_log a on a.tenant_id=k.tenant_id and a.id=k.id
            where k.tenant_id=d.tenant_id and k.aggregate_id=d.id and k.operation='gameFiscalTransition'
            order by k.aggregate_version desc limit 1) journal
        from games.sale_documents d
        left join integration.external_entity_map j on j.tenant_id=d.tenant_id and j.internal_id=d.id
          and j.external_system='GAME_KKT_TEST' and j.entity_type='receipt_job'
        left join integration.external_entity_map r on r.tenant_id=d.tenant_id and r.internal_id=d.id
          and r.external_system='GAME_KKT_TEST' and r.entity_type='receipt_original'
        where d.tenant_id=$1 and d.order_id=$2 for update of d`,
          values,
        )
      ).rows;
      const prepayment = docs.find((d) => d.kind === 'prepayment') ?? null;
      const settlement = docs.find((d) => d.kind === 'settlement') ?? null;
      const current = docs.find((d) => d.kind === target.kind && d.refundId === target.refundId);
      guard(prepayment && (current || target.kind !== 'prepayment'));
      const document: FiscalDocument = current ?? {
        ...target,
        documentId: randomUUID(),
        state: 'pending',
        journal: null,
        jobId: null,
        originalId: null,
      };
      const time = await queryOne<{ now: Date }>(db, 'select clock_timestamp() as now');
      guard(time);
      const { result, save } = transition({
        ...order,
        serviceStatus: service?.serviceStatus ?? 'not_provided',
        attendanceRevision: service?.attendanceRevision ?? null,
        confirmedRefunds: refunds.reduce((sum, f) => sum + f.amountMinor, 0),
        refund,
        prepayment,
        settlement,
        document,
        now: time.now,
      });
      if (save) await persist(db, scope, target, document, !!current, save, time.now);
      return result;
    });
  }
}

async function persist(
  db: PoolClient,
  s: FiscalScope,
  t: FiscalTarget,
  d: FiscalDocument,
  existing: boolean,
  save: FiscalState & Links,
  now: Date,
) {
  const { jobId, originalId, ...journal } = save;
  guard(d.state !== 'issued' && journal.revision === (d.journal?.revision ?? 0) + 1);
  const values = [s.tenantId, d.documentId, t.orderId, journal.state];
  const change = existing
    ? await db.query(
        `update games.sale_documents set state=$4
    where tenant_id=$1 and id=$2 and order_id=$3 and state=$5`,
        [...values, d.state],
      )
    : await db.query(
        `insert into games.sale_documents(tenant_id,id,order_id,state,kind,refund_id)
      values($1,$2,$3,$4,$5,$6)`,
        [...values, t.kind, t.refundId],
      );
  guard(change.rowCount === 1);
  for (const [type, prior, value] of [
    ['receipt_job', d.jobId, jobId],
    ['receipt_original', d.originalId, originalId],
  ] as const) {
    guard(!prior || prior === value);
    if (!prior && value) {
      const linked = await db.query(
        `insert into integration.external_entity_map
        (tenant_id,external_system,entity_type,internal_id,external_id,last_synced_at,sync_status)
        values($1,'GAME_KKT_TEST',$2,$3,$4,clock_timestamp(),'synced') on conflict do nothing`,
        [s.tenantId, type, d.documentId, value],
      );
      guard(linked.rowCount === 1);
    }
  }
  const commandId = randomUUID(),
    eventId = randomUUID();
  await db.query(
    `insert into games.sale_commands
    (tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
    values ($1,$2,$3,'gameFiscalTransition',$4,$5,$6,$7,$8)`,
    [
      s.tenantId,
      commandId,
      s.actorId,
      digest([d.documentId, journal.revision]),
      digest(journal),
      d.documentId,
      journal.revision,
      eventId,
    ],
  );
  await db.query(
    `insert into audit.audit_log
    (tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
    values($1,$2,$3,'gameFiscalTransition','game_sale_document',$4,$5,$6,$7)`,
    [s.tenantId, commandId, s.actorId, d.documentId, journal.state, s.correlationId, journal],
  );
  const type = journal.review && !d.journal?.review ? 'reconciliation.required' : 'receipt.updated';
  const event = {
    eventId,
    tenantId: s.tenantId,
    aggregateId: d.documentId,
    aggregateVersion: journal.revision,
    schemaVersion: 1,
    commandId,
    occurredAt: now.toISOString(),
    type,
  };
  await db.query(
    `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
    values($1,$2,$3,$4,$5,$6)`,
    [s.tenantId, eventId, type, d.documentId, s.correlationId, event],
  );
}
