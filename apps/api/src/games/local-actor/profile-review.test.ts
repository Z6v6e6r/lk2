import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { scenario } from '../share-settlement/scenario.test-fixture.js';
import type { OpenOptions } from '../open-seats/contract.js';
import { bindProfileReview } from './profile-review.js';

// Query transcripts only. Real RLS, unique constraints and races run in the stand.
function fixture() {
  const source = scenario();
  const { tenantId, stationId } = source.tx.book.binding;
  const actorId = uid();
  const subject = { tenantId, actorId, stationId, tenantKey: 'sandbox' };
  const grant = {
    ...subject,
    permission: 'game_sales.roster.read' as const,
    grantId: uid(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const request = {} as FastifyRequest;
  const records = [uid(), uid()]
    .sort()
    .map((userId) => ({ userId, contactId: uid(), eligible: true }));
  const calls: { sql: string; args: unknown[] }[] = [];
  const commands = new Map<unknown, { digest: unknown; taskId: unknown }>();
  const tasks: { id: unknown }[] = [];
  const state = {
    active: true,
    allowed: true,
    station: true,
    throwOnOutbox: false,
    revokedAtWrite: false,
    otherStationKey: false,
  };
  const query = (sql: string, args: unknown[] = []) => {
    calls.push({ sql, args });
    const rows = (...values: unknown[]) =>
      Promise.resolve({ rows: values, rowCount: values.length });
    expect(sql).not.toMatch(
      /sale_orders|open_share_orders|sale_documents|update identity|update profile|delete from/i,
    );
    if (sql.includes("set_config('app.review_station_id'")) expect(args).toEqual([stationId]);
    if (sql.includes('from games.sale_profiles')) {
      expect(args).toEqual([tenantId, stationId]);
      expect(sql).not.toMatch(/\bstate\b/i);
      expect(sql).toContain("environment='test' and channel='lk2_web'");
      expect(sql).toContain('revoked_at is null');
      expect(sql).toContain('valid_from<=clock_timestamp() and valid_until>clock_timestamp()');
      return state.station ? rows({}) : rows();
    }
    if (sql.includes('from games.profile_review_commands')) {
      expect(args.slice(0, 3)).toEqual([tenantId, stationId, actorId]);
      const row = commands.get(args[3]);
      return row ? rows(row) : rows();
    }
    if (sql.includes('from profile.contacts c')) {
      expect(sql).toContain('peer.normalized_value=c.normalized_value');
      expect(sql).toContain('peer.tenant_id=c.tenant_id');
      expect(sql).toContain('peer.type=c.type');
      expect(sql).toContain('order by peer.user_id limit 3 for share');
      return args[0] === tenantId && args[2] === 1 && records.some((c) => c.contactId === args[1])
        ? rows(...records)
        : rows();
    }
    if (sql.includes('insert into games.profile_review_tasks')) {
      expect(args.slice(0, 2)).toEqual([tenantId, stationId]);
      expect(args.slice(3)).toEqual(records.map((c) => c.userId));
      expect(sql).toContain(
        'on conflict (tenant_id,station_id,first_user_id,second_user_id) do nothing',
      );
      if (tasks.length) return rows();
      const task = { id: args[2] };
      tasks.push(task);
      return rows(task);
    }
    if (sql.includes('select id from games.profile_review_tasks')) {
      expect(args.slice(0, 2)).toEqual([tenantId, stationId]);
      return rows(...tasks.filter((t) => !sql.includes('and id=$3') || t.id === args[2]));
    }
    if (sql.includes('insert into audit.outbox_events') && state.throwOnOutbox)
      throw Error('offline');
    if (sql.includes('insert into games.profile_review_commands')) {
      expect(args.slice(0, 3)).toEqual([tenantId, stationId, actorId]);
      expect(sql).toContain('on conflict (tenant_id,actor_id,key_digest) do nothing');
      if (state.otherStationKey) return rows();
      commands.set(args[3], { digest: args[4], taskId: args[5] });
      if (state.revokedAtWrite) state.allowed = false;
    }
    return rows({});
  };
  const options: OpenOptions = {
    environment: 'local',
    pool: { connect: () => Promise.resolve({ query, release: () => {} }) } as unknown as Pool,
    port: source.seat(1).source.port,
    authorize: (req, scope) =>
      Promise.resolve(
        state.active && req === request && scope === 'game_sales.roster.read'
          ? { ...subject }
          : null,
      ),
    authorizeWorker: () => Promise.resolve(false),
    canReadCreation: () => Promise.resolve(false),
    canReadInvite: () => Promise.resolve(false),
    verifiedContact: () => Promise.resolve(null),
    sellerName: 'Synthetic',
    admit: () => false,
    benefit: () => ({ state: 'none' }),
  };
  const bind = () =>
    bindProfileReview(
      options,
      request,
      () => Promise.resolve({ ...grant }),
      (p, action, id) =>
        Promise.resolve(
          state.allowed &&
            p.stationId === stationId &&
            p.tenantId === tenantId &&
            p.actorId === actorId &&
            (action === 'list' ? id === stationId : action === 'inspect' || action === 'read'),
        ),
    );
  const a = { contactId: records[0]!.contactId, version: 1 },
    b = { contactId: records[1]!.contactId, version: 1 };
  return { a, b, subject, grant, state, options, bind, calls, records, tasks, commands };
}

describe('SC-01 profile ambiguity in the test station', () => {
  it('keeps one case, one audit and one outbox event across both contacts and lost replies', async () => {
    const f = fixture(),
      host = await f.bind(),
      key = uid();
    const first = await host.inspect(f.a, key);
    expect(typeof first?.taskId).toBe('string');
    expect(first).toEqual({
      taskId: first!.taskId,
      state: 'open',
      reason: 'ambiguous_profile',
    });
    expect(await host.inspect(f.a, key)).toEqual(first);
    expect(await host.inspect(f.b, uid())).toEqual(first);
    expect(await host.read(first!.taskId)).toEqual(first);
    const { tenantId, stationId, actorId } = f.subject;
    expect(await host.list()).toEqual({
      tenantId,
      stationId,
      actorId,
      complete: true,
      items: [first],
    });
    expect(f.commands.size).toBe(2);
    expect(f.tasks).toHaveLength(1);
    expect(f.calls.filter((c) => c.sql.includes('from profile.contacts c'))).toHaveLength(2);
    for (const table of ['audit.audit_log', 'audit.outbox_events']) {
      const emitted = f.calls.filter((c) => c.sql.includes('insert into ' + table));
      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.args.at(-1)).toEqual({ schemaVersion: 1, stationId, ...first });
      for (const row of f.records)
        for (const id of [row.contactId, row.userId, key])
          expect(JSON.stringify(emitted)).not.toContain(id);
    }
    await expect(host.inspect(f.b, key)).rejects.toThrow('SALE_VERSION_CONFLICT');
    await expect(host.read(uid())).rejects.toThrow('FORBIDDEN');
  });
  it('preserves a completed single match and rechecks under a fresh key', async () => {
    const f = fixture(),
      host = await f.bind(),
      key = uid(),
      second = f.records.pop()!;
    expect(await host.inspect(f.a, key)).toBeNull();
    f.records.push(second);
    expect(await host.inspect(f.a, key)).toBeNull();
    expect((await host.list()).items).toEqual([]);
    expect(await host.inspect(f.a, uid())).not.toBeNull();
  });
  it('rejects unknown, stale, ineligible, overbroad or caller-supplied candidates', async () => {
    const f = fixture(),
      host = await f.bind();
    for (const input of [
      { ...f.a, version: 2 },
      { contactId: uid(), version: 1 },
      { ...f.a, userId: uid() },
      { ...f.a, normalizedValue: 'invalid' },
    ]) {
      await expect(host.inspect(input, uid())).rejects.toThrow();
    }
    f.records[1]!.eligible = false;
    await expect(host.inspect(f.a, uid())).rejects.toThrow('FORBIDDEN');
    f.records[1]!.eligible = true;
    f.records.push({ userId: uid(), contactId: uid(), eligible: true });
    await expect(host.inspect(f.a, uid())).rejects.toThrow('FORBIDDEN');
    expect(f.tasks).toHaveLength(0);
    expect(f.commands.size).toBe(0);
  });
  it('requires an independent resource grant, live session and exact station for all operations', async () => {
    const f = fixture(),
      host = await f.bind();
    f.state.allowed = false;
    await expect(host.inspect(f.a, uid())).rejects.toThrow('FORBIDDEN');
    await expect(host.read(uid())).rejects.toThrow('FORBIDDEN');
    await expect(host.list()).rejects.toThrow('FORBIDDEN');
    expect(f.calls).toHaveLength(0);
    f.state.allowed = true;
    f.state.station = false;
    await expect(host.inspect(f.a, uid())).rejects.toThrow('FORBIDDEN');
    f.state.station = true;
    f.grant.grantId = uid();
    await expect(host.list()).rejects.toThrow('FORBIDDEN');
    f.grant.stationId = uid();
    await expect(f.bind()).rejects.toThrow('FORBIDDEN');
    f.grant.stationId = f.subject.stationId;
    f.grant.expiresAt = new Date(0).toISOString();
    await expect(f.bind()).rejects.toThrow('FORBIDDEN');
    f.options.environment = 'production' as 'ci';
    await expect(f.bind()).rejects.toThrow('TEST_ONLY');
    expect(f.commands.size).toBe(0);
  });
  it('rejects a key hidden by another station via a stable conflict and rolls back', async () => {
    const f = fixture(),
      host = await f.bind();
    f.state.otherStationKey = true;
    await expect(host.inspect(f.a, uid())).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(f.commands.size).toBe(0);
    expect(f.calls.at(-1)?.sql).toBe('rollback');
    expect(f.calls.some((c) => c.sql === 'commit')).toBe(false);
  });
  it('rolls back on outbox failure or access revocation before commit', async () => {
    for (const failure of ['throwOnOutbox', 'revokedAtWrite'] as const) {
      const f = fixture(),
        host = await f.bind();
      f.state[failure] = true;
      await expect(host.inspect(f.a, uid())).rejects.toThrow();
      expect(f.calls.at(-1)?.sql).toBe('rollback');
      expect(f.calls.some((c) => c.sql === 'commit')).toBe(false);
    }
  });
  it('fails closed on an incomplete shift list', async () => {
    const f = fixture(),
      host = await f.bind();
    for (let i = 0; i < 101; i++) f.tasks.push({ id: uid() });
    await expect(host.list()).rejects.toThrow();
  });
});
