import { createHash, randomUUID, verify, type KeyObject } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.iso.datetime({ precision: 6 });
const amount = z.int().min(0).max(10000000000).nullable();
const slot = z.strictObject({
  court: id,
  start: z.iso.datetime({ precision: 3 }),
  minutes: z.int().min(1).max(1440),
});
const status = z.enum(['CANCELLED', 'PAID', 'DEPOSIT', 'OVERPAYMENT', 'NOT_PAID']);
const order = z
  .strictObject({
    booking: hash,
    updated: instant,
    guest: hash.nullable(),
    status,
    slots: z.array(slot).max(24),
    paidMinor: amount,
    refundedMinor: amount,
    netMinor: amount,
  })
  .refine(
    (r) =>
      (r.status === 'CANCELLED' || r.slots.length > 0) &&
      ((r.paidMinor === null && r.refundedMinor === null) ||
        (r.paidMinor !== null &&
          r.refundedMinor !== null &&
          r.netMinor === r.paidMinor - r.refundedMinor)),
  );
const page = z.strictObject({
  purpose: z.literal('cup.lunda.v1'),
  tenant: id,
  station: id,
  account: id,
  page: id,
  issued: z.int().positive(),
  position: z.strictObject({ before: instant.nullable(), after: instant }).nullable(),
  orders: z.array(order).max(50),
});
type Page = z.infer<typeof page>;
type Order = z.infer<typeof order>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const denied = () => new Error('CUSTOMER_LUNDA_INVALID');
const utc = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const iso = (column: string) => `to_char(${column} at time zone 'UTC',${utc})`;

