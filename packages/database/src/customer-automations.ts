import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient, Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from './connection.js';
import { customerTeam } from './customer-team.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
const alias = z.string().regex(/^[A-Z][A-Z0-9_-]{1,23}$/);
const instant = z.iso.datetime({ precision: 3 });
const common = {
  name: z.string().regex(/^[\p{L}][\p{L} _-]{2,47}$/u),
  assignee: alias,
  from: instant,
  until: instant,
  daily: z.int().min(1).max(100),
  delay: z.int().min(0).max(1440),
};
const spec = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...common,
      kind: z.literal('FAILURE'),
      threshold: z.int().min(2).max(10),
      minutes: z.int().min(1).max(60),
    }),
    z.strictObject({ ...common, kind: z.literal('UNFULFILLED'), delay: z.int().min(5).max(1440) }),
    z.strictObject({ ...common, kind: z.literal('EXPIRY'), days: z.int().min(1).max(60) }),
  ])
  .refine((s) => s.until > s.from && Date.parse(s.until) - Date.parse(s.from) <= 366 * 86400000);
const revision = { rule: id, version: z.int().positive().max(2147483646), commandKey: id };
export const automationCommands = [
  z.strictObject({ action: z.literal('automationList'), rule: id.optional() }),
  z.strictObject({ action: z.literal('automationPreview'), spec, at: instant.optional() }),
  z.strictObject({
    action: z.literal('automationSave'),
    ...revision,
    version: z.int().min(0).max(2147483646),
    spec,
  }),
  z.strictObject({
    action: z.literal('automationState'),
    ...revision,
    change: z.enum(['PUBLISH', 'PAUSE', 'RESUME', 'ARCHIVE']),
  }),
  z.strictObject({ action: z.literal('automationPauseAll'), commandKey: id }),
  z.strictObject({ action: z.literal('automationRun'), ...revision }),
] as const;
type Command = z.infer<(typeof automationCommands)[number]>;
type Spec = z.infer<typeof spec>;
type Actor = { tenant: string; station: string; staff: string; correlation: string };
type Member = { team: string; alias: string };
type Rule = {
  rule: string;
  version: number;
  generation: number;
  state: 'DRAFT' | 'LIVE' | 'PAUSED' | 'ARCHIVED';
  spec: Spec;
  author: string;
  activated: Date | null;
};
type Scope = Actor & Member;
const denied = { ok: false, error: 'CUSTOMER_ACCESS_DENIED' } as const;
const conflict = { ok: false, error: 'CUSTOMER_VERSION_CONFLICT' } as const;
const keys = (s: Scope) => [s.tenant, s.station, s.team];
const minute = 60000;
const day = 86400000;
async function member(db: PoolClient, a: Actor) {
  return (
    await db.query<Member>(
      'select team_id team,alias from integration.customer_team_members where tenant_id=$1 and station_id=$2 and staff=$3 and active',
      [a.tenant, a.station, a.staff],
    )
  ).rows[0];
}
async function lock(db: PoolClient, s: Scope) {
  await db.query("set local lock_timeout='2s'");
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,11))', [keys(s).join('/')]);
}
async function list(db: PoolClient, s: Scope) {
  const rows = await db.query<Rule>(
    `select distinct on(r.rule_id) r.rule_id rule,r.version,r.generation,r.state,r.spec,coalesce(m.alias,'—') author,r.activated_at activated
 from integration.customer_rules r left join integration.customer_team_members m
 on m.tenant_id=r.tenant_id and m.station_id=r.station_id and m.staff=r.actor and m.team_id=r.team_id
 where r.tenant_id=$1 and r.station_id=$2 and r.team_id=$3 order by r.rule_id,r.version desc`,
    keys(s),
  );
  return rows.rows.map((r) => ({ ...r, spec: spec.parse(r.spec) }));
}
async function roster(db: PoolClient, s: Scope) {
  return (
    await db.query<{ alias: string }>(
      'select alias from integration.customer_team_members where tenant_id=$1 and station_id=$2 and team_id=$3 and active order by alias',
      keys(s),
    )
  ).rows.map((x) => x.alias);
}
type Signal = {
  binding: string;
  person: string;
  source: string;
  link: number;
  object: string;
  event: Date;
  checked: Date;
  reason: string;
};
// Only owner-authored records reach the matcher. Replays, commands and the task
// outbox cannot feed it. Current visibility is mandatory even for historical previews.
async function candidates(db: PoolClient, s: Scope, r: Spec, at: Date) {
  const args = [s.tenant, s.station, at];
  const q =
    r.kind === 'FAILURE'
      ? `with attempts as (
 select e.operation_id object,s.user_id person,s.source_id source,l.version link,l.proof_id binding,
 e.request_id,min(e.occurred_at) observed
 from integration.customer_events e
 join integration.customer_event_subjects s on (s.tenant_id,s.station_id,s.event_id)=(e.tenant_id,e.station_id,e.id)
 join integration.customer_links l on (s.tenant_id,s.station_id,s.user_id,s.source_id)=(l.tenant_id,l.station_id,l.user_id,l.source_id)
 join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where e.tenant_id=$1 and e.station_id=$2 and e.object_type='BOOKING' and e.code='TECHNICAL'
 and e.received_at<=$3 and s.participant='LOGIN_ACTOR' and l.state='LINKED' and u.status='ACTIVE'
 and not exists(select 1 from integration.customer_facts f where f.tenant_id=s.tenant_id and f.station_id=s.station_id and f.object_id=s.object_id
 and f.source_id=s.source_id and f.participant=s.participant and f.candidate_id<>s.user_id)
 group by e.operation_id,s.user_id,s.source_id,l.version,l.proof_id,e.request_id),
 windows as (select *,count(*) over(partition by object,person,source order by observed range between ($4::int*interval '1 minute') preceding and current row) hits from attempts)
 select object,person,source,link,binding,coalesce(max(observed) filter(where hits>=$5),max(observed)) event,max(observed) checked,
 case when exists(select 1 from integration.customer_events ok where ok.tenant_id=$1 and ok.station_id=$2
 and ok.operation_id=w.object and ok.received_at<=$3 and ok.code='BOOKED') then 'DECIDED'
 when max(hits)<$5 then 'THRESHOLD' else 'MATCH' end reason
 from windows w group by object,person,source,link,binding`
      : `with latest as (
 select distinct on(j.object_id) j.*,l.version link,l.proof_id binding
 from integration.customer_journey_visible j join integration.customer_links l using(tenant_id,station_id,source_id,user_id)
 where j.tenant_id=$1 and j.station_id=$2 and j.checked_at<=$3 and j.kind=$4
 and not exists(select 1 from integration.customer_journey n where n.tenant_id=j.tenant_id and n.station_id=j.station_id and n.kind=j.kind
 and n.object_id=j.object_id and n.checked_at<=$3 and (n.revision>j.revision or (n.user_id,n.source_id)<>(j.user_id,j.source_id)))
 order by j.object_id,j.revision desc)
 select j.object_id object,j.user_id person,j.source_id source,j.link,j.binding,j.checked_at checked,` +
        (r.kind === 'EXPIRY'
          ? `(j.payload->>'validUntil')::timestamptz event,
 case when j.payload->>'renewed'='true' then 'RENEWED'
 when j.payload->>'renewed' is distinct from 'false' then 'NO_RENEWAL_DATA'
 when j.payload->>'frozen'<>'false' or (j.payload->>'validFrom')::timestamptz>$3 or (j.payload->>'validUntil')::timestamptz<=$3 then 'INACTIVE'
 when ((j.payload->>'validUntil')::timestamptz at time zone 'Europe/Moscow')::date-($3::timestamptz at time zone 'Europe/Moscow')::date>$5 then 'EARLY'
 else 'MATCH' end reason from latest j`
          : `coalesce(m.paid,j.occurred_at) event,
 case when j.seller<>'PADLHUB' or j.origin='LUNDA' then 'OTHER_SELLER'

 when m.paid is null or m.invalid or m.total<=0 or m.total<>(select sum((li->>'priceMinor')::bigint-(li->>'discountMinor')::bigint) from jsonb_array_elements(j.payload->'lines') li)
 then 'UNVERIFIED'
 when m.refunded=m.total then 'REFUNDED'
 when m.refunded>0 then 'UNVERIFIED'
 when j.payload->>'service'='ISSUED' then 'RESOLVED'
 when j.payload->>'service' in ('MISSING','REVOKED') then 'MATCH' else 'PENDING_SERVICE' end reason
 from latest j cross join lateral (
 select max(paid) paid,sum(captured) total,sum(returned) refunded,
 bool_or(invalid or captures<>1 or returned>captured) invalid
 from (select max(v.occurred_at) filter(where v.payload->>'type'='CAPTURE') paid,
 count(*) filter(where v.payload->>'type'='CAPTURE') captures,
 bool_or(v.payload->>'type'='UNKNOWN' or v.payload->>'amountMinor' is null) invalid,
 coalesce(sum((v.payload->>'amountMinor')::bigint) filter(where v.payload->>'type'='CAPTURE'),0) captured,
 coalesce(sum((v.payload->>'amountMinor')::bigint) filter(where v.payload->>'type'='REFUND'),0) returned
 from integration.customer_journey_visible v where (v.tenant_id,v.station_id,v.user_id,v.source_id,v.object_id,v.account_id,v.seller)=
 (j.tenant_id,j.station_id,j.user_id,j.source_id,j.object_id,j.account_id,j.seller) and v.kind='MONEY' and v.checked_at<=$3
 and v.payload->>'type'<>'DECLINED' group by coalesce(v.payload->>'payment',v.reference)) payments) m`);
  const params =
    r.kind === 'FAILURE'
      ? [...args, r.minutes, r.threshold]
      : r.kind === 'EXPIRY'
        ? [...args, 'RIGHT', r.days]
        : [...args, 'ORDER'];
  const rows = (await db.query<Signal>(q + ' order by event desc,object limit 10001', params)).rows;
  if (rows.length > 10000 || new Set(rows.map((f) => f.object)).size !== rows.length)
    throw Error('CUSTOMER_AUTOMATION_REVIEW');
  return rows;
}
function preview(signals: Signal[]) {
  const qualified = signals.filter((f) => f.reason === 'MATCH');
  const people = new Set(qualified.map((f) => f.person));
  const reasons: Record<string, number> = {};
  for (const f of signals) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
  return {
    objects: signals.length,
    eligible: people.size,
    excluded: new Set(signals.filter((f) => !people.has(f.person)).map((f) => f.person)).size,
    actions: qualified.length,
    sample: [...people].slice(0, 5),
    reasons,
  };
}

