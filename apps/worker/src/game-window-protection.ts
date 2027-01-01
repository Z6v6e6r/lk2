import { randomUUID, createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@phub/database';
import type {
  BreakBinding,
  ProtectedWindow,
  ProtectionFinding,
  VivaProtectionReader,
} from '@phub/viva-adapter';

import { coverage } from './game-window-coverage.js';
import { releaseHistory } from '../../../packages/database/src/local-court-release.js';

const id = z.uuid();
const version = z.int().min(1).max(2147483647);
const timestamp = z.iso
  .datetime({ offset: true })
  .refine((v) => Number.isFinite(Date.parse(v)) && !/\.\d{3}\d*[1-9]/.test(v));
const wholeSeconds = timestamp.refine((v) => !/\.\d*[1-9]/.test(v));
const targetSchema = z
  .strictObject({
    tenantId: id,
    stationId: id,
    courtId: id,
    intervalId: id,
    poolVersion: version,
    mappingVersion: version,
    startsAt: wholeSeconds,
    endsAt: wholeSeconds,
  })
  .refine((t) => Date.parse(t.startsAt) < Date.parse(t.endsAt));
const assignment = z.strictObject({
  actorId: id,
  tenantId: id,
  stationId: id,
  grant: z.literal('game_sales.protection.reconcile'),
  expiresAt: timestamp,
  correlationId: id,
});
const channels = z.strictObject({
  window: targetSchema,
  evidenceId: id,
  observedAt: timestamp,
  validUntil: timestamp,
  lk1: z.literal('EXCLUDED'),
  lunda: z.literal('EXCLUDED'),
  desk: z.literal('EXCLUDED'),
  other: z.literal('EXCLUDED'),
});
const check = z.strictObject({
  window: targetSchema,
  expectedVersion: z.int().min(0).max(2147483646),
  evidenceId: id,
  protectionMode: z.literal('PREBLOCKED'),
});
type Check = z.infer<typeof check>;
type Assignment = z.infer<typeof assignment>;
type Decision = { state: ProtectionFinding; validUntil: Date; verifiedAt: Date };
const MAX_AGE = 300000;
function ensure(x: unknown, reason = 'PROTECTION_CONFLICT'): asserts x {
  if (!x) throw new Error(reason);
}
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function authorize(scope: Assignment, w: ProtectedWindow, now: number) {
  ensure(
    scope.tenantId === w.tenantId &&
      scope.stationId === w.stationId &&
      Date.parse(scope.expiresAt) > now,
    'PROTECTION_FORBIDDEN',
  );
}

// A break alone is never sufficient. Only the server's independent proof for the
// same tenant, resource versions, interval and all other channels can permit sale.
export async function inspectSaleWindow(
  request: Check,
  scope: Assignment,
  binding: BreakBinding,
  exclusions: unknown,
  source: Pick<VivaProtectionReader, 'observe'>,
  clock: () => number = Date.now,
): Promise<Decision> {
  const s = assignment.parse(scope),
    c = check.parse(request),
    w = c.window,
    now = clock();
  authorize(s, w, now);
  const proof = channels.safeParse(exclusions);
  let state: ProtectionFinding = 'UNKNOWN';
  let expiry = now + 1000;
  if (
    proof.success &&
    proof.data.evidenceId === c.evidenceId &&
    digest(proof.data.window) === digest(w)
  ) {
    const at = Date.parse(proof.data.observedAt);
    expiry = Math.min(at + MAX_AGE, Date.parse(proof.data.validUntil), Date.parse(w.startsAt));
    if (at <= now && expiry > now) {
      try {
        state = await source.observe(w, binding);
      } catch {
        state = 'UNKNOWN';
      }
    }
  }
  const end = clock();
  authorize(s, w, end);
  if (end < now || end >= expiry || !['VERIFIED', 'CONFLICT', 'LOST', 'UNKNOWN'].includes(state))
    state = 'UNKNOWN';
  return {
    state,
    verifiedAt: new Date(end),
    validUntil: new Date(state === 'VERIFIED' ? expiry : end + 1000),
  };
}

// Internal polling job only. No timer is installed in main. Network reads are
// outside the transaction. An outdated observation must never supersede a newer one.
export async function reconcileSaleWindow(
  pool: Pool,
  scope: Assignment,
  request: Check,
  binding: BreakBinding,
  exclusions: unknown,
  reader: Pick<VivaProtectionReader, 'observe'>,
  // Supplied by the server's schedule owner. The catalog interval is immutable.
  turnoverMinutes = 0,
) {
  const s = assignment.parse(scope),
    c = check.parse(request),
    w = c.window;
  authorize(s, w, Date.now());
  // The scheduler allocates a fresh evidenceId per poll. A retry resolves the
  // original command and never reuses a positive receipt as a new decision.
  const pinned = structuredClone(binding);
  const proof = structuredClone(exclusions);
  const key = digest([w.tenantId, w.intervalId, c.evidenceId]);
  const bufferMinutes = z.int().min(0).max(1440).parse(turnoverMinutes);
  const extended =
    bufferMinutes === 0
      ? w
      : targetSchema.parse({
          ...w,
          endsAt: new Date(Date.parse(w.endsAt) + bufferMinutes * 60000).toISOString(),
        });
  const observed = { ...c, window: extended };
  // Keep the original signature for previously recorded unbuffered polls.
  const signature = digest([
    s.actorId,
    c,
    pinned,
    proof,
    ...(bufferMinutes ? [bufferMinutes] : []),
  ]);
  const prior = async (db: PoolClient) => {
    const replay = await db.query<{ revision: number; payload_digest: string }>(
      `select c.aggregate_version revision,c.payload_digest from games.sale_commands c
 where c.tenant_id=$1 and c.operation='reconcileSaleProtection' and c.aggregate_id=$2 and c.key_digest=$3`,
      [w.tenantId, w.intervalId, key],
    );
    if (!replay.rowCount) return;
    const old = replay.rows[0];
    ensure(replay.rowCount === 1 && old && old.payload_digest === signature);
    authorize(s, w, Date.now());
    return { intervalId: w.intervalId, version: old.revision };
  };
  const cached = await withTenantTransaction(pool, w.tenantId, prior, 'read-snapshot');
  if (cached) return cached;
  const detail = coverage(observed, proof, Date.now());
  // Read before network I/O and compare again under the same court lock as
  // release/hold. Never carry a positive result across a concurrent release.
  const history = async (db: PoolClient) => {
    const { rows } = await db.query<{ fingerprint: string | null; fresh: boolean }>(
      `select h.fingerprint, (h.releases=0 or (h.consistent and h.fingerprint is not null and h.last_release < $5::timestamptz)) as fresh
       from games.sale_intervals i cross join (select $10::int as minutes) span ${releaseHistory}
       where i.tenant_id=$1 and i.id=$2 and i.court_id=$3 and i.station_id=$4
       and i.starts_at=$6 and i.ends_at=$7 and i.pool_version=$8 and i.mapping_version=$9 and i.archived_at is null`,
      [
        w.tenantId,
        w.intervalId,
        w.courtId,
        w.stationId,
        detail?.observedAt,
        w.startsAt,
        w.endsAt,
        w.poolVersion,
        w.mappingVersion,
        bufferMinutes,
      ],
    );
    return rows[0]?.fresh === true ? rows[0].fingerprint : undefined;
  };
  const before = detail
    ? await withTenantTransaction(pool, w.tenantId, history, 'read-snapshot')
    : undefined;
  const exclusionsForRead =
    Array.isArray(proof) || bufferMinutes > 0
      ? detail && before !== undefined
        ? {
            window: extended,
            evidenceId: c.evidenceId,
            observedAt: detail.observedAt,
            validUntil: detail.validUntil,
            lk1: 'EXCLUDED',
            lunda: 'EXCLUDED',
            desk: 'EXCLUDED',
            other: 'EXCLUDED',
          }
        : null
      : proof;
  const result = await inspectSaleWindow(observed, s, pinned, exclusionsForRead, reader);
  return withTenantTransaction(pool, w.tenantId, async (db) => {
    await db.query("set local lock_timeout='3s'");
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,1))', [
      (w.tenantId + ':' + w.courtId).toLowerCase(),
    ]);
    const interval = await db.query(
      `select i.id from games.sale_intervals i join games.sale_resources r
 on r.tenant_id=i.tenant_id and r.court_id=i.court_id and r.station_id=i.station_id and r.mapping_version=i.mapping_version
 where i.tenant_id=$1 and i.id=$2 and i.court_id=$3 and i.station_id=$4 and i.starts_at=$5 and i.ends_at=$6
 and i.mapping_version=$7 and i.pool_version=$8 and i.archived_at is null and r.enabled for update of i for share of r`,
      [
        w.tenantId,
        w.intervalId,
        w.courtId,
        w.stationId,
        w.startsAt,
        w.endsAt,
        w.mappingVersion,
        w.poolVersion,
      ],
    );
    ensure(interval.rowCount === 1);
    authorize(s, w, Date.now());
    const prev = await db.query<{ revision: number; evidence_id: string }>(
      `select revision,evidence_id from games.sale_protection where tenant_id=$1 and interval_id=$2 order by revision desc limit 1 for share`,
      [w.tenantId, w.intervalId],
    );
    const raced = await prior(db);
    if (raced) return raced;
    ensure((prev.rows[0]?.revision ?? 0) === c.expectedVersion);
    if (detail && result.state === 'VERIFIED') {
      ensure(before !== undefined && before === (await history(db)), 'PROTECTION_STALE');
    }
    authorize(s, w, Date.now());
    const revision = c.expectedVersion + 1;
    const inserted = await db.query(
      `insert into games.sale_protection(tenant_id,interval_id,revision,evidence_id,mode,state,verified_at,valid_until)
 select $1,$2,$3,$4,'PREBLOCKED',$5,$6,$7
 where $5::text<>'VERIFIED' or ($6::timestamptz<=clock_timestamp() and $7::timestamptz>clock_timestamp())`,
      [
        w.tenantId,
        w.intervalId,
        revision,
        c.evidenceId,
        result.state,
        result.verifiedAt,
        result.validUntil,
      ],
    );
    ensure(inserted.rowCount === 1, 'PROTECTION_STALE');
    const commandId = randomUUID(),
      eventId = randomUUID();
    const receipt = { intervalId: w.intervalId, version: revision };
    await db.query(
      `insert into games.sale_commands(tenant_id,id,actor_id,operation,key_digest,payload_digest,aggregate_id,aggregate_version,event_id)
 values($1,$2,$3,'reconcileSaleProtection',$4,$5,$6,$7,$8)`,
      [w.tenantId, commandId, s.actorId, key, signature, w.intervalId, revision, eventId],
    );
    await db.query(
      `insert into audit.audit_log(tenant_id,id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,$3,'reconcileSaleProtection','game_sale_interval',$4,'success',$5,$6)`,
      [
        w.tenantId,
        commandId,
        s.actorId,
        w.intervalId,
        s.correlationId,
        {
          ...receipt,
          state: result.state,
          evidenceId: c.evidenceId,
          ...(result.state === 'VERIFIED' && detail && before !== undefined
            ? { releaseFingerprint: before, channelsFrom: detail.observedAt, bufferMinutes }
            : {}),
        },
      ],
    );
    await db.query(
      `insert into audit.outbox_events(tenant_id,id,event_type,aggregate_id,correlation_id,payload)
 values($1,$2,'internal.capacity.protection_checked',$3,$4,$5)`,
      [
        w.tenantId,
        eventId,
        w.intervalId,
        s.correlationId,
        { ...receipt, state: result.state, evidenceId: c.evidenceId },
      ],
    );
    authorize(s, w, Date.now());
    return receipt;
  });
}
