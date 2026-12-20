import { verify, type KeyObject } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { customerLevel } from './customer-card.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const kinds = z.enum(['CONTACT', 'LEVEL', 'MOVE', 'CANCEL', 'RESTORE']);
const scope = { id, source: id, kind: kinds };
export const ownerCommands = [
  z.strictObject({ action: z.literal('offers'), ...scope }),
  z.strictObject({
    action: z.literal('requestOwner'),
    ...scope,
    plan: id,
    commandKey: id,
    reason: z.enum(['CUSTOMER_REQUEST', 'CORRECTION']),
  }),
] as const;
type Command = z.infer<(typeof ownerCommands)[number]>;
const effects = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('CONTACT'),
    channel: z.enum(['PHONE', 'EMAIL']),
    verified: z.literal(true),
  }),
  z.strictObject({
    type: z.literal('LEVEL'),
    before: customerLevel.nullable(),
    after: customerLevel,
  }),
  z
    .strictObject({
      type: z.literal('MOVE'),
      start: z.iso.datetime({ precision: 3 }),
      end: z.iso.datetime({ precision: 3 }),
    })
    .refine((v) => v.start < v.end),
  z.strictObject({ type: z.literal('CANCEL'), start: z.iso.datetime({ precision: 3 }) }),
  z.strictObject({ type: z.literal('RESTORE'), visits: z.int().min(1).max(100) }),
]);
const offer = z
  .strictObject({
    purpose: z.literal('customer.offer.v1'),
    tenant: id,
    station: id,
    staff: z.string().regex(/^[a-f0-9]{64}$/),
    ...scope,
    plan: id,
    target: id,
    version: z.int().min(1).max(2147483647),
    proof: id.nullable(),
    effects,
    issued: z.int().positive(),
    expires: z.int().positive(),
  })
  .refine(
    (p) =>
      p.kind === p.effects.type &&
      (p.kind === 'CONTACT') === (p.proof !== null) &&
      p.expires > p.issued &&
      p.expires - p.issued <= 60000,
  );
type Offer = z.infer<typeof offer>;
type Authority = { tenant: string; station: string; staff: string };
type Target = Authority & {
  source: string;
  id: string;
  kind: Offer['kind'];
  target: string;
  version: number;
};

async function active(db: PoolClient, p: Target) {
  const k = {
    LEVEL: 'SPORT',
    CANCEL: 'ACTIVITY',
    MOVE: 'ACTIVITY',
    RESTORE: 'RIGHT',
    CONTACT: 'PROFILE',
  }[p.kind];
  return (
    await db.query<{ team_id: string }>(
      `select m.team_id from integration.customer_team_members m
 join integration.customer_links l using(tenant_id,station_id)
 join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where m.tenant_id=$1 and m.station_id=$2 and m.staff=$3 and m.active and l.source_id=$4 and l.user_id=$5 and l.state='LINKED' and u.status='ACTIVE'
 and (case when $6='PROFILE' then $7::uuid=l.user_id and l.version=$8 else exists(
 select 1 from integration.customer_journey_visible j where j.tenant_id=l.tenant_id and j.station_id=l.station_id and j.user_id=l.user_id
 and j.kind=$6 and j.object_id=$7 and j.revision=$8 and j.origin<>'LUNDA'
 and (j.kind<>'ACTIVITY' or j.payload->>'state' in ('CONFIRMED','MOVED'))
 and not exists(select 1 from integration.customer_journey n where n.tenant_id=j.tenant_id and n.station_id=j.station_id
 and n.kind=j.kind and n.object_id=j.object_id and n.revision>j.revision)) end)`,
      [p.tenant, p.station, p.staff, p.source, p.id, k, p.target, p.version],
    )
  ).rows[0]?.team_id;
}

