import {
  createHmac,
  generateKeySync,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { journeyFixture } from './customer-journey.fixture.js';
import { withTenantTransaction } from './connection.js';
import {
  createCustomerReceiver,
  customerReceiverRoleSafe,
  createCustomerPilotSnapshot,
  runCustomerAutomation,
  createCustomerLundaImporter,
  createCustomerOfferImporter,
  createCustomerOwnerDelivery,
  createCustomerOwnerQueue,
  recalculateCustomerSegments,
  createCustomerJourneyWriter,
  createCustomerJourneyImporter,
  hashCustomerJourneyFact,
  createCustomerCardWriter,
  hashCustomerCardFact,
  createCustomerProofImporter,
  importCustomerChunk,
  previewCustomerImport,
} from './customer-core.js';

const tenant = randomUUID(),
  other = randomUUID(),
  station = randomUUID(),
  second = randomUUID(),
  player = randomUUID(),
  payer = randomUUID();
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const guest = {
  provider: 'LUNDA',
  account: 'demo-account',
  kind: 'GUEST',
  externalId: 'example-guest',
  stationId: station,
  objectId: randomUUID(),
  participant: 'PLAYER',
  candidateId: null,
};
const fact = { ...guest, candidateId: player };
const different = { ...guest, objectId: randomUUID(), candidateId: payer, participant: 'PAYER' };
const batch = [guest, fact, different, { ...fact, stationId: second, objectId: randomUUID() }];

function issue(command: unknown, overrides: Record<string, unknown> = {}) {
  const issued = Date.now();
  const data = Buffer.from(
    JSON.stringify({
      aud: 'lk2.customers.v1',
      purpose: 'customer-support',
      staff: 'a'.repeat(64),
      tenant,
      station,
      nonce: randomUUID(),
      correlation: randomUUID(),
      issued,
      expires: issued + 15000,
      command,
      ...overrides,
    }),
  ).toString('base64url');
  return data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url');
}

it('previews without a database, rejects personal fields and canonicalizes UUIDs', () => {
  expect(previewCustomerImport(batch)).toMatchObject({ rows: 4, stationLinks: 2, conflicts: 1 });
  expect(previewCustomerImport([fact])).toEqual(
    previewCustomerImport([{ ...fact, candidateId: player.toUpperCase() }]),
  );
  expect(() => previewCustomerImport([{ ...guest, phone: 'shared' }])).toThrow(
    'CUSTOMER_BATCH_INVALID',
  );
});

function disposable(): PoolConfig | undefined {
  const socket = process.env.CUSTOMER_TEST_SOCKET;
  if (socket) {
    if (
      !/^\/tmp\/cl01-[a-z0-9]+-sock$/.test(socket) ||
      process.env.CUSTOMER_TEST_ACK !== 'disposable-cl01'
    )
      throw new Error('ISOLATED_DATABASE_REQUIRED');
    return { host: socket, port: 55437, user: 'cl01', database: 'postgres' };
  }
  if (
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.APP_ENV === 'ci' &&
    process.env.DATABASE_URL
  ) {
    const url = new URL(process.env.DATABASE_URL);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '5432' ||
      url.pathname !== '/phub' ||
      url.username !== 'phub' ||
      url.search
    )
      throw new Error('CI_DATABASE_REQUIRED');
    return {
      host: url.hostname,
      port: 5432,
      database: 'phub',
      user: 'phub',
      password: url.password,
    };
  }
  return undefined;
}

