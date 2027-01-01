// Static SQL for the SC-27 read-only snapshot. The bank verification is the
// financial event. The separate close is required but never posted as money.
export const refundJoins = `
left join games.sale_refunds r on r.tenant_id=o.tenant_id and r.order_id=o.id
left join games.sale_commands rv on rv.tenant_id=r.tenant_id and rv.aggregate_id=r.id
  and rv.operation='verifyGameSaleRefund'
left join audit.outbox_events re on re.tenant_id=rv.tenant_id and re.id=rv.event_id
left join audit.audit_log ra on ra.tenant_id=rv.tenant_id and ra.id=rv.id
left join games.sale_commands rc on rc.tenant_id=r.tenant_id and rc.aggregate_id=r.id
  and rc.operation='closeGameSaleRefund'
left join audit.outbox_events ce on ce.tenant_id=rc.tenant_id and ce.id=rc.event_id
left join games.sale_documents rd on rd.tenant_id=r.tenant_id and rd.order_id=o.id
  and rd.refund_id=r.id and rd.kind='refund'
left join lateral (
  select x.event_id, x.aggregate_version, ev.payload->>'occurredAt' captured_at
  from games.sale_attempts t
  join games.sale_commands x on x.tenant_id=t.tenant_id and x.aggregate_id=t.order_id
  join audit.audit_log ax on ax.tenant_id=x.tenant_id and ax.id=x.id
  join audit.outbox_events ev on ev.tenant_id=x.tenant_id and ev.id=x.event_id
  where t.tenant_id=r.tenant_id and t.id=r.attempt_id and t.order_id=o.id
    and t.merchant_reference=t.id and t.state='captured' and t.amount_minor=o.amount_minor
    and x.operation in ('startGameSaleAttempt','observeGameSaleAttempt')
    and x.aggregate_version between 2 and o.revision
    and ax.actor_id=x.actor_id and ax.action=x.operation and ax.resource_id=t.id
    and ax.resource_type='game_sale_attempt' and ax.result='success'
    and ax.new_value @> jsonb_build_object('attemptId',t.id,'paymentStatus','captured',
      'review',false,'finalDeclineEvidence',null)
    and ev.event_type='payment.captured' and ev.aggregate_id=o.id and ev.correlation_id=ax.correlation_id
    and ev.payload @> jsonb_build_object('tenantId',o.tenant_id,'eventId',x.event_id,
      'aggregateId',o.id,'aggregateVersion',x.aggregate_version,'commandId',x.id,
      'type',ev.event_type,'schemaVersion',1)
    and not exists(select from games.sale_commands later
      join audit.audit_log log on log.tenant_id=later.tenant_id and log.id=later.id
      where later.tenant_id=t.tenant_id and later.aggregate_id=o.id and later.id<>x.id
        and log.resource_type='game_sale_attempt' and log.resource_id=t.id
        and (later.aggregate_version>=x.aggregate_version or log.new_value->>'paymentStatus'='captured'))
) cap on true`;

// Inspect the whole history, not just commands with events on the selected day.
// Only the straight-through, single-refund sequence is supported. Claim records
// uncertainty before the manual action. Verification must later resolve it.
const commandHistory = `
select count(*)=6 and count(distinct x.aggregate_version)=6
  and min((e.payload->>'occurredAt')::timestamptz)>=cap.captured_at::timestamptz
  and array_agg(x.operation order by x.aggregate_version)=array[
    'requestGameSaleRefund','decideGameSaleRefund','claimGameSaleRefund',
    'recordGameSaleRefundEvidence','verifyGameSaleRefund','closeGameSaleRefund']
  and array_agg(a.new_value->>'bankStatus' order by x.aggregate_version)=array[
    'requested','approved','unknown','pending','confirmed','confirmed']
  and array_agg((e.payload->>'occurredAt')::timestamptz order by x.aggregate_version)=
      array_agg((e.payload->>'occurredAt')::timestamptz order by (e.payload->>'occurredAt')::timestamptz)
  and count(distinct a.new_value->>'claimDigest')=1
  and count(distinct a.new_value->>'recordDigest')=1
  and bool_and((x.aggregate_version between 1 and 6
    and (x.aggregate_version=6 or
      x.actor_id=(array[r.requested_by,r.decided_by,r.recorded_by,r.recorded_by,r.verified_by])[x.aggregate_version])
    and a.actor_id=x.actor_id and a.action=x.operation and a.resource_type='game_sale_refund'
    and a.resource_id=r.id and a.result='success'
    and (x.aggregate_version<3 or a.new_value->>'claimDigest' ~ '^[0-9a-f]{64}$')
    and (x.aggregate_version<4 or a.new_value->>'recordDigest' ~ '^[0-9a-f]{64}$')
    and a.new_value->'refund' @> jsonb_build_object('refundId',r.id,'orderId',o.id,
      'version',x.aggregate_version,'amountMinor',r.amount_minor,'currency','RUB',
      'status',(array['requested','approved','unknown','pending','pending','confirmed'])[x.aggregate_version])
    and e.event_type='refund.updated' and e.aggregate_id=r.id and e.correlation_id=a.correlation_id
    and e.payload->>'occurredAt' is not null
    and e.payload @> jsonb_build_object('tenantId',r.tenant_id,'eventId',x.event_id,
      'aggregateId',r.id,'aggregateVersion',x.aggregate_version,'commandId',x.id,
      'type',e.event_type,'schemaVersion',1)) is true)
from games.sale_commands x
left join audit.audit_log a on a.tenant_id=x.tenant_id and a.id=x.id
left join audit.outbox_events e on e.tenant_id=x.tenant_id and e.id=x.event_id
where x.tenant_id=r.tenant_id and x.aggregate_id=r.id`;