// Only the owning module can prepare a plan. The proof points at a verified channel in that module,
// never a password, token, phone or email. Money-changing offers are not part of this contract.
export function createCustomerOfferImporter(
  pool: Pool,
  policy: {
    tenant: string;
    station: string;
    kind: Offer['kind'];
    verifier: KeyObject;
    stillCurrent: () => Promise<boolean>;
  },
) {
  const { tenant, station, kind, verifier, stillCurrent } = policy;
  return async (payload: string, signature: string) => {
    const invalid = new Error('CUSTOMER_OFFER_INVALID');
    if (
      typeof payload !== 'string' ||
      Buffer.byteLength(payload) > 4096 ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      verifier.type !== 'public' ||
      verifier.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(payload), verifier, Buffer.from(signature, 'base64url'))
    )
      throw invalid;
    let p: Offer;
    try {
      p = offer.parse(JSON.parse(payload));
    } catch {
      throw invalid;
    }
    if (
      p.kind !== kind ||
      p.station !== station ||
      p.tenant !== tenant ||
      p.issued > Date.now() ||
      Date.now() >= p.expires ||
      !(await stillCurrent())
    )
      throw invalid;
    return withTenantTransaction(pool, tenant, async (db) => {
      const team = await active(db, p);
      if (!team) throw invalid;
      const args = [
        tenant,
        station,
        p.source,
        p.id,
        p.staff,
        team,
        p.plan,
        kind,
        p.target,
        p.version,
        p.proof,
        p.effects,
        p.expires,
      ];
      const stored = await db.query(
        `insert into integration.customer_owner_actions
 (tenant_id,station_id,source_id,user_id,staff,team_id,plan_id,kind,target_id,revision,proof_id,effects,expires_at)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,to_timestamp($13::double precision/1000)) on conflict do nothing`,
        args,
      );
      if (
        !stored.rowCount &&
        !(
          await db.query(
            `select 1 from integration.customer_owner_actions where
 tenant_id=$1 and station_id=$2 and source_id=$3 and user_id=$4 and staff=$5 and team_id=$6 and plan_id=$7 and kind=$8
 and target_id=$9 and revision=$10 and proof_id is not distinct from $11 and effects=$12 and expires_at=to_timestamp($13::double precision/1000)`,
            args,
          )
        ).rowCount
      )
        throw invalid;
      if (!(await stillCurrent()) || Date.now() >= p.expires) throw invalid;
      return { plan: p.plan, replayed: !stored.rowCount };
    });
  };
}
type Plan = {
  plan: string;
  target: string;
  version: number;
  expires: Date;
  effects: unknown;
  team_id: string;
  request: string | null;
  command_key: string | null;
  reason: string | null;
};
const denied = { ok: false, error: 'CUSTOMER_ACCESS_DENIED' } as const;
const conflict = { ok: false, error: 'CUSTOMER_VERSION_CONFLICT' } as const;

