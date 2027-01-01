import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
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
export type CorrectionBinding = Readonly<{
  caseId: string;
  tenantId: string;
  stationId: string;
  sellerId: string;
  sellerProfileId: string;
  sellerProfileVersion: number;
  merchantId: string;
  cashboxId: string;
  registerId: string;
  ofdId: string;
  orderId: string;
  attemptId: string;
  amountMinor: number;
  currency: 'RUB';
  evidenceId: string;
  recordedBy: string;
  serviceRevision: number;
  prepaymentDocumentId: string;
  prepaymentOriginalId: string;
  prepaymentProofId: string;
  settlementDocumentId: string;
  settlementOriginalId: string;
  settlementProofId: string;
}>;
export type CorrectionProof = Readonly<{
  correctionId: string;
  shift: number;
  number: number;
  kktProofId: string;
  ofdProofId: string;
  approvalId: string;
  approvedBy: string;
}>;
export type CorrectionJournal = Readonly<
  {
    binding: CorrectionBinding;
  } & ({ state: 'open'; proof: null } | { state: 'closed'; proof: CorrectionProof })
>;
type CorrectionSource = Readonly<{
  evidenceId: string;
  recordedBy: string;
  journal: CorrectionJournal | null;
}>;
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
  correction?: CorrectionSource | null;
  confirmedRefunds: number;
  refund: { refundId: string; attemptId: string; amountMinor: number; proofId: string } | null;
  prepayment: FiscalDocument | null;
  settlement: FiscalDocument | null;
  document: FiscalDocument;
  now: Date;
}>;
type RevisionAlert = {
  state: 'review';
  caseId: string;
  previousRevision: number;
  serviceRevision: number;
  evidenceId: string;
  recordedBy: string;
};
type Change<T> = {
  result: T;
  save?: FiscalState & Links;
  correction?: CorrectionJournal;
  alert?: true;
};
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
      where ${allowed} and (
       ((d.id is null or d.state<>'issued') and
        (latest.journal is null or (latest.journal->>'checkAfter')::timestamptz<=clock_timestamp()))
       or (d.kind='settlement' and d.state='issued' and
           (select v.service_status='not_provided' and v.correction_evidence_id is not null
              and not exists(select from games.sale_commands k
                join audit.audit_log a on a.tenant_id=k.tenant_id and a.id=k.id
                where k.tenant_id=d.tenant_id and k.aggregate_id=d.id and k.operation='gameFiscalCorrection'
                  and a.new_value #>> '{binding,serviceRevision}'=v.revision::text)
              and not exists(select from games.sale_commands k where k.tenant_id=d.tenant_id
                and k.aggregate_id=d.id and k.operation='gameFiscalRevisionAlert' and k.aggregate_version=v.revision)
            from games.sale_attendance v where v.tenant_id=o.tenant_id and v.order_id=o.id
            order by revision desc limit 1)))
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
          | 'correction'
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
      const source =
        target.kind === 'settlement' && document.state === 'issued' && service
          ? await correctionSource(db, scope, target, document, service.attendanceRevision)
          : null;
      const { result, save, correction, alert } = transition({
        ...order,
        correction: source,
        serviceStatus: service?.serviceStatus ?? 'not_provided',
        attendanceRevision: service?.attendanceRevision ?? null,
        confirmedRefunds: refunds.reduce((sum, f) => sum + f.amountMinor, 0),
        refund,
        prepayment,
        settlement,
        document,
        now: time.now,
      });
      if (alert) {
        // Another service reversal cannot reuse the original decision. The order
        // lock serializes even two workers with different actor IDs.
        const b = source?.journal?.binding;
        guard(
          !save &&
            !correction &&
            source &&
            b &&
            service?.serviceStatus === 'not_provided' &&
            b.tenantId === scope.tenantId &&
            b.stationId === scope.stationId &&
            b.orderId === target.orderId &&
            b.settlementDocumentId === document.documentId &&
            b.settlementOriginalId === document.originalId &&
            b.settlementProofId === document.journal?.proofId &&
            b.serviceRevision > 1 &&
            b.serviceRevision < service.attendanceRevision,
        );
        const revision = service.attendanceRevision;
        const seen = await queryOne(
          db,
          `select id from games.sale_commands where tenant_id=$1 and aggregate_id=$2
           and operation='gameFiscalRevisionAlert' and aggregate_version=$3`,
          [scope.tenantId, document.documentId, revision],
        );
        if (!seen)
          await appendJournal(
            db,
            scope,
            document.documentId,
            revision,
            {
              state: 'review',
              caseId: b.caseId,
              previousRevision: b.serviceRevision,
              serviceRevision: revision,
              evidenceId: source.evidenceId,
              recordedBy: source.recordedBy,
            },
            time.now,
            'gameFiscalRevisionAlert',
            'game_settlement_revision_alert',
            'reconciliation.required',
            b.caseId,
          );
      }
      if (correction) {
        guard(!save && source && service && service.serviceStatus === 'not_provided');
        await persistCorrection(
          db,
          scope,
          target,
          document,
          source,
          service.attendanceRevision,
          correction,
          time.now,
        );
      }
      if (save) await persist(db, scope, target, document, !!current, save, time.now);
      return result;
    });
  }
}