// Verify the last fiscal transition of both the original and the return receipt.
// Provider identifiers, actors and audit payloads never leave the SQL statement.
const receipts = `
select jsonb_build_object(
  'prepaymentAt',max(fiscal.payload->>'occurredAt') filter (where d.kind='prepayment'),
  'refundAt',max(fiscal.payload->>'occurredAt') filter (where d.kind='refund'),
  'valid',count(*)=2 and count(distinct d.kind)=2
  and count(distinct j.external_id::uuid)=2 and count(distinct i.external_id::uuid)=2
  and count(distinct (a.new_value->>'proofId')::uuid)=2
  and bool_and((d.state='issued' and (d.kind='prepayment' or d.id=rd.id)
    and a.actor_id=x.actor_id and a.action=x.operation and a.resource_type='game_sale_document'
    and a.resource_id=d.id and a.result='issued'
    and a.new_value @> jsonb_build_object('state','issued','reason','issued',
      'review',false,'revision',x.aggregate_version)
    and a.new_value->>'intentDigest' ~ '^[0-9a-f]{64}$'
    and fiscal.event_type='receipt.updated' and fiscal.aggregate_id=d.id and fiscal.correlation_id=a.correlation_id
    and (fiscal.payload->>'occurredAt')::timestamptz > (e.payload->>'occurredAt')::timestamptz
    and (fiscal.payload->>'occurredAt')::timestamptz >= cap.captured_at::timestamptz
    and (fiscal.payload->>'occurredAt')::timestamptz <= (ce.payload->>'occurredAt')::timestamptz
    and (cc.id is null or d.kind<>'prepayment'
      or (fiscal.payload->>'occurredAt')::timestamptz <= ca.occurred_at)
    and (d.kind='prepayment' or
      (fiscal.payload->>'occurredAt')::timestamptz >= (re.payload->>'occurredAt')::timestamptz)
    and not exists(select from integration.external_entity_map other
      where other.tenant_id=d.tenant_id and other.external_system='GAME_KKT_TEST'
        and other.entity_type in ('receipt_job','receipt_original') and other.internal_id<>d.id
        and lower(other.external_id) in (lower(j.external_id),lower(i.external_id)))
    and fiscal.payload @> jsonb_build_object('tenantId',d.tenant_id,'eventId',x.event_id,
      'aggregateId',d.id,'aggregateVersion',x.aggregate_version,'commandId',x.id,
      'type',fiscal.event_type,'schemaVersion',1)) is true))
from games.sale_documents d
left join games.sale_commands x on x.tenant_id=d.tenant_id and x.aggregate_id=d.id
  and x.operation='gameFiscalTransition' and not exists(select from games.sale_commands newer
    where newer.tenant_id=x.tenant_id and newer.aggregate_id=d.id
      and newer.operation=x.operation and newer.aggregate_version>x.aggregate_version)
left join audit.audit_log a on a.tenant_id=x.tenant_id and a.id=x.id
left join audit.outbox_events fiscal on fiscal.tenant_id=x.tenant_id and fiscal.id=x.event_id
left join integration.external_entity_map j on j.tenant_id=d.tenant_id and j.internal_id=d.id
  and j.external_system='GAME_KKT_TEST' and j.entity_type='receipt_job' and j.sync_status='synced'
left join integration.external_entity_map i on i.tenant_id=d.tenant_id and i.internal_id=d.id
  and i.external_system='GAME_KKT_TEST' and i.entity_type='receipt_original' and i.sync_status='synced'
where d.tenant_id=o.tenant_id and d.order_id=o.id and d.kind in ('prepayment','refund')`;

export const refundProof = `
case when r.id is null then null else jsonb_build_object(
  'id',r.id,'orderId',r.order_id,'documentId',rd.id,'amountMinor',r.amount_minor,
  'entryId',rv.event_id,'occurredAt',re.payload->>'occurredAt','closedAt',ce.payload->>'occurredAt',
  'captureId',cap.event_id,'capturedAt',cap.captured_at,
  'receipts',(${receipts}),
  'valid', (r.state='confirmed' and r.revision=6 and
    ((cc.id is null and r.reason in ('overpayment','service_adjustment'))
      or (cc.id is not null and b.state='released' and r.reason='cancellation'))
    and r.requested_by<>r.decided_by and r.recorded_by<>r.verified_by
    and r.recorded_evidence_id<>r.verified_evidence_id
    and cap.captured_at::timestamptz >= (e.payload->>'occurredAt')::timestamptz
    and rv.aggregate_version=5 and rc.aggregate_version=r.revision and rd.state='issued'
    and not exists(select from games.sale_refunds r2
      where r2.tenant_id=o.tenant_id and r2.id<>r.id and (r2.order_id=o.id
        or r2.recorded_evidence_id in (r.recorded_evidence_id,r.verified_evidence_id)
        or r2.verified_evidence_id in (r.recorded_evidence_id,r.verified_evidence_id)))
    and exists(select from integration.external_entity_map p
      join integration.external_entity_map b on b.tenant_id=p.tenant_id and b.external_system=p.external_system
      where p.tenant_id=r.tenant_id and p.external_system='ALFA_TEST'
        and p.entity_type='game_payment' and p.internal_id=r.attempt_id and p.sync_status='synced'
        and b.entity_type='game_refund' and b.internal_id=r.id and b.sync_status='synced'
        and p.external_id::uuid<>b.external_id::uuid
        and not exists(select from integration.external_entity_map other
          where other.tenant_id=r.tenant_id and other.external_system='ALFA_TEST'
            and other.entity_type in ('game_payment','game_refund') and other.id not in (p.id,b.id)
            and lower(other.external_id) in (lower(p.external_id),lower(b.external_id))))
    and (${commandHistory}))
  ) end`;