export async function customerOwner(
  db: PoolClient,
  actor: Authority & { correlation: string },
  c: Command,
  fresh: () => Promise<boolean>,
) {
  const { tenant, station, staff, correlation } = actor;
  const write = c.action === 'requestOwner';
  const args = [tenant, station, staff, c.source, c.id, c.kind, write ? c.plan : null];
  if (write) {
    await db.query("set local lock_timeout='2s'");
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,8))', [
      tenant + station + c.id,
    ]);
  }
  const rows = (
    await db.query<Plan>(
      `select a.plan_id plan,a.target_id target,a.revision version,a.expires_at expires,a.effects,a.team_id,
 r.request_id request,r.command_key,r.reason from integration.customer_owner_actions a
 left join integration.customer_owner_requests r using(tenant_id,plan_id)
 where a.tenant_id=$1 and a.station_id=$2 and a.staff=$3 and a.source_id=$4 and a.user_id=$5 and a.kind=$6
 and (a.plan_id=$7 or ($7::uuid is null and a.expires_at>clock_timestamp())) order by a.created_at desc limit 5`,
      args,
    )
  ).rows;
  const eligible = async (p: Plan) =>
    p.team_id === (await active(db, { ...actor, ...c, target: p.target, version: p.version }));
  if (!write) {
    if (!(await fresh())) return denied;
    const items = [];
    for (const p of rows) {
      if (!(await eligible(p)) || p.expires.getTime() <= Date.now()) continue;
      const details = effects.parse(p.effects);
      if (details.type !== c.kind) return denied;
      items.push({
        plan: p.plan,
        target: p.target,
        version: p.version,
        expires: p.expires,
        effects: details,
        request: p.request,
      });
    }
    const history = (
      await db.query<{ request: string; state: string; created: Date }>(
        `select r.request_id request,r.created_at created,
 coalesce((select state from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id and d.request_id=r.request_id order by step desc limit 1),'QUEUED') state
 from integration.customer_owner_requests r join integration.customer_owner_actions a using(tenant_id,plan_id)
 join integration.customer_team_members m using(tenant_id,station_id,staff,team_id)
 join integration.customer_links l using(tenant_id,station_id,source_id,user_id)
 join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where a.tenant_id=$1 and a.station_id=$2 and a.staff=$3 and a.source_id=$4 and a.user_id=$5 and a.kind=$6
 and m.active and l.state='LINKED' and u.status='ACTIVE' order by r.created_at desc limit 10`,
        args.slice(0, 6),
      )
    ).rows;
    return { ok: true as const, data: { items, history } };
  }
  const p = rows[0];
  if (!p || effects.parse(p.effects).type !== c.kind || !(await eligible(p))) return denied;
  if (p.request) {
    if (!(await fresh()) || !(await eligible(p))) return denied;
    return p.command_key === c.commandKey && p.reason === c.reason
      ? { ok: true as const, replay: true as const, data: { request: p.request } }
      : conflict;
  }
  if (p.expires.getTime() <= Date.now()) return denied;
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,10))', [
    tenant + station + p.target,
  ]);
  await db.query('savepoint owner_request');
  const result = await db.query<{ request_id: string }>(
    `insert into integration.customer_owner_requests(tenant_id,plan_id,command_key,reason)
 select $1,$2,$3,$4 where not exists(select 1 from integration.customer_owner_requests r
 join integration.customer_owner_actions a using(tenant_id,plan_id)
 where a.tenant_id=$1 and a.station_id=$5 and a.target_id=$6 and a.revision=$7 and not exists(
 select 1 from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id and d.request_id=r.request_id and d.state='REJECTED')
 and (a.kind<>'CONTACT' or a.effects->>'channel'=$8))
 on conflict do nothing returning request_id`,
    [
      tenant,
      c.plan,
      c.commandKey,
      c.reason,
      station,
      p.target,
      p.version,
      c.kind === 'CONTACT' ? (p.effects as { channel: string }).channel : null,
    ],
  );
  const request = result.rows[0]?.request_id;
  if (!request) return (await fresh()) ? conflict : denied;
  await db.query(
    `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values($1,'customer.owner.requested.v1',$2,$3,$4)`,
    [tenant, request, correlation, { station, request, kind: c.kind }],
  );
  await db.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.owner.queued','customer_request',$2,'success',$3,$4)`,
    [tenant, request, correlation, { station, staff, kind: c.kind, reason: c.reason }],
  );
  if (!(await fresh()) || !(await eligible(p)) || p.expires.getTime() <= Date.now()) {
    await db.query('rollback to savepoint owner_request');
    return denied;
  }
  return { ok: true as const, data: { request } };
}

