import { automationCommands, customerAutomation } from './customer-automations.js';
import { analyticsCommands, customerAnalytics } from './customer-analytics.js';
import { customerLundaBookings } from './customer-lunda.js';
import { customerOwner, ownerCommands } from './customer-owner-actions.js';
import { customerTeam, teamCommands } from './customer-team.js';
import { createHash, randomUUID, verify, type KeyObject } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { recordCustomerChange } from './customer-import.js';

import { customerDirectory, searchSchema } from './customer-directory.js';
import { customerJourney } from './customer-journey.js';
import { customerFacts, customerOverview } from './customer-card.js';
import {
  customerEventFilters,
  listCustomerIncidents,
  listStationDiagnostics,
  listCustomerEvents,
} from './customer-events.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const pageCursor = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,512}$/)
  .optional();
const change = { id, version: z.int().positive(), proof: id, commandKey: id };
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
    searchSchema,
    ...teamCommands,
    ...ownerCommands,
    ...automationCommands,
    ...analyticsCommands,
    z.strictObject({
      action: z.literal('lunda'),
      id,
      userId: id.nullable(),
      offset: z.int().min(0).max(100000).optional(),
      money: z.literal(true).optional(),
    }),
    z.strictObject({ action: z.literal('activities'), id, after: pageCursor }),
    z.strictObject({ action: z.literal('sport'), id, after: pageCursor }),
    z.strictObject({
      action: z.literal('rights'),
      id,
      after: pageCursor,
      checkEvents: z.literal(true).optional(),
    }),
    z.strictObject({ action: z.literal('finance'), id, after: pageCursor }),
    z.strictObject({ action: z.literal('diagnostics') }),
    z.strictObject({ action: z.literal('incidents'), id }),
    z.strictObject({ action: z.literal('overview'), id, days: z.literal([7, 30, 90]) }),
    z.strictObject({ action: z.literal('facts'), id, days: z.literal([7, 30, 90]) }),
    z.strictObject({ action: z.literal('card'), id }),
    z.strictObject({
      action: z.literal('events'),
      filters: customerEventFilters.optional(),
      id,
      after: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,512}$/)
        .optional(),
    }),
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
  readonly directoryOnly?: boolean;
  readonly tenant: string;
  readonly station: string;
  readonly analyticsSites?: readonly string[];
  readonly publicKey: KeyObject;
  readonly stillCurrent: (signed: string) => Promise<boolean>;
}

