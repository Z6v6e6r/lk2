import { withTenantTransaction } from '@phub/database';
import type { Pool } from 'pg';
import { z } from 'zod';
import { cancellationJoins, cancellationProof } from './game-sales-cancellation-proof.js';
import { refundJoins, refundProof } from './game-sales-refund-proof.js';
import {
  gameSalesLedger,
  readVerifiedGameSalesDay,
  type GameSalesPrimary,
} from './game-sales-report.js';
import {
  assertBinding,
  consistent,
  id,
  instant,
  money,
  readScoped,
  stationDay,
  version,
  type GameSalesBinding,
  type GameSalesReader,
} from './game-sales-source.js';

// Select the cohort by *posting* day, station and pinned seller, independently
// of the finance reader. Never use an IN list supplied by the report. Joins to
// evidence stay outer so missing, conflicting or duplicated proofs fail closed.
const selectOrigins = `
select o.tenant_id "tenantId", q.station_id "stationId", p.seller_id "sellerId",
       q.profile_id "profileId", q.profile_version "profileVersion",
       o.id "orderId", o.game_id "gameId", o.booking_id "bookingId", o.revision,
       b.court_id "courtId", b.source, b.state "bookingStatus",
       b.starts_at "startsAt", b.ends_at "endsAt", o.amount_minor "amountMinor",
       h.evidence_id "evidenceId", h.mode, h.state "protectionState",
       c.event_id "saleId", (e.payload->>'occurredAt')::timestamptz "saleAt",
       k.event_id "serviceId", f.occurred_at "serviceAt",
       o.refunded_minor "refundedMinor", ${refundProof} refund, ${cancellationProof} cancellation,
       (select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'state',d.state))
          from games.sale_documents d where d.tenant_id=o.tenant_id and d.order_id=o.id) documents,
       (b.payer_id=o.payer_id and b.quote_id=q.id and b.interval_id=i.id
        and i.station_id=q.station_id and i.court_id=b.court_id
        and i.starts_at=b.starts_at and i.ends_at=b.ends_at
        and g.organizer_user_id=o.payer_id and g.booking_id=b.id and g.court_id=b.court_id
        and g.station_id=q.station_id and g.starts_at=b.starts_at and g.ends_at=b.ends_at
        and g.kind='PRIVATE' and g.visibility='PRIVATE' and g.payment_mode='ORGANIZER_PAYS'
        and q.currency='RUB' and q.amount_minor=o.amount_minor and q.payer_id=o.payer_id
        and p.station_id=q.station_id and p.service_id=q.service_id and p.service_version=q.service_version
        and h.verified_at <= (e.payload->>'occurredAt')::timestamptz
        and (e.payload->>'occurredAt')::timestamptz < least(h.valid_until,q.expires_at,b.expires_at,b.starts_at)
        and not exists(select from games.sale_protection h2 where h2.tenant_id=h.tenant_id
          and h2.interval_id=h.interval_id and h2.revision>h.revision)
        and p.valid_from <= (e.payload->>'occurredAt')::timestamptz
        and (e.payload->>'occurredAt')::timestamptz < p.valid_until
        and (p.revoked_at is null or p.revoked_at>(e.payload->>'occurredAt')::timestamptz)
       ) "validBooking",
       (c.aggregate_version=1 and c.actor_id=o.payer_id
        and not exists(select from games.sale_commands c2 where c2.tenant_id=o.tenant_id
          and c2.aggregate_id=o.id and c2.operation='createGameOrder' and c2.id<>c.id)
        and a.actor_id=c.actor_id and a.action=c.operation and a.resource_id=o.id
        and a.result='success' and a.resource_type='game_sale_order'
        and (a.new_value#>>'{order,startsAt}')::timestamptz=b.starts_at
        and (a.new_value#>>'{order,endsAt}')::timestamptz=b.ends_at
        and a.new_value @> jsonb_build_object('gameId',o.game_id,'bookingId',b.id,
          'priceVersion',i.price_version,'termsVersion',q.terms_version,
          'order',jsonb_build_object('tenantId',o.tenant_id,'stationId',q.station_id,
            'orderId',o.id,'courtId',b.court_id,'currency','RUB','amountMinor',o.amount_minor,
            'saleScope','NEW_SALE_PREBLOCKED','serviceId',q.service_id,'serviceVersion',q.service_version,
            'seller',jsonb_build_object('profile',jsonb_build_object('tenantId',o.tenant_id,
              'stationId',q.station_id,'sellerId',p.seller_id,'sellerProfileId',q.profile_id,
              'sellerProfileVersion',q.profile_version,'environment','test'))))
        and e.event_type='order.created' and e.aggregate_id=o.id and e.correlation_id=a.correlation_id
        and e.payload @> jsonb_build_object('tenantId',o.tenant_id,'commandId',c.id,'eventId',e.id,
          'aggregateId',o.id,'aggregateVersion',1,'type',e.event_type,'schemaVersion',1)
       ) "validReceipt",
       (o.captured_minor=o.amount_minor and o.refund_reserved_minor=0
        and o.refunded_minor=coalesce(r.amount_minor,0)
        and exists(select from games.sale_attempts t where t.tenant_id=o.tenant_id
          and t.order_id=o.id and t.state='captured' and t.amount_minor=o.amount_minor
          and (r.id is null or r.attempt_id=t.id))
       ) "validCapture",
       (case when k.id is null and v.revision is null then true else
        v.revision=1 and v.correction_evidence_id is null and v.service_status='provided'
        and v.attendance_status='not_marked'
        and not exists(select from games.sale_commands k2 where k2.tenant_id=o.tenant_id
          and k2.aggregate_id=o.id and k2.operation='recordGameSaleAttendance' and k2.id<>k.id)
        and v.recorded_by=k.actor_id and k.aggregate_version between 2 and o.revision
        and f.actor_id=k.actor_id and f.action=k.operation and f.resource_id=o.id
        and f.result='success' and f.resource_type='game_service_fact'
        and f.occurred_at>=b.ends_at and f.occurred_at=(f.new_value->>'recordedAt')::timestamptz
        and f.new_value @> jsonb_build_object('actorId',k.actor_id,'axis','service','attendanceStatus','not_marked',
          'serviceStatus',v.service_status,'bookingId',b.id,'orderId',o.id,
          'version',k.aggregate_version,'correctionEvidenceId',null)
        and s.event_type='attendance.recorded' and s.aggregate_id=o.id and s.correlation_id=f.correlation_id
        and s.occurred_at=f.occurred_at and (s.payload->>'occurredAt')::timestamptz=f.occurred_at
        and s.payload @> jsonb_build_object('tenantId',o.tenant_id,'commandId',k.id,'eventId',s.id,
          'aggregateId',o.id,'aggregateVersion',k.aggregate_version,'type',s.event_type,'schemaVersion',1)
       end) "validService"
from games.sale_orders o
join games.sale_quotes q on q.tenant_id=o.tenant_id and q.id=o.quote_id
join games.sale_profiles p on p.tenant_id=q.tenant_id and p.profile_id=q.profile_id
  and p.profile_version=q.profile_version
join games.sale_bookings b on b.tenant_id=o.tenant_id and b.id=o.booking_id
join games.sale_intervals i on i.tenant_id=q.tenant_id and i.id=q.interval_id
join games.games g on g.tenant_id=o.tenant_id and g.id=o.game_id
left join games.sale_protection h on h.tenant_id=q.tenant_id and h.interval_id=q.interval_id
  and h.revision=q.protection_revision
left join games.sale_commands c on c.tenant_id=o.tenant_id and c.aggregate_id=o.id and c.operation='createGameOrder'
left join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id
left join audit.outbox_events e on e.tenant_id=c.tenant_id and e.id=c.event_id
left join games.sale_attendance v on v.tenant_id=o.tenant_id and v.order_id=o.id
left join games.sale_commands k on k.tenant_id=o.tenant_id and k.aggregate_id=o.id
  and k.operation='recordGameSaleAttendance'
left join audit.audit_log f on f.tenant_id=k.tenant_id and f.id=k.id
left join audit.outbox_events s on s.tenant_id=k.tenant_id and s.id=k.event_id
${refundJoins}
${cancellationJoins}
where o.tenant_id=$1 and q.station_id=$2 and p.seller_id=$3 and p.environment='test'
  and ((coalesce((e.payload->>'occurredAt')::timestamptz,a.occurred_at) at time zone 'Europe/Moscow')::date=$4::date
    or (coalesce(f.occurred_at,s.occurred_at) at time zone 'Europe/Moscow')::date=$4::date
    or (ca.occurred_at at time zone 'Europe/Moscow')::date=$4::date
    or (cb.occurred_at at time zone 'Europe/Moscow')::date=$4::date
    or (cg.occurred_at at time zone 'Europe/Moscow')::date=$4::date
    or (coalesce((re.payload->>'occurredAt')::timestamptz,ra.occurred_at,re.occurred_at)
      at time zone 'Europe/Moscow')::date=$4::date)
order by o.id limit 5001`;

