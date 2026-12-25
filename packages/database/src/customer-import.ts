import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

const rowSchema = z.strictObject({
  provider: z.enum(['VIVA', 'LUNDA']),
  account: z.string().regex(/^[A-Za-z0-9_.:-]{1,96}$/),
  kind: z.enum(['PROFILE', 'GUEST']),
  externalId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  stationId: z.uuid().toLowerCase(),
  objectId: z.uuid().toLowerCase(),
  participant: z.enum(['LOGIN_ACTOR', 'PLAYER', 'PAYER', 'BENEFICIARY']),
  candidateId: z.uuid().toLowerCase().nullable(),
});
type Fact = z.infer<typeof rowSchema>;

// Offline input is already scoped by the trusted adapter. No profile/contact data is accepted.
function snapshot(input: unknown) {
  const result = z.array(rowSchema).min(1).max(10000).safeParse(input);
  if (!result.success) throw new Error('CUSTOMER_BATCH_INVALID');
  return {
    rows: result.data,
    digest: createHash('sha256').update(JSON.stringify(result.data)).digest('hex'),
  };
}

export function previewCustomerImport(input: unknown) {
  const { rows, digest } = snapshot(input);
  const groups = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.provider,
      row.account,
      row.kind,
      row.externalId,
      row.stationId,
    ]);
    const candidates = groups.get(key) ?? new Set<string>();
    if (row.candidateId) candidates.add(row.candidateId);
    groups.set(key, candidates);
  }
  const counts = [...groups.values()].map((ids) => ids.size);
  return {
    digest,
    rows: rows.length,
    stationLinks: counts.length,
    withCandidates: counts.filter((n) => n > 0).length,
    conflicts: counts.filter((n) => n > 1).length,
  };
}

export async function recordCustomerChange(
  client: PoolClient,
  tenant: string,
  station: string,
  source: string,
  version: number,
  correlation: string,
  previous: string | null,
  current: string | null,
) {
  await client.query(
    `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values ($1,'customer.projection.invalidated.v1',$2,$3,$4)`,
    [tenant, source, correlation, { station, version, previous, current }],
  );
}

async function ingest(client: PoolClient, tenant: string, batch: string, row: Fact) {
  const { stationId: station, objectId, participant, candidateId } = row;
  const key = [tenant, row.provider, row.account, row.kind, row.externalId];
  await client.query(
    `insert into integration.customer_sources(tenant_id,provider,account,kind,external_id)
 values ($1,$2,$3,$4,$5) on conflict do nothing`,
    key,
  );
  const source = (
    await client.query<{ id: string }>(
      `select id from integration.customer_sources where
 tenant_id=$1 and provider=$2 and account=$3 and kind=$4 and external_id=$5`,
      key,
    )
  ).rows[0]!.id;
  const scope = [tenant, station, source];
  await client.query(
    `insert into integration.customer_links(tenant_id,station_id,source_id) values ($1,$2,$3) on conflict do nothing`,
    scope,
  );
  const link = (
    await client.query<{ user_id: string | null; state: string }>(
      `select user_id,state from integration.customer_links where tenant_id=$1 and station_id=$2 and source_id=$3 for update`,
      scope,
    )
  ).rows[0]!;
  const fact = await client.query(
    `insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id)
 values ($1,$2,$3,$4,$5,$6) on conflict do nothing`,
    [...scope, objectId, participant, candidateId],
  );
  if (!fact.rowCount) return;
  // Only evidence added after a review can put a decision back into review. Never auto-link.
  const dispute = candidateId !== null && candidateId !== link.user_id;
  const current = dispute ? null : link.user_id;
  const version = (
    await client.query<{ version: number }>(
      `update integration.customer_links set
 version=version+1,changed_at=now(),state=$4,user_id=$5,proof_id=case when $6 then null else proof_id end
 where tenant_id=$1 and station_id=$2 and source_id=$3 returning version`,
      [...scope, dispute ? 'REVIEW' : link.state, current, dispute],
    )
  ).rows[0]!.version;
  await client.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.import','customer_source',$2,'success',$3,$4)`,
    [tenant, source, batch, { station, version, dispute }],
  );
  await recordCustomerChange(
    client,
    tenant,
    station,
    source,
    version,
    batch,
    link.user_id,
    current,
  );
}

// One checkpoint and its facts commit together. The same batch UUID cannot resume a different file.
export async function importCustomerChunk(
  pool: Pool,
  tenant: string,
  batch: string,
  input: unknown,
  limit = 100,
  guard?: (client: PoolClient) => Promise<void>,
) {
  const { rows, digest } = snapshot(input);
  if (
    !z.uuid().safeParse(tenant).success ||
    !z.uuid().safeParse(batch).success ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw new Error('CUSTOMER_BATCH_INVALID');
  return withTenantTransaction(pool, tenant, async (client) => {
    // Serialize overlapping batches for this tenant. Keep the lock local to this bounded chunk.
    await client.query(
      "select pg_advisory_xact_lock(hashtextextended('customer-import:' || $1::uuid::text,0))",
      [tenant],
    );
    // Optional write-side preconditions run inside the same tenant lock and
    // transaction as this bounded chunk. A throw rolls the whole chunk back.
    if (guard) await guard(client);
    await client.query(
      `insert into integration.customer_imports(tenant_id,batch_id,digest) values ($1,$2,$3) on conflict do nothing`,
      [tenant, batch, digest],
    );
    const checkpoint = (
      await client.query<{ next_row: number; digest: string }>(
        `select next_row,digest from integration.customer_imports where tenant_id=$1 and batch_id=$2 for update`,
        [tenant, batch],
      )
    ).rows[0]!;
    if (checkpoint.digest !== digest) throw new Error('CUSTOMER_BATCH_CHANGED');
    const next = Math.min(rows.length, checkpoint.next_row + limit);
    for (const row of rows.slice(checkpoint.next_row, next))
      await ingest(client, tenant, batch, row);
    if (next !== checkpoint.next_row)
      await client.query(
        `update integration.customer_imports set next_row=$3 where tenant_id=$1 and batch_id=$2`,
        [tenant, batch, next],
      );
    return { next, complete: next === rows.length };
  });
}
