import { createHmac, sign, type KeyObject } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const code = z.string().regex(/^[A-Z][A-Z_-]{1,39}$/);
const time = z.int().positive().max(4102444799999);
const scopeSchema = z.strictObject({
  tenant: hash,
  station: code,
  service: code,
  build: hash,
  from: time,
  asOf: time,
  eventBudgetMs: z.int().positive(),
  pools: z
    .array(
      z.strictObject({
        seller: z.enum(['PADLHUB', 'LUNDA']),
        court: hash,
        start: time,
        end: time,
      }),
    )
    .max(2000),
});
const domains = [
  'clients',
  'guests',
  'contracts',
  'balances',
  'tickets',
  'events',
  'queue',
] as const;
const checkpoint = z.strictObject({
  version: z.int().positive(),
  checkpoint: hash,
  from: time,
  through: time,
  complete: z.boolean(),
  disputed: z.int().nonnegative(),
  rejected: z.int().nonnegative(),
});
const inputSchema = z.strictObject({
  run: uuid,
  scope: scopeSchema,
  coverage: z.record(z.enum(domains), checkpoint),
});
type Policy = {
  tenant: string;
  station: string;
  stationCode: string;
  service: string;
  build: string;
  signingKey: KeyObject;
  pseudonymKey: KeyObject;
  permitted: () => Promise<boolean>;
};
const refuse = () => new Error('CUSTOMER_PILOT_UNAVAILABLE');
const relations = [
  'identity.users',
  'integration.customer_links',
  'integration.customer_sources',
  'integration.customer_events',
  'integration.customer_facts',
  'integration.customer_card_facts',
  'integration.customer_journey',
  'integration.customer_owner_actions',
  'integration.customer_owner_requests',
  'integration.customer_owner_receipts',
];