const origin = z.strictObject({
  tenantId: id,
  stationId: id,
  sellerId: id,
  profileId: id,
  profileVersion: version,
  orderId: id,
  gameId: id,
  bookingId: id,
  revision: version,
  courtId: id,
  source: z.literal('customer'),
  bookingStatus: z.enum(['confirmed', 'completed', 'released']),
  startsAt: z.date(),
  endsAt: z.date(),
  amountMinor: money.positive(),
  evidenceId: id,
  mode: z.literal('PREBLOCKED'),
  protectionState: z.literal('VERIFIED'),
  saleId: id,
  saleAt: z.date(),
  serviceId: id.nullable(),
  serviceAt: z.date().nullable(),
  refundedMinor: money,
  cancellation: z
    .strictObject({
      valid: z.literal(true),
      entryId: id,
      occurredAt: instant,
      orderId: id,
      bookingId: id,
      gameId: id,
      refundId: id,
      roster: z.strictObject({
        valid: z.literal(true),
        size: z.int().min(1).max(4),
        exits: z.union([z.literal(0), z.literal(1)]),
        gameVersion: version,
      }),
      amountMinor: money.positive(),
      version,
    })
    .nullable(),
  refund: z
    .strictObject({
      id,
      orderId: id,
      documentId: id,
      entryId: id,
      amountMinor: money.positive(),
      occurredAt: instant,
      closedAt: instant,
      captureId: id,
      capturedAt: instant,
      receipts: z.strictObject({
        valid: z.literal(true),
        prepaymentAt: instant,
        refundAt: instant,
      }),
      valid: z.literal(true),
    })
    .nullable(),
  documents: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(['prepayment', 'settlement', 'refund']),
        state: z.literal('issued'),
      }),
    )
    .max(3),
  validBooking: z.literal(true),
  validReceipt: z.literal(true),
  validCapture: z.literal(true),
  validService: z.literal(true),
});

