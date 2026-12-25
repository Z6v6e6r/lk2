import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  importCustomerChunk,
  previewCustomerImport,
} from '../packages/database/src/customer-import.js';
import { withTenantTransaction } from '../packages/database/src/connection.js';
import { planLyubertsyImport, previewLyubertsy } from './customer-import-preview.js';
import { applyLyubertsyImport, type CustomerImportWriteResult } from './customer-import-write.js';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

type Fixture = {
  policy: Buffer;
  payload: Buffer;
  signature: Buffer;
  input: {
    scope: { tenant: string; station: string; batch: string };
    profiles: Array<{ clientId: string; current: string; activeCandidate: string | null }>;
  };
};

function fixture(
  scopeOverrides: { tenant?: string; station?: string; batch?: string } = {},
  options: { hold?: boolean; size?: number } = {},
): Fixture {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const issued = Date.now() - 1000;
  const scope = {
    tenant: scopeOverrides.tenant ?? randomUUID(),
    station: scopeOverrides.station ?? randomUUID(),
    cupStation: 'Lyubertsy' as const,
    account: 'club',
    studio: 'branch',
    batch: scopeOverrides.batch ?? randomUUID(),
    from: issued - 9000,
    until: issued,
  };
  const vivaPlayer = {
    origin: 'VIVA' as const,
    studio: scope.studio,
    occurred: scope.from,
    objectId: randomUUID(),
    participant: 'PLAYER' as const,
    clientId: 'client-A',
  };
  const vivaPayer = {
    origin: 'VIVA' as const,
    studio: scope.studio,
    occurred: issued - 10,
    objectId: randomUUID(),
    participant: 'PAYER' as const,
    clientId: 'client-A',
  };
  const actor = randomUUID();
  const lk1 = {
    origin: 'LK1' as const,
    studio: scope.studio,
    occurred: issued - 20,
    objectId: randomUUID(),
    participant: 'PLAYER' as const,
    actor,
  };
  const facts = [vivaPlayer, vivaPayer, lk1];
  for (let i = 3; i < (options.size ?? 3); i++)
    facts.push({ ...vivaPlayer, objectId: randomUUID() });
  const input = {
    purpose: 'customer.preview.lyubertsy.v1',
    scope,
    issued,
    expires: issued + 60000,
    facts,
    actors: [{ actor, clientId: 'client-B' }],
    profiles: [
      {
        clientId: 'client-A',
        current: options.hold ? 'GUEST' : 'ABSENT',
        activeCandidate: randomUUID(),
      },
      { clientId: 'client-B', current: 'ABSENT', activeCandidate: null as string | null },
    ],
  };
  const payload = json(input);
  return {
    policy: json({
      scope,
      verifierSpki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    }),
    payload,
    signature: sign(null, payload, privateKey),
    input,
  };
}