// Trusted owner port, never a browser command. Only an authoritative refusal can release
// the target revision. After any uncertain send the only allowed operation is lookup.
type Delivery = Target & {
  request: string;
  plan: string;
  team: string;
  proof: string | null;
  effects: Offer['effects'];
  reason: string;
  expires: Date;
};
type Outcome = 'APPLIED' | 'REJECTED' | 'UNKNOWN';
export function createCustomerOwnerDelivery(
  pool: Pool,
  owner: {
    tenant: string;
    station: string;
    kind: Offer['kind'];
    // Process-local stop for this owner. A stopped worker is never restarted with the same signal.
    signal?: AbortSignal;
    permitted: (job: Readonly<Delivery>, signal: AbortSignal) => Promise<boolean>;
    execute: (job: Readonly<Delivery>, signal: AbortSignal) => Promise<Outcome>;
    lookup: (request: string, signal: AbortSignal) => Promise<Outcome>;
  },
) {
  const { tenant, station, kind } = owner;
  async function permitted(job: Readonly<Delivery>) {
    const deadline = performance.now() + 5000;
    const timeout = AbortSignal.timeout(5000);
    const signal = owner.signal ? AbortSignal.any([owner.signal, timeout]) : timeout;
    if (signal.aborted) return false;
    let deny!: () => void;
    const stopped = new Promise<false>((resolve) => {
      deny = () => resolve(false);
      signal.addEventListener('abort', deny, { once: true });
    });
    try {
      // A late permission is never a reason to dispatch after cancellation.
      const allowed = await Promise.race([owner.permitted(job, signal), stopped]);
      // Timer callbacks may be delayed while synchronous work blocks the event loop.
      return allowed === true && !signal.aborted && performance.now() < deadline ? deadline : false;
    } catch {
      return false;
    } finally {
      signal.removeEventListener('abort', deny);
    }
  }
  return async (request: string): Promise<Outcome> => {
    if (owner.signal?.aborted) return 'UNKNOWN';
    const key = [tenant, station, kind, id.parse(request)];
    const prepare = await withTenantTransaction(pool, tenant, async (db) => {
      const row = (
        await db.query<Delivery & { state: string | null }>(
          `select a.tenant_id tenant,a.station_id station,a.kind,a.staff,a.team_id team,
 a.source_id source,a.user_id id,a.target_id target,a.revision version,a.proof_id proof,a.effects,a.plan_id plan,
 a.expires_at expires,r.request_id request,r.reason,
 (select state from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id and d.request_id=r.request_id order by step desc limit 1) state
 from integration.customer_owner_requests r join integration.customer_owner_actions a using(tenant_id,plan_id)
 where a.tenant_id=$1 and a.station_id=$2 and a.kind=$3 and r.request_id=$4`,
          key,
        )
      ).rows[0];
      if (!row) throw new Error('CUSTOMER_REQUEST_INVALID');
      if (row.state) return { state: row.state, expires: row.expires };
      const job = Object.freeze({ ...row, effects: Object.freeze(effects.parse(row.effects)) });
      if (job.effects.type !== kind) throw new Error('CUSTOMER_REQUEST_INVALID');
      if (owner.signal?.aborted) return { state: 'BUSY' };
      const acquired = await db.query(
        `insert into integration.customer_owner_receipts(tenant_id,request_id,step,state)
 values ($1,$2,1,'CLAIMED') on conflict do nothing`,
        [tenant, request],
      );
      if (!acquired.rowCount) return { state: 'BUSY' };
      return { job };
    });
    if (prepare.state === 'APPLIED' || prepare.state === 'REJECTED') return prepare.state;
    if (prepare.state === 'BUSY') return 'UNKNOWN';
    const job = prepare.job;
    let result: Outcome;
    try {
      if (!job && owner.signal?.aborted) return 'UNKNOWN';
      const authorizedUntil =
        job &&
        !owner.signal?.aborted &&
        (await permitted(job)) &&
        (await withTenantTransaction(
          pool,
          tenant,
          async (db) => (await active(db, job)) === job.team,
        )) &&
        // A revocation can race the database check. Recheck before dispatch.
        !owner.signal?.aborted &&
        (await permitted(job));
      const timeout = AbortSignal.timeout(5000);
      const stop = owner.signal ? AbortSignal.any([owner.signal, timeout]) : timeout;
      const call = job
        ? authorizedUntil &&
          !stop.aborted &&
          performance.now() < authorizedUntil &&
          job.expires.getTime() > Date.now()
          ? owner.execute(job, stop)
          : Promise.resolve('REJECTED' as const)
        : owner.lookup(request, stop);
      result = await Promise.race([
        call,
        new Promise<'UNKNOWN'>((resolve) =>
          stop.aborted
            ? resolve('UNKNOWN')
            : stop.addEventListener('abort', () => resolve('UNKNOWN'), { once: true }),
        ),
      ]);
    } catch {
      return 'UNKNOWN';
    }
    // A competing reader cannot release a revision while the first caller could
    // still execute. A terminal refusal must also act as a fence at the owner.
    if (
      !job &&
      result === 'REJECTED' &&
      (!prepare.expires || prepare.expires.getTime() > Date.now())
    )
      return 'UNKNOWN';
    if (result !== 'APPLIED' && result !== 'REJECTED') return 'UNKNOWN';
    return withTenantTransaction(pool, tenant, async (db) => {
      const changed = await db.query(
        `insert into integration.customer_owner_receipts(tenant_id,request_id,step,state)
 values ($1,$2,2,$3) on conflict do nothing`,
        [tenant, request, result],
      );
      if (!changed.rowCount) {
        const existing = (
          await db.query<{ state: string }>(
            'select state from integration.customer_owner_receipts where tenant_id=$1 and request_id=$2 and step=2',
            [tenant, request],
          )
        ).rows[0];
        if (existing?.state !== result) throw new Error('CUSTOMER_RECEIPT_CONFLICT');
      } else {
        await db.query(
          `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.owner.resolved','customer_request',$2::uuid,'success',$2::uuid::text,$3)`,
          [tenant, request, { station, kind, state: result }],
        );
        await db.query(
          `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values ($1,'customer.owner.resolved.v1',$2::uuid,$2::uuid::text,$3)`,
          [tenant, request, { station, kind, state: result }],
        );
      }
      return result;
    });
  };
}

