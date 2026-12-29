import { createHash, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { externalSubjectAdvisoryKey } from './auth-repository.js';
import { withTenantTransaction } from './connection.js';
import { createPlayerIdentityRepository, resolveOwnPlayer } from './player-identity-repository.js';
import { createPlayerLevelRepository } from './player-level-repository.js';
import { createPhoneSubjectLinkRepository } from './phone-subject-link-repository.js';

// Only the migrated disposable GitHub Actions PostgreSQL service. Never adopt ambient/local DBs.
function ciDatabase(): string | undefined {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.APP_ENV !== 'ci' ||
    !process.env.DATABASE_URL
  ) {
    return undefined;
  }
  const url = new URL(process.env.DATABASE_URL);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.username !== 'phub' ||
    url.password !== 'ci-password' ||
    url.pathname !== '/phub' ||
    url.port !== '5432' ||
    url.search ||
    url.hash
  ) {
    throw new Error('SUBJECT_LINK_TEST_DISPOSABLE_DATABASE_REQUIRED');
  }
  return url.toString();
}

const url = ciDatabase();
const suite = url ? describe : describe.skip;
const digest = (value: string = randomUUID()): string =>
  createHash('sha256').update(value).digest('hex');

suite('phone subject link on disposable PostgreSQL with an RLS runtime role', () => {
  const admin = new Pool({ connectionString: url, max: 6 });
  const tenantId = randomUUID();
  const actorUserId = randomUUID();
  const otherUserId = randomUUID();
  const sessionId = randomUUID();
  const familyId = randomUUID();
  const phoneE164 = '+79990000001';
  const role = `subject_link_${randomUUID().replaceAll('-', '')}`;
  const rolePassword = randomUUID();
  const issuer = 'https://synthetic.example.test/realms/clients';
  let runtime: Pool;
  let repository: ReturnType<typeof createPhoneSubjectLinkRepository>;

  beforeAll(async () => {
    await admin.query(
      `create role ${role} login password '${rolePassword}' nosuperuser nobypassrls noinherit nocreatedb nocreaterole noreplication`,
    );
    await admin.query(`grant usage on schema identity, profile, integration, audit to ${role}`);
    await admin.query(`grant select, update(updated_at) on identity.users to ${role}`);
    await admin.query(`grant select, update(updated_at) on profile.user_summaries to ${role}`);
    await admin.query(`grant select, update(last_used_at) on identity.refresh_sessions to ${role}`);
    await admin.query(
      `grant select, insert, update(last_seen_at) on integration.external_identity_map to ${role}`,
    );
    await admin.query(
      `grant select, insert, update(outcome, completed_at) on identity.external_subject_link_commands to ${role}`,
    );
    await admin.query(`grant insert on audit.audit_log to ${role}`);
    const runtimeUrl = new URL(url!);
    runtimeUrl.username = role;
    runtimeUrl.password = rolePassword;
    runtime = new Pool({ connectionString: runtimeUrl.toString(), max: 5 });
    repository = createPhoneSubjectLinkRepository(runtime);

    await admin.query(
      `insert into identity.tenants (id, tenant_key, display_name)
       values ($1, $2, 'Synthetic subject link')`,
      [tenantId, `subject-link-${tenantId}`],
    );
    await withTenantTransaction(admin, tenantId, async (client) => {
      await client.query(`insert into identity.users (tenant_id, id) values ($1, $2), ($1, $3)`, [
        tenantId,
        actorUserId,
        otherUserId,
      ]);
      await client.query(
        `insert into profile.user_summaries (tenant_id, user_id, display_name, phone_e164)
         values ($1, $2, 'Actor', $4), ($1, $3, 'Other', '+79990000002')`,
        [tenantId, actorUserId, otherUserId, phoneE164],
      );
      await client.query(
        `insert into identity.refresh_sessions (
           id, tenant_id, user_id, family_id, token_hash, expires_at
         ) values ($1, $2, $3, $4, $5, now() + interval '1 day')`,
        [sessionId, tenantId, actorUserId, familyId, digest('session')],
      );
    });
  });

  afterAll(async () => {
    if (runtime) await runtime.end();
    await withTenantTransaction(admin, tenantId, async (client) => {
      for (const table of [
        'identity.player_identity_links',
        'profile.level_history',
        'eligibility.cup_player_level_projections',
        'eligibility.player_sport_levels',
        'eligibility.canonical_levels',
        'integration.external_entity_map',
        'integration.identity_provider_bindings',
      ]) {
        await client.query('delete from ' + table + ' where tenant_id=$1', [tenantId]);
      }
      await client.query('delete from audit.audit_log where tenant_id = $1', [tenantId]);
      await client.query(
        'delete from identity.external_subject_link_commands where tenant_id = $1',
        [tenantId],
      );
      await client.query('delete from integration.external_identity_map where tenant_id = $1', [
        tenantId,
      ]);
      await client.query('delete from identity.refresh_sessions where tenant_id = $1', [tenantId]);
      await client.query('delete from profile.user_summaries where tenant_id = $1', [tenantId]);
      await client.query('delete from identity.users where tenant_id = $1', [tenantId]);
    });
    await admin.query('delete from identity.tenants where id = $1', [tenantId]);
    await admin.query(`drop owned by ${role}`);
    await admin.query(`drop role ${role}`);
    await admin.end();
  });

  function command(challengeId = randomUUID(), commandKeyHash = digest()) {
    return {
      tenantId,
      actorUserId,
      sessionFamilyId: familyId,
      audience: 'client' as const,
      challengeId,
      commandKeyHash,
      requestHash: digest(`request:${challengeId}`),
    };
  }

  function complete(input = command(), subject = `subject-${randomUUID()}`) {
    return repository.completeCommand({
      ...input,
      presentedSessionId: sessionId,
      phoneE164,
      issuer,
      subject,
      correlationId: 'synthetic-subject-link',
    });
  }

  it('has the exact tenant catalog and enforces the restricted runtime boundary', async () => {
    const catalog = await admin.query<{
      rls: boolean;
      forced: boolean;
      constraint_types: string[];
      indexes: number;
      policies: number;
      public_grants: number;
    }>(`select c.relrowsecurity rls, c.relforcerowsecurity forced,
        (select array_agg(contype::text order by contype::text)
           from pg_constraint where conrelid=c.oid) constraint_types,
        (select count(*)::int from pg_index where indrelid=c.oid) indexes,
        (select count(*)::int from pg_policy where polrelid=c.oid
           and polname='external_subject_link_commands_tenant_isolation'
           and polcmd='*' and polpermissive and polroles='{0}'::oid[]
           and pg_get_expr(polqual,polrelid) = pg_get_expr(polwithcheck,polrelid)
           and pg_get_expr(polqual,polrelid) like '%app.tenant_id%') policies,
        (select count(*)::int from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner)))
           where grantee=0) public_grants
      from pg_class c where c.oid='identity.external_subject_link_commands'::regclass`);
    expect(catalog.rows).toEqual([
      {
        rls: true,
        forced: true,
        constraint_types: ['c', 'c', 'c', 'c', 'c', 'c', 'f', 'p', 'u', 'u', 'u'],
        indexes: 5,
        policies: 1,
        public_grants: 0,
      },
    ]);
    const privileges = await runtime.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_update_outcome: boolean;
      can_update_completed: boolean;
    }>(`select
      has_table_privilege(current_user,'identity.external_subject_link_commands','SELECT') can_select,
      has_table_privilege(current_user,'identity.external_subject_link_commands','INSERT') can_insert,
      has_table_privilege(current_user,'identity.external_subject_link_commands','UPDATE') can_update,
      has_table_privilege(current_user,'identity.external_subject_link_commands','DELETE') can_delete,
      has_column_privilege(current_user,'identity.external_subject_link_commands','outcome','UPDATE') can_update_outcome,
      has_column_privilege(current_user,'identity.external_subject_link_commands','completed_at','UPDATE') can_update_completed`);
    expect(privileges.rows).toEqual([
      {
        can_select: true,
        can_insert: true,
        can_update: false,
        can_delete: false,
        can_update_outcome: true,
        can_update_completed: true,
      },
    ]);
    expect(
      (await runtime.query('select id from identity.external_subject_link_commands')).rows,
    ).toEqual([]);
    await expect(
      withTenantTransaction(runtime, randomUUID(), (client) =>
        client.query(
          `insert into identity.external_subject_link_commands
       (tenant_id,actor_user_id,session_family_id,challenge_id,audience,command_key_hash,request_hash)
       values ($1,$2,$3,$4,'client',$5,$6)`,
          [tenantId, actorUserId, familyId, randomUUID(), digest(), digest()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('inserts only one missing mapping, receipt and redacted audit, then replays', async () => {
    const input = command();
    const subject = `subject-${randomUUID()}`;
    expect(await complete(input, subject)).toEqual({ outcome: 'completed', result: 'LINKED' });
    expect(await complete(input, subject)).toEqual({ outcome: 'replayed', result: 'LINKED' });
    const evidence = await withTenantTransaction(admin, tenantId, async (client) =>
      client.query<{
        mappings: number;
        commands: number;
        audits: number;
        sessions: number;
        users: number;
        profiles: number;
        delegations: number;
        legal: number;
      }>(
        `select
          (select count(*)::int from integration.external_identity_map
            where tenant_id=$1 and issuer=$2 and subject=$3 and user_id=$4) mappings,
          (select count(*)::int from identity.external_subject_link_commands
            where tenant_id=$1 and challenge_id=$5 and outcome='LINKED') commands,
          (select count(*)::int from audit.audit_log
            where tenant_id=$1 and action='AUTH_EXTERNAL_SUBJECT_LINK_COMPLETED'
              and resource_id = (select id from identity.external_subject_link_commands
                                  where tenant_id=$1 and challenge_id=$5)) audits,
          (select count(*)::int from identity.refresh_sessions where tenant_id=$1) sessions,
          (select count(*)::int from identity.users where tenant_id=$1) users,
          (select count(*)::int from profile.user_summaries where tenant_id=$1) profiles,
          (select count(*)::int from integration.user_delegations where tenant_id=$1) delegations,
          (select count(*)::int from legal.document_acceptances where tenant_id=$1) legal`,
        [tenantId, issuer, subject, actorUserId, input.challengeId],
      ),
    );
    expect(evidence.rows[0]).toEqual({
      mappings: 1,
      commands: 1,
      audits: 1,
      sessions: 1,
      users: 2,
      profiles: 2,
      delegations: 0,
      legal: 0,
    });
    const audit = await withTenantTransaction(admin, tenantId, (client) =>
      client.query<{ old_value: unknown; new_value: unknown; reason: string | null }>(
        `select old_value, new_value, reason from audit.audit_log
          where tenant_id=$1 and action='AUTH_EXTERNAL_SUBJECT_LINK_COMPLETED'`,
        [tenantId],
      ),
    );
    expect(audit.rows[0]).toEqual({ old_value: null, new_value: null, reason: null });
  });

  it('records UNCHANGED without duplicating the existing same-account mapping', async () => {
    const subject = `subject-${randomUUID()}`;
    await withTenantTransaction(admin, tenantId, (client) =>
      client.query(
        `insert into integration.external_identity_map (tenant_id,user_id,provider,issuer,subject)
         values ($1,$2,'VIVA',$3,$4)`,
        [tenantId, actorUserId, issuer, subject],
      ),
    );
    expect(await complete(command(), subject)).toEqual({
      outcome: 'completed',
      result: 'UNCHANGED',
    });
    const count = await withTenantTransaction(admin, tenantId, (client) =>
      client.query<{ count: number }>(
        `select count(*)::int as count from integration.external_identity_map
          where tenant_id=$1 and issuer=$2 and subject=$3`,
        [tenantId, issuer, subject],
      ),
    );
    expect(count.rows[0]?.count).toBe(1);
  });

  it('rejects a foreign subject and a drifted or revoked account without a receipt', async () => {
    const subject = `subject-${randomUUID()}`;
    await withTenantTransaction(admin, tenantId, (client) =>
      client.query(
        `insert into integration.external_identity_map (tenant_id,user_id,provider,issuer,subject)
         values ($1,$2,'VIVA',$3,$4)`,
        [tenantId, otherUserId, issuer, subject],
      ),
    );
    expect(await complete(command(), subject)).toEqual({ outcome: 'foreign_subject' });

    const driftCommand = command();
    expect(
      await repository.completeCommand({
        ...driftCommand,
        presentedSessionId: sessionId,
        phoneE164: '+79990000009',
        issuer,
        subject: `subject-${randomUUID()}`,
        correlationId: 'synthetic-subject-link',
      }),
    ).toEqual({ outcome: 'phone_drift' });

    await withTenantTransaction(admin, tenantId, (client) =>
      client.query(
        `update identity.refresh_sessions set revoked_at=now(), revoke_reason='LOGOUT'
          where tenant_id=$1 and id=$2`,
        [tenantId, sessionId],
      ),
    );
    expect(await complete(command())).toEqual({ outcome: 'invalid_session' });
    await withTenantTransaction(admin, tenantId, (client) =>
      client.query(
        `update identity.refresh_sessions set revoked_at=null, revoke_reason=null
          where tenant_id=$1 and id=$2`,
        [tenantId, sessionId],
      ),
    );
  });

  it('rejects an existing subject with another provider without rewriting it', async () => {
    const subject = `subject-${randomUUID()}`;
    const input = command();
    await withTenantTransaction(admin, tenantId, (client) =>
      client.query(
        `insert into integration.external_identity_map (tenant_id,user_id,provider,issuer,subject)
         values ($1,$2,'LOCAL',$3,$4)`,
        [tenantId, actorUserId, issuer, subject],
      ),
    );
    expect(await complete(input, subject)).toEqual({ outcome: 'foreign_subject' });
    const unchanged = await withTenantTransaction(admin, tenantId, (client) =>
      client.query<{ provider: string; receipts: number }>(
        `select provider, (select count(*)::int from identity.external_subject_link_commands
                           where tenant_id=$1 and challenge_id=$4) receipts
           from integration.external_identity_map where tenant_id=$1 and issuer=$2 and subject=$3`,
        [tenantId, issuer, subject, input.challengeId],
      ),
    );
    expect(unchanged.rows).toEqual([{ provider: 'LOCAL', receipts: 0 }]);
  });

  it('keeps one PadlHub player and one CUP projection for two verified logins', async () => {
    const actor = randomUUID(),
      owner = randomUUID(),
      sid = randomUUID(),
      mapping = randomUUID(),
      level = randomUUID();
    const providerTenantKey = 'fixture';
    const number = '+79990000003';
    await admin.query(`grant usage on schema eligibility to ${role};
    grant select on integration.identity_provider_bindings,eligibility.cup_player_level_projections,eligibility.player_sport_levels,eligibility.canonical_levels to ${role};
    grant select,update(last_synced_at) on integration.external_entity_map to ${role};
    grant select,insert on identity.player_identity_links to ${role}`);
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query(
        "insert into integration.identity_provider_bindings (tenant_id,provider,provider_tenant_key) values($1,'VIVA',$2)",
        [tenantId, providerTenantKey],
      );
      await c.query('insert into identity.users(tenant_id,id) values($1,$2),($1,$3)', [
        tenantId,
        actor,
        owner,
      ]);
      await c.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164,level_label,level_value) values($1,$2,'A',null,null,null),($1,$3,'B',$4,'D+',2.75)",
        [tenantId, actor, owner, number],
      );
      await c.query(
        "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'VIVA',$4,'social'),($1,$3,'VIVA',$4,'otp')",
        [tenantId, actor, owner, issuer],
      );
      await c.query(
        "insert into identity.refresh_sessions(tenant_id,id,user_id,family_id,token_hash,expires_at) values($1,$2,$3,$2,$4,now()+interval '1 hour')",
        [tenantId, sid, actor, digest()],
      );
      await c.query(
        "insert into integration.external_entity_map(tenant_id,id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at) values($1,$2,'VIVA','viva_profile',$3,$4,'synced',now())",
        [tenantId, mapping, owner, randomUUID()],
      );
      await c.query(
        "insert into eligibility.canonical_levels(tenant_id,id,sport_code,code,title,rank,sort_order,scale_version) values($1,$2,'PADEL','D+','D+',2,2,1)",
        [tenantId, level],
      );
      await c.query(
        "insert into eligibility.player_sport_levels(tenant_id,player_id,sport_code,level_id,source,scale_version) values($1,$2,'PADEL',$3,'MANUAL',1)",
        [tenantId, owner, level],
      );
    });
    const repo = createPlayerIdentityRepository(runtime);
    const input = {
      ...command(),
      actorUserId: actor,
      sessionFamilyId: sid,
      presentedSessionId: sid,
      issuer,
      subject: 'otp',
      providerTenantKey,
      phoneE164: number,
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      correlationId: 'synthetic-player',
    };
    const read = () =>
      createPlayerLevelRepository(runtime, true).getState(tenantId, actor, 'PADEL');
    expect((await read()).currentLevel).toBeNull();
    expect(await repo.canStartPlayerLink?.(tenantId, actor)).toBe(true);
    for (const override of [
      { providerTenantKey: 'other' },
      { phoneE164 },
      { subject: 'social' },
      { expiresAt: new Date(0).toISOString() },
    ]) {
      expect((await repo.completeCommand({ ...input, ...override })).outcome).toBe(
        'foreign_subject',
      );
    }
    const outcomes = await Promise.all([repo.completeCommand(input), repo.completeCommand(input)]);
    expect(outcomes.map((x) => x.outcome).sort()).toEqual(['completed', 'replayed']);
    expect(await repo.canStartPlayerLink?.(tenantId, actor)).toBe(false);
    // Re-resolve from the durable proof without reusing the OTP session.
    const checkDrift = async () =>
      withTenantTransaction(admin, tenantId, async (client) => {
        for (const [statement, id] of [
          [
            'update profile.user_summaries set phone_e164=null where tenant_id=$1 and user_id=$2',
            owner,
          ],
          [
            "update integration.external_identity_map set subject='changed' where tenant_id=$1 and user_id=$2",
            owner,
          ],
          [
            "update integration.external_entity_map set external_id='changed' where tenant_id=$1 and id=$2",
            mapping,
          ],
          [
            'update identity.player_identity_links set revoked_at=now() where tenant_id=$1 and actor_id=$2',
            actor,
          ],
        ] as const) {
          await client.query('savepoint drift');
          expect((await client.query(statement, [tenantId, id])).rowCount).toBe(1);
          expect(await resolveOwnPlayer(client, tenantId, actor)).toBeUndefined();
          await client.query('rollback to savepoint drift');
        }
      });
    await checkDrift();
    const resolve = () =>
      withTenantTransaction(runtime, tenantId, (c) => resolveOwnPlayer(c, tenantId, actor));
    expect(await resolve()).toBe(owner);
    expect((await read()).currentLevel).toBeNull();
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query(
        "insert into eligibility.cup_player_level_projections(tenant_id,player_id,sport_code,external_mapping_id,source_revision,source_event_id,request_hash,level_id,source_event_type,formula_version,occurred_at) values($1,$2,'PADEL',$3,0,'synthetic-event',$4,$5,'RATING_MANUALLY_CHANGED','padel-rating-grade-v1',now())",
        [tenantId, owner, mapping, digest(), level],
      );
    });
    await checkDrift();
    await withTenantTransaction(admin, tenantId, async (c) => {
      const otherMapping = randomUUID();
      await c.query(
        "insert into integration.external_entity_map(tenant_id,id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at) values($1,$2,'VIVA','viva_profile',$3,$4,'synced',now())",
        [tenantId, otherMapping, otherUserId, randomUUID()],
      );
      await c.query('savepoint mismatch');
      await c.query(
        'update eligibility.cup_player_level_projections set external_mapping_id=$2 where tenant_id=$1 and player_id=$3',
        [tenantId, otherMapping, owner],
      );
      expect(await resolveOwnPlayer(c, tenantId, actor)).toBeUndefined();
      await c.query('rollback to savepoint mismatch');
      await c.query(
        'update eligibility.cup_player_level_projections set player_id=$2 where tenant_id=$1 and player_id=$3',
        [tenantId, otherUserId, owner],
      );
      expect(await resolveOwnPlayer(c, tenantId, actor)).toBeUndefined();
      await c.query('rollback to savepoint mismatch');
    });
    expect(await resolve()).toBe(owner);
    expect((await read()).currentLevel).toMatchObject({
      playerId: actor,
      code: 'D+',
      numericValue: 2.75,
    });
    expect(
      (await createPlayerLevelRepository(runtime).getState(tenantId, actor, 'PADEL')).currentLevel,
    ).toBeNull();
    expect(
      (await createPlayerLevelRepository(runtime).getState(tenantId, owner, 'PADEL')).currentLevel
        ?.playerId,
    ).toBe(owner);
    expect(
      (
        await withTenantTransaction(runtime, randomUUID(), (c) =>
          c.query('select 1 from identity.player_identity_links'),
        )
      ).rowCount,
    ).toBe(0);
    await withTenantTransaction(admin, tenantId, (c) =>
      c.query(
        "update integration.identity_provider_bindings set provider_tenant_key='different' where tenant_id=$1",
        [tenantId],
      ),
    );
    expect((await read()).currentLevel).toBeNull();
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query(
        'update integration.identity_provider_bindings set provider_tenant_key=$2 where tenant_id=$1',
        [tenantId, providerTenantKey],
      );
      await c.query(
        'update identity.player_identity_links set revoked_at=now() where tenant_id=$1',
        [tenantId],
      );
      expect(
        (
          await c.query(
            "select 1 from integration.external_identity_map where tenant_id=$1 and user_id=$2 and subject='social'",
            [tenantId, actor],
          )
        ).rowCount,
      ).toBe(1);
    });
    expect((await read()).currentLevel).toBeNull();
  });

  async function socialSession() {
    const actor = randomUUID(),
      sid = randomUUID(),
      subject = randomUUID();
    await admin.query(`grant usage on schema eligibility to ${role};
      grant select on integration.identity_provider_bindings,eligibility.cup_player_level_projections to ${role};
      grant select,insert,update(last_synced_at,sync_status) on integration.external_entity_map to ${role};
      grant select,insert on identity.player_identity_links to ${role};
      grant insert on identity.users,profile.user_summaries to ${role};
      grant update(phone_e164) on profile.user_summaries to ${role}`);
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query(
        "insert into integration.identity_provider_bindings(tenant_id,provider,provider_tenant_key) values($1,'VIVA','fixture') on conflict do nothing",
        [tenantId],
      );
      await c.query('insert into identity.users(tenant_id,id) values($1,$2)', [tenantId, actor]);
      await c.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name) values($1,$2,'Actor')",
        [tenantId, actor],
      );
      await c.query(
        "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'VIVA',$3,$4)",
        [tenantId, actor, issuer, subject],
      );
      await c.query(
        "insert into identity.refresh_sessions(id,tenant_id,user_id,family_id,token_hash,expires_at) values($1,$2,$3,$1,$4,now()+interval '1 day')",
        [sid, tenantId, actor, digest()],
      );
    });
    const proof = {
      tenantId,
      actorUserId: actor,
      presentedSessionId: sid,
      issuer,
      subject,
      providerTenantKey: 'fixture',
      providerClientId: randomUUID(),
      claim: 'clientId',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      correlationId: randomUUID(),
    };
    const otp = {
      ...command(),
      actorUserId: actor,
      presentedSessionId: sid,
      sessionFamilyId: sid,
      issuer,
      subject: randomUUID(),
      providerTenantKey: 'fixture',
      providerClientId: proof.providerClientId,
      expiresAt: proof.expiresAt,
      correlationId: randomUUID(),
      phoneE164: '+79990000006',
    };
    const resolve = () =>
      withTenantTransaction(
        runtime,
        tenantId,
        (c) => resolveOwnPlayer(c, tenantId, actor),
        'read-snapshot',
      );
    return { actor, proof, otp, resolve, repo: createPlayerIdentityRepository(runtime) };
  }

  it('limits signed CRM proof to the level, validates drift and rolls back conflicting claims', async () => {
    const { actor, proof, resolve, repo, otp } = await socialSession();
    for (const patch of [
      { providerTenantKey: 'other' },
      { subject: 'other' },
      { expiresAt: new Date(0).toISOString() },
    ]) {
      expect((await repo.confirmSignedPlayer({ ...proof, ...patch })).outcome).toBe(
        'foreign_subject',
      );
    }
    expect(await resolve()).toBeUndefined();
    expect((await repo.confirmSignedPlayer(proof)).outcome).toBe('completed');
    const owner = await resolve();
    expect(owner).toBeTruthy();
    expect(owner).not.toBe(actor);
    expect((await repo.confirmSignedPlayer(proof)).outcome).toBe('completed');
    const conflict = { ...proof, providerClientId: randomUUID(), correlationId: randomUUID() };
    const count = () =>
      withTenantTransaction(
        admin,
        tenantId,
        async (c) =>
          (
            await c.query<{ count: string }>(
              'select count(*) from identity.users where tenant_id=$1',
              [tenantId],
            )
          ).rows[0],
      );
    const before = await count();
    expect((await repo.confirmSignedPlayer(conflict)).outcome).toBe('foreign_subject');
    expect(await count()).toEqual(before);
    await withTenantTransaction(admin, tenantId, async (c) => {
      expect(
        (
          await c.query(
            "select 1 from integration.external_entity_map where tenant_id=$1 and entity_type='viva_profile' and (internal_id=$2 or external_id=$3)",
            [tenantId, actor, conflict.providerClientId],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await c.query(
            "select 1 from audit.audit_log where tenant_id=$1 and actor_id=$2 and correlation_id=$3 and result='DENIED' and action='PLAYER_IDENTITY_LINK_CONFLICT'",
            [tenantId, actor, conflict.correlationId],
          )
        ).rowCount,
      ).toBe(1);
      for (const sql of [
        "update integration.external_entity_map set last_synced_at=now()-interval '2 hours' where tenant_id=$1 and internal_id=$2",
        "update integration.external_entity_map set external_version='invalid' where tenant_id=$1 and internal_id=$2",
        "update integration.external_entity_map set sync_error_code='REVOKED' where tenant_id=$1 and internal_id=$2",
        "update integration.external_identity_map set subject='drift' where tenant_id=$1 and user_id=$2",
        "update integration.external_entity_map set external_id='drift' where tenant_id=$1 and id::text in (select external_id from integration.external_entity_map where tenant_id=$1 and internal_id=$2)",
      ]) {
        await c.query('savepoint changed');
        expect((await c.query(sql, [tenantId, actor])).rowCount).toBe(1);
        expect(await resolveOwnPlayer(c, tenantId, actor)).toBeUndefined();
        await c.query('rollback to savepoint changed');
      }
    });
    await repo.suspendSignedPlayer(tenantId, actor, proof.correlationId);
    expect(await resolve()).toBeUndefined();
    expect((await repo.completeCommand(otp)).outcome).toBe('completed');
    expect(await resolve()).toBe(owner);
  });

  it('creates the missing phone owner once and replays without another mapping', async () => {
    const { repo, otp, resolve, actor } = await socialSession();
    const input = { ...otp, phoneE164: '+79990000007' };
    const results = await Promise.all([repo.completeCommand(input), repo.completeCommand(input)]);
    expect(results.map((x) => x.outcome).sort()).toEqual(['completed', 'replayed']);
    expect(await resolve()).toBeTruthy();
    expect(await resolve()).not.toBe(actor);
    const second = await socialSession();
    expect(
      (await second.repo.completeCommand({ ...second.otp, phoneE164: input.phoneE164 })).outcome,
    ).toBe('foreign_subject');
    expect(await second.resolve()).toBeUndefined();
  });

  it('reuses an existing synced card by signed ID without borrowing its login', async () => {
    const { repo, proof, actor, resolve } = await socialSession();
    const owner = randomUUID();
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query('insert into identity.users(tenant_id,id) values($1,$2)', [tenantId, owner]);
      await c.query(
        "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values($1,$2,'Phone','+79990000008')",
        [tenantId, owner],
      );
      await c.query(
        "insert into integration.external_entity_map(tenant_id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at) values($1,'VIVA','viva_profile',$2,$3,'synced',now())",
        [tenantId, owner, proof.providerClientId],
      );
    });
    expect((await repo.confirmSignedPlayer(proof)).outcome).toBe('completed');
    expect(await resolve()).toBe(owner);
    await withTenantTransaction(admin, tenantId, async (c) => {
      expect(
        (
          await c.query(
            'select 1 from profile.user_summaries where tenant_id=$1 and user_id=$2 and phone_e164 is null',
            [tenantId, actor],
          )
        ).rowCount,
      ).toBe(1);
    });
  });

  it('links a direct Yandex viewer only after verified OTP and a unique card, without giving the viewer a phone login', async () => {
    const { actor, otp, proof, resolve, repo: legacy } = await socialSession();
    const repo = createPlayerIdentityRepository(runtime, { directYandexOtp: true });
    const input = { ...otp, phoneE164: '+79990000009' };
    const yandex = 'https://login.yandex.ru';
    const setIssuer = (value: string) =>
      withTenantTransaction(admin, tenantId, (c) =>
        c.query(
          "update integration.external_identity_map set provider='YANDEX', issuer=$3 where tenant_id=$1 and user_id=$2",
          [tenantId, actor, value],
        ),
      );
    await setIssuer('https://untrusted.example.test');
    expect(await repo.canStartPlayerLink?.(tenantId, actor, true)).toBe(false);
    expect((await repo.completeCommand(input)).outcome).toBe('foreign_subject');
    await setIssuer(yandex);
    expect(await legacy.canStartPlayerLink?.(tenantId, actor, true)).toBe(false);
    expect((await legacy.completeCommand(input)).outcome).toBe('foreign_subject');
    expect(await repo.canStartPlayerLink?.(tenantId, actor, false)).toBe(false);
    expect(await repo.canStartPlayerLink?.(tenantId, actor, true)).toBe(true);
    expect((await repo.confirmSignedPlayer({ ...proof, issuer: yandex })).outcome).toBe(
      'foreign_subject',
    );
    const { providerClientId, ...noCard } = input;
    expect((await repo.completeCommand(noCard)).outcome).toBe('foreign_subject');
    expect((await repo.completeCommand({ ...input, providerTenantKey: 'other' })).outcome).toBe(
      'foreign_subject',
    );
    expect((await repo.completeCommand({ ...input, sessionFamilyId: randomUUID() })).outcome).toBe(
      'invalid_session',
    );
    expect(await resolve()).toBeUndefined();
    const results = await Promise.all([repo.completeCommand(input), repo.completeCommand(input)]);
    expect(results.map((x) => x.outcome).sort()).toEqual(['completed', 'replayed']);
    const owner = await resolve();
    expect(owner).toBeTruthy();
    expect(owner).not.toBe(actor);
    expect(await repo.canStartPlayerLink?.(tenantId, actor, true)).toBe(false);
    const read = () =>
      createPlayerLevelRepository(runtime, true).getState(tenantId, actor, 'PADEL');
    expect((await read()).currentLevel).toBeNull();
    await withTenantTransaction(admin, tenantId, async (c) => {
      const result = await c.query(
        `select i.provider, p.phone_e164 is null as no_phone,
        (select count(*)::int from identity.refresh_sessions where tenant_id=$1 and user_id=$3) as owner_sessions,
        (select count(*)::int from integration.external_entity_map where tenant_id=$1 and internal_id=$2) as viewer_mappings,
        (select count(*)::int from audit.audit_log where tenant_id=$1 and actor_id=$2 and action='PLAYER_IDENTITY_CONFIRMED') as confirmations
        from integration.external_identity_map i join profile.user_summaries p on p.tenant_id=i.tenant_id and p.user_id=i.user_id
        where i.tenant_id=$1 and i.user_id=$2`,
        [tenantId, actor, owner],
      );
      expect(result.rows).toEqual([
        {
          provider: 'YANDEX',
          no_phone: true,
          owner_sessions: 0,
          viewer_mappings: 0,
          confirmations: 1,
        },
      ]);
      for (const sql of [
        "update integration.external_identity_map set issuer='https://changed.example.test' where tenant_id=$1 and user_id=$2",
        "update integration.external_identity_map set subject='different' where tenant_id=$1 and user_id=$2",
        "insert into integration.external_identity_map(tenant_id,user_id,provider,issuer,subject) values($1,$2,'LOCAL','synthetic-extra','extra')",
        'update identity.player_identity_links set revoked_at=now() where tenant_id=$1 and actor_id=$2',
      ]) {
        await c.query('savepoint changed');
        expect((await c.query(sql, [tenantId, actor])).rowCount).toBe(1);
        expect(await resolveOwnPlayer(c, tenantId, actor)).toBeUndefined();
        await c.query('rollback to savepoint changed');
      }
      const level = randomUUID();
      await c.query(
        "insert into eligibility.canonical_levels(tenant_id,id,sport_code,code,title,rank,sort_order,scale_version) values($1,$2,'PADEL','C','C',4,4,1)",
        [tenantId, level],
      );
      await c.query(
        "insert into eligibility.player_sport_levels(tenant_id,player_id,sport_code,level_id,source,scale_version) values($1,$2,'PADEL',$3,'MANUAL',1)",
        [tenantId, owner, level],
      );
      await c.query(
        "update profile.user_summaries set level_label='C',level_value=3.25 where tenant_id=$1 and user_id=$2",
        [tenantId, owner],
      );
      expect(
        (
          await c.query(
            `insert into eligibility.cup_player_level_projections(tenant_id,player_id,sport_code,external_mapping_id,source_revision,source_event_id,request_hash,level_id,source_event_type,formula_version,occurred_at)
        select $1,$2,'PADEL',id,0,'synthetic-yandex',$4,$5,'RATING_MANUALLY_CHANGED','padel-rating-grade-v1',now()
        from integration.external_entity_map where tenant_id=$1 and internal_id=$2 and external_id=$3`,
            [tenantId, owner, providerClientId, digest(), level],
          )
        ).rowCount,
      ).toBe(1);
    });
    expect((await read()).currentLevel).toMatchObject({
      playerId: actor,
      code: 'C',
      numericValue: 3.25,
    });
    expect(
      (await createPlayerLevelRepository(runtime).getState(tenantId, actor, 'PADEL')).currentLevel,
    ).toBeNull();

    const next = await socialSession();
    await withTenantTransaction(admin, tenantId, async (c) => {
      await c.query(
        'update identity.player_identity_links set revoked_at=now() where tenant_id=$1 and actor_id=$2',
        [tenantId, actor],
      );
      await c.query(
        "update integration.external_identity_map set provider='YANDEX', issuer=$3 where tenant_id=$1 and user_id=$2",
        [tenantId, next.actor, yandex],
      );
    });
    expect(
      (
        await repo.completeCommand({
          ...next.otp,
          subject: input.subject,
          phoneE164: input.phoneE164,
          providerClientId,
        })
      ).outcome,
    ).toBe('foreign_subject');
    expect(await next.resolve()).toBeUndefined();
  });

  it('waits on the same subject advisory lock used by ordinary login before linking', async () => {
    const subject = `subject-${randomUUID()}`;
    const key = externalSubjectAdvisoryKey({ tenantId, issuer, subject });
    const blocker = await admin.connect();
    await blocker.query('begin');
    await blocker.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    let settled = false;
    const pending = complete(command(), subject).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(settled).toBe(false);
    await blocker.query('commit');
    blocker.release();
    await expect(pending).resolves.toEqual({ outcome: 'completed', result: 'LINKED' });
  });
});
