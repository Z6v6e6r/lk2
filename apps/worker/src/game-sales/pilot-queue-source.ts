import { queryOne } from '@phub/database';
import type { PoolClient } from 'pg';
import type { PilotCycleScope, PilotProgressJob } from './pilot-cycle.js';

export type Work = PilotProgressJob['kind'] | 'booking';
export type Source = {
  orderId: string;
  orderVersion: number;
  eventId: string;
  attemptId: string;
  amountMinor: number;
  state: string;
  refundId: string | null;
  refundVersion: number | null;
  bookingId: string;
  gameId: string;
  intervalId: string;
  payerId: string;
  safeCapture: boolean;
  priorDelivery: number;
  holdId: string;
  courtId: string;
};

// Only the original command ledger produces jobs. Never take a lease on the
// broker's outbox row or rely on published_at for per-consumer acknowledgement.
export function readSource(
  db: PoolClient,
  s: PilotCycleScope,
  kind: Work,
  eventId?: string,
  localOwners = false,
) {
  const refund = kind === 'refund';
  const locked = eventId !== undefined;
  // Local L15 verification belongs to an independent verifier. An unrecorded
  // manual permission is never a job. A bank-confirmed refund waits for BOTH
  // documents before L15 rechecks their original issuance and closes it.
  const refundReady = localOwners
    ? `(
     (f.state in ('pending','unknown') and f.recorded_by is not null and f.recorded_evidence_id is not null)
     or (f.state='confirmed' and src.operation='verifyGameSaleRefund'
       and f.verified_by is not null and f.verified_evidence_id is not null
       and exists(select from games.sale_documents p0 where p0.tenant_id=o.tenant_id and p0.order_id=o.id
        and p0.kind='prepayment' and p0.refund_id is null and p0.state='issued')
       and exists(select from games.sale_documents r0 where r0.tenant_id=o.tenant_id and r0.order_id=o.id
        and r0.kind='refund' and r0.refund_id=f.id and r0.state='issued'))
     )`
    : "f.state in ('pending','unknown')";
  // L08/L15 write a new event even for UNKNOWN. Carry delay and the delivery
  // budget across those versions, otherwise every poll starts at attempt one.
  const carry = localOwners && kind !== 'booking';
  const history = carry
    ? `left join lateral (
    select coalesce(max(h.delivery),0) previous,
      bool_or(h.state='review' or (h.state in ('leased','deferred') and h.available_at>statement_timestamp())) blocked
    from games.sale_delivery h where h.tenant_id=o.tenant_id and h.order_id=o.id and h.attempt_id=t.id
    and h.kind='${refund ? 'refund' : 'payment'}' and h.event_id<>src.event_id and ${refund ? "h.refund_id=f.id and f.state<>'confirmed'" : 'h.refund_id is null'}
    ) hist on true`
    : '';
  const filter = refund
    ? `t.state='captured' and o.captured_minor=o.amount_minor and ${refundReady}
      and evidence.new_value->>'bankStatus'=f.state and evidence.new_value#>>'{refund,refundId}'=f.id::text
      and evidence.new_value#>>'{refund,orderId}'=o.id::text
      and evidence.new_value#>>'{refund,amountMinor}'=f.amount_minor::text`
    : `evidence.new_value->>'attemptId'=t.id::text and evidence.new_value->>'paymentStatus'=t.state and ` +
      (kind === 'booking'
        ? "t.state='captured' and o.captured_minor=o.amount_minor"
        : "t.state not in ('declined','captured') and o.captured_minor=0");
  const source = refund
    ? `join games.sale_refunds f on f.tenant_id=o.tenant_id and f.order_id=o.id and f.attempt_id=t.id
      join games.sale_commands src on src.tenant_id=f.tenant_id and src.aggregate_id=f.id
         and src.aggregate_version=f.revision
      join audit.audit_log evidence on evidence.tenant_id=src.tenant_id and evidence.id=src.id
        and evidence.resource_type='game_sale_refund' and evidence.resource_id=f.id`
    : `join lateral (
        select c.event_id,c.id,c.aggregate_version from games.sale_commands c
        join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
         and a.resource_type='game_sale_attempt' and a.resource_id=t.id
        where c.tenant_id=t.tenant_id and c.aggregate_id=t.order_id
        order by c.aggregate_version desc limit 1
      ) src on src.aggregate_version<=o.revision
      join audit.audit_log evidence on evidence.tenant_id=t.tenant_id and evidence.id=src.id`;
  return queryOne<Source>(
    db,
    `
 select o.id "orderId",o.revision "orderVersion",src.event_id "eventId",t.id "attemptId",
 b.hold_id "holdId",b.court_id "courtId",${carry ? 'hist.previous' : '0'} "priorDelivery",
 b.id "bookingId",b.interval_id "intervalId",o.payer_id "payerId",o.game_id "gameId",
 ${
   refund
     ? 'f.amount_minor "amountMinor",f.state,f.id "refundId",f.revision "refundVersion"'
     : 'o.amount_minor "amountMinor",t.state,null::uuid "refundId",null::int "refundVersion"'
 },
 (b.state='confirmed' and evidence.new_value->'review'='false'::jsonb
  and o.refunded_minor=0 and o.refund_reserved_minor=0) "safeCapture"
 from games.sale_orders o
 join games.sale_attempts t on t.tenant_id=o.tenant_id and t.order_id=o.id and t.merchant_reference=t.id
 join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id
 join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
 join games.sale_resources r on r.tenant_id=b.tenant_id and r.court_id=b.court_id and r.station_id=q.station_id
 join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id and p.profile_version=q.profile_version
 join games.sale_commands init on init.tenant_id=o.tenant_id and init.aggregate_id=o.id
    and init.operation='createGameOrder' and init.aggregate_version=1
 join audit.audit_log origin on origin.tenant_id=init.tenant_id and origin.id=init.id
   and origin.resource_id=o.id and origin.resource_type='game_sale_order' and origin.result='success'
 ${source}
 ${history}
 ${locked ? '' : 'left join games.sale_delivery d on d.tenant_id=o.tenant_id and d.event_id=src.event_id'}
 where o.tenant_id=$1 and q.station_id=$2 and p.seller_id=$3 and p.profile_id=$4
  and p.profile_version=$5 and p.acquiring_route_id=$6 and p.environment='test'
  and (b.starts_at at time zone r.time_zone)::date=$8::date
  and origin.new_value @> jsonb_build_object('bookingId',b.id,'gameId',o.game_id,'order',jsonb_build_object(
    'tenantId',o.tenant_id,'stationId',q.station_id,'orderId',o.id,'courtId',b.court_id,
    'amountMinor',o.amount_minor,'currency','RUB','saleScope','NEW_SALE_PREBLOCKED',
    'seller',jsonb_build_object('merchantId',$7::uuid,'profile',jsonb_build_object(
      'tenantId',o.tenant_id,'stationId',q.station_id,'sellerId',p.seller_id,'sellerProfileId',p.profile_id,
      'sellerProfileVersion',p.profile_version,'acquiringRouteId',p.acquiring_route_id,'environment','test'))))
  and evidence.result='success' and ${filter}
  ${carry ? 'and not coalesce(hist.blocked,false)' : ''}
  ${
    locked
      ? 'and src.event_id=$9'
      : `and (d.event_id is null or (d.state in ('leased','deferred') and d.available_at<=statement_timestamp()))
    order by coalesce(d.available_at,evidence.occurred_at),src.event_id`
  }
 limit 1 for update of o${locked ? (refund ? ',t,b,f' : ',t,b') : ' skip locked'}`,
    [
      s.tenantId,
      s.stationId,
      s.sellerId,
      s.sellerProfileId,
      s.sellerProfileVersion,
      s.acquiringRouteId,
      s.merchantId,
      s.day,
      ...(locked ? [eventId] : []),
    ],
  );
}