function reconcile(
  records: unknown[],
  ledger: z.infer<typeof gameSalesLedger>,
  target: GameSalesBinding,
) {
  const rows = new Map(ledger.orders.map((row) => [row.order.orderId, row]));
  consistent(
    records.length > 0 &&
      records.length <= 5000 &&
      records.length === rows.size &&
      rows.size === ledger.orders.length,
  );
  const primary: GameSalesPrimary = {
    binding: target,
    asOf: ledger.asOf,
    complete: true,
    nextCursor: null,
    bookings: [],
    blocks: [],
  };
  for (const raw of records) {
    const r = origin.parse(raw);
    const row = rows.get(r.orderId);
    consistent(row && rows.delete(r.orderId));
    const { order, original, documents } = row;
    const profile = original.order.seller.profile;
    const saleAt = r.saleAt.toISOString();
    const serviceAt = r.serviceAt?.toISOString();
    const cancellation = r.cancellation;
    const cancellations = row.facts.filter((f) => f.kind === 'cancellation');
    if (r.bookingStatus === 'released') {
      consistent(
        cancellation &&
          r.refund &&
          order.bookingStatus === 'cancelled' &&
          r.serviceAt === null &&
          row.attendanceStatus === null &&
          r.documents.length === 2 &&
          r.documents.some((d) => d.kind === 'prepayment') &&
          cancellation.orderId === r.orderId &&
          cancellation.bookingId === r.bookingId &&
          cancellation.gameId === r.gameId &&
          cancellation.roster.gameVersion ===
            2 + cancellation.roster.size + 2 * cancellation.roster.exits &&
          cancellation.version + 5 === r.revision &&
          cancellation.refundId === r.refund.id &&
          cancellation.amountMinor === r.amountMinor &&
          r.refundedMinor === r.amountMinor &&
          r.refund.receipts.prepaymentAt <= cancellation.occurredAt &&
          cancellation.occurredAt < r.startsAt.toISOString() &&
          cancellation.occurredAt <= r.refund.occurredAt &&
          cancellations.length === 1 &&
          cancellations[0]?.entryId === cancellation.entryId &&
          cancellations[0].occurredAt === cancellation.occurredAt &&
          cancellations[0].amountMinor === r.amountMinor,
      );
    } else {
      consistent(
        !cancellation && cancellations.length === 0 && order.bookingStatus === r.bookingStatus,
      );
    }
    consistent(
      (stationDay(saleAt) === target.day ||
        (cancellation && stationDay(cancellation.occurredAt) === target.day) ||
        (serviceAt && stationDay(serviceAt) === target.day) ||
        (r.refund && stationDay(r.refund.occurredAt) === target.day)) &&
        r.saleAt < r.startsAt &&
        r.saleAt.getTime() <= Date.parse(ledger.asOf) &&
        row.facts.some((f) => f.kind === 'sale' && f.entryId === r.saleId) &&
        profile.sellerProfileId === r.profileId &&
        profile.sellerProfileVersion === r.profileVersion &&
        r.revision === order.version &&
        order.paymentStatus === 'captured' &&
        order.receiptStatus === 'issued' &&
        row.protection === 'VERIFIED' &&
        (row.attendanceStatus === null || row.attendanceStatus === 'not_marked') &&
        documents.length === r.documents.length &&
        r.documents.every((d) =>
          documents.some(
            (doc) =>
              d.id === doc.documentId &&
              d.kind === doc.kind &&
              d.state === doc.status &&
              doc.amountMinor === (d.kind === 'refund' ? r.refundedMinor : r.amountMinor),
          ),
        ),
    );
    const refunds = row.facts.filter((f) => f.kind === 'refund');
    const returns = documents.filter((d) => d.kind === 'refund');
    if (r.refund) {
      const { id, orderId, entryId, documentId, amountMinor, occurredAt, closedAt, receipts } =
        r.refund;
      const captures = row.facts.filter((f) => f.kind === 'capture');
      consistent(
        orderId === r.orderId &&
          r.refundedMinor === amountMinor &&
          amountMinor <= r.amountMinor &&
          order.refundStatus === (amountMinor === r.amountMinor ? 'refunded' : 'partial') &&
          refunds.length === 1 &&
          refunds[0]?.entryId === entryId &&
          refunds[0].amountMinor === amountMinor &&
          refunds[0].occurredAt === occurredAt &&
          returns.length === 1 &&
          returns[0]?.documentId === documentId &&
          ![r.orderId, r.bookingId, r.gameId, r.evidenceId].includes(id) &&
          !documents.some((d) => d.documentId === id) &&
          !row.facts.some((f) => f.entryId === id) &&
          captures.length === 1 &&
          captures[0]?.amountMinor === r.amountMinor &&
          captures[0].entryId === r.refund.captureId &&
          captures[0].occurredAt === r.refund.capturedAt &&
          r.refund.capturedAt <= receipts.prepaymentAt &&
          saleAt <= captures[0].occurredAt &&
          captures[0].occurredAt <= occurredAt &&
          saleAt < receipts.prepaymentAt &&
          receipts.prepaymentAt <= receipts.refundAt &&
          receipts.prepaymentAt <= closedAt &&
          saleAt < receipts.refundAt &&
          occurredAt <= receipts.refundAt &&
          receipts.refundAt <= closedAt &&
          closedAt <= ledger.asOf &&
          row.bank?.settled &&
          row.bank.grossMinor === r.amountMinor &&
          row.bank.refundedMinor === amountMinor,
      );
    } else
      consistent(
        r.refundedMinor === 0 &&
          order.refundStatus === 'none' &&
          refunds.length === 0 &&
          returns.length === 0,
      );
    const services = row.facts.filter((f) => f.kind === 'service');
    consistent((r.serviceAt === null) === (r.serviceId === null));
    if (r.serviceAt) {
      consistent(
        r.serviceAt >= r.endsAt &&
          r.serviceAt.getTime() <= Date.parse(ledger.asOf) &&
          order.serviceStatus === 'provided' &&
          services.length === 1 &&
          services[0]?.entryId === r.serviceId &&
          services[0].occurredAt === serviceAt &&
          services[0].amountMinor === r.amountMinor,
      );
    } else consistent(order.serviceStatus === 'not_provided' && services.length === 0);
    const slot = {
      tenantId: r.tenantId,
      stationId: r.stationId,
      sellerId: r.sellerId,
      courtId: r.courtId,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
    };
    primary.bookings.push({
      ...slot,
      source: r.source,
      orderId: r.orderId,
      bookingId: r.bookingId,
      gameId: r.gameId,
      protectionEvidenceId: r.evidenceId,
      sale: {
        entryId: r.saleId,
        occurredAt: saleAt,
        amountMinor: r.amountMinor,
        currency: 'RUB',
      },
    });
    primary.blocks.push({ ...slot, evidenceId: r.evidenceId, state: 'technical_block' });
  }
  return primary;
}