// The L14 correction is a service fact, never a mark for an individual visitor.
// The outer transaction holds the order lock shared by both writers.
async function correctionSource(
  db: PoolClient,
  s: FiscalScope,
  t: FiscalTarget,
  d: FiscalDocument,
  revision: number,
): Promise<CorrectionSource | null> {
  const rows = await db.query<{ revision: number; journal: CorrectionJournal | null }>(
    `select c.aggregate_version revision,a.new_value journal from games.sale_commands c
     left join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
       and a.action=c.operation and a.actor_id=c.actor_id and a.resource_type='game_settlement_correction'
       and a.resource_id=c.aggregate_id and a.result=a.new_value->>'state'
     where c.tenant_id=$1 and c.aggregate_id=$2 and c.operation='gameFiscalCorrection'
     order by c.aggregate_version`,
    [s.tenantId, d.documentId],
  );
  guard(
    rows.rows.length <= 2 &&
      rows.rows.every(
        ({ revision, journal }, i) =>
          revision === i + 1 && journal?.state === (i === 0 ? 'open' : 'closed'),
      ),
  );
  const first = rows.rows[0]?.journal;
  const journal = rows.rows.at(-1)?.journal ?? null;
  if (first && journal) guard(isDeepStrictEqual(first.binding, journal.binding));
  if (revision === 1 && !journal) return null;
  const source = await queryOne<Omit<CorrectionSource, 'journal'>>(
    db,
    `select v.correction_evidence_id "evidenceId",v.recorded_by "recordedBy"
      from games.sale_attendance v
      join games.sale_attendance prior on prior.tenant_id=v.tenant_id and prior.order_id=v.order_id
        and prior.revision=v.revision-1 and prior.service_status='provided'
      join games.sale_commands c on c.tenant_id=v.tenant_id and c.aggregate_id=v.order_id
        and c.actor_id=v.recorded_by and c.operation='recordGameSaleAttendance'
      join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
        and a.action=c.operation and a.result='success' and a.resource_type='game_service_fact'
        and a.resource_id=v.order_id and a.new_value->>'axis'='service'
        and a.new_value->>'version'=c.aggregate_version::text
        and a.new_value->>'orderId'=v.order_id::text and a.new_value->>'actorId'=v.recorded_by::text
        and a.new_value->>'serviceStatus'=v.service_status
        and a.new_value->>'correctionEvidenceId'=v.correction_evidence_id::text
      where v.tenant_id=$1 and v.order_id=$2 and v.revision=$3 and v.service_status='not_provided'`,
    [s.tenantId, t.orderId, revision],
  );
  // Never apply an old closure to a subsequent service revision.
  guard(!journal || source);
  return source ? { ...source, journal } : null;
}

