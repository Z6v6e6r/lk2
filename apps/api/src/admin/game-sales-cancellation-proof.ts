import { cancellationRosterProof } from './game-sales-roster-proof.js';

// SC-27 only. Keep the joins outer and include competing evidence: a second
// candidate duplicates the order and fails the exact cohort check, even if
// only one of the candidates would pass the proof below.
export const cancellationJoins = `
left join games.sale_commands cc on cc.tenant_id=o.tenant_id and cc.aggregate_id=o.id
  and cc.operation='cancelGameSale'
left join audit.audit_log ca on ca.tenant_id=o.tenant_id
  and (ca.id=cc.id or (ca.action='cancelGameSale' and ca.resource_id=o.id))
left join audit.outbox_events cb on cb.tenant_id=o.tenant_id
  and (cb.id=cc.event_id or (cb.event_type='booking.cancelled'
    and (cb.aggregate_id=b.id or cb.payload->>'commandId'=cc.id::text)))
left join audit.outbox_events cg on cg.tenant_id=o.tenant_id and cg.event_type='game.cancelled.v1'
  and (cg.aggregate_id=g.id or cg.payload->>'causationId'=cc.id::text)
left join games.sale_commands cq on cq.tenant_id=r.tenant_id and cq.aggregate_id=r.id
  and cq.operation='requestGameSaleRefund'
left join audit.outbox_events cqe on cqe.tenant_id=cq.tenant_id and cqe.id=cq.event_id`;

// Match the exact JSON encodings in applyFact and local-refunds.transition.
// The request key is the decision UUID. Its payload embeds the serialized
// obligation as a string, not an object. No digest leaves the database.
const commandBindings = `
cc.payload_digest=encode(sha256(convert_to(format(
  '["%s","%s","user",null,"%s",{"expectedVersion":%s,"reason":"customer_request"}]',
  q.station_id,b.court_id,o.id,cc.aggregate_version-1),'UTF8')),'hex')
and cq.key_digest=encode(sha256(convert_to(cc.id::text,'UTF8')),'hex')
and cq.payload_digest=encode(sha256(convert_to(format('["%s",%s]',o.id,to_json(format(
  '{"expectedVersion":%s,"amountMinor":%s,"currency":"RUB","reason":"cancellation"}',
  cc.aggregate_version,o.amount_minor))),'UTF8')),'hex')`;

// Five financial transitions advance the order after cancellation. Closing
// the receipt advances only the refund. Compare original microseconds before
// projecting booking.cancelled to the same millisecond precision as the ledger.
export const cancellationProof = `
case when cc.id is null and ca.id is null and cb.id is null and cg.id is null
  and b.state<>'released' and g.lifecycle_state<>'CANCELLED' then null
else jsonb_build_object(
  'entryId',cb.id,'occurredAt',to_char(cb.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'orderId',cc.aggregate_id,'bookingId',cb.aggregate_id,'gameId',cg.aggregate_id,
  'refundId',cq.aggregate_id,'amountMinor',r.amount_minor,'version',cc.aggregate_version,
  'roster',(${cancellationRosterProof}),
  'valid', (b.state='released' and g.lifecycle_state='CANCELLED'
    and v.revision is null and k.id is null
    and not exists(select from audit.audit_log service
      where service.tenant_id=o.tenant_id and service.resource_id=o.id
        and service.resource_type='game_service_fact')
    and not exists(select from audit.outbox_events other
      where other.tenant_id=o.tenant_id and other.aggregate_id=o.id
        and (other.event_type='attendance.recorded'
          or (other.event_type='payment.captured' and other.id<>cap.event_id)))
    and g.cancelled_by_user_id=o.payer_id and g.cancellation_reason_code='ORGANIZER_REQUEST'
    and g.cancelled_at>=ca.occurred_at and g.cancelled_at<b.starts_at
    and cc.actor_id=o.payer_id and cc.aggregate_version=cap.aggregate_version+1
    and o.revision=cc.aggregate_version+5 and r.reason='cancellation'
    and r.amount_minor=o.amount_minor and cq.aggregate_version=1 and cq.actor_id=r.requested_by
    and not exists(select from games.sale_commands other
      where other.tenant_id=cq.tenant_id and other.operation=cq.operation
        and other.key_digest=cq.key_digest and other.id<>cq.id)
    and cap.captured_at::timestamptz < ca.occurred_at
    and g.cancelled_at <= (cqe.payload->>'occurredAt')::timestamptz
    and ${commandBindings}
    and ca.id=cc.id and ca.actor_id=cc.actor_id and ca.action=cc.operation
    and ca.resource_type='game_sale_cancellation' and ca.resource_id=o.id and ca.result='success'
    and ca.new_value=jsonb_build_object('decisionId',cc.id,'orderId',o.id,'bookingId',b.id,
      'gameId',g.id,'version',cc.aggregate_version,'outcome','cancelled','release','released',
      'reason','customer_request','source',jsonb_build_object('tenantId',o.tenant_id,
        'stationId',q.station_id,'sellerId',p.seller_id,'sellerProfileId',q.profile_id,
        'sellerProfileVersion',q.profile_version,'termsVersion',q.terms_version,
        'serviceId',q.service_id,'serviceVersion',q.service_version,'priceVersion',i.price_version),
      'refund',jsonb_build_object('expectedVersion',cc.aggregate_version,
        'amountMinor',o.amount_minor,'currency','RUB','reason','cancellation'))
    and cb.id=cc.event_id and cb.event_type='booking.cancelled' and cb.aggregate_id=b.id
    and cb.correlation_id=ca.correlation_id and cb.occurred_at=ca.occurred_at
    and cb.payload=jsonb_build_object('eventId',cb.id,'tenantId',o.tenant_id,
      'commandId',cc.id,'schemaVersion',1,'type',cb.event_type,'aggregateId',b.id,
      'aggregateVersion',b.revision,
      'occurredAt',to_char(ca.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    and cg.aggregate_id=g.id and cg.correlation_id=ca.correlation_id and cg.occurred_at=ca.occurred_at
    and cg.payload-'participantUserIds'=jsonb_build_object('gameId',g.id,'aggregateRevision',g.revision::text,
      'actorUserId',o.payer_id,'causationId',cc.id,'reasonCode','ORGANIZER_REQUEST'))
) end`;