async function apply(db: PoolClient, p: Page, r: Order) {
  const key = [p.tenant, p.station, p.account, r.booking];
  const previous = (
    await db.query<{
      object_id: string;
      source_id: string;
      temporary: boolean;
      digest: string;
      updated: string;
      external_id: string;
    }>(
      `select o.object_id,o.source_id,o.temporary,o.digest,${iso('o.updated_at')} updated,s.external_id
 from integration.customer_lunda_orders o join integration.customer_sources s on s.tenant_id=o.tenant_id and s.id=o.source_id
 where o.tenant_id=$1 and o.station_id=$2 and o.account_id=$3 and o.booking_hash=$4 order by o.updated_at desc limit 1`,
      key,
    )
  ).rows[0];
  if (previous && previous.updated > r.updated) return 'stale';
  const objectId = previous?.object_id ?? randomUUID();
  // No customer UID is documented in PartnerBookingCustomer. Only a separate verified binding can supply guest.
  const external = r.guest ? 'stable:' + r.guest : 'booking:' + digest([...key, 'PLAYER']);
  if (previous && previous.external_id !== external) throw new Error('CUSTOMER_LUNDA_GUEST_REVIEW');
  const fingerprint = digest(r);
  if (previous?.updated === r.updated) {
    if (previous.digest !== fingerprint) throw new Error('CUSTOMER_LUNDA_VERSION_CONFLICT');
    return 'duplicate';
  }
  let source = previous?.source_id;
  if (!source) {
    await db.query(
      `insert into integration.customer_sources(tenant_id,provider,account,kind,external_id)
 values($1,'LUNDA',$2,'GUEST',$3) on conflict do nothing`,
      [p.tenant, p.account, external],
    );
    source = (
      await db.query<{ id: string }>(
        `select id from integration.customer_sources where tenant_id=$1 and
 provider='LUNDA' and account=$2 and kind='GUEST' and external_id=$3`,
        [p.tenant, p.account, external],
      )
    ).rows[0]?.id;
    if (!source) throw denied();
    await db.query(
      `insert into integration.customer_links(tenant_id,station_id,source_id) values($1,$2,$3)
 on conflict do nothing`,
      [p.tenant, p.station, source],
    );
    await db.query(
      `insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id)
 values($1,$2,$3,$4,'PLAYER',null) on conflict do nothing`,
      [p.tenant, p.station, source, objectId],
    );
  }
  // The key of a temporary source identifies a booking, not its current player.
  // Never attribute another revision to a previously selected person by default.
  if (r.guest === null) {
    const unassigned = await db.query(
      `select 1 from integration.customer_links where tenant_id=$1 and station_id=$2 and source_id=$3
       and user_id is null and state in ('GUEST','REVOKED')`,
      [p.tenant, p.station, source],
    );
    if (!unassigned.rowCount) throw new Error('CUSTOMER_LUNDA_GUEST_REVIEW');
  }
  await db.query(
    `insert into integration.customer_lunda_orders
 (tenant_id,station_id,account_id,booking_hash,object_id,source_id,temporary,updated_at,payment_state,slots,paid_minor,refunded_minor,net_minor,digest)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      ...key,
      objectId,
      source,
      previous?.temporary ?? r.guest === null,
      r.updated,
      r.status,
      JSON.stringify(r.slots),
      r.paidMinor,
      r.refundedMinor,
      r.netMinor,
      fingerprint,
    ],
  );
  // Invalidate by source only. The consumer must resolve the current link, not an earlier user.
  await db.query(
    `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values ($1,'customer.lunda.changed.v1',$2,$3,$4)`,
    [p.tenant, source, p.page, { station: p.station, objectId }],
  );
  return 'applied';
}

// The signature belongs to the trusted scheduling adapter. This is not a public webhook.
export function createCustomerLundaImporter(
  pool: Pool,
  policy: {
    tenant: string;
    station: string;
    account: string;
    courts: readonly string[];
    verifier: KeyObject;
    allowVerifiedGuests?: boolean;
    stillCurrent: () => Promise<boolean>;
  },
) {
  const { tenant, station, account, verifier, allowVerifiedGuests, stillCurrent } = policy;
  const courts = new Set(policy.courts);
  return async (payload: string, signature: string) => {
    if (
      typeof payload !== 'string' ||
      Buffer.byteLength(payload) > 131072 ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      verifier.type !== 'public' ||
      verifier.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(payload), verifier, Buffer.from(signature, 'base64url'))
    )
      throw denied();
    let p: Page;
    try {
      p = page.parse(JSON.parse(payload));
    } catch {
      throw denied();
    }
    const current = async () =>
      (await stillCurrent()) && p.issued <= Date.now() && Date.now() - p.issued < 300000;
    if (
      p.tenant !== tenant ||
      p.station !== station ||
      p.account !== account ||
      p.orders.some(
        (r) =>
          (r.guest !== null && allowVerifiedGuests !== true) ||
          r.slots.some((s) => !courts.has(s.court)) ||
          Date.parse(r.updated) > p.issued + 60000,
      ) ||
      (p.position &&
        (Date.parse(p.position.after) > p.issued + 60000 ||
          (p.position.before !== null && p.position.before >= p.position.after))) ||
      !(await current())
    )
      throw denied();
    return withTenantTransaction(pool, tenant, async (db) => {
      const args = [tenant, station, account];
      await db.query("set local lock_timeout='3s'");
      await db.query("set local statement_timeout='8s'");
      // Serialize guest eligibility with the importer that can move GUEST to REVIEW.
      // Confirmation requires REVIEW and cannot race a still-unassigned source.
      if (p.orders.some((r) => r.guest === null)) {
        const guard = await db.query<{ fresh: boolean }>(
          `select current_setting('transaction_isolation')='read committed' fresh,
           pg_advisory_xact_lock_shared(hashtextextended('customer-import:' || $1::uuid::text,0))`,
          [tenant],
        );
        // A transaction-wide snapshot taken before the lock can miss a just-committed link.
        if (!guard.rows[0]?.fresh) throw denied();
      }
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,7))', [args.join(':')]);
      const receipt = await db.query<{ digest: string }>(
        'select digest from integration.customer_lunda_pages where tenant_id=$1 and station_id=$2 and account_id=$3 and page_id=$4',
        [...args, p.page],
      );
      const fingerprint = digest({ ...p, issued: 0 });
      if (receipt.rows[0]) {
        if (receipt.rows[0].digest !== fingerprint || !(await current())) throw denied();
        return { replayed: true, applied: 0, duplicate: 0, stale: 0 };
      }
      if (p.position) {
        const latest = (
          await db.query<{ at: string }>(
            `select ${iso('position')} at from integration.customer_lunda_cursors
 where tenant_id=$1 and station_id=$2 and account_id=$3`,
            args,
          )
        ).rows[0];
        if ((latest?.at ?? null) !== p.position.before)
          throw new Error('CUSTOMER_LUNDA_CURSOR_CONFLICT');
        await db.query(
          `insert into integration.customer_lunda_cursors(tenant_id,station_id,account_id,position)
 values($1,$2,$3,$4) on conflict(tenant_id,station_id,account_id) do update set position=excluded.position,advanced_at=now()`,
          [...args, p.position.after],
        );
      }
      const result = { replayed: false, applied: 0, duplicate: 0, stale: 0 };
      for (const row of p.orders) result[await apply(db, p, row)]++;
      await db.query(
        'insert into integration.customer_lunda_pages(tenant_id,station_id,account_id,page_id,digest) values($1,$2,$3,$4,$5)',
        [...args, p.page, fingerprint],
      );
      await db.query(
        `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,'customer.lunda.imported','customer_page',$2::uuid,'success',$2::uuid::text,$3)`,
        [tenant, p.page, { station, ...result }],
      );
      if (!(await current())) throw denied();
      return result;
    });
  };
}

export async function customerLundaBookings(
  db: PoolClient,
  tenant: string,
  station: string,
  command: {
    id: string;
    userId: string | null;
    money?: true | undefined;
    offset?: number | undefined;
  },
) {
  const offset = command.offset ?? 0;
  const result = await db.query<{ items: unknown[]; total: number; missing: number }>(
    `with target as (
 select l.user_id,l.source_id from integration.customer_links l
 where l.tenant_id=$1 and l.station_id=$2 and l.source_id=$3 and l.user_id is not distinct from $4::uuid
 and (l.state='GUEST' or (l.state='LINKED' and exists(select 1 from identity.users u
 where u.tenant_id=l.tenant_id and u.id=l.user_id and u.status='ACTIVE')))),
 visible as (
 select o.* from integration.customer_lunda_orders o
 join integration.customer_links l using(tenant_id,station_id,source_id)
 join target t on (t.user_id is null and t.source_id=o.source_id and l.state='GUEST')
 or (l.user_id=t.user_id and l.state='LINKED')
 where o.tenant_id=$1 and o.station_id=$2 and not exists(select 1 from integration.customer_lunda_orders n
 where n.tenant_id=o.tenant_id and n.object_id=o.object_id and n.updated_at>o.updated_at)
 and not exists(select 1 from integration.customer_facts f where f.tenant_id=o.tenant_id and f.station_id=o.station_id
 and f.source_id=o.source_id and f.object_id=o.object_id and f.participant='PLAYER' and f.candidate_id is not null
 and f.candidate_id is distinct from l.user_id)),
 entries as (select object_id as id,temporary,updated_at as updated,slots,payment_state='CANCELLED' as cancelled,
 case when $5::boolean then json_build_object('status',payment_state,'netMinor',net_minor,'paidMinor',paid_minor,'refundedMinor',refunded_minor) end as money
 from visible order by updated_at desc,object_id limit 20 offset $6)
 select (select count(*)::integer from visible) total,
 (select count(*)::integer from visible where net_minor is null) missing,
 coalesce((select json_agg(entries order by updated desc,id) from entries),'[]') items from target`,
    [tenant, station, command.id, command.userId, !!command.money, offset],
  );
  const row = result.rows[0];
  if (!row) return;
  const items = z
    .array(
      z.strictObject({
        id,
        temporary: z.boolean(),
        updated: z.iso.datetime({ offset: true }),
        cancelled: z.boolean(),
        slots: z.array(slot).max(24),
        money: z
          .strictObject({ status, paidMinor: amount, refundedMinor: amount, netMinor: amount })
          .nullable(),
      }),
    )
    .max(20)
    .parse(row.items);
  return {
    items,
    total: row.total,
    next: row.total > offset + 20 ? offset + 20 : null,
    ...(command.money ? { missing: row.missing } : {}),
  };
}
