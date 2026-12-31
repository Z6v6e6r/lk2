import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { command, id, requireSale } from '../local-orders/order.js';
import { gameSaleVersion as version } from '../local-payments/seller-profile.js';
import { bindDaySubject, type Current } from '../open-day/host.js';
import type { OpenOptions, Principal } from '../open-seats/contract.js';
import { inStore, type Store } from '../open-seats/store.js';

const selection = z.strictObject({ contactId: id, version });
const event = 'game_sale.profile_review_opened';
type Action = 'inspect' | 'read' | 'list';
type Allows = (
  principal: Readonly<Principal>,
  action: Action,
  resourceId: string,
) => Promise<boolean>;
type Row = { id: string };
function receipt(taskId: string) {
  return { taskId: id.parse(taskId), state: 'open', reason: 'ambiguous_profile' } as const;
}

// Only the selected, immutable contact and its version come from the trusted
// intake. Never take a candidate list or a normalized address from the caller.
async function findPair(db: Store, input: z.infer<typeof selection>) {
  const rows = await db.db.query<{ contactId: string; userId: string; eligible: boolean }>(
    `
 select peer.id "contactId",peer.user_id "userId",
    (peer.source_kind='LOCAL' and u.status='ACTIVE' and exists(
       select 1 from profile.user_summaries s where s.tenant_id=peer.tenant_id and s.user_id=peer.user_id
    )) eligible
 from profile.contacts c
 join profile.contacts peer on peer.tenant_id=c.tenant_id and peer.type=c.type and peer.normalized_value=c.normalized_value
 join identity.users u on u.tenant_id=peer.tenant_id and u.id=peer.user_id
 where c.tenant_id=$1 and c.id=$2 and c.version=$3 and c.source_kind='LOCAL'
 order by peer.user_id limit 3 for share of c,peer,u`,
    [db.tenant, input.contactId, input.version],
  );
  const [first, second] = rows.rows;
  requireSale(
    first &&
      rows.rows.length <= 2 &&
      rows.rows.every((r) => r.eligible === true) &&
      rows.rows.some((r) => r.contactId === input.contactId),
    'FORBIDDEN',
  );
  if (!second) return null;
  requireSale(first.userId < second.userId);
  return [first.userId, second.userId] as const;
}

async function taskForPair(db: Store, pair: readonly [string, string]) {
  const { tenantId, actorId, stationId } = db.actor;
  const taskId = uid();
  const inserted = await db.db.query<Row>(
    `
 insert into games.profile_review_tasks(tenant_id,station_id,id,first_user_id,second_user_id)
 values($1,$2,$3,$4,$5) on conflict (tenant_id,station_id,first_user_id,second_user_id) do nothing returning id`,
    [tenantId, stationId, taskId, ...pair],
  );
  if (inserted.rowCount === 0) {
    // Separate statement at READ COMMITTED observes the other committed writer.
    const existing = await db.db.query<Row>(
      `
 select id from games.profile_review_tasks where tenant_id=$1 and station_id=$2 and first_user_id=$3 and second_user_id=$4`,
      [tenantId, stationId, ...pair],
    );
    const prior = existing.rows[0];
    requireSale(prior && existing.rows.length === 1);
    return prior.id;
  }
  requireSale(inserted.rowCount === 1 && inserted.rows[0]?.id === taskId);
  const correlationId = uid();
  const fact = { schemaVersion: 1, stationId, ...receipt(taskId) };
  await db.one(
    `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,$3,$4,'profile_review_task',$5,'success',$6,$7)`,
    [tenantId, uid(), actorId, event, taskId, correlationId, fact],
  );
  await db.one(
    `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
 values($1,$2,$3,$4,$5,$6)`,
    [tenantId, uid(), event, taskId, correlationId, fact],
  );
  return taskId;
}

// Server-only synthetic station adapter. Roster access alone does not grant
// a contact lookup. The server independently scopes each resource and action.
export async function bindProfileReview(
  options: OpenOptions,
  request: FastifyRequest,
  session: Current,
  allows: Allows,
) {
  const { subject, current } = await bindDaySubject(
    options,
    request,
    session,
    'game_sales.roster.read',
  );
  const { tenantId, stationId, actorId } = subject;
  async function run<T>(action: Action, resourceId: string, work: (db: Store) => Promise<T>) {
    const check = async () => {
      await current();
      requireSale(
        typeof allows === 'function' && (await allows(subject, action, resourceId)) === true,
        'FORBIDDEN',
      );
      await current();
    };
    await check();
    const result = await inStore(options, subject, async (db) => {
      await db.active();
      await db.db.query("select set_config('app.review_station_id',$1,true)", [stationId]);
      const enabled = await db.db.query(
        `select 1 from games.sale_profiles
 where tenant_id=$1 and station_id=$2 and environment='test' and channel='lk2_web'
 and revoked_at is null and valid_from<=clock_timestamp() and valid_until>clock_timestamp() limit 1 for share`,
        [tenantId, stationId],
      );
      requireSale(enabled.rowCount === 1, 'FORBIDDEN');
      const value = await work(db);
      await check();
      return value;
    });
    await check();
    return result;
  }

  async function inspect(value: unknown, key: string) {
    const parsed = selection.safeParse(value);
    requireSale(parsed.success);
    const input = parsed.data;
    const cmd = command('profile.review', key, [stationId, input.contactId, input.version]);
    return run('inspect', input.contactId, async (db) => {
      await db.db.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
        [tenantId, actorId, cmd.operation, cmd.keyDigest].join('/'),
      ]);
      const prior = await db.db.query<{ digest: string; taskId: string | null }>(
        `
 select payload_digest digest,task_id "taskId" from games.profile_review_commands
 where tenant_id=$1 and station_id=$2 and actor_id=$3 and key_digest=$4`,
        [tenantId, stationId, actorId, cmd.keyDigest],
      );
      const saved = prior.rows[0];
      if (saved) {
        requireSale(prior.rows.length === 1 && saved.digest === cmd.payloadDigest);
        return saved.taskId === null ? null : receipt(saved.taskId);
      }
      const pair = await findPair(db, input);
      const taskId = pair ? await taskForPair(db, pair) : null;
      await db.one(
        `insert into games.profile_review_commands
 (tenant_id,station_id,actor_id,key_digest,payload_digest,task_id) values($1,$2,$3,$4,$5,$6)
 on conflict (tenant_id,actor_id,key_digest) do nothing`,
        [tenantId, stationId, actorId, cmd.keyDigest, cmd.payloadDigest, taskId],
      );
      return taskId === null ? null : receipt(taskId);
    });
  }
  async function read(taskId: string) {
    const target = id.safeParse(taskId);
    requireSale(target.success, 'FORBIDDEN');
    return run('read', target.data, async (db) => {
      const result = await db.db.query<Row>(
        `
 select id from games.profile_review_tasks where tenant_id=$1 and station_id=$2 and id=$3`,
        [tenantId, stationId, target.data],
      );
      requireSale(result.rows.length === 1 && result.rows[0]?.id === target.data, 'FORBIDDEN');
      return receipt(target.data);
    });
  }
  async function list() {
    return run('list', stationId, async (db) => {
      const result = await db.db.query<Row>(
        `
 select id from games.profile_review_tasks where tenant_id=$1 and station_id=$2 order by id limit 101`,
        [tenantId, stationId],
      );
      requireSale(result.rows.length <= 100);
      return {
        tenantId,
        stationId,
        actorId,
        complete: true as const,
        items: result.rows.map((row) => receipt(row.id)),
      };
    });
  }
  return { inspect, read, list };
}