describe('IMP-01 import write guard', () => {
  it('reuses the signed preview screen and exposes a typed plan without changing the report', () => {
    const f = fixture();
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    expect(plan.report).toEqual(previewLyubertsy(f.policy, f.payload, f.signature));
    expect(plan.rows).toHaveLength(3);
    expect(plan.scope.batch).toBe(f.input.scope.batch);
    expect(plan.rows.map((row) => [row.provider, row.externalId, row.stationId])).toEqual([
      ['VIVA', 'client-A', f.input.scope.station],
      ['VIVA', 'client-A', f.input.scope.station],
      ['VIVA', 'client-B', f.input.scope.station],
    ]);
    const tampered = Buffer.concat([f.payload, Buffer.from(' ')]);
    expect(() => planLyubertsyImport(f.policy, tampered, f.signature)).toThrow(
      'CUSTOMER_PREVIEW_INVALID',
    );
  });

  it('requires --apply, a preview verdict, and explicit database env at the CLI boundary', () => {
    const good = fixture();
    const held = fixture({}, { hold: true });
    const base = mkdtempSync(join(tmpdir(), 'imp01-write-'));
    try {
      const files = (f: Fixture, name: string) => {
        const config = join(base, name + '.policy'),
          payload = join(base, name + '.snapshot'),
          signature = join(base, name + '.sig');
        writeFileSync(config, f.policy, { mode: 0o600 });
        writeFileSync(payload, f.payload, { mode: 0o600 });
        writeFileSync(signature, f.signature, { mode: 0o600 });
        chmodSync(config, 0o600);
        chmodSync(payload, 0o600);
        chmodSync(signature, 0o600);
        return [config, payload, signature] as const;
      };
      const [goodPolicy, goodPayload, goodSignature] = files(good, 'good');
      const [heldPolicy, heldPayload, heldSignature] = files(held, 'held');
      const run = (args: string[], env: Record<string, string> = {}) =>
        spawnSync(
          process.execPath,
          ['--import', 'tsx', 'scripts/customer-import-write.ts', ...args],
          { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env }, timeout: 15000 },
        );
      expect(run([goodPolicy, goodPayload, goodSignature])).toMatchObject({
        status: 1,
        stdout: '',
        stderr: 'CUSTOMER_WRITE_INVALID\n',
      });
      expect(run(['--apply', goodPolicy, goodPayload, goodSignature])).toMatchObject({
        status: 1,
        stdout: '',
        stderr: 'CUSTOMER_WRITE_INVALID\n',
      });
      const hold = run(['--apply', heldPolicy, heldPayload, heldSignature]);
      expect(hold).toMatchObject({ status: 2, stderr: '' });
      expect(JSON.parse(hold.stdout)).toMatchObject({ result: 'HOLD', existing: 1 });
      expect(hold.stdout).not.toContain('snapshotSha256');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

const databaseUrl =
  process.env.CUSTOMER_WRITE_TEST_DATABASE_URL ??
  (process.env.GITHUB_ACTIONS === 'true' && process.env.APP_ENV === 'ci'
    ? process.env.DATABASE_URL
    : undefined);

describe.skipIf(!databaseUrl)('IMP-01 import write with disposable PostgreSQL', () => {
  let pool: Pool;
  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function tenant(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'customer-import-write-test')",
      [id, 'ciw-' + id],
    );
    return id;
  }
  async function users(id: string, userIds: string[]) {
    for (const userId of userIds)
      await pool.query('insert into identity.users(tenant_id,id) values ($1,$2)', [id, userId]);
  }
  async function counts(id: string, station: string) {
    const result = await withTenantTransaction(pool, id, async (db) => {
      const q = async (sql: string, values: string[]) =>
        Number((await db.query<{ n: number }>(sql, values)).rows[0]!.n);
      return {
        imports: await q(
          'select count(*)::integer as n from integration.customer_imports where tenant_id=$1',
          [id],
        ),
        links: await q(
          'select count(*)::integer as n from integration.customer_links where tenant_id=$1 and station_id=$2',
          [id, station],
        ),
        facts: await q(
          'select count(*)::integer as n from integration.customer_facts where tenant_id=$1 and station_id=$2',
          [id, station],
        ),
      };
    });
    return result;
  }
  async function checkpoint(id: string, batch: string) {
    return withTenantTransaction(
      pool,
      id,
      async (db) =>
        (
          await db.query<{ nextRow: number; digest: string }>(
            'select next_row as "nextRow", digest from integration.customer_imports where tenant_id=$1 and batch_id=$2',
            [id, batch],
          )
        ).rows[0],
    );
  }

  async function withRole<T>(
    grant: boolean,
    fn: (rolePool: Pool, role: string) => Promise<T>,
  ): Promise<T> {
    const role = 'customer_write_test_' + randomUUID().replaceAll('-', '');
    const password = randomUUID();
    await pool.query(
      `create role ${role} login password '${password}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit`,
    );
    if (grant)
      await pool.query(
        `grant usage on schema integration, audit to ${role};
         grant select,insert on integration.customer_facts, integration.customer_sources to ${role};
         grant select,insert,update on integration.customer_links, integration.customer_imports to ${role};
         grant insert on audit.audit_log, audit.outbox_events to ${role}`,
      );
    const url = new URL(databaseUrl!);
    url.username = role;
    url.password = password;
    const rolePool = new Pool({ connectionString: url.toString(), max: 2 });
    try {
      return await fn(rolePool, role);
    } finally {
      await rolePool.end();
      await pool.query(`drop owned by ${role}`);
      await pool.query(`drop role ${role}`);
    }
  }

  it('imports once, maps attestations, leaves candidates in REVIEW, and safely resumes/idles', async () => {
    const id = await tenant();
    const f = fixture({ tenant: id });
    const candidates = f.input.profiles
      .map((x) => x.activeCandidate)
      .filter((x): x is string => !!x);
    await users(id, candidates);
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    const first = await applyLyubertsyImport(pool, plan);
    expect(first).toEqual({
      result: 'IMPORTED',
      rows: 3,
      snapshotSha256: plan.report.snapshotSha256!,
      resumedFrom: 0,
    } satisfies CustomerImportWriteResult);
    expect(await counts(id, f.input.scope.station)).toEqual({ imports: 1, links: 2, facts: 3 });
    const states = await withTenantTransaction(pool, id, async (db) =>
      (
        await db.query<{ state: string }>(
          'select state from integration.customer_links where tenant_id=$1 and station_id=$2 order by state',
          [id, f.input.scope.station],
        )
      ).rows.map((r) => r.state),
    );
    expect(states).toEqual(['GUEST', 'REVIEW']);
    const cp = await checkpoint(id, f.input.scope.batch);
    expect(cp).toMatchObject({ nextRow: 3, digest: previewCustomerImport(plan.rows).digest });
    expect(await applyLyubertsyImport(pool, plan)).toMatchObject({
      result: 'ALREADY_IMPORTED',
      resumedFrom: 3,
    });
    expect(await counts(id, f.input.scope.station)).toMatchObject({
      imports: 1,
      links: 2,
      facts: 3,
    });

    const resumedId = await tenant();
    const rf = fixture({ tenant: resumedId });
    await users(
      resumedId,
      rf.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const resumedPlan = planLyubertsyImport(rf.policy, rf.payload, rf.signature);
    await importCustomerChunk(pool, resumedId, rf.input.scope.batch, resumedPlan.rows, 1);
    expect(await applyLyubertsyImport(pool, resumedPlan)).toMatchObject({
      result: 'IMPORTED',
      resumedFrom: 1,
      rows: 3,
    });
    expect(await counts(resumedId, rf.input.scope.station)).toMatchObject({
      imports: 1,
      links: 2,
      facts: 3,
    });
  });

  it('refuses stale/mixed batches and pre-existing station links without writing', async () => {
    const id = await tenant();
    const f = fixture({ tenant: id });
    await users(
      id,
      f.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    await applyLyubertsyImport(pool, plan);
    const second = fixture({ tenant: id, station: f.input.scope.station });
    const secondPlan = planLyubertsyImport(second.policy, second.payload, second.signature);
    await expect(applyLyubertsyImport(pool, secondPlan)).rejects.toThrow(
      'CUSTOMER_WRITE_STATE_CONFLICT',
    );
    expect(await counts(id, f.input.scope.station)).toMatchObject({
      imports: 1,
      links: 2,
      facts: 3,
    });
    await withTenantTransaction(pool, id, async (db) => {
      await db.query(
        "update integration.customer_imports set digest=repeat('0',64) where tenant_id=$1 and batch_id=$2",
        [id, f.input.scope.batch],
      );
    });
    await expect(applyLyubertsyImport(pool, plan)).rejects.toThrow('CUSTOMER_BATCH_CHANGED');

    const linkedId = await tenant();
    const lf = fixture({ tenant: linkedId });
    const sourceId = randomUUID();
    await withTenantTransaction(pool, linkedId, async (db) => {
      await db.query(
        "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','club-occupnt','PROFILE','old')",
        [linkedId, sourceId],
      );
      await db.query(
        'insert into integration.customer_links(tenant_id,source_id,station_id) values ($1,$2,$3)',
        [linkedId, sourceId, lf.input.scope.station],
      );
    });
    const linkedPlan = planLyubertsyImport(lf.policy, lf.payload, lf.signature);
    await expect(applyLyubertsyImport(pool, linkedPlan)).rejects.toThrow(
      'CUSTOMER_WRITE_STATE_CONFLICT',
    );
    expect(await counts(linkedId, lf.input.scope.station)).toMatchObject({
      imports: 0,
      links: 1,
      facts: 0,
    });
  });

  it('writes through the explicit offline CLI after signed preview and reports counts only', async () => {
    const id = await tenant();
    const f = fixture({ tenant: id });
    await users(
      id,
      f.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const base = mkdtempSync(join(tmpdir(), 'imp01-write-cli-'));
    try {
      const config = join(base, 'policy');
      const payload = join(base, 'snapshot');
      const signature = join(base, 'signature');
      writeFileSync(config, f.policy, { mode: 0o600 });
      writeFileSync(payload, f.payload, { mode: 0o600 });
      writeFileSync(signature, f.signature, { mode: 0o600 });
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'scripts/customer-import-write.ts',
          config,
          payload,
          signature,
          '--apply',
        ],
        {
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', CUSTOMER_IMPORT_DATABASE_URL: databaseUrl! },
          timeout: 15000,
        },
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        result: 'IMPORTED',
        rows: 3,
        resumedFrom: 0,
      });
      expect(await counts(id, f.input.scope.station)).toMatchObject({
        imports: 1,
        links: 2,
        facts: 3,
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('fails closed before writes when the operator role lacks required privileges', async () => {
    const id = await tenant();
    const f = fixture({ tenant: id });
    await users(
      id,
      f.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    await withRole(false, async (rolePool) => {
      await expect(applyLyubertsyImport(rolePool, plan)).rejects.toThrow(
        'CUSTOMER_WRITE_PRIVILEGE',
      );
    });
    expect(await counts(id, f.input.scope.station)).toEqual({ imports: 0, links: 0, facts: 0 });
  });

  it('keeps other tenants isolated for a writer without BYPASSRLS', async () => {
    const id = await tenant();
    const other = await tenant();
    const f = fixture({ tenant: id });
    const o = fixture({ tenant: other });
    await users(
      id,
      f.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    await users(
      other,
      o.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    await applyLyubertsyImport(pool, planLyubertsyImport(o.policy, o.payload, o.signature));
    await withRole(true, async (rolePool) => {
      const extraSource = randomUUID();
      await pool.query(
        "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','club-other','PROFILE',$3)",
        [other, extraSource, 'other-extra-' + extraSource],
      );
      await pool.query(
        'insert into integration.customer_links(tenant_id,source_id,station_id) values ($1,$2,$3)',
        [other, extraSource, o.input.scope.station],
      );
      expect(await applyLyubertsyImport(rolePool, plan)).toMatchObject({
        result: 'IMPORTED',
        rows: 3,
      });
      const linkCount = (tenantId: string, stationId: string) =>
        withTenantTransaction(rolePool, tenantId, async (db) => {
          const links = await db.query<{ n: number }>(
            'select count(*)::integer as n from integration.customer_links where tenant_id=$1 and station_id=$2',
            [tenantId, stationId],
          );
          return Number(links.rows[0]!.n);
        });
      expect(await linkCount(id, f.input.scope.station)).toBe(2);
      expect(await linkCount(other, o.input.scope.station)).toBe(3);
      const visibleLinkCount = (tenantId: string) =>
        withTenantTransaction(rolePool, tenantId, async (db) => {
          const links = await db.query<{ n: number }>(
            'select count(*)::integer as n from integration.customer_links',
          );
          return Number(links.rows[0]!.n);
        });
      expect(await visibleLinkCount(id)).toBe(2);
      expect(await visibleLinkCount(other)).toBe(3);
    });
    expect(await counts(id, f.input.scope.station)).toMatchObject({
      imports: 1,
      links: 2,
      facts: 3,
    });
    expect(await counts(other, o.input.scope.station)).toMatchObject({
      imports: 1,
      links: 3,
      facts: 3,
    });
  });

  it('stops on a snapshot that expires after the first chunk', async () => {
    const id = await tenant();
    const f = fixture({ tenant: id }, { size: 503 });
    await users(
      id,
      f.input.profiles.map((x) => x.activeCandidate).filter((x): x is string => !!x),
    );
    const plan = planLyubertsyImport(f.policy, f.payload, f.signature);
    expect(plan.rows).toHaveLength(503);
    await importCustomerChunk(pool, id, f.input.scope.batch, plan.rows, 1);
    expect(await counts(id, f.input.scope.station)).toEqual({ imports: 1, links: 1, facts: 1 });
    const base = Date.now();
    plan.expires = base + 35;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => base + spy.mock.calls.length * 10);
    try {
      await expect(applyLyubertsyImport(pool, plan)).rejects.toThrow('CUSTOMER_PREVIEW_INVALID');
    } finally {
      spy.mockRestore();
    }
    expect(await counts(id, f.input.scope.station)).toEqual({ imports: 1, links: 2, facts: 501 });
  });
});
