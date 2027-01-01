import { withTenantTransaction } from '@phub/database';
import type { Pool } from 'pg';
import { z } from 'zod';
import { uuid } from './fiscal-adapter.js';
import { matchesFee, type LocalFeeSource } from './fee-review.js';
import type { Guard, PilotCycleScope } from './pilot-cycle.js';

// A server-loaded local test statement covering the full SERVICE DAY of this
// profile. Bank posting dates alone cannot identify the original order cohort.
// No request body or payment, fiscal submission or refund method is accepted.
export interface LocalStatementReader {
  readonly environment: 'test';
  read(scope: PilotCycleScope, signal: AbortSignal): Promise<unknown>;
}

// Keep the trusted tariff source out of the bank payload. An explicit tariff
// review can never fall back to the arithmetic path, even if the source is missing.
export class TariffStatementReader implements LocalStatementReader {
  constructor(
    readonly statement: LocalStatementReader,
    readonly source: LocalFeeSource | null,
  ) {}
  get environment() {
    return this.statement.environment;
  }
  read(scope: PilotCycleScope, signal: AbortSignal) {
    return this.statement.read(scope, signal);
  }
}

const version = z.int().positive().max(2147483647);
const amount = z.int().positive().max(10_000_000);
const entry = z.strictObject({
  orderId: uuid,
  attemptId: uuid,
  bankId: uuid,
  refundId: uuid.nullable(),
  bankRefundId: uuid.nullable(),
  amountMinor: amount,
});
const fiscal = { cashboxId: uuid, fiscalRouteId: uuid, fiscalPolicyVersion: version };
const statement = z.strictObject({
  binding: z.strictObject({
    tenantId: uuid,
    stationId: uuid,
    sellerId: uuid,
    sellerProfileId: uuid,
    sellerProfileVersion: version,
    acquiringRouteId: uuid,
    merchantId: uuid,
    ...fiscal,
    environment: z.literal('test'),
    day: z.iso.date(),
  }),
  asOf: z.iso
    .datetime({ offset: true })
    .refine((value) => Number.isFinite(Date.parse(value)) && !/\.\d{4,}/.test(value)),
  complete: z.literal(true),
  nextCursor: z.null(),
  total: z.int().positive().max(5000),
  currency: z.literal('RUB'),
  chargeback: z.literal(false),
  settled: z.literal(true),
  feeMinor: z.int().nonnegative(),
  payoutMinor: z.int().nonnegative(),
  entries: z.array(entry).min(1).max(5000),
});
const row = entry.extend({
  ...fiscal,
  valid: z.literal(true),
  documentId: uuid,
  originalId: uuid,
  proofId: uuid,
  refundedMinor: z.int().nonnegative().max(10_000_000),
});

