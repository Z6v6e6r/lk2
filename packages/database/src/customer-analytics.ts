import { createHash } from 'node:crypto';
import type { PoolClient, Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';

const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
const period = z.union([
  z.literal([7, 30, 90, 365, 'ALL']),
  z
    .strictObject({ from: z.iso.date(), until: z.iso.date() })
    .refine((p) => p.from < p.until && p.from >= '2000-01-01'),
]);
const condition = z.strictObject({
  type: z.enum(['VISIT', 'BOOKING', 'PAYMENT', 'REFUND']),
  days: z.int().min(1).max(3650),
  min: z.int().min(1).max(10000),
  exclude: z.boolean(),
  group: z.int().min(1).max(3).optional(),
});
const rule = z.strictObject({
  mode: z.enum(['all', 'any']),
  conditions: z.array(condition).min(1).max(6),
});
type Rule = z.infer<typeof rule>;
const query = {
  period,
  client: uuid.optional(),
  seller: z.enum(['PADLHUB', 'LUNDA']).optional(),
  channel: z
    .enum(['LK1', 'WIDGET', 'LK2_WEB', 'IOS', 'ANDROID', 'CUP', 'WORKER', 'LUNDA'])
    .optional(),
  product: z.enum(['RENTAL', 'PERSONAL', 'GROUP', 'GAME', 'TOURNAMENT']).optional(),
  platform: z.enum(['WEB', 'IOS', 'ANDROID']).optional(),
  appVersion: z
    .string()
    .regex(/^[0-9]{1,4}([.][0-9]{1,4}){2}$/)
    .optional(),
  by: z.enum(['VISIT', 'PURCHASE', 'REGISTER']).optional(),
  offset: z.int().min(0).max(50000).optional(),
};
const version = z.int().min(0).max(2147483646);
export const analyticsCommands = [
  z.strictObject({ action: z.literal('analytics'), ...query, group: uuid.optional() }),
  z.strictObject({
    action: z.literal('networkAnalytics'),
    ...query,
    sites: z.array(uuid).min(2).max(32),
  }),
  z.strictObject({ action: z.literal('segmentPreview'), rule }),
  z.strictObject({
    action: z.literal('segmentSave'),
    segment: uuid,
    version,
    commandKey: uuid,
    name: z
      .string()
      .regex(/^[\p{L}][\p{L}\p{N} _-]{0,47}$/u)
      .refine((s) => s.replace(/[^\p{N}]/gu, '').length < 6),
    rule,
    archive: z.boolean(),
  }),
] as const;
type Command = z.infer<(typeof analyticsCommands)[number]>;
type Fact = {
  station: string;
  person: string | null;
  key: string;
  day: string;
  kind:
    | 'REGISTER'
    | 'VISIT'
    | 'BOOKING'
    | 'PAYMENT'
    | 'REFUND'
    | 'SNAPSHOT'
    | 'OPERATION'
    | 'PURCHASE'
    | 'UNKNOWN';
  seller: string | null;
  amount: string | null;
  channel: string | null;
  product: string | null;
  status: string | null;
  app: string | null;
  service: string | null;
};
type Coverage = { kind: string; since: string; until: string };
const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const today = () => new Date(Date.now() + 10800000).toISOString().slice(0, 10);
const inRange = (date: string, from: string, until: string) => date >= from && date < until;
const denied = { ok: false, error: 'CUSTOMER_ACCESS_DENIED' } as const;
const conflict = { ok: false, error: 'CUSTOMER_VERSION_CONFLICT' } as const;

// Reconstruct only visible revisions. Lunda order balances are snapshots, never journal movements.
async function readFacts(db: PoolClient, tenant: string, sites: string[]) {
  const result = await db.query<Fact>(
    `with links as (
 select l.tenant_id,l.station_id,l.source_id,l.user_id,u.created_at,l.proof_id
 from integration.customer_links l left join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where l.tenant_id=$1 and l.station_id=any($2::uuid[]) and
 (l.state='GUEST' or (l.state='LINKED' and u.status='ACTIVE'))),
 journey as (
 select j.* from integration.customer_journey_visible j
 where j.tenant_id=$1 and j.station_id=any($2::uuid[]) and j.kind in ('ACTIVITY','MONEY','ORDER')
 and not exists(select 1 from integration.customer_journey n where n.tenant_id=j.tenant_id and n.station_id=j.station_id and
 n.kind=j.kind and n.entry_id=j.entry_id and n.revision>j.revision)),
 external as (
 select o.*,l.user_id,(select min(b.observed_at) from integration.customer_lunda_orders b where b.tenant_id=o.tenant_id and b.object_id=o.object_id) first_seen from integration.customer_lunda_orders o join links l using(tenant_id,station_id,source_id)
 where not exists(select 1 from integration.customer_lunda_orders n where n.tenant_id=o.tenant_id and n.object_id=o.object_id and n.updated_at>o.updated_at)
 and not exists(select 1 from integration.customer_facts f where f.tenant_id=o.tenant_id and f.station_id=o.station_id
 and f.source_id=o.source_id and f.object_id=o.object_id and f.participant='PLAYER' and f.candidate_id is not null and f.candidate_id is distinct from l.user_id)),
 events as (
 select e.*,s.user_id from integration.customer_events e join integration.customer_event_subjects s
 on (s.tenant_id,s.station_id,s.event_id)=(e.tenant_id,e.station_id,e.id)
 join links l on (s.tenant_id,s.station_id,s.source_id,s.user_id)=(l.tenant_id,l.station_id,l.source_id,l.user_id)
 where s.participant='LOGIN_ACTOR' and not exists(select 1 from integration.customer_facts f
 where (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant)=(s.tenant_id,s.station_id,s.source_id,s.object_id,s.participant) and f.candidate_id<>s.user_id)),
 ops as (
 select distinct on (station_id,operation_id) * from events where event_type='ATTEMPT' order by station_id,operation_id,occurred_at,id),
 invalid_orders as (
 select distinct object_id from journey where kind='MONEY'
 group by object_id having count(*)>32 or bool_or(payload->>'type'='UNKNOWN' or
 (payload->>'type'<>'DECLINED' and payload->>'amountMinor' is null))
 union
 select object_id from journey where kind='MONEY' and payload->>'type' in ('CAPTURE','REFUND')
 group by station_id,object_id,user_id,source_id,account_id,seller,coalesce(payload->>'payment',reference)
 having count(*) filter(where payload->>'type'='CAPTURE')<>1 or
 sum(case when payload->>'type'='REFUND' then -1 else 1 end*(payload->>'amountMinor')::bigint)<0),
 paid as (
 select j.station_id,j.user_id,j.object_id,j.channel,j.seller,m.occurred_at,m.entry_id,
 sum(case m.payload->>'type' when 'CAPTURE' then (m.payload->>'amountMinor')::bigint when 'REFUND' then -(m.payload->>'amountMinor')::bigint else 0 end)
 over(partition by j.station_id,j.object_id order by m.occurred_at,m.entry_id) balance,
 (select sum((li->>'priceMinor')::bigint-(li->>'discountMinor')::bigint) from jsonb_array_elements(j.payload->'lines') li) price
 from journey j join journey m using(tenant_id,station_id,source_id,user_id,object_id,account_id,seller)
 where j.kind='ORDER' and m.kind='MONEY' and j.payload->>'reconciled'='true'
 and not exists(select 1 from invalid_orders x where x.object_id=j.object_id)),
 facts as (
 select station_id station,user_id person,user_id key,created_at at_time,'REGISTER' kind,
 null::text seller,null::bigint amount,null::text channel,null::text product,encode(sha256(convert_to(string_agg(source_id::text||':'||proof_id::text,',' order by source_id),'UTF8')),'hex') status,null::text app,null::timestamptz service
 from links where user_id is not null group by station_id,user_id,created_at
 union all select station_id,user_id,object_id,(select min(b.occurred_at) from integration.customer_journey_visible b where b.tenant_id=j.tenant_id and b.station_id=j.station_id and b.source_id=j.source_id and b.user_id=j.user_id and b.kind=j.kind and b.object_id=j.object_id),'BOOKING','PADLHUB',null,channel,payload->>'service',
 case when payload->>'attendance'='NO_SHOW' then 'ABSENT' else payload->>'state' end,null,(payload->>'start')::timestamptz
 from journey j where kind='ACTIVITY' and origin<>'LUNDA'
 union all select station_id,user_id,object_id,(payload->>'start')::timestamptz,'VISIT',
 case when origin='LUNDA' then 'LUNDA' else 'PADLHUB' end,null,channel,payload->>'service',null,null,null
 from journey where kind='ACTIVITY' and payload->>'attendance'='ATTENDED'
 union all select station_id,user_id,object_id,min(occurred_at),'PURCHASE',seller,price::bigint,channel,null,null,null,null
 from paid where price>0 and balance>=price group by station_id,user_id,object_id,seller,price,channel
 union all select station_id,user_id,entry_id,occurred_at,case when object_id in(select object_id from invalid_orders) then 'UNKNOWN'
 when payload->>'type'='CAPTURE' then 'PAYMENT' when payload->>'type'='REFUND' then 'REFUND' else 'UNKNOWN' end,
 seller,(payload->>'amountMinor')::bigint,channel,null,null,null,null from journey where kind='MONEY' and payload->>'type'<>'DECLINED'
 union all select station_id,user_id,object_id,first_seen,'BOOKING','LUNDA',null,'LUNDA',null,payment_state,null,null
 from external
 union all select station_id,user_id,object_id,updated_at,'SNAPSHOT','LUNDA',net_minor,'LUNDA',null,payment_state,null,null from external
 union all select o.station_id,o.user_id,o.operation_id,o.occurred_at,'OPERATION',null,null,o.channel,null,
 case when exists(select 1 from events e where e.station_id=o.station_id and e.operation_id=o.operation_id and e.user_id=o.user_id and e.code='TECHNICAL') then 'TECHNICAL' end,o.app_version,null from ops o
 )
 select station,person,key,to_char(at_time at time zone 'Europe/Moscow','YYYY-MM-DD') as "day",kind,seller,amount,channel,product,status,app,
 to_char(service at time zone 'Europe/Moscow','YYYY-MM-DD') service from facts order by at_time,key,kind,station,person limit 50001`,
    [tenant, sites],
  );
  if (result.rows.length > 50000) throw new Error('CUSTOMER_ANALYTICS_LIMIT');
  return result.rows;
}
async function coverage(db: PoolClient, tenant: string, station: string) {
  return (
    await db.query<Coverage>(
      `select kind,since::text,until_date::text until from integration.customer_coverage where tenant_id=$1 and station_id=$2 order by kind`,
      [tenant, station],
    )
  ).rows;
}
function covered(ranges: Coverage[], kind: string, from: string, until: string) {
  return ranges.some((r) => r.kind === kind && r.since <= from && r.until >= until);
}
export function evaluateCustomerSegment(
  rule: Rule,
  rows: Fact[],
  ranges: Coverage[],
  until: string,
) {
  const grouped = new Map<string, Fact[]>();
  for (const row of rows)
    if (row.person) {
      const facts = grouped.get(row.person) ?? [];
      facts.push(row);
      grouped.set(row.person, facts);
    }
  return [...grouped].map(([person, facts]) => {
    const counts = rule.conditions.map(({ type, days, min, exclude }) => {
      const from = shift(until, -days);
      const count = facts.filter((f) => f.kind === type && inRange(f.day, from, until)).length;
      const known =
        count >= min ||
        (covered(ranges, type, from, until) &&
          (!['PAYMENT', 'REFUND'].includes(type) ||
            !facts.some((f) => f.kind === 'UNKNOWN' && inRange(f.day, from, until))));
      return { count, match: known ? count >= min !== exclude : null };
    });
    // Explicit groups use the opposite operator to the outer list. Keep
    // ungrouped conditions independent, including saved rules from CL-07.
    const reduce = (values: (boolean | null)[], any: boolean) =>
      values.includes(any) ? any : values.includes(null) ? null : !any;
    const groups = new Map<number, (boolean | null)[]>();
    counts.forEach(({ match }, i) => {
      const key = rule.conditions[i]?.group ?? -i;
      const parts = groups.get(key) ?? [];
      parts.push(match);
      groups.set(key, parts);
    });
    const value = reduce(
      [...groups.values()].map((parts) => reduce(parts, rule.mode === 'all')),
      rule.mode === 'any',
    );
    return {
      person,
      link: facts.find((f) => f.kind === 'REGISTER')?.status,
      counts,
      decision: value === null ? 'UNKNOWN' : value ? 'IN' : 'OUT',
    };
  });
}

type Panel = Extract<Command, { action: 'analytics' | 'networkAnalytics' }>;
function summarize(rows: Fact[], from: string, until: string, ranges: Coverage[], offset: number) {
  const window = rows.filter((f) => inRange(f.day, from, until));
  const of = (kind: Fact['kind']) => window.filter((f) => f.kind === kind);
  const visits = of('VISIT'),
    bookings = of('BOOKING'),
    operations = of('OPERATION');
  const players = new Set(visits.map((v) => v.person)).size;
  const movements = window.filter((f) => ['PAYMENT', 'REFUND', 'UNKNOWN'].includes(f.kind));
  const snapshots = of('SNAPSHOT');
  const missing = snapshots.filter((s) => s.amount === null).length;
  const money = ['PADLHUB', 'LUNDA'].map((seller) => {
    const ledger = movements.filter((f) => f.seller === seller);
    const purchases = of('PURCHASE').filter((f) => f.seller === seller);
    const unknown = ledger.filter((f) => f.kind === 'UNKNOWN' || f.amount === null).length;
    return {
      seller,
      count: ledger.length,
      unknown,
      net:
        unknown || !ledger.length
          ? null
          : ledger.reduce((sum, f) => sum + (f.kind === 'REFUND' ? -1 : 1) * Number(f.amount), 0),
      average: purchases.length
        ? Math.round(purchases.reduce((s, f) => s + Number(f.amount), 0) / purchases.length)
        : null,
    };
  });
  return {
    from,
    until,
    visits: visits.length,
    players,
    frequency: players ? visits.length / players : null,
    bookings: bookings.length,
    cancelled: bookings.filter((f) => f.status === 'CANCELLED').length,
    noShow: rows.filter(
      (r) =>
        r.kind === 'BOOKING' &&
        r.status === 'ABSENT' &&
        r.service &&
        inRange(r.service, from, until),
    ).length,
    technicalRate: operations.length
      ? operations.filter((f) => f.status === 'TECHNICAL').length / operations.length
      : null,
    lunda: { count: snapshots.length, guests: snapshots.filter((s) => !s.person).length, missing },
    incomplete: ['VISIT', 'BOOKING', 'PAYMENT', 'REFUND', 'OPERATION', 'TICKET'].filter(
      (t) => !covered(ranges, t, from, until),
    ),
    money,
    entries: movements.slice(offset, offset + 20).map((f) => ({
      key: f.key,
      day: f.day,
      kind: f.kind,
      seller: f.seller,
      amount: f.kind === 'UNKNOWN' || f.amount === null ? null : Number(f.amount),
    })),
    more: movements.length > offset + 20,
  };
}
function cohort(rows: Fact[], by: Fact['kind'], from: string, until: string) {
  const people = new Map<string, Fact[]>();
  for (const f of rows)
    if (f.person && f.day < until) {
      const list = people.get(f.person) ?? [];
      list.push(f);
      people.set(f.person, list);
    }
  const months = new Map<
    string,
    { month: string; size: number; mature: number; returned: number; repeated: number }
  >();
  for (const list of people.values()) {
    const first = list.find((f) => f.kind === by);
    if (!first || first.day < from) continue;
    const month = first.day.slice(0, 7);
    const entry = months.get(month) ?? { month, size: 0, mature: 0, returned: 0, repeated: 0 };
    months.set(month, entry);
    entry.size++;
    const end = shift(first.day, 31);
    if (end > until) continue;
    entry.mature++;
    const repeat = (kind: Fact['kind']) => {
      const events = list.filter((f) => f.day >= first.day && f.day < end && f.kind === kind);
      return events.length >= 2 && events.some((f) => f.day > first.day);
    };
    if (repeat('VISIT')) entry.returned++;
    if (repeat('PURCHASE')) entry.repeated++;
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 36);
}
export function customerPanel(
  facts: Fact[],
  ranges: Coverage[],
  c: Panel,
  day: string,
  members?: Set<string>,
) {
  const until = typeof c.period === 'object' ? c.period.until : day;
  const rows = facts.filter(
    (f) =>
      (!members || (f.person && members.has(f.person))) &&
      (!c.client || f.person === c.client) &&
      (!c.product || f.product === c.product) &&
      (!c.seller || f.seller === c.seller) &&
      (!c.channel || f.channel === c.channel) &&
      (!c.appVersion || f.app === c.appVersion) &&
      (!c.platform ||
        (c.platform === 'WEB'
          ? ['LK1', 'WIDGET', 'LK2_WEB'].includes(f.channel ?? '')
          : f.channel === c.platform)),
  );
  const from =
    typeof c.period === 'object'
      ? c.period.from
      : c.period === 'ALL'
        ? (rows.find((f) => f.day < until)?.day ?? shift(until, -1))
        : shift(until, -c.period);
  const length = (Date.parse(until) - Date.parse(from)) / 86400000;
  return {
    catalog: 1,
    asOf: day,
    current: summarize(rows, from, until, ranges, c.offset ?? 0),
    previous: c.period === 'ALL' ? null : summarize(rows, shift(from, -length), from, ranges, 0),
    cohorts: cohort(rows, c.by ?? 'VISIT', from, until),
  };
}
type Segment = { segment: string; version: number; name: string; rule: Rule; archived: boolean };
async function segments(db: PoolClient, tenant: string, station: string) {
  return (
    await db.query<Segment>(
      `select distinct on(segment_id) segment_id segment,version,name,rule,archived
 from integration.customer_segments where tenant_id=$1 and station_id=$2 order by segment_id,version desc`,
      [tenant, station],
    )
  ).rows;
}
async function lock(db: PoolClient, tenant: string, station: string) {
  await db.query("set local lock_timeout='2s'");
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,9))', [tenant + station]);
}
type Cause = 'RULE' | 'ARCHIVE' | 'TIME' | 'FACT' | 'CORRECTION';
async function record(
  db: PoolClient,
  tenant: string,
  station: string,
  segment: Segment,
  rows: Fact[],
  ranges: Coverage[],
  day: string,
  cause: Cause,
) {
  const decisions = segment.archived
    ? []
    : evaluateCustomerSegment(segment.rule, rows, ranges, day);
  const inserted = await db.query(
    `with prior as (
 select distinct on(user_id) user_id,decision,version,link_set from integration.customer_membership where tenant_id=$1 and station_id=$2 and segment_id=$3 order by user_id,recorded_at desc),
 changes as (
 select coalesce(d.person,p.user_id) person,coalesce(d.decision,case when $5='ARCHIVE' then 'OUT' else 'UNKNOWN' end) decision,coalesce(d.counts,'[]') counts,p.decision old,p.version,p.link_set,case when $5='ARCHIVE' then p.link_set else d.link end as link
 from jsonb_to_recordset($7::jsonb) d(person uuid,decision text,counts jsonb,link text) full join prior p on p.user_id=d.person)
 insert into integration.customer_membership(tenant_id,station_id,segment_id,version,user_id,decision,cause,as_of,counts,link_set)
 select $1,$2,$3,$4,person,decision,$5,$6,counts,link from changes where old is distinct from decision or version is distinct from $4 or link_set is distinct from link`,
    [tenant, station, segment.segment, segment.version, cause, day, JSON.stringify(decisions)],
  );
  return inserted.rowCount ?? 0;
}
export async function recalculateCustomerSegments(
  pool: Pool,
  tenant: string,
  station: string,
  cause: 'FACT' | 'TIME' | 'CORRECTION',
  permitted: () => boolean = () => true,
) {
  return withTenantTransaction(pool, tenant, async (db) => {
    await db.query("set local statement_timeout='10s'");
    await lock(db, tenant, station);
    const list = (await segments(db, tenant, station)).filter((s) => !s.archived);

    const day = today(),
      rows = await readFacts(db, tenant, [station]),
      ranges = await coverage(db, tenant, station);
    const months = Object.fromEntries(
      (['VISIT', 'REGISTER', 'PURCHASE'] as const).map((by) => [
        by,
        cohort(rows, by, '2000-01-01', day),
      ]),
    );
    const digest = createHash('sha256')
      .update(JSON.stringify([1, day, months]))
      .digest('hex');
    await db.query(
      `insert into integration.customer_cohorts(tenant_id,station_id,as_of,catalog,digest,cause,months)
 select $1,$2,$3,1,$4,$5,$6 where $4 is distinct from (select digest from integration.customer_cohorts
 where tenant_id=$1 and station_id=$2 order by recorded_at desc limit 1)`,
      [tenant, station, day, digest, cause, months],
    );
    let changed = 0;
    for (const s of list) changed += await record(db, tenant, station, s, rows, ranges, day, cause);
    if (!permitted()) throw Error('CUSTOMER_SEGMENTS_STOPPED');
    return changed;
  });
}
// Explicit lifecycle. A missed notification converges on the next timer tick.
export function startCustomerSegments(
  pool: Pool,
  tenant: string,
  station: string,
  report: (changed: number | null) => void,
  permitted: () => boolean = () => true,
) {
  let stopped = false;
  const active = () => !stopped && permitted() === true;
  let running = false;
  let previous = '';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (!active()) throw Error('CUSTOMER_SEGMENTS_STOPPED');
      const currentDay = today();
      report(
        await recalculateCustomerSegments(
          pool,
          tenant,
          station,
          currentDay === previous ? 'FACT' : 'TIME',
          active,
        ),
      );
      previous = currentDay;
    } catch {
      report(null);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60000);
  timer.unref();
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
export async function customerAnalytics(
  db: PoolClient,
  actor: { tenant: string; station: string; staff: string },
  c: Command,
  fresh: () => Promise<boolean>,
) {
  const { tenant, station, staff } = actor;
  const day = today(),
    network = c.action === 'networkAnalytics';
  if ('period' in c && typeof c.period === 'object' && c.period.until > day) return denied;
  if (c.action === 'segmentSave') await lock(db, tenant, station);
  const list = network ? [] : await segments(db, tenant, station);
  const active = list.filter((s) => !s.archived);
  const sites = network ? c.sites : [station];
  const ranges = network ? [] : await coverage(db, tenant, station);
  const rows = await readFacts(db, tenant, sites);
  // READ COMMITTED: a link or its access may change during the remote challenge.
  const current = async () =>
    (await fresh()) &&
    JSON.stringify(rows) === JSON.stringify(await readFacts(db, tenant, sites)) &&
    (network || JSON.stringify(ranges) === JSON.stringify(await coverage(db, tenant, station)));
  if (c.action === 'segmentPreview') {
    const decisions = evaluateCustomerSegment(c.rule, rows, ranges, day);
    const admitted = decisions.filter((d) => d.decision === 'IN');
    return (await current())
      ? {
          ok: true as const,
          data: {
            count: admitted.length,
            unknown: decisions.filter((d) => d.decision === 'UNKNOWN').length,
            sample: admitted.slice(0, 5).map(({ person, counts }) => ({ person, counts })),
          },
        }
      : denied;
  }
  if (c.action === 'segmentSave') {
    const digest = createHash('sha256')
      .update(JSON.stringify([staff, station, c]))
      .digest('hex');
    const prior = (
      await db.query<{ digest: string }>(
        'select digest from integration.customer_segments where tenant_id=$1 and command_key=$2',
        [tenant, c.commandKey],
      )
    ).rows[0];
    const data = { segment: c.segment, version: c.version + 1 };
    if (prior)
      return !(await fresh())
        ? denied
        : prior.digest === digest
          ? { ok: true as const, replay: true as const, data }
          : conflict;
    const old = list.find((s) => s.segment === c.segment);
    if (
      old?.archived ||
      (old?.version ?? 0) !== c.version ||
      (!old && (c.archive || active.length >= 50))
    )
      return (await fresh()) ? conflict : denied;
    const next = {
      ...data,
      name: c.archive && old ? old.name : c.name,
      rule: c.archive && old ? old.rule : c.rule,
      archived: c.archive,
    };
    await db.query('savepoint segment_write');
    const saved = await db.query(
      `insert into integration.customer_segments(tenant_id,station_id,segment_id,version,name,rule,archived,staff,command_key,digest)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`,
      [
        tenant,
        station,
        c.segment,
        next.version,
        next.name,
        next.rule,
        next.archived,
        staff,
        c.commandKey,
        digest,
      ],
    );
    if (!saved.rowCount) return (await fresh()) ? conflict : denied;
    await record(db, tenant, station, next, rows, ranges, day, c.archive ? 'ARCHIVE' : 'RULE');
    if (!(await current())) {
      await db.query('rollback to savepoint segment_write');
      return denied;
    }
    return { ok: true as const, data };
  }
  if (c.client && !rows.some((f) => f.person === c.client)) return denied;
  const segment =
    c.action === 'analytics' && c.group ? active.find((s) => s.segment === c.group) : undefined;
  if (c.action === 'analytics' && c.group && !segment) return denied;
  const members = segment
    ? new Set(
        evaluateCustomerSegment(segment.rule, rows, ranges, day)
          .filter((d) => d.decision === 'IN')
          .map((d) => d.person),
      )
    : undefined;
  const history =
    c.client && !network
      ? (
          await db.query(
            `select h.version,s.name,h.decision,h.cause,h.as_of::text as "day",h.counts,s.rule from integration.customer_membership h
 join integration.customer_segments s using(tenant_id,station_id,segment_id,version)
 where h.tenant_id=$1 and h.station_id=$2 and h.user_id=$3
 and h.link_set=$4
 order by h.recorded_at desc limit 20`,
            [
              tenant,
              station,
              c.client,
              rows.find((r) => r.person === c.client && r.kind === 'REGISTER')?.status,
            ],
          )
        ).rows
      : [];
  const versions =
    network ||
    c.client ||
    c.group ||
    c.seller ||
    c.channel ||
    c.product ||
    c.platform ||
    c.appVersion ||
    c.period !== 'ALL'
      ? []
      : (
          await db.query(
            `select snapshot,as_of::text as "asOf",cause,months->$3::text as cohorts from integration.customer_cohorts
   where tenant_id=$1 and station_id=$2 order by recorded_at desc limit 5`,
            [tenant, station, c.by ?? 'VISIT'],
          )
        ).rows;
  const data = {
    versions,
    ...customerPanel(rows, ranges, c, day, members),
    segments: active,
    history,
    sites: sites.length,
  };
  return (await current()) ? { ok: true as const, data } : denied;
}
