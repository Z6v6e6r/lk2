import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';

const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
const card = { id: uuid, source: uuid };
const page = {
  includeQuotes: z.literal(true).optional(),
  offset: z.int().min(0).max(100000).optional(),
};
const write = { ...card, commandKey: uuid };
const version = z.int().positive().max(2147483646);
const edit = { ...write, item: uuid, version };
const category = z.enum(['PRICE', 'FOLLOW_UP', 'BOOKING', 'LEVEL', 'ACCESS']);
const text = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .regex(/^[\p{L}\d .,!?()«»—–:-]+$/u)
  .refine(
    (s) =>
      s.replace(/\D/g, '').length < 7 &&
      !/(?:https?|www|парол|токен|паспорт|секрет|password|token)/iu.test(s),
  );
const note = { body: text, pin: z.iso.datetime({ precision: 3 }).nullable() };
const alias = z.string().regex(/^[A-Z][A-Z0-9_-]{1,23}$/);
const ref = z
  .string()
  .regex(/^Q-[0-9]{1,9}$/)
  .optional();
export const teamCommands = [
  z.strictObject({
    action: z.literal('notes'),
    ...card,
    ...page,
    query: text.optional(),
    item: uuid.optional(),
  }),
  z.strictObject({
    action: z.literal('noteAdd'),
    ...write,
    ...note,
    visibility: z.enum(['TEAM', 'STATION']),
    category,
    ref,
  }),
  z.strictObject({ action: z.literal('noteEdit'), ...edit, ...note }),
  z.strictObject({ action: z.literal('noteErase'), ...edit }),
  z.strictObject({ action: z.literal('tasks'), ...card, ...page, item: uuid.optional() }),
  z.strictObject({ action: z.literal('taskQueue'), ...page }),
  z.strictObject({
    action: z.literal('taskAdd'),
    ...write,
    category,
    ref,
    assignee: alias,
    due: z.iso.datetime({ precision: 3 }),
    priority: z.int().min(1).max(3),
  }),
  z.strictObject({ action: z.literal('taskAssign'), ...edit, assignee: alias }),
  z.strictObject({
    action: z.literal('taskMove'),
    ...edit,
    state: z.enum(['NEW', 'WORKING', 'WAITING', 'DONE', 'CANCELLED']),
    reason: z.enum(['START', 'WAIT', 'RESUME', 'RESOLVED', 'DUPLICATE', 'WITHDRAWN', 'REOPEN']),
  }),
  z.strictObject({ action: z.literal('preferences'), ...card, ...page }),
  z.strictObject({
    action: z.literal('preferenceEdit'),
    ...write,
    version: version.or(z.literal(0)),
    language: z.enum(['RU', 'EN']),
    address: z.enum(['FORMAL', 'INFORMAL']),
    reason: z.enum(['CUSTOMER_REQUEST', 'CORRECTION']),
  }),
] as const;
type Command = z.infer<(typeof teamCommands)[number]>;
type Scope = { tenant: string; station: string; staff: string; correlation: string };
type Member = { team_id: string; alias: string };
type Row = {
  item_id: string;
  version: number;
  kind: string;
  team_id: string;
  visibility: string;
  author: string;
  category: string | null;
  reference: string | null;
  state: string | null;
  due_at: Date | null;
  priority: number | null;
};
const denied = { ok: false, error: 'CUSTOMER_ACCESS_DENIED' } as const;
const conflict = { ok: false, error: 'CUSTOMER_VERSION_CONFLICT' } as const;
const moves: Record<string, string[]> = {
  'NEW:WORKING': ['START'],
  'WAITING:WORKING': ['RESUME'],
  'WORKING:WAITING': ['WAIT'],
  'WORKING:DONE': ['RESOLVED'],
  'WAITING:DONE': ['RESOLVED'],
  'DONE:NEW': ['REOPEN'],
  'CANCELLED:NEW': ['REOPEN'],
  ...Object.fromEntries(
    ['NEW', 'WORKING', 'WAITING'].map((s) => [s + ':CANCELLED', ['DUPLICATE', 'WITHDRAWN']]),
  ),
};
function kindOf(action: Command['action']) {
  if (action.startsWith('note')) return 'NOTE';
  return action.startsWith('task') ? 'TASK' : 'PREFERENCE';
}