// Keep incomplete links in the result. Filtering away an unverified payment,
// refund or receipt would allow a partial statement to appear complete.
const projection = `
 select o.id "orderId",t.id "attemptId",bank.external_id "bankId",f.id "refundId",
 rb.external_id "bankRefundId",coalesce(f.amount_minor,t.amount_minor) "amountMinor",
 o.refunded_minor "refundedMinor",d.id "documentId",original.external_id "originalId",
 journal.data->>'proofId' "proofId",a.new_value#>>'{order,seller,cashboxId}' "cashboxId",
 p.fiscal_route_id "fiscalRouteId",p.fiscal_policy_version "fiscalPolicyVersion",
 (t.state='captured' and t.merchant_reference=t.id and o.amount_minor=t.amount_minor
  and o.captured_minor=o.amount_minor and o.refund_reserved_minor=0
  and exists(select from games.sale_commands k
    join audit.audit_log e on e.tenant_id=k.tenant_id and e.id=k.id and e.actor_id=k.actor_id
     and e.resource_type='game_sale_attempt' and e.resource_id=t.id and e.action=k.operation
     and e.result='success' and e.new_value @> jsonb_build_object('attemptId',t.id,'paymentStatus','captured','review',false)
    where k.tenant_id=o.tenant_id and k.aggregate_id=o.id and k.aggregate_version<=o.revision
    and k.operation in ('startGameSaleAttempt','observeGameSaleAttempt'))
  and (f.id is null or (f.state='confirmed' and f.attempt_id=t.id and f.recorded_by<>f.verified_by
    and f.recorded_evidence_id<>f.verified_evidence_id and rb.external_id is not null
    and exists(select from games.sale_commands k
      join audit.audit_log e on e.tenant_id=k.tenant_id and e.id=k.id and e.actor_id=k.actor_id
       and e.resource_type='game_sale_refund' and e.resource_id=f.id and e.action=k.operation
       and e.result='success' and e.new_value->>'bankStatus'='confirmed'
       and e.new_value#>>'{refund,amountMinor}'=f.amount_minor::text
       and e.new_value#>>'{refund,orderId}'=o.id::text and e.new_value#>>'{refund,refundId}'=f.id::text
      where k.tenant_id=o.tenant_id and k.aggregate_id=f.id and k.aggregate_version=f.revision
       and k.operation='closeGameSaleRefund')))
  and exists(select from integration.external_entity_map j where j.tenant_id=d.tenant_id
   and j.internal_id=d.id and j.external_system='GAME_KKT_TEST' and j.entity_type='receipt_job'
   and j.sync_status='synced')
  and d.state='issued' and journal.data @> '{"state":"issued","review":false,"reason":"issued"}'::jsonb
  and a.new_value @> jsonb_build_object('bookingId',b.id,'gameId',o.game_id,'order',jsonb_build_object(
   'tenantId',o.tenant_id,'stationId',q.station_id,'orderId',o.id,'courtId',b.court_id,
   'amountMinor',o.amount_minor,'currency','RUB','saleScope','NEW_SALE_PREBLOCKED',
   'seller',jsonb_build_object('merchantId',$7::uuid,'profile',jsonb_build_object(
    'tenantId',o.tenant_id,'stationId',q.station_id,'sellerId',p.seller_id,
    'sellerProfileId',p.profile_id,'sellerProfileVersion',p.profile_version,
    'acquiringRouteId',p.acquiring_route_id,'fiscalRouteId',p.fiscal_route_id,
    'fiscalPolicyVersion',p.fiscal_policy_version,'environment','test'))))) valid
 from games.sale_orders o
 join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id
 join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
 join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id
   and p.profile_version=q.profile_version and p.station_id=q.station_id
 join games.sale_resources r on r.tenant_id=b.tenant_id and r.court_id=b.court_id and r.station_id=q.station_id
 left join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id
   and c.operation='createGameOrder' and c.aggregate_version=1
 left join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
   and a.action=c.operation and a.resource_id=o.id and a.resource_type='game_sale_order' and a.result='success'
 left join games.sale_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.state<>'declined'
 left join integration.external_entity_map bank on bank.tenant_id=t.tenant_id and bank.internal_id=t.id
   and bank.external_system='ALFA_TEST' and bank.entity_type='game_payment' and bank.sync_status='synced'
 cross join lateral (
    select null::uuid id,null::int revision,null::uuid attempt_id,null::int amount_minor,null::text state,
     null::uuid recorded_by,null::uuid verified_by,null::uuid recorded_evidence_id,null::uuid verified_evidence_id
    union all
    select u.id,u.revision,u.attempt_id,u.amount_minor,u.state,u.recorded_by,u.verified_by,u.recorded_evidence_id,u.verified_evidence_id
    from games.sale_refunds u where u.tenant_id=o.tenant_id and u.order_id=o.id and u.state<>'rejected'
 ) f
 left join integration.external_entity_map rb on rb.tenant_id=o.tenant_id and rb.internal_id=f.id
   and rb.external_system='ALFA_TEST' and rb.entity_type='game_refund' and rb.sync_status='synced'
 left join games.sale_documents d on d.tenant_id=o.tenant_id and d.order_id=o.id
   and d.kind=(case when f.id is null then 'prepayment' else 'refund' end) and d.refund_id is not distinct from f.id
 left join integration.external_entity_map original on original.tenant_id=d.tenant_id and original.internal_id=d.id
   and original.external_system='GAME_KKT_TEST' and original.entity_type='receipt_original' and original.sync_status='synced'
 left join lateral (select e.new_value data from games.sale_commands k
   left join audit.audit_log e on e.tenant_id=k.tenant_id and e.id=k.id and e.actor_id=k.actor_id
     and e.resource_type='game_sale_document' and e.resource_id=d.id and e.result='issued' and e.action=k.operation
   where k.tenant_id=d.tenant_id and k.aggregate_id=d.id and k.operation='gameFiscalTransition'
   order by k.aggregate_version desc limit 1) journal on true
 where o.tenant_id=$1 and q.station_id=$2 and p.seller_id=$3 and p.profile_id=$4
   and p.profile_version=$5 and p.acquiring_route_id=$6 and p.environment='test'
   and (b.starts_at at time zone r.time_zone)::date=$8::date
   and (t.id is not null or o.captured_minor>0 or o.refunded_minor>0 or o.refund_reserved_minor>0)
 limit 5001`;