// Separate owner pool. Keep new requests moving even if some old responses remain unknown.
// Two independent cursors avoid starving unresolved jobs or retrying external operations.
export function createCustomerOwnerQueue(
  pool: Pool,
  owner: Parameters<typeof createCustomerOwnerDelivery>[1],
) {
  const { tenant, station, kind } = owner;
  const deliver = createCustomerOwnerDelivery(pool, owner);
  let after: string | null = null;
  type Mode = 'RUN' | 'RECONCILE';
  async function drain(mode: Mode) {
    const counts = { APPLIED: 0, REJECTED: 0, UNKNOWN: 0, errors: 0 };
    if (owner.signal?.aborted) return counts;
    const batch = await withTenantTransaction(pool, tenant, async (db) => {
      const jobs = await db.query<{ request: string; claimed: boolean }>(
        `with jobs as (
 select r.request_id request,r.created_at,exists(select 1 from integration.customer_owner_receipts d
 where d.tenant_id=r.tenant_id and d.request_id=r.request_id and d.step=1) claimed
 from integration.customer_owner_requests r join integration.customer_owner_actions a using(tenant_id,plan_id)
 where r.tenant_id=$1 and a.station_id=$2 and a.kind=$3 and not exists(
 select 1 from integration.customer_owner_receipts d where d.tenant_id=r.tenant_id and d.request_id=r.request_id and d.step=2))
 (select request,claimed from jobs where not claimed and $5::boolean order by created_at,request limit 10)
 union all (select request,claimed from jobs where claimed order by (request<=$4::uuid),request limit 10)`,
        [tenant, station, kind, after, mode === 'RUN'],
      );
      return jobs.rows;
    });
    for (const row of batch) {
      if (owner.signal?.aborted) break;
      if (row.claimed) after = row.request;
      try {
        counts[await deliver(row.request)]++;
      } catch {
        counts.errors++;
      }
    }
    return counts;
  }
  let running: ReturnType<typeof drain> | undefined;
  let modeInFlight: Mode | undefined;
  return (mode: Mode = 'RUN') => {
    if (mode !== 'RUN' && mode !== 'RECONCILE') throw Error('CUSTOMER_QUEUE_MODE');
    if (running) {
      if (mode !== modeInFlight) throw Error('CUSTOMER_QUEUE_DRAINING');
      return running;
    }
    modeInFlight = mode;
    running = drain(mode).finally(() => {
      running = undefined;
    });
    return running;
  };
}