// Trusted server port. Never mount on the staff bridge. The caller supplies the source
// owner's checkpoints, not an inference that a nonempty projection is complete.
export function createCustomerPilotSnapshot(pool: Pool, policy: Policy) {
  const { tenant, station, stationCode, service, build, signingKey, pseudonymKey, permitted } =
    policy;
  if (
    !uuid.safeParse(tenant).success ||
    !uuid.safeParse(station).success ||
    signingKey.type !== 'private' ||
    signingKey.asymmetricKeyType !== 'ed25519' ||
    pseudonymKey.type !== 'secret' ||
    Number(pseudonymKey.symmetricKeySize) < 32
  )
    throw refuse();
  const token = (kind: string, value: string) =>
    createHmac('sha256', pseudonymKey)
      .update(JSON.stringify(['customer.pilot.v1', tenant, station, kind, value]))
      .digest('hex');
  return async (raw: unknown) => {
    try {
      const { run, scope, coverage } = inputSchema.parse(raw);
      const { asOf, from } = scope;
      if (
        scope.tenant !== token('tenant', tenant) ||
        scope.station !== stationCode ||
        scope.service !== service ||
        scope.build !== build ||
        from >= asOf ||
        asOf > Date.now() ||
        Date.now() - asOf > 3600000 ||
        (await permitted()) !== true
      )
        throw refuse();
      const data = await withTenantTransaction(
        pool,
        tenant,
        async (db) => {
          await db.query("set local statement_timeout='5s'");
          const permittedRole = await db.query<{ safe: boolean }>(
            `select current_setting('transaction_read_only')='on'
     and not rolsuper and not rolbypassrls
     and not has_column_privilege('integration.customer_sources','external_id','SELECT')
     and not has_column_privilege('integration.customer_sources','account','SELECT')
     and not has_column_privilege('integration.customer_links','proof_id','SELECT')
     and not has_column_privilege('integration.customer_owner_actions','proof_id','SELECT')
     and not exists(
       select 1 from unnest($1::text[]) as t(name)
       where not row_security_active(name::regclass) or has_any_column_privilege(name,'INSERT,UPDATE')
       or has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER'))
     as safe from pg_roles where rolname=current_user`,
            [relations],
          );
          if (!permittedRole.rows[0]?.safe) throw refuse();
          const rows: Record<(typeof domains)[number], object[]> = {
            clients: [],
            guests: [],
            contracts: [],
            balances: [],
            tickets: [],
            events: [],
            queue: [],
          };
          const args = [tenant, station, new Date(asOf)] as const;
          // Links are mutable. A cut crossed by a link change must be retaken.
          const links = (
            await db.query<{
              source: string;
              person: string | null;
              revision: number;
              state: string;
              guest: boolean;
              late: boolean;
              active: boolean;
            }>(
              `select l.source_id source,l.user_id person,l.version revision,l.state,
     s.kind='GUEST' guest,l.changed_at>$3 or coalesce(u.updated_at>$3,false) late,u.status='ACTIVE' active
     from integration.customer_links l join integration.customer_sources s on s.tenant_id=l.tenant_id and s.id=l.source_id
     left join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
     where l.tenant_id=$1 and l.station_id=$2 order by l.source_id limit 10001`,
              [...args],
            )
          ).rows;
          const people = new Set<string>();
          for (const l of links) {
            if (l.late) throw refuse();
            const client = l.person && l.active ? token('client', l.person) : null;
            if (client && !people.has(client)) {
              people.add(client);
              rows.clients.push({ id: client, revision: 1, state: 'ACTIVE' });
            }
            if (l.guest)
              rows.guests.push({
                id: token('guest', l.source),
                revision: l.revision,
                client,
                state: client ? 'LINKED' : l.state === 'GUEST' ? 'GUEST' : 'REVIEW',
              });
            if (l.state === 'REVIEW' || (l.person && !l.active)) coverage.clients.disputed++;
          }
          const ambiguous = await db.query(
            `select 1 from integration.customer_journey where
            tenant_id=$1 and station_id=$2 and checked_at<=$3 and kind='RIGHT'
            group by object_id having count(distinct (user_id,source_id))>1 limit 1`,
            [...args],
          );
          if (ambiguous.rowCount) throw refuse();
          const rights = (
            await db.query<{
              id: string;
              person: string;
              revision: number;
              expires: Date;
              held: number;
              free: number | null;
              frozen: boolean;
            }>(
              `with latest as (
       select distinct on(object_id) object_id,user_id,revision,payload from integration.customer_journey_visible j
       where j.tenant_id=$1 and j.station_id=$2 and kind='RIGHT' and checked_at<=$3
       and not exists(select 1 from integration.customer_journey n where n.tenant_id=j.tenant_id
       and n.station_id=j.station_id and n.kind=j.kind and n.object_id=j.object_id and n.checked_at<=$3 and n.revision>j.revision)
       order by object_id,revision desc)
       select object_id id,user_id person,revision,(payload->>'validUntil')::timestamptz expires,
       (payload->>'frozen')::boolean frozen,(payload->>'reserved')::int held,
       case payload->>'balanceMode' when 'AFTER_RESERVES' then (payload->>'balance')::int
       when 'BEFORE_RESERVES' then (payload->>'balance')::int-(payload->>'reserved')::int end free
       from latest where (payload->>'validFrom')::timestamptz<=$3 and (payload->>'validUntil')::timestamptz>$3
       order by object_id limit 10001`,
              [...args],
            )
          ).rows;
          for (const right of rights) {
            const contract = token('contract', right.id);
            rows.contracts.push({
              id: contract,
              revision: right.revision,
              expires: right.expires.getTime(),
              client: token('client', right.person),
            });
            rows.balances.push({
              id: token('balance', right.id),
              revision: right.revision,
              contract,
              remaining: right.frozen ? null : right.free,
              held: right.held,
            });
          }
          const tickets = (
            await db.query<{ id: string; revision: number; state: string; late: boolean }>(
              `select object_id id,revision,
      case status when 'WAITING_USER' then 'WAITING' else 'OPEN' end state,checked_at>$3 late
      from integration.customer_card_current where tenant_id=$1 and station_id=$2 and kind='TICKET'
      and (checked_at>$3 or status not in ('RESOLVED','CLOSED')) order by object_id limit 10001`,
              [...args],
            )
          ).rows;
          for (const t of tickets) {
            if (t.late) throw refuse();
            rows.tickets.push({ id: token('ticket', t.id), revision: t.revision, state: t.state });
          }
          const events = (
            await db.query<{ id: string; source: string; occurred: Date; delivered: Date }>(
              `select source_event_id id,source,occurred_at occurred,received_at delivered from integration.customer_events
     where tenant_id=$1 and station_id=$2 and occurred_at between $4 and $3 order by source,id limit 10001`,
              [...args, new Date(from)],
            )
          ).rows;
          for (const e of events)
            rows.events.push({
              id: token('event.' + e.source, e.id),
              revision: 1,
              source: e.source === 'CUP' ? 'CUP' : 'LK',
              occurred: e.occurred.getTime(),
              delivered: e.delivered.getTime(),
            });
          const pending = (
            await db.query<{ id: string; claimed: boolean }>(
              `select r.request_id id,exists(
     select 1 from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id and d.request_id=r.request_id
     and d.step=1 and d.recorded_at<=$3) claimed from integration.customer_owner_requests r
     join integration.customer_owner_actions a using(tenant_id,plan_id) where r.tenant_id=$1 and a.station_id=$2
     and r.created_at<=$3 and not exists(select 1 from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id
     and d.request_id=r.request_id and d.step=2 and d.recorded_at<=$3) order by r.request_id limit 10001`,
              [...args],
            )
          ).rows;
          for (const q of pending)
            rows.queue.push({
              id: token('request', q.id),
              revision: q.claimed ? 2 : 1,
              state: q.claimed ? 'REVIEW' : 'PENDING',
            });
          if (links.length > 10000 || domains.some((k) => rows[k].length > 10000)) throw refuse();
          return Object.fromEntries(domains.map((k) => [k, { ...coverage[k], rows: rows[k] }]));
        },
        'read-snapshot',
      );
      if ((await permitted()) !== true) throw refuse();
      const content = {
        tenant: scope.tenant,
        station: scope.station,
        service,
        asOf,
        captured: Date.now(),
        data,
      };
      const payload = JSON.stringify({
        purpose: 'customer.pilot.v1',
        run,
        scope,
        part: 'after',
        content,
      });
      return {
        payload,
        signature: sign(null, Buffer.from(payload), signingKey).toString('base64url'),
      };
    } catch {
      throw refuse();
    }
  };
}