type Status = 'PENDING' | 'TASK' | 'MEMBER' | 'CLOSED' | 'LEFT' | 'SKIPPED' | 'REVIEW';
type Job = {
  job: string;
  object: string;
  source: string;
  person: string;
  step: number;
  status: Status;
  due: Date;
  item: string | null;
  generation: number;
  link: number;
};
function jobId(rule: string, f: Pick<Signal, 'person' | 'object' | 'binding' | 'source'>) {
  const hash = createHash('sha256')
    .update(JSON.stringify([rule, f.object, f.binding, f.source, f.person]))
    .digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}
async function advance(db: PoolClient, s: Scope, r: Rule, now: Date) {
  const { spec: cfg } = r;
  if (r.state !== 'LIVE' || !r.activated) throw Error('CUSTOMER_RULE_NOT_LIVE');
  const all = await candidates(db, s, cfg, now);
  const facts = new Map(all.map((f) => [f.object, f]));
  const previous = (
    await db.query<Job>(
      `select distinct on(j.job_id) j.job_id job,j.step,j.object_id object,j.subject_id person,j.source_id source,
 j.status,j.due_at due,j.item_id item,r.generation,j.link_version link
 from integration.customer_rule_steps j join integration.customer_rules r using(tenant_id,station_id,team_id,rule_id,version)
 where j.tenant_id=$1 and j.station_id=$2 and j.team_id=$3 and j.rule_id=$4 order by j.job_id,j.step desc limit 20001`,
      [...keys(s), r.rule],
    )
  ).rows;
  if (previous.length > 20000) throw Error('CUSTOMER_AUTOMATION_REVIEW');
  const known = new Set(previous.map((j) => j.object));
  const stats = { queued: 0, tasks: 0, grouped: 0, stopped: 0, review: 0, deferred: 0 };
  const start = Math.max(r.activated.getTime(), Date.parse(cfg.from)),
    end = Date.parse(cfg.until);
  const valid = now.getTime() >= start && now.getTime() < end;
  const assignee = (await roster(db, s)).includes(cfg.assignee);
  let remaining =
    cfg.daily -
    Number(
      (
        await db.query<{ n: string }>(
          `select count(*) n from integration.customer_rule_steps
 where tenant_id=$1 and station_id=$2 and team_id=$3 and rule_id=$4 and status in ('TASK','MEMBER')
 and (recorded_at at time zone 'Europe/Moscow')::date=($5::timestamptz at time zone 'Europe/Moscow')::date`,
          [...keys(s), r.rule, now],
        )
      ).rows[0]?.n ?? 0,
    );
  const save = async (j: Job, status: Status, reason: string, item = j.item) => {
    await db.query(
      `insert into integration.customer_rule_steps(tenant_id,station_id,team_id,rule_id,version,job_id,step,subject_id,source_id,link_version,object_id,kind,status,reason,due_at,item_id)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        ...keys(s),
        r.rule,
        r.version,
        j.job,
        j.step + 1,
        j.person,
        j.source,
        j.link,
        j.object,
        cfg.kind,
        status,
        reason,
        j.due,
        item,
      ],
    );
    j.step++;
  };
  // New observations only. Neither old imports nor event replays start work.
  const work = previous.filter((j) => ['PENDING', 'MEMBER', 'TASK'].includes(j.status));
  for (const f of all) {
    if (!valid || f.reason !== 'MATCH' || known.has(f.object) || !f.binding) continue;
    const observed = f.event.getTime();
    const trigger =
      cfg.kind === 'EXPIRY'
        ? Math.floor((observed + 180 * minute) / day) * day - 180 * minute - cfg.days * day
        : observed;
    if (trigger < start || trigger > now.getTime()) continue;
    if (stats.queued >= 100) {
      stats.deferred++;
      continue;
    }
    const next: Job = {
      job: jobId(r.rule, f),
      source: f.source,
      person: f.person,
      object: f.object,
      step: 0,
      status: 'PENDING',
      link: f.link,
      due: new Date(trigger + cfg.delay * minute),
      generation: r.generation,
      item: null,
    };
    await save(next, 'PENDING', 'MATCH');
    stats.queued++;
    work.push(next);
  }
  let processed = 0;
  for (const j of work.sort((a, b) => a.due.getTime() - b.due.getTime())) {
    const f = facts.get(j.object);
    const linked = f && j.job === jobId(r.rule, f);
    const same = j.generation === r.generation;
    if (j.status === 'TASK') {
      // A human may already have taken over. Close only an untouched automatic task.
      if (!same || !linked || !['DECIDED', 'RESOLVED', 'REFUNDED'].includes(f.reason) || !j.item)
        continue;
      const latest = (
        await db.query<{ version: number; state: string }>(
          `select version,state from integration.customer_team_history
 where tenant_id=$1 and station_id=$2 and team_id=$3 and item_id=$4 and user_id=$5 order by version desc limit 1`,
          [...keys(s), j.item, j.person],
        )
      ).rows[0];
      if (latest?.version === 1 && latest.state === 'NEW') {
        const cancel = await customerTeam(
          db,
          s,
          {
            action: 'taskMove',
            item: j.item,
            id: j.person,
            source: j.source,
            version: 1,
            commandKey: randomUUID(),
            reason: 'WITHDRAWN',
            state: 'CANCELLED',
          },
          async () => (await member(db, s))?.team === s.team,
        );
        if (!cancel.ok) continue;
      } else if (!latest || !['CANCELLED', 'DONE'].includes(latest.state)) continue;
      await save(j, 'CLOSED', f.reason);
      stats.stopped++;
      continue;
    }
    if (
      same &&
      valid &&
      linked &&
      cfg.kind === 'EXPIRY' &&
      ['NO_RENEWAL_DATA', 'INACTIVE', 'EARLY'].includes(f.reason) &&
      f.event > now
    ) {
      // Freeze, extended validity and missing attestations can be temporary. Hide immediately
      // but retain the one job so a subsequent attestation can restore visibility.
      stats.deferred++;
      continue;
    }
    if (
      same &&
      valid &&
      linked &&
      cfg.kind === 'UNFULFILLED' &&
      ['PENDING_SERVICE', 'UNVERIFIED'].includes(f.reason)
    ) {
      if (now.getTime() - j.due.getTime() > day) {
        await save(j, 'REVIEW', 'STALE');
        stats.review++;
      } else stats.deferred++;
      continue;
    }
    if (!same || !valid || !linked || f.reason !== 'MATCH') {
      await save(
        j,
        j.status === 'MEMBER' ? 'LEFT' : 'SKIPPED',
        !same ? 'SUPERSEDED' : !valid ? 'EXPIRED' : !linked ? 'LINK_CHANGED' : f.reason,
      );
      stats.stopped++;
      continue;
    }
    if (j.status === 'MEMBER' || j.due > now) continue;
    if (!assignee) {
      await save(j, 'REVIEW', 'ASSIGNEE');
      stats.review++;
      continue;
    }
    if (remaining <= 0 || processed >= 25) {
      stats.deferred++;
      continue;
    }
    if (
      cfg.kind === 'UNFULFILLED' &&
      (f.checked < j.due || now.getTime() - f.checked.getTime() > 5 * minute)
    ) {
      // Never equate stale payment data with a current lack of service.
      if (now.getTime() - j.due.getTime() > day) {
        await save(j, 'REVIEW', 'STALE');
        stats.review++;
      } else stats.deferred++;
      continue;
    }
    if (
      cfg.kind !== 'EXPIRY' &&
      (
        await db.query(
          `select 1 from integration.customer_rule_steps where tenant_id=$1 and station_id=$2 and team_id=$3 and object_id=$4 and kind=$5 and status='TASK' limit 1`,
          [...keys(s), j.object, cfg.kind],
        )
      ).rowCount
    ) {
      await save(j, 'SKIPPED', 'DUPLICATE');
      stats.stopped++;
      continue;
    }
    if (cfg.kind === 'EXPIRY') {
      await save(j, 'MEMBER', 'EXPIRING');
      stats.grouped++;
    } else {
      const result = await customerTeam(
        db,
        s,
        {
          action: 'taskAdd',
          id: j.person,
          source: j.source,
          commandKey: j.job,
          assignee: cfg.assignee,
          category: cfg.kind === 'FAILURE' ? 'BOOKING' : 'PRICE',
          due: new Date(now.getTime() + (cfg.kind === 'FAILURE' ? 60 : 15) * minute).toISOString(),
          priority: cfg.kind === 'FAILURE' ? 2 : 1,
        },
        async () => (await member(db, s))?.team === s.team,
      );
      if (!result.ok) throw Error('CUSTOMER_AUTOMATION_STALE');
      const item = id.parse((result.data as { item: string }).item);
      await save(j, 'TASK', cfg.kind, item);
      stats.tasks++;
    }
    remaining--;
    processed++;
  }
  // Re-read after the final remote grant challenge. Corrections can commit while
  // the peer checks the session. Roll back tasks and their outbox records together.
  return {
    stats,
    current: async () => {
      const checked = new Date();
      if (valid && checked.getTime() >= end) return false;
      if ((await roster(db, s)).includes(cfg.assignee) !== assignee) return false;
      const latest = await candidates(db, s, cfg, checked);
      return JSON.stringify(all) === JSON.stringify(latest) && (!valid || Date.now() < end);
    },
  };
}
async function appendRule(db: PoolClient, s: Scope, row: Rule) {
  await db.query(
    `insert into integration.customer_rules(tenant_id,station_id,team_id,rule_id,version,generation,state,spec,actor,activated_at)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      ...keys(s),
      row.rule,
      row.version,
      row.generation,
      row.state,
      row.spec,
      s.staff,
      row.activated,
    ],
  );
}
async function consoleView(db: PoolClient, s: Scope, rule?: string) {
  if (rule) {
    const versions = (
      await db.query<{ version: number; state: string; at: Date; spec: unknown; author: string }>(
        `select r.version,r.state,r.created_at as "at",r.spec,coalesce(m.alias,'—') author from integration.customer_rules r left join integration.customer_team_members m
 on m.tenant_id=r.tenant_id and m.station_id=r.station_id and m.staff=r.actor and m.team_id=r.team_id
 where r.tenant_id=$1 and r.station_id=$2 and r.team_id=$3 and r.rule_id=$4 order by r.version desc limit 25`,
        [...keys(s), rule],
      )
    ).rows;
    const matches = (
      await db.query<{
        source: string;
        binding: string;
        object: string;
        person: string;
        job: string;
      }>(
        `with current_rules as (
 select distinct on(rule_id) * from integration.customer_rules where tenant_id=$1 and station_id=$2 and team_id=$3 and rule_id=$4 order by rule_id,version desc)
 select distinct j.source_id source,l.proof_id binding,j.job_id job,j.object_id object,j.subject_id person from integration.customer_rule_steps j
 join integration.customer_rules r using(tenant_id,station_id,team_id,rule_id,version)
 join current_rules c using(tenant_id,station_id,team_id,rule_id,generation)
 join integration.customer_links l on (j.tenant_id,j.station_id,j.source_id,j.subject_id)=(l.tenant_id,l.station_id,l.source_id,l.user_id)
 join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 join integration.customer_journey_visible v on v.tenant_id=l.tenant_id and v.station_id=l.station_id and v.source_id=l.source_id and v.user_id=l.user_id and v.object_id=j.object_id
 where c.state='LIVE' and (c.spec->>'until')::timestamptz>now() and l.state='LINKED' and u.status='ACTIVE' and j.status='MEMBER'
 and v.kind='RIGHT' and v.payload->>'renewed'='false' and (v.payload->>'validFrom')::timestamptz<=now() and (v.payload->>'validUntil')::timestamptz>now() and v.payload->>'frozen'='false'
 and ((v.payload->>'validUntil')::timestamptz at time zone 'Europe/Moscow')::date-(now() at time zone 'Europe/Moscow')::date<=(c.spec->>'days')::int
 and not exists(select 1 from integration.customer_journey newer where newer.tenant_id=v.tenant_id and newer.station_id=v.station_id and newer.kind=v.kind and newer.object_id=v.object_id and (newer.revision>v.revision or (newer.user_id,newer.source_id)<>(v.user_id,v.source_id)))
 and not exists(select 1 from integration.customer_rule_steps n where n.tenant_id=j.tenant_id and n.station_id=j.station_id and n.team_id=j.team_id and n.job_id=j.job_id and n.step>j.step)
 order by source limit 10001`,
        [...keys(s), rule],
      )
    ).rows;
    if (matches.length > 10000) throw Error('CUSTOMER_AUTOMATION_REVIEW');
    const members = Array.from(
      new Map(
        matches
          .filter((m) => jobId(rule, m) === m.job)
          .map((m) => [m.person, { source: m.source }]),
      ).values(),
    );
    return {
      versions: versions.map((v) => ({ ...v, spec: spec.parse(v.spec) })),
      members: members.slice(0, 20),
      more: members.length > 20,
    };
  }
  const items = (await list(db, s)).filter((r) => r.state !== 'ARCHIVED');
  const members = await roster(db, s);
  const log = (
    await db.query(
      `select j.rule_id as rule,j.version,j.kind,j.status,j.reason,j.recorded_at as at,j.due_at as due,
 case when l.state='LINKED' and u.status='ACTIVE' then j.item_id end item
 from integration.customer_rule_steps j left join integration.customer_links l on
 (l.tenant_id,l.station_id,l.source_id,l.user_id)=(j.tenant_id,j.station_id,j.source_id,j.subject_id)
 left join identity.users u on u.tenant_id=j.tenant_id and u.id=j.subject_id
 where j.tenant_id=$1 and j.station_id=$2 and j.team_id=$3 order by j.recorded_at desc,j.step desc limit 30`,
      keys(s),
    )
  ).rows;
  return { items, members, log, actor: s.alias };
}
export async function customerAutomation(
  db: PoolClient,
  a: Actor,
  c: Command,
  fresh: () => Promise<boolean>,
  pinnedTeam?: string,
  localAccess: () => boolean = () => true,
) {
  const user = await member(db, a);
  if (!user || (pinnedTeam && pinnedTeam !== user.team)) return denied;
  const scope = { ...a, ...user };
  const current = async () => (await fresh()) && (await member(db, a))?.team === user.team;
  if (c.action === 'automationList') {
    const data = await consoleView(db, scope, c.rule);
    return (await current()) &&
      JSON.stringify(data) === JSON.stringify(await consoleView(db, scope, c.rule))
      ? { ok: true as const, data }
      : denied;
  }
  const now = new Date();
  if (c.action === 'automationPreview') {
    const at = c.at ? new Date(c.at) : now;
    if (at > now || !(await roster(db, scope)).includes(c.spec.assignee)) return denied;
    const result = preview(await candidates(db, scope, c.spec, at));
    if (
      !(await current()) ||
      JSON.stringify(result) !== JSON.stringify(preview(await candidates(db, scope, c.spec, at)))
    )
      return denied;
    return {
      ok: true as const,
      data: {
        ...result,
        at,
        activeWindow: at >= new Date(c.spec.from) && at < new Date(c.spec.until),
      },
    };
  }
  await lock(db, scope);
  const digest = createHash('sha256')
    .update(JSON.stringify([a.station, a.staff, user.team, c]))
    .digest('hex');
  const prior = (
    await db.query<{ digest: string; receipt: unknown }>(
      'select digest,receipt from integration.customer_rule_commands where tenant_id=$1 and command_key=$2',
      [a.tenant, c.commandKey],
    )
  ).rows[0];
  const stale = async () => ((await current()) ? conflict : denied);
  if (prior)
    return !(await current())
      ? denied
      : prior.digest === digest
        ? { ok: true as const, replay: true as const, data: prior.receipt }
        : conflict;
  const items = await list(db, scope);
  await db.query('savepoint automation');
  let receipt: Record<string, unknown>;
  let validate: (() => Promise<boolean>) | undefined;
  if (c.action === 'automationPauseAll') {
    const active = items.filter((row) => row.state === 'LIVE');
    for (const row of active)
      await appendRule(db, scope, { ...row, version: row.version + 1, state: 'PAUSED' });
    receipt = { paused: active.length };
  } else {
    const row = items.find((r) => r.rule === c.rule);
    if ((row?.version ?? 0) !== c.version || row?.state === 'ARCHIVED') return stale();
    const version = c.version + 1;
    if (c.action === 'automationSave') {
      if (
        row?.state === 'LIVE' ||
        (!row && items.filter((i) => i.state !== 'ARCHIVED').length >= 30)
      )
        return stale();
      if (!(await roster(db, scope)).includes(c.spec.assignee)) return denied;
      await appendRule(db, scope, {
        rule: c.rule,
        author: user.alias,
        version,
        generation: version,
        state: 'DRAFT',
        spec: c.spec,
        activated: null,
      });
      receipt = { rule: c.rule, version, state: 'DRAFT' };
    } else if (!row) return stale();
    else if (c.action === 'automationState') {
      const transition = {
        PUBLISH: ['DRAFT', 'LIVE'],
        PAUSE: ['LIVE', 'PAUSED'],
        RESUME: ['PAUSED', 'LIVE'],
        ARCHIVE: [row.state, 'ARCHIVED'],
      } as const;
      const [expected, state] = transition[c.change];
      if (
        row.state !== expected ||
        (state === 'LIVE' &&
          (Date.parse(row.spec.until) <= now.getTime() ||
            !(await roster(db, scope)).includes(row.spec.assignee)))
      )
        return stale();
      await appendRule(db, scope, {
        ...row,
        version,
        state,
        activated: c.change === 'PUBLISH' ? now : row.activated,
      });
      receipt = { rule: c.rule, version, state };
    } else {
      if (row.state !== 'LIVE') return stale();
      const execution = await advance(db, scope, row, now);
      receipt = execution.stats;
      validate = execution.current;
    }
  }
  const put = await db.query(
    `insert into integration.customer_rule_commands(tenant_id,station_id,team_id,actor,command_key,digest,receipt)
 values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
    [...keys(scope), scope.staff, c.commandKey, digest, receipt],
  );
  const allowed = (await current()) && (!validate || (await validate()));
  if (!put.rowCount || !allowed || !localAccess()) {
    await db.query('rollback to savepoint automation');
    return allowed ? conflict : denied;
  }
  return { ok: true as const, data: receipt };
}

// An independently authorised worker can process a pinned rule only. Do not copy
// browser roles into this policy. Advancing a revision invalidates old workers.
export async function runCustomerAutomation(
  pool: Pool,
  policy: Actor & {
    team: string;
    rule: string;
    version: number;
    permitted: () => Promise<boolean>;
    localAccess?: () => boolean;
  },
) {
  if ((await policy.permitted()) !== true) return denied;
  return withTenantTransaction(pool, policy.tenant, async (db) => {
    await db.query("set local statement_timeout='10s'");
    if ((await member(db, policy))?.team !== policy.team) return denied;
    return customerAutomation(
      db,
      policy,
      {
        action: 'automationRun',
        rule: policy.rule,
        version: policy.version,
        commandKey: randomUUID(),
      },
      policy.permitted,
      policy.team,
      policy.localAccess,
    );
  });
}
