import { randomUUID, verify, type KeyObject } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { recordCustomerChange } from './customer-import.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const change = { id, version: z.int().positive(), proof: id };
const schema = z.strictObject({
  aud: z.literal('lk2.customers.v1'),
  purpose: z.literal('customer-support'),
  staff: z.string().regex(/^[a-f0-9]{64}$/),
  tenant: id,
  station: id,
  nonce: id,
  correlation: id,
  issued: z.int(),
  expires: z.int(),
  command: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('queue'), after: id.optional() }),
    z.strictObject({ action: z.literal('compare'), id }),
    z.strictObject({ action: z.literal('history'), id }),
    z.strictObject({
      action: z.literal('confirm'),
      ...change,
      candidate: id,
      reason: z.literal('SOURCE_VERIFIED'),
    }),
    z.strictObject({ action: z.literal('revoke'), ...change, reason: z.literal('WRONG_PERSON') }),
  ]),
});
type Claims = z.infer<typeof schema>;

interface CustomerAuthority {
  readonly tenant: string;
  readonly station: string;
  readonly publicKey: KeyObject;
  readonly stillCurrent: (signed: string) => Promise<boolean>;
}

function decode(authority: CustomerAuthority, signed: string): Claims | undefined {
  if (
    typeof signed !== 'string' ||
    signed.length > 2048 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(signed)
  )
    return;
  const [body, signature] = signed.split('.');
  if (
    !body ||
    !signature ||
    authority.publicKey.type !== 'public' ||
    authority.publicKey.asymmetricKeyType !== 'ed25519'
  )
    return;
  try {
    if (!verify(null, Buffer.from(body), authority.publicKey, Buffer.from(signature, 'base64url')))
      return;
    const result = schema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString()));
    if (!result.success) return;
    const claims = result.data;
    if (
      claims.tenant !== authority.tenant ||
      claims.station !== authority.station ||
      claims.expires - claims.issued !== 15000
    )
      return;
    return claims;
  } catch {
    return;
  }
}

function timely(claims: Claims) {
  const now = Date.now();
  return claims.issued <= now && now < claims.expires;
}

