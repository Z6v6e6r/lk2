import { verify, type KeyObject } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

const id = z.uuid().regex(/^[0-9a-f-]+$/);
const evidence = z.strictObject({
  purpose: z.literal('customer.link.evidence.v1'),
  tenant: id,
  station: id,
  source: id,
  action: z.enum(['confirm', 'revoke']),
  version: z.int().positive().max(2147483647),
  candidate: id,
  proof: id,
  issued: z.int().positive(),
  expires: z.int().positive(),
});

// For a separate, trusted ingestion job. Never expose this connection to the staff receiver.
// The verifier signs the exact UTF-8 bytes after validating the underlying evidence.
export function createCustomerProofImporter(
  pool: Pool,
  authority: { tenant: string; station: string; verifier: KeyObject },
) {
  const { tenant, station, verifier } = authority;
  return async (payload: string, signature: string) => {
    const invalid = new Error('CUSTOMER_EVIDENCE_INVALID');
    if (
      typeof payload !== 'string' ||
      payload.length > 2048 ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      verifier.type !== 'public' ||
      verifier.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(payload), verifier, Buffer.from(signature, 'base64url'))
    )
      throw invalid;
    const e = (() => {
      try {
        return evidence.parse(JSON.parse(payload));
      } catch {
        throw invalid;
      }
    })();
    if (
      e.tenant !== tenant ||
      e.station !== station ||
      e.issued > Date.now() ||
      e.expires <= Date.now() ||
      e.expires - e.issued > 86400000
    )
      throw invalid;
    return withTenantTransaction(pool, tenant, async (client) => {
      const args = [
        tenant,
        e.proof,
        station,
        e.source,
        e.action,
        e.version,
        e.candidate,
        e.issued,
        e.expires,
      ];
      const inserted = await client.query(
        `insert into integration.customer_link_proofs
 (tenant_id,id,station_id,source_id,action,version,candidate_id,verified_at,expires_at)
 select $1,$2,$3,$4,$5,$6,$7,to_timestamp($8::double precision/1000),to_timestamp($9::double precision/1000)
 where clock_timestamp()>=to_timestamp($8::double precision/1000)
 and clock_timestamp()<to_timestamp($9::double precision/1000)
 and exists(select 1 from integration.customer_links l
 where l.tenant_id=$1 and l.station_id=$3 and l.source_id=$4 and l.version=$6
 and (($5='confirm' and l.state='REVIEW' and exists(
 select 1 from integration.customer_facts f where f.tenant_id=$1 and f.station_id=$3 and f.source_id=$4 and f.candidate_id=$7))
 or ($5='revoke' and l.state='LINKED' and l.user_id=$7)))
 on conflict do nothing`,
        args,
      );
      if (!inserted.rowCount) {
        const exact = await client.query(
          `select 1 from integration.customer_link_proofs
 where expires_at>clock_timestamp() and tenant_id=$1 and id=$2 and station_id=$3 and source_id=$4 and action=$5 and version=$6 and candidate_id=$7
 and verified_at=to_timestamp($8::double precision/1000) and expires_at=to_timestamp($9::double precision/1000)`,
          args,
        );
        if (!exact.rowCount) throw invalid;
        return { proof: e.proof, replayed: true };
      }
      await client.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.evidence.verified','customer_source',$2,'success',$3,$4)`,
        [tenant, e.source, e.proof, { station, version: e.version, action: e.action }],
      );
      return { proof: e.proof, replayed: false };
    });
  };
}