const unknown = Object.freeze({ state: 'unknown', review: true } as const);
export async function inspectStatement(
  pool: Pool,
  s: PilotCycleScope,
  reader: LocalStatementReader,
  guard: Guard,
) {
  guard.assertCurrent();
  if (reader.environment !== 'test') return unknown;
  if (
    reader instanceof TariffStatementReader &&
    (reader.source?.environment !== 'test' || Object.is(reader.source, reader.statement))
  )
    return unknown;
  const incoming = statement.safeParse(await reader.read(s, guard.signal));
  guard.assertCurrent();
  if (!incoming.success) return unknown;
  const { binding, asOf, total, entries, feeMinor, payoutMinor } = incoming.data;
  const instant = Date.parse(asOf);
  if (
    binding.tenantId !== s.tenantId ||
    binding.stationId !== s.stationId ||
    binding.day !== s.day ||
    binding.sellerId !== s.sellerId ||
    binding.merchantId !== s.merchantId ||
    binding.acquiringRouteId !== s.acquiringRouteId ||
    binding.sellerProfileId !== s.sellerProfileId ||
    binding.sellerProfileVersion !== s.sellerProfileVersion ||
    total !== entries.length ||
    instant > Date.now() ||
    Date.now() - instant > 900000
  )
    return unknown;

  const ledger = await withTenantTransaction(
    pool,
    s.tenantId,
    async (db) => {
      guard.assertCurrent();
      await db.query("set local statement_timeout='2s'");
      guard.assertCurrent();
      return (
        await db.query<Record<string, unknown>>(projection, [
          s.tenantId,
          s.stationId,
          s.sellerId,
          s.sellerProfileId,
          s.sellerProfileVersion,
          s.acquiringRouteId,
          s.merchantId,
          s.day,
        ])
      ).rows;
    },
    'read-snapshot',
  );
  guard.assertCurrent();
  if (ledger.length !== total || Date.now() - instant > 900000) return unknown;
  const expected = new Map(entries.map((v) => [v.refundId ?? v.orderId, v]));
  if (expected.size !== total) return unknown;
  const seen = new Set<string>();
  const originals = new Set<string>();
  const orders = new Map<string, z.infer<typeof row>>();
  const refunds = new Map<string, number>();
  let grossMinor = 0,
    refundedMinor = 0;
  for (const raw of ledger) {
    const parsed = row.safeParse(raw);
    if (!parsed.success) return unknown;
    const r = parsed.data;
    const key = r.refundId ?? r.orderId;
    const line = expected.get(key);
    if (
      !line ||
      r.orderId !== line.orderId ||
      r.attemptId !== line.attemptId ||
      r.bankId !== line.bankId ||
      r.refundId !== line.refundId ||
      r.bankRefundId !== line.bankRefundId ||
      r.amountMinor !== line.amountMinor ||
      r.cashboxId !== binding.cashboxId ||
      r.fiscalPolicyVersion !== binding.fiscalPolicyVersion ||
      r.fiscalRouteId !== binding.fiscalRouteId ||
      (r.refundId === null) !== (r.bankRefundId === null)
    )
      return unknown;
    expected.delete(key);
    if (originals.has(r.originalId)) return unknown;
    originals.add(r.originalId);
    for (const id of [r.bankRefundId ?? r.bankId, r.documentId, r.proofId]) {
      if (seen.has(id)) return unknown;
      seen.add(id);
    }
    if (!r.refundId) {
      grossMinor += r.amountMinor;
      orders.set(r.orderId, r);
    } else {
      refundedMinor += r.amountMinor;
      refunds.set(r.orderId, (refunds.get(r.orderId) ?? 0) + r.amountMinor);
    }
  }
  for (const r of orders.values()) {
    if (r.refundedMinor !== (refunds.get(r.orderId) ?? 0) || r.refundedMinor > r.amountMinor)
      return unknown;
  }
  if (
    !orders.size ||
    [...refunds.keys()].some((id) => !orders.has(id)) ||
    payoutMinor + feeMinor !== grossMinor - refundedMinor
  )
    return unknown;
  const totals = {
    captures: orders.size,
    refunds: total - orders.size,
    grossMinor,
    refundedMinor,
    feeMinor,
    payoutMinor,
  };
  if (!(reader instanceof TariffStatementReader))
    return { state: 'matched' as const, basis: 'arithmetic' as const, ...totals };
  if (
    !reader.source ||
    !(await matchesFee(s, guard, reader.source, orders.values(), feeMinor, payoutMinor)) ||
    Date.now() - instant > 900000
  )
    return unknown;
  return { state: 'tariff_matched' as const, basis: 'tariff' as const, ...totals };
}