// Trusted test host only. readScoped checks the grant again after awaiting
// the external ledger, before touching Postgres, and after the final projection.
export function readPostgresGameSalesDay(
  pool: Pool,
  owner: GameSalesReader,
  input: unknown,
  clock: () => number = Date.now,
) {
  return readVerifiedGameSalesDay(
    {
      current: () => owner.current(),
      async read(target) {
        const ledger = await readScoped(
          {
            current: () => owner.current(),
            read(actual) {
              assertBinding(target, actual);
              return owner.read(actual);
            },
          },
          input,
          (raw, actual, now) => {
            assertBinding(target, actual);
            const data = gameSalesLedger.parse(raw);
            assertBinding(target, data.binding);
            // An uncertain return requires a new read after the original bank
            // operation has been reconciled. This reader cannot retry it.
            consistent(data.orders.every(({ order }) => order.refundStatus !== 'unknown'));
            const age = now - Date.parse(data.asOf);
            consistent(age >= 0 && age <= 900000);
            return data;
          },
          clock,
        );
        const { binding, asOf, sources, orders, nextCursor } = ledger;
        const rows = await withTenantTransaction(
          pool,
          target.tenantId,
          async (client) => {
            const result = await client.query<Record<string, unknown>>(selectOrigins, [
              target.tenantId,
              target.stationId,
              target.sellerId,
              target.day,
            ]);
            return result.rows;
          },
          'read-snapshot',
        );
        return {
          binding,
          asOf,
          sources,
          orders,
          nextCursor,
          primary: reconcile(rows, ledger, target),
        };
      },
    },
    input,
    clock,
  );
}
