// Both queries use sale_intervals i under the tenant and physical court.
// Include archived schedules and previous turnover buffers. A half-open
// neighbour is independent. A missing or ambiguous release event blocks reuse.
export const releaseHistory = `cross join lateral (
 select count(*)::int as releases,
   encode(sha256(convert_to(string_agg(b.id::text || ':' || b.revision::text || ':' || ev.id, ',' order by b.id),'UTF8')),'hex') as fingerprint,
   bool_and(ev.valid is true) as consistent, max(ev.released_at) as last_release
 from games.sale_bookings b
 cross join lateral (
   select min(e.id::text) as id, count(*)=1 and bool_and(coalesce(
     e.payload @> jsonb_build_object('eventId',e.id,'tenantId',b.tenant_id,'aggregateId',b.id,
       'type',e.event_type,'schemaVersion',1,'aggregateVersion',b.revision)
     and (e.payload->>'occurredAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$',false)) as valid,
     max(greatest(e.occurred_at, (e.payload->>'occurredAt')::timestamptz)) as released_at
   from audit.outbox_events e
   where e.tenant_id=b.tenant_id and e.aggregate_id=b.id and e.event_type in ('booking.cancelled','hold.expired')
 ) ev
 where b.tenant_id=i.tenant_id and b.court_id=i.court_id and b.state='released'
 and b.starts_at<i.ends_at and b.blocked_until>i.starts_at
) h`;

// Bind the exact immutable set of prior releases to a full, independently
// recorded post-release reconciliation. Legacy summaries cannot grant resale.
export const canReuseCourt = `and (h.releases=0 or ($9::int=0 and h.consistent and exists (
 select 1 from games.sale_commands c
 join audit.audit_log a on a.tenant_id=c.tenant_id and a.id=c.id and a.actor_id=c.actor_id
 join audit.outbox_events e on e.tenant_id=c.tenant_id and e.id=c.event_id and e.correlation_id=a.correlation_id
 where c.tenant_id=i.tenant_id and c.operation='reconcileSaleProtection' and c.aggregate_id=i.id and c.aggregate_version=p.revision
 and a.resource_id=i.id and a.resource_type='game_sale_interval' and a.result='success' and a.action=c.operation
 and a.new_value @> jsonb_build_object('intervalId',i.id,'version',p.revision,'evidenceId',p.evidence_id,
   'state','VERIFIED','releaseFingerprint',h.fingerprint)
 and (a.new_value->>'channelsFrom')::timestamptz>h.last_release
 and (a.new_value->>'channelsFrom')::timestamptz<=p.verified_at
 and e.event_type='internal.capacity.protection_checked' and e.aggregate_id=i.id
 and e.payload @> jsonb_build_object('intervalId',i.id,'version',p.revision,'evidenceId',p.evidence_id,'state','VERIFIED')
 )))
 and ($9::int=0 or not exists (
 select 1 from games.sale_bookings b where b.tenant_id=i.tenant_id and b.court_id=i.court_id
 and b.state='released' and b.starts_at<i.ends_at+$9::int*interval '1 minute' and b.blocked_until>i.ends_at
 ))`;