const config = disposable();
describe.skipIf(!config)('customer core with a disposable PostgreSQL role', () => {
  // Grants and DROP OWNED change the same PostgreSQL catalog rows across these suites.
  const admin = new Pool({ ...config, max: 1, idleTimeoutMillis: 0 });
  const role = 'customer_test_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  const importerRole = 'proof_test_' + randomUUID().replaceAll('-', '');
  let importer: Pool;
  let pool: Pool;
  const receiver = (scope: string = station, check = () => Promise.resolve(true)) =>
    createCustomerReceiver(pool, { tenant, station: scope, publicKey, stillCurrent: check });
  beforeAll(async () => {
    await admin.query("select pg_advisory_lock(hashtextextended('customer-test-roles-v1',0))");
    await admin.query(
      `create role ${role} login password '${password}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit`,
    );
    await admin.query(`grant usage on schema identity,integration,audit,profile to ${role};
 grant select on profile.user_summaries,profile.contacts,integration.customer_link_proofs,
 integration.customer_displays,integration.customer_incident_links,integration.customer_diagnostic_gaps,
 integration.customer_card_current,integration.customer_journey_visible,integration.customer_events,integration.customer_event_subjects to ${role};
 grant select,insert on integration.customer_journey,integration.customer_card_facts,integration.customer_link_receipts to ${role};
 grant select on integration.customer_team_members to ${role};
 grant select,insert,update(body) on integration.customer_team_history to ${role};
 grant select,insert on integration.customer_rules,integration.customer_rule_steps,integration.customer_rule_commands to ${role};
 grant select on integration.customer_cohorts,integration.customer_coverage,integration.customer_owner_receipts to ${role};
 grant select,insert on integration.customer_segments,integration.customer_membership to ${role};
 grant select,insert on integration.customer_lunda_orders,integration.customer_lunda_pages,integration.customer_owner_requests to ${role};
 grant select,insert,update on integration.customer_lunda_cursors to ${role};
 grant select(tenant_id,station_id,source_id,user_id,staff,team_id,plan_id,kind,target_id,revision,effects,created_at,expires_at)
 on integration.customer_owner_actions to ${role};
 grant select on identity.users to ${role};
 grant select,insert on integration.customer_facts,integration.customer_sources to ${role};
 grant select,insert,update on integration.customer_links,integration.customer_imports to ${role};
 grant insert on audit.audit_log,audit.outbox_events,audit.inbox_events to ${role}`);
    pool = new Pool({ ...config, user: role, password });
    const isolatedPassword = randomUUID();
    await admin.query(`create role ${importerRole} login password '${isolatedPassword}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit;
    grant usage on schema integration,audit to ${importerRole};
    grant select on integration.customer_links,integration.customer_facts to ${importerRole};
    grant select,insert on integration.customer_link_proofs to ${importerRole};
    grant insert on audit.audit_log to ${importerRole}`);
    importer = new Pool({ ...config, user: importerRole, password: isolatedPassword });
    await admin.query(
      `insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'test'),($3,$4,'other')`,
      [tenant, 'test-' + tenant, other, 'test-' + other],
    );
    await admin.query(`insert into identity.users(tenant_id,id) values ($1,$2),($1,$3)`, [
      tenant,
      player,
      payer,
    ]);
    for (const user of [player, payer]) {
      await admin.query(
        `insert into profile.contacts(tenant_id,user_id,type,normalized_value,source_kind,created_by_actor_id,updated_by_actor_id)
 values ($1,$2,'EMAIL','shared@example.invalid','LOCAL',$2,$2)`,
        [tenant, user],
      );
    }
  });
  afterAll(async () => {
    await importer?.end();
    await admin.query(`drop owned by ${importerRole}; drop role ${importerRole}`);
    await pool?.end();
    await admin.query(`drop owned by ${role}`);
    await admin.query(`drop role ${role}`);
    await admin.end();
  });

  it('rejects invalid signatures, wrong audience, station, tenant, expired grants, revoked access, replay and attachment access', async () => {
    const receive = receiver();
    const queue = { action: 'queue' },
      valid = issue(queue);
    const old = Date.now() - 20000;
    for (const invalid of [
      'x-user-id',
      valid + 'x',
      issue(queue, { tenant: other }),
      issue(queue, { station: second }),
      issue(queue, { purpose: 'debug' }),
      issue(queue, { aud: 'other' }),
      issue(queue, { issued: old, expires: old + 15000 }),
      issue({ action: 'attachment', id: player }),
    ]) {
      expect((await receive(invalid)).ok).toBe(false);
    }
    expect((await receiver(station, () => Promise.resolve(false))(issue(queue))).ok).toBe(false);
    expect((await receive(valid)).ok).toBe(true);
    expect((await receive(valid)).ok).toBe(false);
  });
  it('scopes replay protection to the issuing tenant', async () => {
    const nonce = randomUUID();
    for (const org of [tenant, other]) {
      const receive = createCustomerReceiver(pool, {
        tenant: org,
        station,
        publicKey,
        stillCurrent: () => Promise.resolve(true),
      });
      const signed = issue({ action: 'queue' }, { tenant: org, nonce });
      expect((await receive(signed)).ok).toBe(true);
      expect((await receive(signed)).ok).toBe(false);
    }
  });

  it('accepts a directory role and rejects weakened isolation or unusable audit grants', async () => {
    const client = await admin.connect();
    const reader = 'directory_test_' + randomUUID().replaceAll('-', '');
    try {
      await client.query('begin');
      await client.query(`create role ${reader} noinherit;
        grant usage on schema identity,profile,integration,audit to ${reader};
        grant select(tenant_id,id,status) on identity.users to ${reader};
        grant select(tenant_id,user_id,normalized_value) on profile.contacts to ${reader};
        grant select(tenant_id,user_id,display_name,phone_e164,email) on profile.user_summaries to ${reader};
        grant select(tenant_id,id,provider) on integration.customer_sources to ${reader};
        grant select on integration.customer_links,integration.customer_facts,
          integration.customer_card_current,integration.customer_card_facts,integration.customer_events,
          integration.customer_event_subjects,integration.customer_link_proofs to ${reader};
        grant insert on audit.audit_log,audit.inbox_events to ${reader}`);
      const check = async () => {
        await client.query(`set local role ${reader}`);
        const safe = await customerReceiverRoleSafe(client, false);
        await client.query('reset role');
        return safe;
      };
      expect(await check()).toBe(true);
      for (const change of [
        'alter table integration.customer_links no force row level security',
        'alter policy customer_sources_tenant on integration.customer_sources using (true)',
        'create policy extra on integration.customer_imports using (true)',
        'alter view integration.customer_card_current set (security_invoker=false)',
        `grant insert(account) on integration.customer_sources to ${reader}`,
        `grant delete on integration.customer_links to ${reader}`,
        `grant truncate on audit.inbox_events to ${reader}`,
        `grant update(email) on profile.user_summaries to ${reader}`,
        `revoke select(normalized_value) on profile.contacts from ${reader}`,
        `revoke insert on audit.audit_log from ${reader}`,
        `revoke select on integration.customer_facts from ${reader}`,
      ]) {
        await client.query('savepoint original');
        await client.query(change);
        expect(await check(), change).toBe(false);
        await client.query('rollback to original');
      }
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('limits the station directory to column grants, signed search and card', async () => {
    const pilotTenant = randomUUID();
    await admin.query(
      "insert into identity.tenants(id,tenant_key,display_name) values ($1,$2,'pilot')",
      [pilotTenant, 'pilot-' + pilotTenant],
    );
    const roleName = 'pilot_' + randomUUID().replaceAll('-', '');
    const script = readFileSync(
      new URL('../../../deploy/postgresql/customer-directory-role.sql', import.meta.url),
      'utf8',
    ).replaceAll('phub_customer_directory', roleName);
    const secret = randomUUID();
    await admin.query(script);
    const pilot = new Pool({ ...config, user: roleName, password: secret });
    try {
      await expect(admin.query(script)).rejects.toMatchObject({ code: '42710' });
      await admin.query(`alter role ${roleName} login password '${secret}'`);
      expect(await customerReceiverRoleSafe(pilot, false, true)).toBe(true);
      expect(await customerReceiverRoleSafe(pilot, true, true)).toBe(false);
      expect(await customerReceiverRoleSafe(pilot, false)).toBe(false);
      const receive = createCustomerReceiver(pilot, {
        tenant: pilotTenant,
        station,
        publicKey,
        directoryOnly: true,
        stillCurrent: () => Promise.resolve(true),
      });
      const send = (command: unknown) => receive(issue(command, { tenant: pilotTenant }));
      const id = randomUUID();
      await admin.query(
        "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'LUNDA','pilot','GUEST',$3)",
        [pilotTenant, id, randomUUID()],
      );
      await admin.query(
        'insert into integration.customer_links(tenant_id,source_id,station_id) values ($1,$2,$3)',
        [pilotTenant, id, station],
      );
      expect(await send({ action: 'search', directoryOnly: true, query: id })).toMatchObject({
        ok: true,
        data: { total: 1 },
      });
      expect(await send({ action: 'card', id })).toMatchObject({ ok: true, data: { id } });
      for (const command of [
        { action: 'queue' },
        { action: 'history', id },
        { action: 'search', query: '' },
        { action: 'search', query: '', directoryOnly: true, activity: 'ACTIVE' },
      ]) {
        expect((await send(command)).ok).toBe(false);
      }
      await expect(
        pilot.query('select external_id from integration.customer_sources'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(pilot.query('select * from integration.customer_events')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        pilot.query('update integration.customer_links set version=version'),
      ).rejects.toMatchObject({ code: '42501' });
      for (const grant of [
        'select(external_id) on integration.customer_sources',
        'select on integration.customer_links',
        'insert on audit.outbox_events',
        'select on audit.audit_log',
        'update(version) on integration.customer_links',
      ]) {
        await admin.query(`grant ${grant} to ${roleName}`);
        expect(await customerReceiverRoleSafe(pilot, false, true), grant).toBe(false);
        await admin.query(`revoke ${grant} from ${roleName}`);
        if (grant === 'select on integration.customer_links')
          await admin.query(
            `grant select(tenant_id,source_id,station_id,user_id,state,version,changed_at) on integration.customer_links to ${roleName}`,
          );
        expect(await customerReceiverRoleSafe(pilot, false, true), grant).toBe(true);
      }
    } finally {
      await pilot.end();
      await admin.query(`drop owned by ${roleName}; drop role ${roleName}`);
    }
  });

  it('resumes guests, isolates tenants and stations, resolves races, revokes and rebuilds without leaking payer or login rights', async () => {
    const run = randomUUID();
    const ingest = (rows: unknown, id: string = randomUUID()) =>
      importCustomerChunk(pool, tenant, id, rows);
    const sources = (org: string) =>
      withTenantTransaction(
        pool,
        org,
        async (db) =>
          (await db.query<{ id: string }>('select id from integration.customer_sources')).rows,
      );
    await importCustomerChunk(pool, tenant, run, batch, 1);
    const id = (await sources(tenant))[0]!.id;
    const receive = receiver();
    const compare = () => receive(issue({ action: 'compare', id }));
    expect(await compare()).toMatchObject({ ok: true, data: { state: 'GUEST', user_id: null } });
    await expect(ingest([guest], run)).rejects.toThrow('CUSTOMER_BATCH_CHANGED');
    expect(await ingest(batch, run)).toEqual({ next: 4, complete: true });
    await Promise.all([ingest(batch, run), ingest(batch), ingest(batch)]);
    expect(await sources(tenant)).toEqual([{ id }]);
    expect(await sources(other)).toEqual([]);
    await importCustomerChunk(pool, other, run, [guest]);
    expect((await sources(other))[0]!.id).not.toEqual(id);
    await expect(importCustomerChunk(pool, other, randomUUID(), [fact])).rejects.toMatchObject({
      code: '23503',
    });
    expect((await pool.query('select 1 from integration.customer_links')).rowCount).toBe(0);
    await expect(
      withTenantTransaction(pool, tenant, async (db) =>
        db.query(
          'insert into integration.customer_imports(tenant_id,batch_id,digest) values($1,$2,$3)',
          [other, randomUUID(), 'a'.repeat(64)],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await ingest([
      { ...guest, objectId: randomUUID(), account: 'another' },
      { ...guest, objectId: randomUUID(), provider: 'VIVA', kind: 'PROFILE' },
    ]);
    expect((await sources(tenant)).length).toBe(3);
    expect(await receive(issue({ action: 'queue' }))).toEqual({
      ok: true,
      data: [{ source_id: id, version: 4 }],
    });
    const details = await compare();
    expect(details).toMatchObject({ data: { state: 'REVIEW', version: 4 } });
    expect(JSON.stringify(details)).not.toContain(guest.externalId);
    expect(JSON.stringify(details)).not.toContain(guest.account);
    const proof = async (
      scope: string,
      action: string,
      revision: number,
      candidate: string = player,
    ) => {
      const key = randomUUID();
      await admin.query(
        `insert into integration.customer_link_proofs(tenant_id,id,station_id,source_id,action,version,candidate_id,expires_at)
      values ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '10 minutes')`,
        [tenant, key, scope, id, action, revision, candidate],
      );
      return key;
    };
    const signing = generateKeyPairSync('ed25519');
    await expect(
      importer.query('update integration.customer_links set version=version where false'),
    ).rejects.toMatchObject({ code: '42501' });
    const importProof = createCustomerProofImporter(importer, {
      tenant,
      station,
      verifier: signing.publicKey,
    });
    const issued = Date.now();
    const attestation = {
      purpose: 'customer.link.evidence.v1',
      tenant,
      station,
      source: id,
      action: 'confirm',
      candidate: player,
      version: 4,
      proof: randomUUID(),
      issued,
      expires: issued + 60000,
    };
    const attest = (value: unknown) =>
      sign(null, Buffer.from(JSON.stringify(value)), signing.privateKey).toString('base64url');
    const signature = attest(attestation);
    const payload = JSON.stringify(attestation);
    await expect(
      importProof(payload, sign(null, Buffer.from(payload), privateKey).toString('base64url')),
    ).rejects.toThrow('CUSTOMER_EVIDENCE_INVALID');
    await expect(
      importProof(JSON.stringify({ ...attestation, candidate: payer }), signature),
    ).rejects.toThrow('CUSTOMER_EVIDENCE_INVALID');
    const expired = { ...attestation, issued: issued - 5000, expires: issued - 1 };
    await expect(importProof(JSON.stringify(expired), attest(expired))).rejects.toThrow(
      'CUSTOMER_EVIDENCE_INVALID',
    );
    expect((await importProof(payload, signature)).replayed).toBe(false);
    expect((await importProof(payload, signature)).replayed).toBe(true);
    const confirm = {
      commandKey: randomUUID(),
      action: 'confirm',
      candidate: player,
      proof: attestation.proof,
      version: 4,
      id,
      reason: 'SOURCE_VERIFIED',
    };
    const history = { action: 'history', id: player };
    expect((await receive(issue({ ...confirm, candidate: randomUUID() }))).ok).toBe(false);
    expect((await receive(issue({ ...confirm, reason: '' }))).ok).toBe(false);
    await expect(
      withTenantTransaction(pool, tenant, async (db) =>
        db.query(
          'update integration.customer_link_proofs set expires_at=now() where tenant_id=$1',
          [tenant],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect((await receive(issue({ ...confirm, proof: randomUUID() }))).ok).toBe(false);
    expect(
      (await receive(issue({ ...confirm, proof: await proof(station, 'confirm', 4, payer) }))).ok,
    ).toBe(false);
    expect(
      (await receive(issue({ ...confirm, proof: await proof(second, 'confirm', 4) }))).ok,
    ).toBe(false);
    const search = { action: 'search', query: 'shared@example.invalid' };
    expect(await receive(issue(search))).toMatchObject({ data: { total: 0 } });
    expect(await receive(issue({ action: 'search', kind: 'GUEST', query: '' }))).toMatchObject({
      data: { total: 2 },
    });
    expect(
      (
        await receiver(second)(
          issue({ action: 'card', id: (await sources(other))[0]!.id }, { station: second }),
        )
      ).ok,
    ).toBe(false);
    let checks = 0;
    expect(
      (await receiver(station, () => Promise.resolve(++checks === 1))(issue(confirm))).ok,
    ).toBe(false);
    const alt = { ...confirm, commandKey: randomUUID() };
    const race = await Promise.all([receive(issue(confirm)), receive(issue(alt))]);
    const accepted = race[0].ok ? confirm : alt;
    expect(race.filter((result) => result.ok)).toHaveLength(1);
    expect(await compare()).toMatchObject({
      data: { state: 'LINKED', version: 5, user_id: player },
    });
    expect(await receive(issue(accepted))).toEqual({ ok: true, data: { version: 5 } });
    expect((await receive(issue(accepted, { staff: 'b'.repeat(64) }))).ok).toBe(false);
    expect((await receive(issue({ ...accepted, candidate: payer }))).ok).toBe(false);
    expect((await receive(issue({ ...accepted, version: 5 }))).ok).toBe(false);
    expect(await receive(issue(search))).toMatchObject({
      data: { total: 1, items: [{ id, userId: player }] },
    });
    expect(await receive(issue({ action: 'events', id: player }))).toMatchObject({
      ok: true,
      data: { items: [] },
    });
    expect(await receive(issue({ action: 'card', id }))).toMatchObject({
      data: { id, userId: player, state: 'LINKED' },
    });
    expect(await receive(issue({ ...search, query: fact.objectId }))).toMatchObject({
      data: { total: 1 },
    });
    expect(await receive(issue({ ...search, query: different.objectId }))).toMatchObject({
      data: { total: 0 },
    });
    await ingest([{ ...guest, objectId: randomUUID(), participant: 'BENEFICIARY' }]);
    expect(await receive(issue(history))).toEqual({
      ok: true,
      data: [{ object_id: fact.objectId, participant: 'PLAYER' }],
    });
    expect((await receive(issue({ ...history, id: payer }))).ok).toBe(false);
    await admin.query("update identity.users set status='DISABLED' where tenant_id=$1 and id=$2", [
      tenant,
      player,
    ]);
    expect(await receive(issue(search))).toMatchObject({ data: { total: 0 } });
    expect((await compare()).ok).toBe(false);
    for (const read of [history, { action: 'card', id }, { action: 'events', id: player }]) {
      expect((await receive(issue(read))).ok).toBe(false);
    }
    await admin.query("update identity.users set status='ACTIVE' where tenant_id=$1 and id=$2", [
      tenant,
      player,
    ]);
    await admin.query(
      "insert into profile.user_summaries(tenant_id,user_id,display_name) values ($1,$2,'private@example.invalid')",
      [tenant, player],
    );
    expect(await receive(issue({ ...search, query: 'private' }))).toMatchObject({
      data: { total: 0 },
    });
    expect(JSON.stringify(await receive(issue({ action: 'card', id })))).not.toContain('private@');
    await admin.query(
      "update profile.user_summaries set display_name='АрИна Тест' where tenant_id=$1 and user_id=$2",
      [tenant, player],
    );
    expect(await receive(issue({ ...search, query: 'арина' }))).toMatchObject({
      data: { total: 1 },
    });
    const elsewhere = receiver(second);
    expect((await elsewhere(issue(history, { station: second }))).ok).toBe(false);
    expect(
      (
        await elsewhere(
          issue(
            {
              ...confirm,
              commandKey: randomUUID(),
              proof: await proof(second, 'confirm', 2),
              version: 2,
            },
            { station: second },
          ),
        )
      ).ok,
    ).toBe(true);
    expect(await elsewhere(issue(history, { station: second }))).toEqual({
      ok: true,
      data: [{ object_id: batch[3]!.objectId, participant: 'PLAYER' }],
    });
    const revoke = {
      action: 'revoke',
      id,
      commandKey: randomUUID(),
      proof: await proof(station, 'revoke', 6),
      version: 6,
      reason: 'WRONG_PERSON',
    };
    expect((await receive(issue(revoke))).ok).toBe(true);
    expect(await receive(issue(accepted))).toEqual({ ok: true, data: { version: 5 } });
    expect(await receive(issue(revoke))).toEqual({ ok: true, data: { version: 7 } });
    expect(await receive(issue(search))).toMatchObject({ data: { total: 0 } });
    expect((await receive(issue({ action: 'events', id: player }))).ok).toBe(false);
    await ingest(batch);
    expect((await receive(issue(history))).ok).toBe(false);
    expect(await compare()).toMatchObject({
      data: { state: 'REVOKED', version: 7, user_id: null },
    });
    expect((await elsewhere(issue(history, { station: second }))).ok).toBe(true);
    expect(
      (
        await admin.query('select display_name from profile.user_summaries where tenant_id=$1', [
          tenant,
        ])
      ).rows,
    ).toEqual([{ display_name: 'АрИна Тест' }]);
    const audit = await admin.query(
      'select action,result,new_value from audit.audit_log where tenant_id=$1',
      [tenant],
    );
    expect(audit.rows).toContainEqual(
      expect.objectContaining({ action: 'customer.access', result: 'denied' }),
    );
    expect(audit.rows).toContainEqual(
      expect.objectContaining({ action: 'customer.revoke', result: 'success' }),
    );
    expect(JSON.stringify(audit.rows)).not.toMatch(
      /example-guest|demo-account|example.invalid|nonce|signature|command|token/,
    );
    const events = await admin.query(
      'select payload from audit.outbox_events where tenant_id=$1 and aggregate_id=$2',
      [tenant, id],
    );
    expect(events.rows).toContainEqual({
      payload: { previous: player, current: null, station, version: 7 },
    });
    for (const table of [
      'integration.external_identity_map',
      'identity.player_identity_links',
      'integration.external_entity_map',
    ]) {
      expect(
        (await admin.query(`select 1 from ${table} where tenant_id=$1`, [tenant])).rows,
      ).toEqual([]);
    }
    expect(
      (await admin.query('select 1 from identity.users where tenant_id=$1', [tenant])).rowCount,
    ).toBe(2);
  });

  it('finds a unique order among namesakes, masks contacts and keeps stale rights out of totals', async () => {
    const site = randomUUID(),
      sourceId = randomUUID(),
      userId = randomUUID();
    for (const [src, uid] of [
      [sourceId, userId],
      [randomUUID(), randomUUID()],
    ]) {
      await admin.query('insert into identity.users(tenant_id,id) values($1,$2)', [tenant, uid]);
      await admin.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values($1,$2,'Алла Примерова',$3)",
        [tenant, uid, uid === userId ? '+' + '7'.padEnd(10, '0') + '7' : null],
      );
      await admin.query(
        "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values($1,$2,'VIVA','test','PROFILE',$3)",
        [tenant, src, src],
      );
      await admin.query(
        "insert into integration.customer_links(tenant_id,station_id,source_id,user_id,state,proof_id) values($1,$2,$3,$4,'LINKED',gen_random_uuid())",
        [tenant, site, src, uid],
      );
    }
    const now = new Date(Date.now() - 10000).toISOString(),
      past = new Date(Date.now() - 172800000).toISOString();
    const make = async (
      participant: string,
      kind: string,
      status: string,
      more: Record<string, unknown> = {},
      origin: 'CUP' | 'VIVA' | 'LUNDA' = 'CUP',
    ) => {
      const id = randomUUID();
      await admin.query(
        'insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,$5,$6)',
        [tenant, site, sourceId, id, participant, userId],
      );
      const input = {
        tenant,
        station: site,
        userId,
        sourceId,
        id,
        revision: 1,
        participant,
        origin,
        kind,
        status,
        occurredAt: now,
        checkedAt: now,
        channel: 'LK1',
        ...more,
      };
      const write = createCustomerCardWriter(pool, {
        tenant,
        station: site,
        origin,
        authorize: (digest) => Promise.resolve(digest === hashCustomerCardFact(input)),
      });
      expect(await write(input)).toEqual({ replayed: false });
      return { write, input };
    };
    const { write, input } = await make('PAYER', 'PAYMENT', 'PAID_WITHOUT_SERVICE', {
      ref: 'ORD-401',
      seller: 'PADLHUB',
      amountMinor: 4000,
    });
    expect(await write(input)).toEqual({ replayed: true });
    await expect(write({ ...input, ref: '70000000000' })).rejects.toThrow('INVALID');
    await expect(write({ ...input, seller: 'LUNDA' })).rejects.toThrow('INVALID');
    await expect(write({ ...input, userId: payer })).rejects.toThrow('DENIED');
    let checks = 0;
    const revoked = createCustomerCardWriter(pool, {
      tenant,
      station: site,
      origin: 'CUP',
      authorize: () => Promise.resolve(++checks === 1),
    });
    await expect(revoked({ ...input, revision: 2, status: 'PAID' })).rejects.toThrow('DENIED');
    await make('PAYER', 'REFUND', 'REFUNDED', { seller: 'PADLHUB', amountMinor: 900 });
    await make('PAYER', 'PAYMENT', 'PAID', { seller: 'LUNDA', amountMinor: 999 }, 'LUNDA');
    await make('PLAYER', 'BOOKING', 'UNCONFIRMED');
    await make('PLAYER', 'VISIT', 'ATTENDED');
    await make('PLAYER', 'LEVEL', 'RECORDED', { level: 'C+' });
    await make(
      'PLAYER',
      'SUBSCRIPTION',
      'ACTIVE',
      { entitlement: 'CLUB', remaining: 4, checkedAt: past, occurredAt: past },
      'VIVA',
    );
    await make('LOGIN_ACTOR', 'LOGIN', 'READY', {}, 'VIVA');
    const read = (command: unknown) => receiver(site)(issue(command, { station: site }));
    expect(await read({ action: 'search', query: 'примерова' })).toMatchObject({
      ok: true,
      data: { total: 2 },
    });
    expect(
      await read({
        action: 'search',
        query: 'ord-401',
        level: 'C+',
        entitlement: 'CLUB',
        activity: 'ACTIVE',
        channel: 'LK1',
      }),
    ).toMatchObject({ ok: true, data: { total: 1, items: [{ userId, contact: '•• 07' }] } });
    const limited = { action: 'search', directoryOnly: true };
    expect(await read({ ...limited, query: 'ord-401' })).toMatchObject({
      ok: true,
      data: { total: 0 },
    });
    expect(await read({ ...limited, query: userId })).toMatchObject({
      ok: true,
      data: { total: 1 },
    });
    expect(await read({ ...limited, query: 'примерова' })).toMatchObject({
      ok: true,
      data: { total: 2 },
    });
    expect((await read({ ...limited, query: '', level: 'C+' })).ok).toBe(false);
    expect((await read({ ...limited, query: 'ord-401', directoryOnly: false })).ok).toBe(false);
    const command = { action: 'overview', id: userId, days: 30 };
    expect(await read(command)).toMatchObject({
      ok: true,
      data: {
        paidMinor: 3100,
        remaining: null,
        viva: 'STALE',
        loginReady: true,
        visits: 1,
        priority: 'PAID_WITHOUT_SERVICE',
        bookings: 0,
      },
    });
    expect(await read({ ...command, action: 'facts' })).toMatchObject({
      ok: true,
      data: { truncated: false },
    });
    expect(await read({ action: 'incidents', id: userId })).toMatchObject({
      ok: true,
      data: { total: 0 },
    });
    expect(await read({ action: 'diagnostics' })).toMatchObject({
      ok: true,
      data: { affectedCustomers: 0 },
    });
    expect((await receiver()(issue(command))).ok).toBe(false);
    expect((await read({ ...command, days: 365 })).ok).toBe(false);
    await admin.query(
      "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2 and source_id=$3",
      [tenant, site, sourceId],
    );
    expect((await read(command)).ok).toBe(false);
    expect(await read({ action: 'search', query: 'ORD-401' })).toMatchObject({
      data: { total: 0 },
    });
  });

  it('retains the original limit evidence, reconciles each seller once and rechecks every lookup', async () => {
    const site = randomUUID(),
      sourceId = randomUUID(),
      userId = player;
    const data = journeyFixture({ tenant, station: site, sourceId, userId });
    const {
      first,
      second,
      q17,
      cancel,
      q18,
      sport,
      order,
      paid,
      refund,
      lunda,
      other: external,
    } = data;
    await admin.query(
      "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','test','PROFILE',$3)",
      [tenant, sourceId, sourceId],
    );
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,user_id,state,proof_id) values($1,$2,$3,$4,'LINKED',gen_random_uuid())",
      [tenant, site, sourceId, userId],
    );
    const bind = (objectId: string, role: string) =>
      admin.query(
        'insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,$5,$6)',
        [tenant, site, sourceId, objectId, role, userId],
      );
    for (const x of [first, second, q17, sport, order, lunda]) await bind(x.id, x.participant);
    const write = (fact: unknown, origin: 'CUP' | 'LUNDA' | 'VIVA' = 'CUP') =>
      createCustomerJourneyWriter(pool, {
        tenant,
        station: site,
        origin,
        authorize: (d) => Promise.resolve(d === hashCustomerJourneyFact(fact)),
      })(fact);
    const read = (action: string, after?: string) =>
      receiver(site)(issue({ action, id: userId, after }, { station: site }));
    await expect(write({ ...first, id: randomUUID() })).rejects.toThrow('UNBOUND');
    await expect(write({ ...first, station: station })).rejects.toThrow('DENIED');
    await expect(write(q17, 'VIVA')).rejects.toThrow('UNBOUND');
    await write(first);
    await write(second);
    const importer = createCustomerJourneyImporter(pool, {
      tenant,
      station: site,
      origin: 'VIVA',
      kinds: ['RIGHT'],
      verifier: publicKey,
      stillCurrent: () => Promise.resolve(true),
    });
    const envelope = {
      purpose: 'customer.journey.v1',
      issued: Date.now(),
      expires: Date.now() + 60000,
      fact: q17,
    };
    const payload = JSON.stringify(envelope);
    const signature = (text: string) =>
      sign(null, Buffer.from(text), privateKey).toString('base64url');
    expect(await importer(payload, signature(payload))).toEqual({ replayed: false });
    await expect(importer(payload + ' ', signature(payload))).rejects.toThrow('EVIDENCE_INVALID');
    for (const override of [
      { purpose: 'other' },
      { expires: 1 },
      { fact: sport },
      { fact: { ...q17, station: second.id } },
    ]) {
      const raw = JSON.stringify({ ...envelope, ...override });
      await expect(importer(raw, signature(raw))).rejects.toThrow('EVIDENCE_INVALID');
    }
    const search = (query: string) =>
      receiver(site)(issue({ action: 'search', query }, { station: site }));
    expect(await search('Q-17')).toMatchObject({ data: { total: 1 } });
    expect(await search('B-405')).toMatchObject({ data: { total: 1 } });
    const original = await read('rights');
    expect(JSON.stringify(original)).not.toContain('traced');
    expect(
      await receiver(site)(
        issue({ action: 'rights', id: userId, checkEvents: true }, { station: site }),
      ),
    ).toMatchObject({ data: { items: [{ data: { traced: false } }] } });
    expect(original).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            data: {
              free: 4,
              used: 2,
              bookings: [{ ref: 'B-401' }, { ref: 'B-405' }],
              quote: { priceMinor: 380000 },
            },
          },
        ],
      },
    });
    const reviewer = 'f'.repeat(64);
    await admin.query(
      "insert into integration.customer_team_members(tenant_id,station_id,staff,team_id,alias,active) values($1,$2,$3,$4,'SHIFT',true)",
      [tenant, site, reviewer, randomUUID()],
    );
    const preview = { action: 'offers', id: userId, source: sourceId, kind: 'CANCEL' };
    const offer = {
      purpose: 'customer.offer.v1',
      tenant,
      station: site,
      staff: reviewer,
      id: userId,
      source: sourceId,
      kind: 'CANCEL',
      target: second.id,
      version: 1,
      proof: null,
      issued: Date.now(),
      expires: Date.now() + 45000,
      plan: randomUUID(),
      effects: { type: 'CANCEL', start: second.data.start },
    };
    const publishOffer = createCustomerOfferImporter(admin, {
      tenant,
      station: site,
      verifier: publicKey,
      kind: 'CANCEL',
      stillCurrent: () => Promise.resolve(true),
    });
    const inputOffer = JSON.stringify(offer);
    await publishOffer(inputOffer, signature(inputOffer));
    const operator = (cmd: object) =>
      receiver(site)(issue(cmd, { station: site, staff: reviewer }));
    expect(await operator(preview)).toMatchObject({
      data: { items: [{ plan: offer.plan, target: second.id }] },
    });
    await write(cancel);
    const stale = {
      ...preview,
      action: 'requestOwner',
      plan: offer.plan,
      commandKey: randomUUID(),
      reason: 'CUSTOMER_REQUEST',
    };
    expect((await operator(stale)).ok).toBe(false);
    await write(q18, 'VIVA');
    expect(await write(q17, 'VIVA')).toEqual({ replayed: true });
    const rights = await read('rights');
    if (!rights.ok || !original.ok) throw new Error('missing rights');
    const list = (rights.data as { items: unknown[] }).items;
    expect(list[0]).toMatchObject({ data: { free: 5, used: 1, quote: { priceMinor: 0 } } });
    expect(list[1]).toEqual((original.data as { items: unknown[] }).items[0]);
    await expect(
      write(
        {
          ...q17,
          revision: 3,
          occurredAt: q18.occurredAt,
          checkedAt: q18.checkedAt,
          operationId: randomUUID(),
        },
        'VIVA',
      ),
    ).rejects.toThrow('UNBOUND');
    await expect(write({ ...q18, revision: 3 }, 'VIVA')).rejects.toThrow('CONFLICT');
    const rowsOf = (response: Awaited<ReturnType<typeof read>>) => {
      if (!response.ok) throw new Error('section unavailable');
      return (
        response.data as { items: { ref: string; data: Record<string, unknown> }[] }
      ).items.map((x) => x.data);
    };
    expect(rowsOf(await read('activities'))[0]).toMatchObject({
      state: 'CANCELLED',
      occupied: 7,
      courtState: 'HELD',
      attendance: 'UNKNOWN',
    });
    await write(sport);
    expect(await read('sport')).toMatchObject({
      data: {
        items: [
          {
            occurredAt: sport.occurredAt,
            data: { after: 'C+', deliveredAt: sport.data.deliveredAt },
          },
        ],
      },
    });
    await expect(write(paid)).rejects.toThrow('UNBOUND');
    const incoming = createCustomerJourneyImporter(pool, {
      tenant,
      station: site,
      origin: 'CUP',
      kinds: ['ORDER', 'MONEY'],
      accountIds: [order.accountId],
      verifier: publicKey,
      stillCurrent: () => Promise.resolve(true),
    });
    const deliver = (fact: unknown) => {
      const body = JSON.stringify({ ...envelope, fact });
      return incoming(body, signature(body));
    };
    await expect(deliver({ ...order, accountId: randomUUID() })).rejects.toThrow(
      'EVIDENCE_INVALID',
    );
    await deliver(order);
    await deliver(refund);
    expect(await read('finance')).toMatchObject({
      data: {
        items: [{ data: { netMinor: null, flags: ['REFUND_UNBOUND'] } }],
      },
    });
    const panel = { action: 'analytics', period: 'ALL' };
    expect(await operator(panel)).toMatchObject({
      data: {
        current: { bookings: 2, cancelled: 1, money: [{ net: null, unknown: 1 }, { net: null }] },
      },
    });
    const results = await Promise.all([write(paid), write(paid)]);
    expect(results.map((x) => x.replayed).sort()).toEqual([false, true]);
    await expect(write({ ...paid, data: { ...paid.data, amountMinor: 1200 } })).rejects.toThrow(
      'CONFLICT',
    );
    await expect(write({ ...paid, operationId: randomUUID() })).rejects.toThrow('CONFLICT');
    await write(lunda, 'LUNDA');
    await write(external, 'LUNDA');
    expect(await search('z-590')).toMatchObject({ data: { total: 1 } });
    const money = await read('finance');
    expect(rowsOf(money).find((x) => x.seller === 'PADLHUB')).toMatchObject({
      netMinor: 700000,
      flags: ['PAID_WITHOUT_SERVICE'],
      review: 'OPEN',
    });
    expect(rowsOf(money).find((x) => x.seller === 'LUNDA')).toMatchObject({
      netMinor: 320000,
      flags: [],
    });
    expect(await operator(panel)).toMatchObject({
      data: { current: { money: [{ net: 700000 }, { net: 320000 }] } },
    });
    expect(await operator({ ...panel, client: userId, seller: 'LUNDA' })).toMatchObject({
      data: { current: { bookings: 0, money: [{ net: null }, { net: 320000 }] } },
    });
    // A malformed legacy import must not expand the response with unrecognised data.
    await admin.query(
      "update integration.customer_journey set payload=payload||jsonb_build_object('memo','PRIVATE_VALUE') where tenant_id=$1 and operation_id=$2",
      [tenant, paid.operationId],
    );
    expect(JSON.stringify(await read('finance'))).not.toContain('PRIVATE_VALUE');
    expect(JSON.stringify(money)).not.toContain(order.accountId);
    await write({
      ...order,
      revision: 2,
      data: { ...order.data, service: 'ISSUED', reconciled: true },
    });
    expect(rowsOf(await read('finance')).find((x) => x.seller === 'PADLHUB')).toMatchObject({
      review: 'RESOLVED',
      netMinor: 700000,
    });
    for (let n = 2; n <= 8; n++) await write({ ...sport, revision: n });
    const page = await read('sport');
    if (!page.ok) throw new Error('page');
    const { items, next } = page.data as { items: { revision: number }[]; next: string };
    expect(items.map((i) => i.revision)).toEqual([8, 7, 6, 5, 4, 3]);
    expect(await read('sport', next)).toMatchObject({
      data: { items: [{ revision: 2 }, { revision: 1 }], next: null },
    });
    expect((await read('rights', next)).ok).toBe(false);
    expect((await receiver()(issue({ action: 'finance', id: userId }))).ok).toBe(false);
    let calls = 0;
    const refused = createCustomerJourneyWriter(pool, {
      tenant,
      station: site,
      origin: 'CUP',
      authorize: () => Promise.resolve(++calls === 1),
    });
    await expect(refused({ ...sport, revision: 9 })).rejects.toThrow('DENIED');
    expect(
      (
        await admin.query(
          'select 1 from integration.customer_journey where tenant_id=$1 and station_id=$2 and revision=9',
          [tenant, site],
        )
      ).rowCount,
    ).toBe(0);
    await withTenantTransaction(pool, other, async (client) => {
      expect(
        (
          await client.query('select 1 from integration.customer_journey where tenant_id=$1', [
            tenant,
          ])
        ).rowCount,
      ).toBe(0);
    });
    await admin.query(
      "insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,'PLAYER',$5)",
      [tenant, site, sourceId, second.id, payer],
    );
    const hidden = await read('rights');
    expect(JSON.stringify(hidden)).not.toContain('B-405');
    expect(await search('B-405')).toMatchObject({ data: { total: 0 } });
    expect(hidden).toMatchObject({
      data: { partial: true, items: [{ data: { hidden: 0 } }, { data: { hidden: 1, used: 2 } }] },
    });
    await admin.query(
      "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2 and source_id=$3",
      [tenant, site, sourceId],
    );
    expect((await read('finance')).ok).toBe(false);
    await expect(write(paid)).rejects.toThrow('UNBOUND');
  });

  it('commits verified Lunda pages once, keeps the cursor atomic and isolates guests and amounts', async () => {
    const account = randomUUID(),
      site = randomUUID(),
      court = randomUUID(),
      userId = randomUUID();
    const binding = {
      tenant,
      station: site,
      account,
      courts: [court],
      verifier: publicKey,
      stillCurrent: () => Promise.resolve(true),
    };
    const importPage = createCustomerLundaImporter(pool, binding);
    const instant = (n: number) => '2026-01-0' + n + 'T00:00:00.000000Z';
    const first = {
      booking: 'a'.repeat(64),
      updated: instant(1),
      guest: null,
      status: 'PAID',
      slots: [{ court, start: '2026-01-15T10:00:00.000Z', minutes: 90 }],
      paidMinor: 340000,
      refundedMinor: 20000,
      netMinor: 320000,
    };
    const input = {
      tenant,
      station: site,
      account,
      page: randomUUID(),
      purpose: 'cup.lunda.v1',
      issued: Date.now(),
      position: { before: null, after: instant(1) },
      orders: [first],
    };
    function signed(value: unknown, run = importPage) {
      const raw = JSON.stringify(value);
      return run(raw, sign(null, Buffer.from(raw), privateKey).toString('base64url'));
    }
    await expect(importPage('{}', 'invalid')).rejects.toThrow('INVALID');
    for (const bad of [
      { ...input, account: randomUUID() },
      { ...input, station: second },
      { ...input, orders: [{ ...first, phone: 'private' }] },
      { ...input, orders: [{ ...first, guest: 'd'.repeat(64) }] },
      { ...input, orders: [{ ...first, slots: [{ ...first.slots[0], court: randomUUID() }] }] },
    ])
      await expect(signed(bad)).rejects.toThrow('INVALID');
    let checked = 0;
    await expect(
      signed(
        input,
        createCustomerLundaImporter(pool, {
          ...binding,
          stillCurrent: () => Promise.resolve(++checked === 1),
        }),
      ),
    ).rejects.toThrow('INVALID');
    const race = await Promise.all([signed(input), signed(input)]);
    expect(race.filter((x) => x.replayed)).toHaveLength(1);
    const page = {
      ...input,
      page: randomUUID(),
      position: { before: instant(1), after: instant(2) },
    };
    await expect(
      signed({ ...page, orders: [{ ...first, netMinor: 310000, refundedMinor: 30000 }] }),
    ).rejects.toThrow('VERSION_CONFLICT');
    const cancel = { ...first, status: 'CANCELLED', slots: [], updated: instant(2) };
    expect(await signed({ ...page, orders: [cancel] })).toMatchObject({ applied: 1 });
    await expect(signed({ ...page, page: randomUUID() })).rejects.toThrow('CURSOR_CONFLICT');
    const snapshot = { ...input, page: randomUUID(), position: null };
    expect(await signed(snapshot)).toMatchObject({ stale: 1 });
    const list = () =>
      admin.query<{ source_id: string; object_id: string }>(
        'select distinct source_id,object_id from integration.customer_lunda_orders where tenant_id=$1 and station_id=$2',
        [tenant, site],
      );
    const rows = await list();
    expect(rows.rowCount).toBe(1);
    const source = rows.rows[0]!.source_id;
    const call = (cmd: object, check = () => Promise.resolve(true)) =>
      receiver(site, check)(issue(cmd, { station: site }));
    const command = { action: 'lunda', id: source, userId: null };
    expect(await call(command)).toMatchObject({
      data: { total: 1, items: [{ cancelled: true, temporary: true, money: null }] },
    });
    const answer = await call({ ...command, money: true });
    expect(answer).toMatchObject({
      data: { missing: 0, items: [{ money: { netMinor: 320000, refundedMinor: 20000 } }] },
    });
    expect(JSON.stringify(answer)).not.toContain(first.booking);
    expect((await call({ ...command, userId: player })).ok).toBe(false);
    const stable = {
      ...first,
      guest: 'e'.repeat(64),
      booking: 'b'.repeat(64),
      paidMinor: null,
      refundedMinor: null,
      netMinor: null,
    };
    const otherOrder = { ...stable, booking: 'c'.repeat(64) };
    const trusted = createCustomerLundaImporter(pool, { ...binding, allowVerifiedGuests: true });
    await signed({ ...snapshot, page: randomUUID(), orders: [stable, otherOrder] }, trusted);
    const stableRows = (await list()).rows.filter((row) => row.source_id !== source);
    expect(stableRows).toHaveLength(2);
    expect(stableRows[0]!.source_id).toBe(stableRows[1]!.source_id);
    await expect(
      signed({
        ...snapshot,
        page: randomUUID(),
        orders: [{ ...stable, updated: instant(3), guest: null }],
      }),
    ).rejects.toThrow('GUEST_REVIEW');
    const id = stableRows[0]!.source_id;
    expect(await call({ ...command, id, money: true })).toMatchObject({
      data: { total: 2, missing: 2 },
    });
    await admin.query('insert into identity.users(tenant_id,id) values($1,$2)', [tenant, userId]);
    await admin.query(
      "update integration.customer_links set user_id=$3,state='LINKED',proof_id=gen_random_uuid() where tenant_id=$1 and station_id=$2",
      [tenant, site, userId],
    );
    expect((await call(command)).ok).toBe(false);
    expect(await call({ ...command, userId, money: true })).toMatchObject({
      data: { total: 3, missing: 2 },
    });
    // A provider booking ID cannot certify the person on its next revision.
    const changed = {
      ...page,
      page: randomUUID(),
      position: { before: instant(2), after: instant(3) },
      orders: [{ ...first, updated: instant(3) }],
    };
    await expect(signed(changed)).rejects.toThrow('GUEST_REVIEW');
    expect(await signed({ ...snapshot, page: randomUUID(), orders: [cancel] })).toMatchObject({
      duplicate: 1,
    });
    let tries = 0;
    expect(
      (
        await call({ ...command, userId }, async () => {
          if (++tries === 2)
            await admin.query(
              "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2",
              [tenant, site],
            );
          return true;
        })
      ).ok,
    ).toBe(false);
    // Revocation keeps the journal importable without disclosing it to the old user.
    const candidateLock = "hashtextextended('customer-import:' || $1::uuid::text,0)";
    let checks = 0;
    const guarded = createCustomerLundaImporter(pool, {
      ...binding,
      stillCurrent: async () => {
        if (++checks === 2) {
          const attempt = await admin.query<{ acquired: boolean }>(
            `select pg_try_advisory_xact_lock(${candidateLock}) acquired`,
            [tenant],
          );
          expect(attempt.rows[0]?.acquired).toBe(false);
        }
        return true;
      },
    });
    expect(await signed(changed, guarded)).toMatchObject({ applied: 1 });
    expect(checks).toBe(2);
    expect((await call({ ...command, userId })).ok).toBe(false);
    const review = {
      ...changed,
      page: randomUUID(),
      position: { before: instant(3), after: instant(4) },
      orders: [{ ...cancel, updated: instant(4) }],
    };
    const writer = await admin.connect();
    try {
      await writer.query('begin');
      await writer.query(`select pg_advisory_xact_lock(${candidateLock})`, [tenant]);
      await writer.query(
        "update integration.customer_links set state='REVIEW',proof_id=null,version=version+1 where tenant_id=$1 and station_id=$2 and source_id=$3",
        [tenant, site, source],
      );
      const delivery = signed(review).catch((err: Error) => err);
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        const locks = await writer.query<{ waiting: boolean }>(
          'select exists(select 1 from pg_locks where pg_backend_pid()=any(pg_blocking_pids(pid)) and not granted) waiting',
        );
        waiting = !!locks.rows[0]?.waiting;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await writer.query('commit');
      expect(await delivery).toMatchObject({ message: 'CUSTOMER_LUNDA_GUEST_REVIEW' });
      const receipt = await writer.query(
        'select 1 from integration.customer_lunda_pages where tenant_id=$1 and page_id=$2',
        [tenant, review.page],
      );
      expect(receipt.rowCount).toBe(0);
      const cursor = await writer.query(
        'select 1 from integration.customer_lunda_cursors where tenant_id=$1 and station_id=$2 and account_id=$3 and position=$4',
        [tenant, site, account, instant(3)],
      );
      expect(cursor.rowCount).toBe(1);
    } finally {
      await writer.query('rollback');
      writer.release();
    }
    await withTenantTransaction(pool, other, async (client) => {
      expect(
        (
          await client.query('select 1 from integration.customer_lunda_orders where tenant_id=$1', [
            tenant,
          ])
        ).rowCount,
      ).toBe(0);
    });
  });

  it('isolates private work, preserves history, redacts and rolls back a revoked command', async () => {
    const site = randomUUID(),
      team = randomUUID(),
      source = randomUUID(),
      a = 'a'.repeat(64),
      b = 'b'.repeat(64),
      d = 'd'.repeat(64);
    await admin.query(
      "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','test','PROFILE',$3)",
      [tenant, source, source],
    );
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,user_id,state,proof_id) values($1,$2,$3,$4,'LINKED',gen_random_uuid())",
      [tenant, site, source, player],
    );
    await admin.query(
      `insert into integration.customer_team_members(tenant_id,station_id,staff,team_id,alias,active)
 values($1,$2,$3,$6,'ONE',true),($1,$2,$4,$6,'TWO',true),($1,$2,$5,$7,'THREE',true)`,
      [tenant, site, a, b, d, team, randomUUID()],
    );
    const card = { id: player, source };
    const run = (cmd: object, staff = a, check = () => Promise.resolve(true)) =>
      receiver(site, check)(issue(cmd, { station: site, staff }));
    const base = {
      tenant,
      station: site,
      kind: 'CONTACT' as const,
      verifier: publicKey,
      stillCurrent: () => Promise.resolve(true),
    };
    const publish = createCustomerOfferImporter(admin, base);
    const plan = {
      ...card,
      tenant,
      station: site,
      staff: a,
      kind: 'CONTACT',
      purpose: 'customer.offer.v1',
      target: player,
      version: 1,
      proof: randomUUID(),
      plan: randomUUID(),
      issued: Date.now(),
      expires: Date.now() + 45000,
      effects: { type: 'CONTACT', channel: 'PHONE', verified: true },
    };
    const issuePlan = (p: object) => {
      const raw = JSON.stringify(p);
      return publish(raw, sign(null, Buffer.from(raw), privateKey).toString('base64url'));
    };
    for (const bad of [
      { ...plan, proof: null },
      { ...plan, kind: 'LEVEL' },
      { ...plan, staff: 'c'.repeat(64) },
      { ...plan, effects: { ...plan.effects, email: 'private' } },
      { ...plan, expires: plan.issued - 1 },
    ])
      await expect(issuePlan(bad)).rejects.toThrow('OFFER_INVALID');
    expect((await issuePlan(plan)).replayed).toBe(false);
    expect((await issuePlan(plan)).replayed).toBe(true);
    await expect(issuePlan({ ...plan, plan: randomUUID() })).rejects.toThrow('OFFER_INVALID');
    const offers = { ...card, action: 'offers', kind: 'CONTACT' };
    const prepared = await run(offers);
    expect(prepared).toMatchObject({
      data: { items: [{ effects: plan.effects, plan: plan.plan }] },
    });
    expect(JSON.stringify(prepared)).not.toContain(plan.proof);
    expect(await run(offers, b)).toMatchObject({ data: { items: [] } });
    const submit = {
      ...offers,
      action: 'requestOwner',
      plan: plan.plan,
      commandKey: randomUUID(),
      reason: 'CUSTOMER_REQUEST',
    };
    let auth = 0;
    expect((await run(submit, a, () => Promise.resolve(++auth === 1))).ok).toBe(false);
    expect((await run(submit, b)).ok).toBe(false);
    expect((await run({ ...submit, proof: plan.proof })).ok).toBe(false);
    const receipts = await Promise.all([run(submit), run(submit)]);
    expect(receipts[0]).toMatchObject({ ok: true });
    expect(receipts[0]).toEqual(receipts[1]);
    expect(await run({ ...submit, commandKey: randomUUID() })).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    const nextPlan = { ...plan, plan: randomUUID(), proof: randomUUID() };
    await issuePlan(nextPlan);
    expect(await run({ ...submit, plan: nextPlan.plan, commandKey: randomUUID() })).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    expect(
      (
        await admin.query('select 1 from integration.customer_owner_requests where tenant_id=$1', [
          tenant,
        ])
      ).rowCount,
    ).toBe(1);
    const requestId = (
      await admin.query<{ request_id: string }>(
        'select request_id from integration.customer_owner_requests where tenant_id=$1 and plan_id=$2',
        [tenant, plan.plan],
      )
    ).rows[0]!.request_id;
    const paused = {
      ...base,
      signal: AbortSignal.abort(),
      permitted: () => {
        throw Error('stopped permission check');
      },
      execute: () => {
        throw Error('stopped send');
      },
      lookup: () => {
        throw Error('stopped lookup');
      },
    };
    const stopped = createCustomerOwnerQueue(admin, paused);
    const idle = { APPLIED: 0, REJECTED: 0, UNKNOWN: 0, errors: 0 };
    expect(await stopped()).toEqual(idle);
    expect(await stopped('RECONCILE')).toEqual(idle);
    expect(await createCustomerOwnerDelivery(admin, paused)(requestId)).toBe('UNKNOWN');
    const reviewQueue = createCustomerOwnerQueue(admin, {
      ...base,
      permitted: () => Promise.resolve(true),
      execute: () => {
        throw Error('must never send');
      },
      lookup: () => Promise.resolve('UNKNOWN' as const),
    });
    expect(await reviewQueue('RECONCILE')).toEqual({
      APPLIED: 0,
      REJECTED: 0,
      UNKNOWN: 0,
      errors: 0,
    });
    expect(
      await admin.query(
        'select 1 from integration.customer_owner_receipts where tenant_id=$1 and request_id=$2',
        [tenant, requestId],
      ),
    ).toMatchObject({ rowCount: 0 });
    let sent = 0,
      permissionChecks = 0,
      settled = false;
    const delivery = createCustomerOwnerDelivery(admin, {
      ...base,
      permitted: () => Promise.resolve(++permissionChecks <= 2),
      execute: (job) => {
        expect(job.proof).toBe(plan.proof);
        sent++;
        return Promise.reject(Error('lost receipt'));
      },
      lookup: () => Promise.resolve(settled ? 'APPLIED' : 'UNKNOWN'),
    });
    expect(await Promise.all([delivery(requestId), delivery(requestId)])).toEqual([
      'UNKNOWN',
      'UNKNOWN',
    ]);
    expect(sent).toBe(1);
    expect(permissionChecks).toBe(2);
    expect(await stopped('RECONCILE')).toEqual(idle);
    expect(await run(offers)).toMatchObject({ data: { history: [{ state: 'CLAIMED' }] } });
    settled = true;
    const queue = createCustomerOwnerQueue(admin, {
      ...base,
      permitted: () => Promise.resolve(true),
      execute: () => {
        sent++;
        return Promise.resolve('UNKNOWN');
      },
      lookup: () => Promise.resolve('APPLIED'),
    });
    expect(await queue('RECONCILE')).toMatchObject({ APPLIED: 1, errors: 0 });
    expect(await queue()).toMatchObject({ APPLIED: 0, UNKNOWN: 0 });
    expect(await delivery(requestId)).toBe('APPLIED');
    expect(await delivery(requestId)).toBe('APPLIED');
    expect(sent).toBe(1);
    expect(await run(offers)).toMatchObject({ data: { history: [{ state: 'APPLIED' }] } });
    const another = {
      ...plan,
      plan: randomUUID(),
      proof: randomUUID(),
      effects: { ...plan.effects, channel: 'EMAIL' },
    };
    await issuePlan(another);
    expect(await run({ ...submit, plan: another.plan, commandKey: randomUUID() })).toMatchObject({
      ok: true,
    });
    let dispatchChecks = 0;
    const revoked = createCustomerOwnerQueue(admin, {
      ...base,
      permitted: () => Promise.resolve(++dispatchChecks === 1),
      execute: () => {
        sent++;
        return Promise.resolve('APPLIED');
      },
      lookup: () => Promise.resolve('UNKNOWN'),
    });
    expect(await revoked()).toEqual({ ...idle, REJECTED: 1 });
    expect(dispatchChecks).toBe(2);
    expect(sent).toBe(1);
    for (const hangAt of [1, 2]) {
      const queued = { ...another, plan: randomUUID(), proof: randomUUID() };
      await issuePlan(queued);
      expect(await run({ ...submit, plan: queued.plan, commandKey: randomUUID() })).toMatchObject({
        ok: true,
      });
      const stop = new AbortController();
      let checks = 0;
      let observed: AbortSignal | undefined;
      let finish!: (allowed: boolean) => void;
      const late = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      const pending = createCustomerOwnerQueue(admin, {
        ...base,
        signal: stop.signal,
        permitted: (_job, signal) => {
          if (++checks !== hangAt) return Promise.resolve(true);
          observed = signal;
          queueMicrotask(() => stop.abort());
          return late;
        },
        execute: () => {
          sent++;
          return Promise.resolve('APPLIED');
        },
        lookup: () => Promise.resolve('UNKNOWN'),
      });
      let timedOut = false;
      const guard = setTimeout(() => {
        timedOut = true;
        finish(true);
      }, 2000);
      try {
        expect(await pending()).toEqual({ ...idle, REJECTED: 1 });
        expect(timedOut).toBe(false);
        expect(observed?.aborted).toBe(true);
        expect(checks).toBe(hangAt);
      } finally {
        clearTimeout(guard);
        finish(true);
      }
      expect(await pending()).toEqual(idle);
      expect(sent).toBe(1);
    }
    // Simulate a delayed event loop without sleeping or letting a real timer fire.
    for (const slowCheck of [1, 2]) {
      const queued = { ...another, plan: randomUUID(), proof: randomUUID() };
      await issuePlan(queued);
      expect(await run({ ...submit, plan: queued.plan, commandKey: randomUUID() })).toMatchObject({
        ok: true,
      });
      let checks = 0;
      const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
      try {
        const slow = createCustomerOwnerQueue(admin, {
          ...base,
          permitted: () => {
            if (++checks === slowCheck) clock.mockReturnValue(5010);
            return Promise.resolve(true);
          },
          execute: () => {
            sent++;
            return Promise.resolve('APPLIED');
          },
          lookup: () => Promise.resolve('UNKNOWN'),
        });
        expect(await slow()).toEqual({ ...idle, REJECTED: 1 });
        expect(checks).toBe(slowCheck);
        expect(sent).toBe(1);
      } finally {
        clock.mockRestore();
      }
    }
    const analytics = { action: 'analytics', period: 30 };
    expect(await run(analytics)).toMatchObject({
      ok: true,
      data: { current: { players: 0, bookings: 0 }, segments: [] },
    });
    expect(
      (await run({ ...analytics, action: 'networkAnalytics', sites: [site, station] })).ok,
    ).toBe(false);
    expect((await run({ ...analytics, client: payer })).ok).toBe(false);
    const rule = { mode: 'all', conditions: [{ type: 'VISIT', days: 30, min: 1, exclude: true }] };
    expect(await run({ action: 'segmentPreview', rule })).toMatchObject({
      data: { count: 0, unknown: 1 },
    });
    const save = {
      action: 'segmentSave',
      segment: randomUUID(),
      version: 0,
      commandKey: randomUUID(),
      name: 'Тест',
      rule,
      archive: false,
    };
    let checked = 0;
    expect((await run(save, a, () => Promise.resolve(++checked < 2))).ok).toBe(false);
    expect(await run(analytics)).toMatchObject({ data: { segments: [] } });
    const pair = await Promise.all([run(save), run(save)]);
    expect(pair[0]).toMatchObject({ ok: true, data: { version: 1 } });
    expect(pair[0]).toEqual(pair[1]);
    expect(await run({ ...save, name: 'Другое' })).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    expect(await run({ ...save, commandKey: randomUUID() })).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    expect(await recalculateCustomerSegments(admin, tenant, site, 'TIME')).toBe(0);
    await admin.query(
      "insert into integration.customer_coverage values($1,$2,'VISIT',current_date-45,current_date+1)",
      [tenant, site],
    );
    expect(await recalculateCustomerSegments(admin, tenant, site, 'FACT')).toBe(1);
    const nested = {
      mode: 'all',
      conditions: [
        { type: 'VISIT', days: 30, min: 1, exclude: true, group: 1 },
        { type: 'PAYMENT', days: 30, min: 1, exclude: true, group: 1 },
      ],
    };
    expect(await run({ action: 'segmentPreview', rule: nested })).toMatchObject({
      data: { count: 1, unknown: 0 },
    });
    expect(await run({ action: 'segmentPreview', rule: { ...nested, mode: 'any' } })).toMatchObject(
      { data: { count: 0, unknown: 1 } },
    );
    expect(await run({ ...analytics, client: player })).toMatchObject({
      data: { history: [{ decision: 'IN', cause: 'FACT' }, { decision: 'UNKNOWN' }] },
    });
    expect(
      await run({ ...save, commandKey: randomUUID(), version: 1, archive: true }),
    ).toMatchObject({ ok: true });
    expect(await run({ ...analytics, client: player })).toMatchObject({
      data: {
        segments: [],
        history: [
          { decision: 'OUT', cause: 'ARCHIVE' },
          { decision: 'IN' },
          { decision: 'UNKNOWN' },
        ],
      },
    });
    expect(await run({ ...analytics, period: 'ALL' })).toMatchObject({
      data: { versions: [{ cause: 'TIME' }] },
    });
    await admin.query(
      'update integration.customer_links set version=version+1 where tenant_id=$1 and station_id=$2',
      [tenant, site],
    );
    expect(await run({ ...analytics, client: player })).toMatchObject({
      data: { history: [{ decision: 'OUT' }, { decision: 'IN' }, { decision: 'UNKNOWN' }] },
    });
    let recheck = 0;
    expect(
      (
        await run({ ...analytics, client: player }, a, async () => {
          if (++recheck === 2)
            await admin.query(
              'update integration.customer_links set version=version+1,proof_id=gen_random_uuid() where tenant_id=$1 and station_id=$2',
              [tenant, site],
            );
          return true;
        })
      ).ok,
    ).toBe(false);
    expect(await run({ ...analytics, client: player })).toMatchObject({ data: { history: [] } });
    expect((await run({ ...save, name: 'Группа 123-456' })).ok).toBe(false);
    const note = {
      ...card,
      action: 'noteAdd',
      commandKey: randomUUID(),
      visibility: 'TEAM',
      body: 'Проверить цену',
      pin: null,
      category: 'PRICE',
    };
    const list = { ...card, action: 'notes' };
    for (const bad of [
      { ...note, id: payer },
      { ...note, body: 'phone 12345678' },
      { ...note, ref: 'Q-88' },
      { ...note, staff: a },
      { ...note, visibility: 'PUBLIC' },
    ])
      expect((await run(bad)).ok).toBe(false);
    expect((await run(list, 'e'.repeat(64))).ok).toBe(false);
    const [x, y] = await Promise.all([run(note), run(note)]);
    expect(x).toEqual(y);
    if (!x.ok) throw new Error('note');
    const { item } = x.data as { item: string };
    expect(await run({ ...note, body: 'Замена' })).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    expect(await run(list, d)).toMatchObject({ data: { items: [] } });
    expect(await run(list, b)).toMatchObject({
      data: { items: [{ body: note.body, version: 1 }] },
    });
    const edit = { ...card, item, action: 'noteEdit', body: 'Проверено', version: 1, pin: null };
    const race = await Promise.all([
      run({ ...edit, commandKey: randomUUID() }),
      run({ ...edit, commandKey: randomUUID() }, b),
    ]);
    expect(race.filter((v) => v.ok)).toHaveLength(1);
    expect(race).toContainEqual({ ok: false, error: 'CUSTOMER_VERSION_CONFLICT' });
    expect(await run({ ...list, query: 'цену' })).toMatchObject({ data: { items: [] } });
    let checks = 0;
    const erase = { ...card, item, action: 'noteErase', version: 2, commandKey: randomUUID() };
    expect((await run(erase, a, () => Promise.resolve(++checks === 1))).ok).toBe(false);
    expect(await run({ ...list, item })).toMatchObject({
      data: { items: [{ body: edit.body }, { body: note.body }] },
    });
    await expect(
      withTenantTransaction(pool, tenant, (client) =>
        client.query(
          "update integration.customer_team_history set body='replace' where item_id=$1",
          [item],
        ),
      ),
    ).rejects.toThrow();
    expect((await run(erase)).ok).toBe(true);
    expect(await run({ ...list, item })).toMatchObject({
      data: { items: [{ body: null }, { body: null }, { body: null }] },
    });
    expect((await run({ ...edit, version: 3, commandKey: randomUUID() })).ok).toBe(false);
    const events = await admin.query(
      'select payload from audit.outbox_events where tenant_id=$1 and aggregate_id=$2',
      [tenant, item],
    );
    expect(events.rowCount).toBe(3);
    expect(JSON.stringify(events.rows)).not.toContain('Провер');
    const task = {
      ...card,
      action: 'taskAdd',
      commandKey: randomUUID(),
      due: new Date(Date.now() + 3600000).toISOString(),
      assignee: 'ONE',
      category: 'PRICE',
      priority: 1,
    };
    expect((await run({ ...task, assignee: 'THREE' })).ok).toBe(false);
    const created = await run(task);
    if (!created.ok) throw new Error('task');
    const work = { ...card, item: (created.data as { item: string }).item };
    expect(
      (
        await run({
          ...work,
          action: 'taskAssign',
          commandKey: randomUUID(),
          version: 1,
          assignee: 'TWO',
        })
      ).ok,
    ).toBe(true);
    const move = (version: number, state: string, reason: string) =>
      run({ ...work, action: 'taskMove', version, state, reason, commandKey: randomUUID() }, b);
    expect((await move(2, 'DONE', 'RESOLVED')).ok).toBe(false);
    expect((await move(2, 'WORKING', 'START')).ok).toBe(true);
    expect((await move(3, 'DONE', 'RESOLVED')).ok).toBe(true);
    expect(await run({ action: 'taskQueue' })).toMatchObject({ data: { items: [] } });
    expect((await move(4, 'NEW', 'REOPEN')).ok).toBe(true);
    expect(await run({ action: 'taskQueue' }, d)).toMatchObject({ data: { items: [] } });
    expect(await run({ action: 'taskQueue' }, b)).toMatchObject({
      data: { items: [{ source, assignee: 'TWO', version: 5 }] },
    });
    const prefs = {
      action: 'preferenceEdit',
      ...card,
      commandKey: randomUUID(),
      version: 0,
      language: 'EN',
      address: 'FORMAL',
      reason: 'CORRECTION',
    };
    expect((await run({ ...prefs, contact: 'untrusted' })).ok).toBe(false);
    expect((await run(prefs)).ok).toBe(true);
    expect(await run({ ...prefs, commandKey: randomUUID() }, b)).toMatchObject({
      error: 'CUSTOMER_VERSION_CONFLICT',
    });
    expect(await run({ ...card, action: 'preferences' }, d)).toMatchObject({
      data: { items: [{ language: 'EN' }] },
    });
    let calls = 0;
    await run({ action: 'taskQueue' }, a, async () => {
      if (++calls === 2)
        await admin.query(
          "update integration.customer_links set state='REVOKED',user_id=null where tenant_id=$1 and station_id=$2",
          [tenant, site],
        );
      return true;
    }).then((result) => expect(result).toMatchObject({ data: { items: [] } }));
    expect((await run(note)).ok).toBe(false);
  });

  it('CL08 creates a single CL05 task, fences stale workers and preserves idempotency on rollback', async () => {
    const site = randomUUID(),
      team = randomUUID(),
      source = randomUUID(),
      staff = 'a'.repeat(64),
      object = randomUUID(),
      operation = randomUUID(),
      rule = randomUUID();
    const run = (cmd: object, check = () => Promise.resolve(true)) =>
      receiver(site, check)(issue(cmd, { station: site }));
    await admin.query(
      "insert into integration.customer_sources(tenant_id,id,provider,account,kind,external_id) values ($1,$2,'VIVA','test','PROFILE',$3)",
      [tenant, source, source],
    );
    await admin.query(
      "insert into integration.customer_links(tenant_id,station_id,source_id,user_id,state,proof_id) values ($1,$2,$3,$4,'LINKED',gen_random_uuid())",
      [tenant, site, source, player],
    );
    await admin.query(
      "insert into integration.customer_team_members(tenant_id,station_id,staff,team_id,alias,active) values($1,$2,$3,$4,'LEAD',true)",
      [tenant, site, staff, team],
    );
    await admin.query(
      "insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values($1,$2,$3,$4,'LOGIN_ACTOR',$5)",
      [tenant, site, source, object, player],
    );
    const event = async (n: number, code: string) => {
      const eid = randomUUID();
      await admin.query(
        `insert into integration.customer_events(tenant_id,station_id,id,ordinal,schema_version,source,source_event_id,operation_id,request_id,actor_id,requester_id,object_type,object_id,object_version,channel,app_version,event_type,code,occurred_at,received_at,digest,operation_digest)
 values($1,$2,$3,$4,1,'CUP',$3,$5,$6,$7,$7,'BOOKING',$8,1,'CUP','UNKNOWN',$9,$10,now(),now(),repeat('a',64),repeat('a',64))`,
        [
          tenant,
          site,
          eid,
          n,
          operation,
          randomUUID(),
          player,
          object,
          code === 'BOOKED' ? 'DECISION' : 'FAILURE',
          code,
        ],
      );
      await admin.query(
        `insert into integration.customer_event_subjects values($1,$2,$3,$4,$5,'LOGIN_ACTOR',$6)`,
        [tenant, site, eid, object, source, player],
      );
    };
    const from = new Date(Date.now() - 86400000).toISOString(),
      until = new Date(Date.now() + 86400000).toISOString();
    const base = { name: 'Контроль', assignee: 'LEAD', from, until, daily: 1, delay: 0 };
    const cfg = { ...base, kind: 'FAILURE', minutes: 15, threshold: 3 };
    for (const x of [
      cfg,
      { ...base, kind: 'EXPIRY', days: 7 },
      { ...base, kind: 'UNFULFILLED', delay: 5 },
    ]) {
      expect(await run({ action: 'automationPreview', spec: x })).toMatchObject({
        ok: true,
        data: { eligible: 0 },
      });
    }
    const draft = {
      action: 'automationSave',
      rule,
      version: 0,
      spec: cfg,
      commandKey: randomUUID(),
    };
    for (const x of [
      { ...cfg, delivery: 'IN_APP' },
      { ...cfg, sql: 'private' },
      { ...cfg, kind: 'PAYMENT' },
      { ...cfg, daily: 0 },
    ]) {
      expect((await run({ ...draft, spec: x })).ok).toBe(false);
    }
    expect(await run(draft)).toMatchObject({ data: { version: 1, state: 'DRAFT' } });
    const change = (version: number, action: string) =>
      run({ action: 'automationState', rule, change: action, version, commandKey: randomUUID() });
    expect(await change(1, 'PUBLISH')).toMatchObject({ data: { version: 2, state: 'LIVE' } });
    expect(await run({ action: 'automationList', rule })).toMatchObject({
      data: { versions: [{ version: 2 }, { version: 1 }], members: [] },
    });
    expect(await change(1, 'PUBLISH')).toMatchObject({ error: 'CUSTOMER_VERSION_CONFLICT' });
    await event(1, 'TECHNICAL');
    await event(2, 'TECHNICAL');
    await event(3, 'TECHNICAL');
    expect(await run({ action: 'automationPreview', spec: cfg })).toMatchObject({
      data: { eligible: 1, actions: 1 },
    });
    expect(await run({ action: 'taskQueue' })).toMatchObject({ data: { items: [] } });
    const poll = { action: 'automationRun', rule, version: 2, commandKey: randomUUID() };
    let n = 0;
    expect((await run(poll, () => Promise.resolve(++n === 1))).ok).toBe(false);
    expect(await run({ action: 'taskQueue' })).toMatchObject({ data: { items: [] } });
    const worker = {
      tenant,
      station: site,
      team,
      staff,
      correlation: randomUUID(),
      rule,
      version: 2,
      permitted: () => Promise.resolve(true),
    };
    await Promise.all([run(poll), runCustomerAutomation(pool, worker)]);
    expect(await run({ action: 'taskQueue' })).toMatchObject({
      data: { items: [{ state: 'NEW', category: 'BOOKING' }] },
    });
    expect((await run(poll)).ok).toBe(true);
    expect(await change(2, 'PAUSE')).toMatchObject({ data: { state: 'PAUSED' } });
    await event(4, 'BOOKED');
    expect((await runCustomerAutomation(pool, worker)).ok).toBe(false);
    expect(await change(3, 'RESUME')).toMatchObject({ data: { version: 4 } });
    expect(await run({ ...poll, version: 4, commandKey: randomUUID() })).toMatchObject({
      data: { stopped: 1 },
    });
    expect(await run({ action: 'taskQueue' })).toMatchObject({ data: { items: [] } });
    expect(await run({ action: 'automationPauseAll', commandKey: randomUUID() })).toMatchObject({
      data: { paused: 1 },
    });
    expect(await change(5, 'ARCHIVE')).toMatchObject({ data: { state: 'ARCHIVED' } });
    expect(await run({ action: 'automationList' })).toMatchObject({
      data: { items: [], log: [{ status: 'CLOSED' }, { status: 'TASK' }, { status: 'PENDING' }] },
    });
    // Pretend both rules were activated before today's source events, without
    // changing the clock used by command authentication.
    const activate = async (spec: object) => {
      const newRule = randomUUID();
      expect((await run({ ...draft, rule: newRule, spec, commandKey: randomUUID() })).ok).toBe(
        true,
      );
      expect(
        (
          await run({
            action: 'automationState',
            rule: newRule,
            version: 1,
            commandKey: randomUUID(),
            change: 'PUBLISH',
          })
        ).ok,
      ).toBe(true);
      await admin.query(
        "update integration.customer_rules set activated_at=now()-interval '2 days' where tenant_id=$1 and rule_id=$2 and version=2",
        [tenant, newRule],
      );
      return newRule;
    };
    const effect = (r: string) => run({ ...poll, rule: r, commandKey: randomUUID() });
    const stamp = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
    const sale = randomUUID(),
      right = randomUUID(),
      accountId = randomUUID();
    await admin.query(
      `insert into integration.customer_facts(tenant_id,station_id,source_id,object_id,participant,candidate_id) values
    ($1,$2,$3,$4,'PAYER',$5),($1,$2,$3,$6,'BENEFICIARY',$5)`,
      [tenant, site, source, sale, player, right],
    );
    const write = createCustomerJourneyWriter(pool, {
      tenant,
      station: site,
      origin: 'CUP',
      authorize: () => Promise.resolve(true),
    });
    const at = stamp(-10);
    const basis = {
      tenant,
      station: site,
      userId: player,
      sourceId: source,
      origin: 'CUP',
      channel: 'CUP',
      revision: 1,
      operationId: null,
      occurredAt: at,
      checkedAt: stamp(-1),
    };
    const purchase = {
      ...basis,
      kind: 'ORDER',
      ref: 'Z-10',
      participant: 'PAYER',
      id: sale,
      seller: 'PADLHUB',
      accountId,
      data: {
        service: 'MISSING',
        beneficiary: 'SELF',
        certificate: null,
        lines: [{ ref: 'I-1', priceMinor: 90000, discountMinor: 0 }],
        reconciled: true,
      },
    };
    const capture = {
      ...purchase,
      kind: 'MONEY',
      ref: 'P-18',
      operationId: randomUUID(),
      data: {
        type: 'CAPTURE',
        attempt: 'TRY-3',
        amountMinor: 90000,
        receipt: 'RC-1',
        payment: null,
      },
    };
    const refund = (ref: string, amountMinor: number) =>
      write({
        ...capture,
        ref,
        operationId: randomUUID(),
        data: { ...capture.data, type: 'REFUND', amountMinor, payment: 'P-18' },
      });
    await write(purchase);
    await write(capture);
    await admin.query(
      "insert into integration.customer_team_members(tenant_id,station_id,staff,team_id,alias,active) values($1,$2,$3,$4,'OTHER',true)",
      [tenant, site, 'd'.repeat(64), team],
    );
    const missing = await activate({ ...base, assignee: 'OTHER', kind: 'UNFULFILLED', delay: 5 });
    // A grant challenge can outlive the staff assignment. The partial action,
    // command receipt and task must all roll back.
    let checks = 0;
    const delayedRun = { ...poll, rule: missing, commandKey: randomUUID() };
    expect(
      (
        await run(delayedRun, async () => {
          if (++checks === 2)
            await admin.query(
              'update integration.customer_team_members set active=false where tenant_id=$1 and station_id=$2 and alias=$3',
              [tenant, site, 'OTHER'],
            );
          return true;
        })
      ).ok,
    ).toBe(false);
    expect(await run({ action: 'taskQueue' })).toMatchObject({ data: { items: [] } });
    await admin.query(
      'update integration.customer_team_members set active=true where tenant_id=$1 and station_id=$2 and alias=$3',
      [tenant, site, 'OTHER'],
    );
    expect(await run(delayedRun)).toMatchObject({ data: { tasks: 1 } });
    await refund('R-2', 12000);
    expect(await effect(missing)).toMatchObject({ data: { stopped: 0 } });
    expect(await run({ action: 'taskQueue' })).toMatchObject({
      data: { items: [{ state: 'NEW', category: 'PRICE' }] },
    });
    await refund('R-3', 78000);
    expect(await effect(missing)).toMatchObject({ data: { stopped: 1 } });
    const contract = {
      ...basis,
      kind: 'RIGHT',
      ref: 'A-40',
      participant: 'BENEFICIARY',
      id: right,
      data: {
        product: 'START',
        version: 1,
        validFrom: stamp(-14 * 1440),
        validUntil: stamp(7 * 1440),
        total: 10,
        spent: 3,
        restored: 1,
        reserved: 0,
        limit: 2,
        frozen: false,
        balanceMode: 'AFTER_RESERVES',
        balance: 8,
        bookings: [],
        outside: 0,
        quote: null,
      },
    };
    const expiry = await activate({ ...base, kind: 'EXPIRY', days: 7 });
    await write(contract);
    expect(await effect(expiry)).toMatchObject({ data: { grouped: 0 } });
    await write({ ...contract, revision: 2, data: { ...contract.data, renewed: false } });
    expect(await effect(expiry)).toMatchObject({ data: { grouped: 1 } });
    await admin.query(
      'update integration.customer_links set version=version+1 where tenant_id=$1 and station_id=$2',
      [tenant, site],
    );
    const history = { action: 'automationList', rule: expiry };
    expect(await run(history)).toMatchObject({ data: { members: [{ source }] } });
    await write({ ...contract, revision: 3 });
    expect(await effect(expiry)).toMatchObject({ data: { deferred: 1 } });
    expect(await run(history)).toMatchObject({ data: { members: [] } });
    await write({ ...contract, revision: 4, data: { ...contract.data, renewed: false } });
    expect(await effect(expiry)).toMatchObject({ data: { grouped: 0 } });
    expect(await run(history)).toMatchObject({ data: { members: [{ source }] } });
    await write({
      ...contract,
      revision: 5,
      data: { ...contract.data, frozen: true, renewed: false },
    });
    expect(await effect(expiry)).toMatchObject({ data: { deferred: 1 } });
    expect(await run(history)).toMatchObject({ data: { members: [] } });
    await write({ ...contract, revision: 6, data: { ...contract.data, renewed: false } });
    expect(await effect(expiry)).toMatchObject({ data: { queued: 0, grouped: 0 } });
    expect(await run(history)).toMatchObject({ data: { members: [{ source }] } });
    const observerPassword = randomUUID();
    const observer = 'pilot_' + randomUUID().replaceAll('-', '');
    await admin.query(`create role ${observer} login password '${observerPassword}' nosuperuser nobypassrls nocreatedb nocreaterole noinherit;
      grant usage on schema identity,integration to ${observer};
      grant select(tenant_id,id,status,updated_at) on identity.users to ${observer};
      grant select(tenant_id,station_id,source_id,user_id,state,version,changed_at) on integration.customer_links to ${observer};
      grant select(tenant_id,id,kind) on integration.customer_sources to ${observer};
      grant select on integration.customer_facts,
       integration.customer_card_current,integration.customer_card_facts,integration.customer_journey,
       integration.customer_journey_visible,integration.customer_events,integration.customer_owner_requests,
       integration.customer_owner_receipts to ${observer};
      grant select(tenant_id,station_id,plan_id) on integration.customer_owner_actions to ${observer}`);
    const observerPool = new Pool({ ...config, user: observer, password: observerPassword });
    try {
      const pseudonymKey = generateKeySync('hmac', { length: 256 });
      const h = (kind: string, value: string) =>
        createHmac('sha256', pseudonymKey)
          .update(JSON.stringify(['customer.pilot.v1', tenant, site, kind, value]))
          .digest('hex');
      const asOf = Date.now(),
        from = asOf - 86400000;
      const scope = {
        tenant: h('tenant', tenant),
        station: 'LYUBERTSY',
        service: 'RENTAL',
        build: 'b'.repeat(64),
        from,
        asOf,
        eventBudgetMs: 60000,
        pools: [],
      };
      const section = {
        version: 1,
        checkpoint: 'c'.repeat(64),
        from,
        through: asOf,
        complete: true,
        disputed: 0,
        rejected: 0,
      };
      const input = {
        run: randomUUID(),
        scope,
        coverage: Object.fromEntries(
          ['clients', 'guests', 'contracts', 'balances', 'tickets', 'events', 'queue'].map((k) => [
            k,
            section,
          ]),
        ),
      };
      const policy = {
        tenant,
        station: site,
        stationCode: scope.station,
        service: scope.service,
        build: scope.build,
        pseudonymKey,
        signingKey: privateKey,
        permitted: () => Promise.resolve(true),
      };
      const snapshot = createCustomerPilotSnapshot(observerPool, policy);
      const proof = await snapshot(input);
      expect(
        verify(
          null,
          Buffer.from(proof.payload),
          publicKey,
          Buffer.from(proof.signature, 'base64url'),
        ),
      ).toBe(true);
      for (const value of [tenant, site, player, right, staff, source])
        expect(proof.payload).not.toContain(value);
      expect(JSON.parse(proof.payload)).toMatchObject({
        run: input.run,
        part: 'after',
        content: {
          data: {
            clients: { rows: [{ id: h('client', player) }] },
            contracts: { rows: [{ id: h('contract', right), client: h('client', player) }] },
            balances: { rows: [{ remaining: 8, held: 0 }] },
          },
        },
      });
      await expect(snapshot({ ...input, scope: { ...scope, station: 'OTHER' } })).rejects.toThrow(
        'CUSTOMER_PILOT_UNAVAILABLE',
      );
      await expect(createCustomerPilotSnapshot(pool, policy)(input)).rejects.toThrow(
        'CUSTOMER_PILOT_UNAVAILABLE',
      );
      let grants = 0;
      await expect(
        createCustomerPilotSnapshot(observerPool, {
          ...policy,
          permitted: () => Promise.resolve(++grants === 1),
        })(input),
      ).rejects.toThrow('CUSTOMER_PILOT_UNAVAILABLE');
      expect(grants).toBe(2);
      await admin.query(`grant select(proof_id) on integration.customer_links to ${observer}`);
      await expect(snapshot(input)).rejects.toThrow('CUSTOMER_PILOT_UNAVAILABLE');
      await admin.query(`revoke select(proof_id) on integration.customer_links from ${observer}`);
      await expect(
        recalculateCustomerSegments(admin, tenant, site, 'TIME', () => false),
      ).rejects.toThrow('CUSTOMER_SEGMENTS_STOPPED');
    } finally {
      await observerPool.end();
      await admin.query(`drop owned by ${observer};drop role ${observer}`);
    }
    await write({ ...contract, revision: 7, data: { ...contract.data, renewed: true } });
    expect(await run(history)).toMatchObject({ data: { members: [] } });
    expect(await effect(expiry)).toMatchObject({ data: { stopped: 1 } });
    await withTenantTransaction(pool, other, async (client) => {
      for (const table of ['rules', 'rule_steps', 'rule_commands'])
        expect(
          (
            await client.query(
              'select 1 from integration.customer_' + table + ' where tenant_id=$1',
              [tenant],
            )
          ).rowCount,
        ).toBe(0);
    });
  });
});