function decode(authority: CustomerAuthority, signed: string): Claims | undefined {
  if (
    typeof signed !== 'string' ||
    signed.length > 4096 ||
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
      (authority.directoryOnly &&
        claims.command.action !== 'card' &&
        !(claims.command.action === 'search' && claims.command.directoryOnly === true)) ||
      (claims.command.action === 'networkAnalytics' &&
        (!authority.analyticsSites?.includes(claims.station) ||
          JSON.stringify(claims.command.sites) !== JSON.stringify(authority.analyticsSites))) ||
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
  replay = false,
) {
  const command = claims?.command;
  const mutation = command?.action === 'confirm' || command?.action === 'revoke';
  const metadata = claims
    ? {
        staff: claims.staff,
        ...(command?.action === 'lunda' ? { money: !!command.money } : {}),
        station: claims.station,
        ...(success && mutation && !replay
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
      'customer.' + (command?.action ?? 'access') + (replay ? '.replayed' : ''),
      command && 'id' in command ? command.id : null,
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
  if (
    command.action === 'automationList' ||
    command.action === 'automationPreview' ||
    command.action === 'automationSave' ||
    command.action === 'automationState' ||
    command.action === 'automationRun' ||
    command.action === 'automationPauseAll'
  )
    return customerAutomation(client, claims, command, fresh, undefined, () => timely(claims));
  if (command.action === 'search' || command.action === 'card') {
    const data = await customerDirectory(client, tenant, station, command);
    return data && (await fresh()) ? { ok: true as const, data } : denied;
  }
  if (
    command.action === 'analytics' ||
    command.action === 'networkAnalytics' ||
    command.action === 'segmentPreview' ||
    command.action === 'segmentSave'
  )
    return customerAnalytics(client, claims, command, fresh);
  if (command.action === 'offers' || command.action === 'requestOwner')
    return customerOwner(client, claims, command, fresh);
  if (command.action === 'lunda') {
    const data = await customerLundaBookings(client, tenant, station, command);
    if (!data || !(await fresh())) return denied;
    const verified = await customerLundaBookings(client, tenant, station, command);
    return verified && timely(claims) ? { ok: true as const, data: verified } : denied;
  }
  if (command.action === 'diagnostics') {
    const data = await listStationDiagnostics(client, tenant, station);
    return (await fresh()) ? { ok: true as const, data } : denied;
  }
  if (
    command.action === 'activities' ||
    command.action === 'sport' ||
    command.action === 'rights' ||
    command.action === 'finance' ||
    command.action === 'events' ||
    command.action === 'overview' ||
    command.action === 'facts' ||
    command.action === 'incidents'
  ) {
    const allowed = await client.query(
      `select 1 from integration.customer_links l join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
      where l.tenant_id=$1 and l.station_id=$2 and l.user_id=$3 and l.state='LINKED' and u.status='ACTIVE' limit 1`,
      [tenant, station, command.id],
    );
    if (!allowed.rowCount) return denied;
    try {
      const data =
        command.action === 'activities' ||
        command.action === 'sport' ||
        command.action === 'rights' ||
        command.action === 'finance'
          ? await customerJourney(client, tenant, station, command.id, command)
          : command.action === 'events'
            ? await listCustomerEvents(
                client,
                tenant,
                station,
                command.id,
                command.after,
                command.filters,
              )
            : command.action === 'incidents'
              ? await listCustomerIncidents(client, tenant, station, command.id)
              : await (command.action === 'facts' ? customerFacts : customerOverview)(
                  client,
                  tenant,
                  station,
                  command.id,
                  command.days,
                );
      return (await fresh()) ? { ok: true as const, data } : denied;
    } catch (error) {
      if (
        error instanceof Error &&
        ['CUSTOMER_EVENT_CURSOR_INVALID', 'CUSTOMER_JOURNEY_CURSOR_INVALID'].includes(error.message)
      )
        return denied;
      throw error;
    }
  }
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
 and exists (select 1 from identity.users u where u.tenant_id=l.tenant_id and u.id=l.user_id and u.status='ACTIVE')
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
  if (command.action !== 'compare' && command.action !== 'confirm' && command.action !== 'revoke')
    return customerTeam(client, claims, command, fresh);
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
    if (link.user_id) {
      const active = await client.query(
        "select 1 from identity.users where tenant_id=$1 and id=$2 and status='ACTIVE'",
        [tenant, link.user_id],
      );
      if (!active.rowCount) return denied;
    }
    const candidates = await client.query<{ candidate_id: string; participant: string }>(
      `select distinct candidate_id,participant
 from integration.customer_facts f where tenant_id=$1 and station_id=$2 and source_id=$3 and candidate_id is not null
 and exists (select 1 from identity.users u where u.tenant_id=f.tenant_id and u.id=f.candidate_id and u.status='ACTIVE')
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
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([tenant, station, claims.staff, command]))
    .digest('hex');
  // A fresh grant and the same exact command can recover a lost reply. Serialise
  // command keys even across different source rows to close concurrent key reuse.
  await client.query('select pg_advisory_xact_lock(hashtextextended($1,1))', [
    tenant + ':' + command.commandKey,
  ]);
  const receipt = (
    await client.query<{ fingerprint: string; result_version: number }>(
      'select fingerprint,result_version from integration.customer_link_receipts where tenant_id=$1 and command_key=$2',
      [tenant, command.commandKey],
    )
  ).rows[0];
  if (receipt) {
    if (receipt.fingerprint !== fingerprint || !(await fresh())) return denied;
    return { ok: true as const, data: { version: receipt.result_version }, replay: true as const };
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
 and version=$7 and clock_timestamp()<to_timestamp($8::double precision/1000)
 and exists(select 1 from integration.customer_link_proofs p
 where p.tenant_id=$1 and p.station_id=$2 and p.source_id=$3 and p.id=$6
 and p.action=$9 and p.version=$7 and p.candidate_id=$10
 and p.verified_at<=clock_timestamp() and p.expires_at>clock_timestamp())`,
    [
      ...key,
      confirm ? 'LINKED' : 'REVOKED',
      next,
      command.proof,
      command.version,
      claims.expires,
      command.action,
      confirm ? command.candidate : link.user_id,
    ],
  );
  if (!updated.rowCount) return denied;
  await client.query(
    `insert into integration.customer_link_receipts(tenant_id,command_key,fingerprint,proof_id,result_version)
    values ($1,$2,$3,$4,$5)`,
    [tenant, command.commandKey, fingerprint, command.proof, link.version + 1],
  );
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
      await client.query("set local statement_timeout='10s'");
      const consumed = await client.query(
        `insert into audit.inbox_events(consumer_name,event_id,tenant_id,processed_at)
 values ('customer.staff.v1:' || $2::uuid::text,$1,$2,now()) on conflict do nothing`,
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
        'replay' in result,
      );
      if (!result.ok) return result;
      return { ok: true as const, data: result.data };
    });
  };
}