async function persistCorrection(
  db: PoolClient,
  s: FiscalScope,
  t: FiscalTarget,
  d: FiscalDocument,
  source: CorrectionSource,
  revision: number,
  change: CorrectionJournal,
  now: Date,
) {
  const { binding: b, proof } = change;
  guard(
    b.tenantId === s.tenantId &&
      b.stationId === s.stationId &&
      b.orderId === t.orderId &&
      d.state === 'issued' &&
      d.kind === 'settlement' &&
      b.settlementDocumentId === d.documentId &&
      b.settlementOriginalId === d.originalId &&
      b.settlementProofId === d.journal?.proofId &&
      b.evidenceId === source.evidenceId &&
      b.recordedBy === source.recordedBy &&
      b.serviceRevision === revision,
  );
  if (proof) {
    guard(source.journal?.state === 'open' && isDeepStrictEqual(source.journal.binding, b));
    // Existing tenant-scoped unique keys prevent attaching one original or
    // either attestation to multiple cases, including across simultaneous orders.
    for (const [type, value] of [
      ['receipt_original', proof.correctionId],
      ['correction_kkt', proof.kktProofId],
      ['correction_ofd', proof.ofdProofId],
      ['correction_approval', proof.approvalId],
    ]) {
      const link = await db.query(
        `insert into integration.external_entity_map
        (tenant_id,external_system,entity_type,internal_id,external_id,last_synced_at,sync_status)
        values ($1,'GAME_KKT_TEST',$2,$3,$4,clock_timestamp(),'synced') on conflict do nothing`,
        [s.tenantId, type, b.caseId, value],
      );
      guard(link.rowCount === 1);
    }
  } else guard(!source.journal);
  await appendJournal(
    db,
    s,
    d.documentId,
    proof ? 2 : 1,
    change,
    now,
    'gameFiscalCorrection',
    'game_settlement_correction',
    proof ? 'receipt.updated' : 'reconciliation.required',
    b.caseId,
  );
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
  const type = journal.review && !d.journal?.review ? 'reconciliation.required' : 'receipt.updated';
  await appendJournal(
    db,
    s,
    d.documentId,
    journal.revision,
    journal,
    now,
    'gameFiscalTransition',
    'game_sale_document',
    type,
    d.documentId,
  );
}

async function appendJournal(
  db: PoolClient,
  s: FiscalScope,
  documentId: string,
  revision: number,
  journal: FiscalState | CorrectionJournal | RevisionAlert,
  now: Date,
  operation: 'gameFiscalTransition' | 'gameFiscalCorrection' | 'gameFiscalRevisionAlert',
  resource: string,
  type: 'reconciliation.required' | 'receipt.updated',
  aggregateId: string,
) {
  const commandId = randomUUID(),
    eventId = randomUUID();
  await db.query(
    `insert into games.sale_commands
    (tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
    values ($1,$2,$3,$9,$4,$5,$6,$7,$8)`,
    [
      s.tenantId,
      commandId,
      s.actorId,
      digest([documentId, revision]),
      digest(journal),
      documentId,
      revision,
      eventId,
      operation,
    ],
  );
  await db.query(
    `insert into audit.audit_log
    (tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
    values($1,$2,$3,$8,$9,$4,$5,$6,$7)`,
    [
      s.tenantId,
      commandId,
      s.actorId,
      documentId,
      journal.state,
      s.correlationId,
      journal,
      operation,
      resource,
    ],
  );
  const event = {
    eventId,
    tenantId: s.tenantId,
    aggregateId,
    aggregateVersion: revision,
    schemaVersion: 1,
    commandId,
    occurredAt: now.toISOString(),
    type,
  };
  await db.query(
    `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
    values($1,$2,$3,$4,$5,$6)`,
    [s.tenantId, eventId, type, aggregateId, s.correlationId, event],
  );
}
