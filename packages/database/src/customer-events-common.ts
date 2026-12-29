import type { PoolClient } from 'pg';

// Current, unambiguous membership from CL-01, including the participant on this exact object.
// No inference from account, phone, shared game, or the actor paying on behalf of another player.
export const eligible = `
  join integration.customer_facts f on (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant,f.candidate_id)
    = (s.tenant_id,s.station_id,s.source_id,s.object_id,s.participant,s.user_id)
  join integration.customer_links l on (l.tenant_id,l.station_id,l.source_id,l.user_id)
    = (s.tenant_id,s.station_id,s.source_id,s.user_id) and l.state='LINKED'
  join identity.users u on u.tenant_id=s.tenant_id and u.id=s.user_id and u.status='ACTIVE'
  where not exists (select 1 from integration.customer_facts other
    where (other.tenant_id,other.station_id,other.source_id,other.object_id,other.participant)
      = (s.tenant_id,s.station_id,s.source_id,s.object_id,s.participant)
      and other.candidate_id<>s.user_id)`;

// Both event streams share a committed watermark. Readers never store the raw sequence value.
export const nextOrdinal = `greatest(
  coalesce((select max(ordinal) from integration.customer_events where tenant_id=$1 and station_id=$2),0),
  coalesce((select max(ordinal) from integration.customer_displays where tenant_id=$1 and station_id=$2),0)
) + 1`;

export async function lockTimeline(client: PoolClient, tenant: string) {
  await client.query("set local statement_timeout='5s'");
  await client.query("set local lock_timeout='2s'");
  await client.query(
    "select pg_advisory_xact_lock(hashtextextended('customer-event:' || $1::uuid::text,0))",
    [tenant],
  );
}

export async function current(check: () => Promise<boolean>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), 1500);
    });
    return (await Promise.race([check(), deadline])) === true;
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