// Each signed command has a separate staff grant in CUP. Team membership is server-owned.
export async function customerTeam(
  db: PoolClient,
  scope: Scope,
  c: Command,
  fresh: () => Promise<boolean>,
) {
  const { tenant, station, staff, correlation } = scope;
  const base = [tenant, station];
  const member = async () =>
    (
      await db.query<Member>(
        `select team_id,alias from integration.customer_team_members where tenant_id=$1 and station_id=$2 and staff=$3 and active`,
        [...base, staff],
      )
    ).rows[0];
  const actor = await member();
  if (!actor) return denied;
  const linked = async () =>
    c.action === 'taskQueue' ||
    !!(
      await db.query(
        `select 1 from integration.customer_links l join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id
 where l.tenant_id=$1 and l.station_id=$2 and l.user_id=$3 and l.source_id=$4 and l.state='LINKED' and u.status='ACTIVE'`,
        [...base, c.id, c.source],
      )
    ).rowCount;
  if (!(await linked())) return denied;
  const current = async () =>
    (await fresh()) && (await member())?.team_id === actor.team_id && (await linked());
  const kind = kindOf(c.action);
  if (!('commandKey' in c)) {
    if (
      (c.action === 'notes' && c.item && c.query) ||
      (c.action === 'preferences' && c.includeQuotes)
    )
      return denied;
    const queue = c.action === 'taskQueue';
    const item = 'item' in c ? c.item : null;
    const offset = c.offset ?? 0;
    if (!(await current())) return denied;
    // Select the latest revision BEFORE searching. Edits cannot leave stale search hits.
    const rows = await db.query(
      `with visible as (
 select h.*, l.source_id
 from integration.customer_team_history h
 join lateral (select k.source_id from integration.customer_links k join identity.users u on u.tenant_id=k.tenant_id and u.id=k.user_id
 where k.tenant_id=h.tenant_id and k.station_id=h.station_id and k.user_id=h.user_id and k.state='LINKED' and u.status='ACTIVE'
 order by k.source_id limit 1) l on true
 where h.tenant_id=$1 and h.station_id=$2 and h.kind=$3 and (h.team_id=$4 or h.visibility='STATION')
 and exists (select 1 from integration.customer_team_members a where a.tenant_id=h.tenant_id and a.station_id=h.station_id
 and a.staff=$10 and a.team_id=$4 and a.active)
 and ($5::uuid is null or (h.user_id=$5 and exists (select 1 from integration.customer_links k where k.tenant_id=h.tenant_id
 and k.station_id=h.station_id and k.user_id=h.user_id and k.source_id=$11 and k.state='LINKED'))) and ($6::uuid is null or h.item_id=$6)
 and ($6 is not null or h.kind='PREFERENCE' or not exists(select 1 from integration.customer_team_history n
 where n.tenant_id=h.tenant_id and n.station_id=h.station_id and n.item_id=h.item_id and n.version>h.version)))
 select h.item_id as item,h.version,h.changed_at as at,h.reason,h.author,h.category,case when $12::boolean then (select j.payload->'quote'->>'ref' from integration.customer_journey_visible j
 where j.tenant_id=h.tenant_id and j.station_id=h.station_id and j.user_id=h.user_id and j.kind='RIGHT'
 and j.operation_id::text=h.reference) end as ref,
 h.visibility,h.body,h.pin_until as pin,h.assignee,h.due_at as due,h.priority,h.state,h.language,h.address,
 h.source_id as source, m.alias as actor,
 (h.state not in ('CANCELLED','DONE') and h.due_at<now()) as overdue
 from visible h join integration.customer_team_members m on m.tenant_id=h.tenant_id and m.station_id=h.station_id and m.staff=h.actor
 where ($7::text is null or strpos(lower(h.body),lower($7))>0)
 and (not $8::boolean or h.state not in ('CANCELLED','DONE'))
 order by (case when $6 is not null or h.kind='PREFERENCE' then h.version end) desc,
 coalesce(h.pin_until>now(),false) desc, overdue desc nulls last,h.priority,h.due_at,h.changed_at desc,h.item_id
 limit 21 offset $9`,
      [
        ...base,
        kind,
        actor.team_id,
        queue ? null : c.id,
        item ?? null,
        c.action === 'notes' ? (c.query ?? null) : null,
        queue,
        offset,
        staff,
        queue ? null : c.source,
        !!c.includeQuotes,
      ],
    );
    const members =
      c.action === 'tasks'
        ? (
            await db.query<{ alias: string }>(
              'select alias from integration.customer_team_members where tenant_id=$1 and station_id=$2 and team_id=$3 and active order by alias limit 100',
              [...base, actor.team_id],
            )
          ).rows.map((x) => x.alias)
        : [];
    // Resolve every returned source against the original subject again, including queue entries.
    // Avoid returning the old text if erasure finished while this page was being assembled.
    const shown = rows.rows.slice(0, 20) as {
      item: string;
      source: string;
      version: number;
      body: string | null;
    }[];
    const valid = await db.query(
      `select 1 from unnest($3::uuid[],$4::uuid[],$5::integer[],$6::boolean[]) r(item,source,version,has_body)
       join integration.customer_team_history h on h.tenant_id=$1 and h.station_id=$2 and h.item_id=r.item and h.version=r.version
       join integration.customer_links l on l.tenant_id=h.tenant_id and l.station_id=h.station_id and l.source_id=r.source
         and l.user_id=h.user_id and l.state='LINKED'
       join identity.users u on u.tenant_id=l.tenant_id and u.id=l.user_id and u.status='ACTIVE'
       where (h.body is not null)=r.has_body`,
      [
        ...base,
        shown.map((r) => r.item),
        shown.map((r) => r.source),
        shown.map((r) => r.version),
        shown.map((r) => r.body !== null),
      ],
    );
    if (
      valid.rowCount !== shown.length ||
      (await member())?.team_id !== actor.team_id ||
      !(await linked())
    )
      return denied;
    return {
      ok: true as const,
      data: {
        items: shown,
        members,
        next: rows.rows.length > 20 ? offset + 20 : null,
      },
    };
  }

  const team = actor.team_id;
  const digest = createHash('sha256')
    .update(JSON.stringify([tenant, station, staff, team, c]))
    .digest('hex');
  await db.query("set local lock_timeout='2s'");
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,5))', [
    tenant + staff + c.commandKey,
  ]);
  const prior = (
    await db.query<{ fingerprint: string; item_id: string; version: number }>(
      'select fingerprint,item_id,version from integration.customer_team_history where tenant_id=$1 and actor=$2 and command_key=$3',
      [tenant, staff, c.commandKey],
    )
  ).rows[0];
  if (prior) {
    if (!(await current())) return denied;
    return prior.fingerprint === digest
      ? {
          ok: true as const,
          replay: true as const,
          data: { item: prior.item_id, version: prior.version },
        }
      : conflict;
  }
  const item = 'item' in c ? c.item : kind === 'PREFERENCE' ? c.id : randomUUID();
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,6))', [tenant + station + item]);
  const old = (
    await db.query<Row>(
      `select item_id,version,kind,team_id,visibility,author,category,reference,state,due_at,priority
 from integration.customer_team_history where tenant_id=$1 and station_id=$2 and user_id=$3 and item_id=$4
 and (team_id=$5 or visibility='STATION') order by version desc limit 1`,
      [...base, c.id, item, team],
    )
  ).rows[0];
  if ((old && old.kind !== kind) || ('item' in c && !old)) return denied;
  if ((old?.version ?? 0) !== ('version' in c ? c.version : 0))
    return (await current()) ? conflict : denied;
  if (
    old &&
    (
      await db.query(
        'select 1 from integration.customer_team_history where tenant_id=$1 and station_id=$2 and item_id=$3 and reason=$4',
        [...base, item, 'noteErase'],
      )
    ).rowCount
  )
    return denied;
  if (c.action === 'taskAssign' && (old?.state === 'DONE' || old?.state === 'CANCELLED'))
    return denied;
  if (c.action === 'taskMove' && !moves[String(old?.state) + ':' + c.state]?.includes(c.reason))
    return denied;
  if ('pin' in c && c.pin && Date.parse(c.pin) <= Date.now()) return denied;
  if (c.action === 'taskAdd' && Date.parse(c.due) <= Date.now()) return denied;
  let reference = old?.reference ?? null;
  if ('ref' in c && c.ref) {
    const found = await db.query<{ operation_id: string }>(
      `select operation_id from integration.customer_journey_visible
 where tenant_id=$1 and station_id=$2 and user_id=$3 and kind='RIGHT' and payload->'quote'->>'ref'=$4 limit 2`,
      [...base, c.id, c.ref],
    );
    if (found.rowCount !== 1 || !found.rows[0]?.operation_id) return denied;
    reference = found.rows[0].operation_id;
  }
  const assigned = 'assignee' in c ? c.assignee : null;
  const assignable = async () =>
    !assigned ||
    !!(
      await db.query(
        'select 1 from integration.customer_team_members where tenant_id=$1 and station_id=$2 and team_id=$3 and alias=$4 and active',
        [...base, team, assigned],
      )
    ).rowCount;
  if (!(await assignable())) return denied;
  const next = (old?.version ?? 0) + 1;
  const reason = 'reason' in c ? c.reason : c.action;
  await db.query('savepoint team_write');
  if (c.action === 'noteErase')
    await db.query(
      `update integration.customer_team_history set body=null where tenant_id=$1 and station_id=$2 and user_id=$3 and item_id=$4 and kind='NOTE'`,
      [...base, c.id, item],
    );
  await db.query(
    `insert into integration.customer_team_history(tenant_id,station_id,user_id,item_id,version,kind,team_id,visibility,
 author,actor,command_key,fingerprint,reason,category,reference,body,pin_until,assignee,due_at,priority,state,language,address)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
 coalesce($18,(select assignee from integration.customer_team_history where tenant_id=$1 and station_id=$2 and item_id=$4 and version=$5-1)),
 $19,$20,$21,$22,$23)`,
    [
      ...base,
      c.id,
      item,
      next,
      kind,
      old?.team_id ?? team,
      c.action === 'noteAdd'
        ? c.visibility
        : (old?.visibility ?? (kind === 'TASK' ? 'TEAM' : 'STATION')),
      old?.author ?? actor.alias,
      staff,
      c.commandKey,
      digest,
      reason,
      'category' in c ? c.category : (old?.category ?? null),
      reference,
      'body' in c ? c.body : null,
      'pin' in c ? c.pin : null,
      assigned,
      c.action === 'taskAdd' ? c.due : (old?.due_at ?? null),
      c.action === 'taskAdd' ? c.priority : (old?.priority ?? null),
      c.action === 'taskAdd' ? 'NEW' : c.action === 'taskMove' ? c.state : (old?.state ?? null),
      c.action === 'preferenceEdit' ? c.language : null,
      c.action === 'preferenceEdit' ? c.address : null,
    ],
  );
  const event = { item, version: next };
  await db.query(
    `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values ($1,'customer.team.changed.v1',$2,$3,$4)`,
    [tenant, item, correlation, { ...event, station, kind }],
  );
  await db.query(
    `insert into audit.audit_log(tenant_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values ($1,'customer.team.changed','customer_work',$2,'success',$3,$4)`,
    [tenant, item, correlation, { ...event, station, staff, reason, previous: next - 1 }],
  );
  if (!(await current()) || !(await assignable())) {
    await db.query('rollback to savepoint team_write');
    return denied;
  }
  return { ok: true as const, data: event };
}