async function audit(
  client: PoolClient,
  tenant: string,
  claims?: Claims,
  success = false,
  previous?: string | null,
) {
  const command = claims?.command;
  const mutation = command?.action === 'confirm' || command?.action === 'revoke';
  const metadata = claims
    ? {
        staff: claims.staff,
        station: claims.station,
        ...(success && mutation
          ? {
              previous,
              current: command.action === 'confirm' ? command.candidate : null,
              version: command.version + 1,
              proof: command.proof,
            }
          : {}),
      }
    : null;
  await client.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,reason,correlation_id,new_value)
 values ($1,$2,'customer',$3,$4,$5,$6,$7)`,
    [
      tenant,
      'customer.' + (command?.action ?? 'access'),
      command && command.action !== 'queue' ? command.id : null,
      success ? 'success' : 'denied',
      success && mutation ? command.reason : null,
      claims?.correlation ?? randomUUID(),
      metadata,
    ],
  );
}

interface Link {
  state: string;
  version: number;
  user_id: string | null;
  provider: string;
  kind: string;
}
const denied = { ok: false, error: 'CUSTOMER_ACCESS_DENIED' } as const;

async function execute(client: PoolClient, claims: Claims, fresh: () => Promise<boolean>) {
  const { tenant, station, command } = claims;
  const scope = [tenant, station];
  if (command.action === 'queue') {
    const rows = await client.query<{ source_id: string; version: number }>(
      `select source_id,version from integration.customer_links
 where tenant_id=$1 and station_id=$2 and state='REVIEW' and ($3::uuid is null or source_id>$3)
 order by source_id limit 50`,
      [...scope, command.after ?? null],
    );
    return (await fresh()) ? { ok: true as const, data: rows.rows } : denied;
  }
  if (command.action === 'history') {
    // No traversal through player_identity_links, contacts or co-participants of the same object.
    const rows = await client.query<{ object_id: string; participant: string }>(
      `select distinct f.object_id,f.participant
 from integration.customer_links l join integration.customer_facts f using (tenant_id,station_id,source_id)
 where l.tenant_id=$1 and l.station_id=$2 and l.user_id=$3 and l.state='LINKED'
 and f.candidate_id=l.user_id
 and not exists (select 1 from integration.customer_facts other
 where (other.tenant_id,other.station_id,other.source_id,other.object_id,other.participant)=
 (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant)
 and other.candidate_id<>l.user_id)
 order by f.object_id,f.participant limit 100`,
      [...scope, command.id],
    );
    return rows.rowCount && (await fresh()) ? { ok: true as const, data: rows.rows } : denied;
  }
  const key = [...scope, command.id];
  const link = (
    await client.query<Link>(
      `select l.state,l.version,l.user_id,s.provider,s.kind
 from integration.customer_links l join integration.customer_sources s on s.tenant_id=l.tenant_id and s.id=l.source_id
 where l.tenant_id=$1 and l.station_id=$2 and l.source_id=$3 for update of l`,
      key,
    )
  ).rows[0];
  if (!link || !timely(claims)) return denied;
  if (command.action === 'compare') {
    const candidates = await client.query<{ candidate_id: string; participant: string }>(
      `select distinct candidate_id,participant
 from integration.customer_facts where tenant_id=$1 and station_id=$2 and source_id=$3 and candidate_id is not null
 order by candidate_id,participant limit 101`,
      key,
    );
    if (candidates.rows.length > 100 || !(await fresh())) return denied;
    const { state, version, user_id, provider, kind } = link;
    return {
      ok: true as const,
      data: { state, version, user_id, provider, kind, candidates: candidates.rows },
    };
  }
  if (link.version !== command.version) return denied;
  const confirm = command.action === 'confirm';
  if (confirm) {
    if (link.state !== 'REVIEW') return denied;
    const evidence = await client.query(
      `select 1 from integration.customer_facts f join identity.users u on u.tenant_id=f.tenant_id and u.id=f.candidate_id
 where f.tenant_id=$1 and f.station_id=$2 and f.source_id=$3 and f.candidate_id=$4 and u.status='ACTIVE'
 and (select count(*) from (select distinct candidate_id,participant from integration.customer_facts
 where tenant_id=$1 and station_id=$2 and source_id=$3 and candidate_id is not null limit 101) candidates)<=100 limit 1`,
      [...key, command.candidate],
    );
    if (!evidence.rowCount) return denied;
  } else if (link.state !== 'LINKED') return denied;
  if (!(await fresh())) return denied;
  const next = confirm ? command.candidate : null;
  const updated = await client.query(
    `update integration.customer_links set state=$4,user_id=$5,proof_id=$6,
 version=version+1,changed_at=clock_timestamp() where tenant_id=$1 and station_id=$2 and source_id=$3
 and version=$7 and clock_timestamp()<to_timestamp($8::double precision/1000)`,
    [...key, confirm ? 'LINKED' : 'REVOKED', next, command.proof, command.version, claims.expires],
  );
  if (!updated.rowCount) return denied;
  await recordCustomerChange(
    client,
    tenant,
    station,
    command.id,
    link.version + 1,
    claims.correlation,
    link.user_id,
    next,
  );
  return { ok: true as const, data: { version: link.version + 1 }, previous: link.user_id };
}

// Internal only. Bind these dependencies at the server, never from request headers or JSON.
export function createCustomerReceiver(pool: Pool, authority: CustomerAuthority) {
  authority = { ...authority };
  return async (signed: string) => {
    const claims = decode(authority, signed);
    const fresh = async () => {
      try {
        return (
          !!claims &&
          timely(claims) &&
          (await authority.stillCurrent(signed)) === true &&
          timely(claims)
        );
      } catch {
        return false;
      }
    };
    const current = await fresh();
    return withTenantTransaction(pool, authority.tenant, async (client) => {
      if (!claims || !current || !timely(claims)) {
        await audit(client, authority.tenant, claims);
        return denied;
      }
      const consumed = await client.query(
        `insert into audit.inbox_events(consumer_name,event_id,tenant_id,processed_at)
 values ('customer.staff.v1',$1,$2,now()) on conflict do nothing`,
        [claims.nonce, claims.tenant],
      );
      const result =
        consumed.rowCount && timely(claims) ? await execute(client, claims, fresh) : denied;
      await audit(
        client,
        authority.tenant,
        claims,
        result.ok,
        'previous' in result ? result.previous : null,
      );
      if (!result.ok) return denied;
      return { ok: true as const, data: result.data };
    });
  };
}
