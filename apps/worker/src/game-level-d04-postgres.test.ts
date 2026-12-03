import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import {
  createGameLevelD04,
  createGameRepository,
  createGameRosterRepository,
  withTenantTransaction,
} from '@phub/database';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { runGameLifecycleProcessManagerCycle } from './game-lifecycle-process-manager.js';

const connectionString = process.env.GAME_D04_TEST_DATABASE_URL;
if (connectionString) {
  const url = new URL(connectionString);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    !url.pathname.endsWith('_verify') ||
    url.search ||
    url.hash
  )
    throw new Error('GAME_D04_TEST_DATABASE_URL must be a loopback disposable *_verify database');
}

describe.skipIf(!connectionString)('native game D04 on PostgreSQL', () => {
  const pool = new Pool({ connectionString });
  const tenantId = randomUUID();
  const providerTenantKey = 'd04-' + tenantId;
  const organizer = randomUUID();
  const friend = randomUUID();
  const waiting = randomUUID();
  const stranger = randomUUID();
  const station = randomUUID();
  const token = randomUUID();
  const people = [organizer, friend, waiting, stranger];
  const subject = (id: string) => 'fixture-' + id;
  const levels = new Map(people.map((id) => [subject(id), 4]));
  type Wire = {
    requestId: string;
    activityId: string;
    tenantId: string;
    clientId: string;
    action: 'CREATE_GAME' | 'JOIN_GAME' | 'PROMOTE_GAME_WAITLIST';
    policyContract: string;
    minLevel: number | null;
    maxLevel: number | null;
    phone?: string;
    admissionContext?: {
      kind: 'PERSONAL_INVITE';
      reference: string;
      verifiedAt: string;
      proof: string;
    };
    gameContext: {
      revision: string;
      individualRuleState: string;
    };
  };
  const requests: Wire[] = [];
  let outage = false;
  let mode = 'ENFORCE';
  let mismatch = false;
  let port: number;
  async function handleCupRequest(req: IncomingMessage, res: ServerResponse) {
    if (
      req.method !== 'POST' ||
      req.url !== '/api/internal/game-eligibility/evaluate' ||
      req.headers['x-cup-game-eligibility-token'] !== token
    ) {
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Wire;
    requests.push(input);
    res.setHeader('content-type', 'application/json');
    if (outage) {
      res.writeHead(503).end('{}');
      return;
    }
    const off = mode === 'OFF';
    const level = levels.get(input.clientId);
    const { individualRuleState } = input.gameContext;
    let admission: Omit<NonNullable<Wire['admissionContext']>, 'proof'> | null = null;
    if (input.admissionContext) {
      const { kind, reference, verifiedAt, proof } = input.admissionContext;
      const expected = createHmac('sha256', token)
        .update(
          JSON.stringify([
            'level-game-admission-v1',
            input.tenantId,
            input.activityId,
            input.action,
            input.clientId,
            input.phone,
            input.minLevel,
            input.maxLevel,
            input.gameContext.revision,
            kind,
            reference,
            verifiedAt,
            input.requestId,
          ]),
        )
        .digest('hex');
      if (
        kind !== 'PERSONAL_INVITE' ||
        input.action !== 'JOIN_GAME' ||
        !input.phone ||
        proof !== expected
      ) {
        res.writeHead(400).end('{}');
        return;
      }
      admission = { kind, reference, verifiedAt };
    }
    const evaluatedAt = new Date().toISOString();
    const individualRange =
      input.minLevel === null || input.maxLevel === null
        ? null
        : { minLevel: input.minLevel, maxLevel: input.maxLevel };
    const rule =
      off || !individualRange
        ? null
        : {
            minLevel: Math.max(1, individualRange.minLevel - 0.5),
            maxLevel: Math.min(7, individualRange.maxLevel + 0.5),
          };
    const networkRange = rule && {
      ...rule,
      organizerLevel: null,
      clampedLower: false,
      clampedUpper: false,
    };
    const code = off
      ? 'GUARD_DISABLED'
      : !rule
        ? 'UNRESTRICTED'
        : input.action === 'CREATE_GAME' || admission
          ? 'ELIGIBLE'
          : level === undefined
            ? 'LEVEL_UNKNOWN'
            : level >= rule.minLevel && level <= rule.maxLevel
              ? 'ELIGIBLE'
              : 'OUT_OF_RANGE';
    res.end(
      JSON.stringify({
        ...input,
        schemaVersion: 1,
        policySource: 'SETTINGS',
        policyRevision: 7,
        clientId: mismatch ? 'wrong-fixture' : input.clientId,
        gameContextRevision: input.gameContext.revision,
        evaluatedAt,
        individualRuleState,
        mode,
        decision: off || ['ELIGIBLE', 'UNRESTRICTED'].includes(code) ? 'ALLOW' : 'DENY',
        code,
        retryable: false,
        enforced: mode === 'ENFORCE',
        shadow: mode === 'SHADOW',
        corridorApplied: !!networkRange,
        anchor: null,
        individualRange,
        networkRange,
        rule,
        effectiveRange: rule,
        player:
          off || input.action === 'CREATE_GAME' || admission || !rule || level === undefined
            ? null
            : { level },
        ...(!off && rule && admission ? { admission, reason: 'PERSONAL_INVITE_LEVEL_EXEMPT' } : {}),
      }),
    );
  }
  const server = createServer((req, res) => {
    void handleCupRequest(req, res).catch(() => res.destroy());
  });

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('CUP fixture not listening');
    port = address.port;
    await pool.query(
      'insert into identity.tenants (id, tenant_key, display_name) values ($1,$2,$3)',
      [tenantId, providerTenantKey, 'D04 fixture'],
    );
    await withTenantTransaction(pool, tenantId, async (client) => {
      await client.query(
        "insert into identity.users(tenant_id,id,status) select $1,id,'ACTIVE' from unnest($2::uuid[]) id",
        [tenantId, people],
      );
      await client.query(
        "insert into locations.profiles (tenant_id,id,slug,title,publication_status,created_by,updated_by,published_at) values ($1,$2,$3,'Fixture court','PUBLISHED',$4,$4,now())",
        [tenantId, station, providerTenantKey, organizer],
      );
      await client.query(
        "insert into integration.identity_provider_bindings(tenant_id,provider,provider_tenant_key) values($1,'VIVA',$2)",
        [tenantId, providerTenantKey],
      );
      for (const id of people) {
        await client.query(
          "insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164) values ($1,$2,'Fixture player',$3)",
          [tenantId, id, '+7999000100' + (people.indexOf(id) + 1)],
        );
        await client.query(
          "insert into integration.external_entity_map (tenant_id,external_system,entity_type,internal_id,external_id,sync_status,last_synced_at) values ($1,'VIVA','viva_profile',$2,$3,'synced',now())",
          [tenantId, id, subject(id)],
        );
      }
      for (const id of [friend, waiting]) {
        await client.query(
          'insert into profile.friendships (tenant_id,left_user_id,right_user_id,created_by) values ($1,least($2::uuid,$3::uuid),greatest($2::uuid,$3::uuid),$2)',
          [tenantId, organizer, id],
        );
      }
      await client.query(
        "insert into eligibility.canonical_levels (tenant_id,sport_code,code,title,rank,sort_order,scale_version) values ($1,'PADEL','C+','C+',4,4,1),($1,'PADEL','B','B',5,5,1)",
        [tenantId],
      );
    });
  });
  afterAll(async () => {
    await Promise.all([pool.end(), new Promise<void>((resolve) => server.close(() => resolve()))]);
  });

  const command = () => {
    const id = randomUUID();
    return {
      tenantId,
      idempotencyKey: id,
      correlationId: id,
      requestHash: createHash('sha256').update(id).digest('hex'),
    };
  };

  it('issues one addressed LEVEL grant through the scheduled private-game invitation', async () => {
    await withTenantTransaction(pool, tenantId, (client) =>
      client.query(
        `insert into notifications.tenant_runtime_settings (tenant_id, in_app_enabled)
         values ($1, true) on conflict (tenant_id) do update set in_app_enabled = true`,
        [tenantId],
      ),
    );
    const games = createGameRepository(pool, {
      levelD04: createGameLevelD04({ tenantId, origin: 'http://127.0.0.1:' + port, token }),
    });
    const start = Date.now() + 172_800_000;
    const input = {
      ...command(),
      actorUserId: organizer,
      title: 'Addressed invitation fixture',
      kind: 'FRIENDLY',
      visibility: 'PRIVATE',
      stationId: station,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(start + 3_600_000).toISOString(),
      timezone: 'Europe/Moscow',
      paymentMode: 'NO_PAYMENT',
      capacity: 4,
      waitlistEnabled: true,
      inviteeUserIds: [friend, waiting],
      levelFrom: 'C+',
      levelTo: 'B',
    } as const;
    const replies = await Promise.all([games.create(input), games.create(input)]);
    const [created] = replies;
    if (created?.outcome !== 'applied') throw new Error('addressed invitation CREATE failed');
    expect(replies.filter((reply) => reply.outcome === 'applied' && reply.replayed)).toHaveLength(
      1,
    );
    const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
      client.query<{
        id: string;
        recipient_player_id: string;
        deep_link: string;
        status: string;
        max_uses: number;
        valid_expiry: boolean;
        issued_by_organizer: boolean;
      }>(
        `select grant_row.id, grant_row.recipient_player_id, inbox.deep_link,
                grant_row.status, grant_row.max_uses,
                grant_row.expires_at = coalesce(game.join_cutoff_at, game.starts_at) as valid_expiry,
                grant_row.created_by = game.organizer_user_id as issued_by_organizer
           from eligibility.personal_invitations grant_row
           join games.games game on game.tenant_id = grant_row.tenant_id and game.id = grant_row.activity_id
           join notifications.intents intent on intent.tenant_id = grant_row.tenant_id
            and intent.dedupe_key = concat('game-friend-invite:', game.id, ':', grant_row.recipient_player_id)
           join notifications.inbox_items inbox on inbox.tenant_id = grant_row.tenant_id
            and inbox.intent_id = intent.id and inbox.user_id = grant_row.recipient_player_id
          where grant_row.tenant_id = $1 and grant_row.activity_id = $2`,
        [tenantId, created.gameId],
      ),
    );
    expect(rows.map((row) => row.recipient_player_id).sort()).toEqual([friend, waiting].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        deep_link: `/games/${created.gameId}?invitationId=${row.id}`,
        max_uses: 1,
        status: 'ACTIVE',
        valid_expiry: true,
        issued_by_organizer: true,
      });
    }
  }, 15_000);

  it('uses saved CREATE bounds, admits the exact personal JOIN and promotes the accepted queue during a CUP outage', async () => {
    const requestCountBeforeCreate = requests.length;
    const adapter = createGameLevelD04({ tenantId, origin: 'http://127.0.0.1:' + port, token });
    const games = createGameRepository(pool, { levelD04: adapter });
    const roster = createGameRosterRepository(pool, { levelD04: adapter });
    const start = Date.now() + 86_400_000;
    const create = {
      ...command(),
      actorUserId: organizer,
      title: 'Private D04 fixture',
      kind: 'FRIENDLY',
      visibility: 'PRIVATE',
      stationId: station,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(start + 3600000).toISOString(),
      timezone: 'Europe/Moscow',
      paymentMode: 'NO_PAYMENT',
      capacity: 2,
      waitlistEnabled: true,
      inviteeUserIds: [friend, waiting],
      levelFrom: 'C+',
      levelTo: 'B',
    } as const;

    mismatch = true;
    const refusedCreate = await games.create(create);
    expect(refusedCreate).toEqual({ outcome: 'rejected', code: 'PARTICIPATION_LEVEL_UNAVAILABLE' });
    const rejectedGameId = requests.at(-1)?.activityId;
    await withTenantTransaction(pool, tenantId, async (client) => {
      const row = await client.query(
        `select (select count(*)::int from games.games where tenant_id=$1 and id=$2) as games,
           (select count(*)::int from integration.game_level_d04_anchors where tenant_id=$1 and game_id=$2) as anchors,
           (select count(*)::int from audit.outbox_events where tenant_id=$1 and aggregate_id=$2) as outbox`,
        [tenantId, rejectedGameId],
      );
      expect(row.rows[0]).toEqual({ games: 0, anchors: 0, outbox: 0 });
    });
    mismatch = false;
    const fault = { ...create, ...command() };
    await pool.query(`
      create function audit.d04_fixture_reject_outbox() returns trigger language plpgsql as $$
      begin raise exception 'D04_FIXTURE_OUTBOX_FAILURE'; end;
      $$;
      create trigger d04_fixture_reject_outbox before insert on audit.outbox_events
        for each row execute function audit.d04_fixture_reject_outbox()`);
    try {
      await expect(games.create(fault)).rejects.toThrow('D04_FIXTURE_OUTBOX_FAILURE');
      const failedId = requests.at(-1)?.activityId;
      await withTenantTransaction(pool, tenantId, async (client) => {
        const counts = await client.query(
          `select (select count(*)::int from games.games where tenant_id=$1 and id=$2) as games,
             (select count(*)::int from integration.game_level_d04_anchors where tenant_id=$1 and game_id=$2) as anchors,
             (select count(*)::int from games.command_idempotency where tenant_id=$1 and idempotency_key=$3) as commands`,
          [tenantId, failedId, fault.idempotencyKey],
        );
        expect(counts.rows[0]).toEqual({ games: 0, anchors: 0, commands: 0 });
      });
    } finally {
      await pool.query(
        'drop trigger d04_fixture_reject_outbox on audit.outbox_events; drop function audit.d04_fixture_reject_outbox()',
      );
    }
    const [created, replay] = await Promise.all([games.create(create), games.create(create)]);
    expect(created).toMatchObject({ outcome: 'applied' });
    if (created.outcome !== 'applied') throw new Error('CREATE failed');
    const gameId = created.gameId;
    expect(replay).toMatchObject({ outcome: 'applied', gameId, operationId: created.operationId });
    expect(
      requests.slice(requestCountBeforeCreate).filter((r) => r.action === 'CREATE_GAME'),
    ).toHaveLength(3);
    const readAnchor = () =>
      withTenantTransaction(
        pool,
        tenantId,
        async (client) =>
          (
            await client.query<{
              organizer_client_id: string;
              rating_numeric: string;
              captured_at: Date;
            }>(
              'select organizer_client_id, rating_numeric::text, captured_at from integration.game_level_d04_anchors where tenant_id=$1 and game_id=$2',
              [tenantId, gameId],
            )
          ).rows,
      );
    const originalAnchor = await readAnchor();
    expect(originalAnchor).toHaveLength(0);
    expect(requests.at(-1)).toMatchObject({
      minLevel: 3.5,
      maxLevel: 4.7,
      policyContract: 'level-game-range-expansion-v2',
    });
    expect(requests.at(-1)?.gameContext).not.toHaveProperty('anchor');
    const personalInvitation = randomUUID();
    const waitlistInvitation = randomUUID();
    await withTenantTransaction(pool, tenantId, (client) =>
      client.query(
        `insert into eligibility.personal_invitations
          (tenant_id,id,activity_type,activity_id,invitation_type,recipient_player_id,expires_at,created_by)
        values ($1,$2,'GAME',$3,'PERSONAL',$4,now()+interval '1 day',$5),
               ($1,$6,'GAME',$3,'PERSONAL',$7,now()+interval '1 day',$5)`,
        [tenantId, personalInvitation, gameId, friend, organizer, waitlistInvitation, waiting],
      ),
    );
    const forPlayer = (actorUserId: string) => ({ ...command(), actorUserId, gameId });
    const beforeAcl = requests.length;
    expect(await roster.join(forPlayer(stranger))).toMatchObject({
      outcome: 'rejected',
      code: 'GAME_NOT_FOUND',
    });
    expect(requests).toHaveLength(beforeAcl);
    levels.set(subject(organizer), 6);
    levels.set(subject(friend), 6);
    for (const invitationId of [undefined, randomUUID(), waitlistInvitation]) {
      expect(
        await roster.join({ ...forPlayer(friend), ...(invitationId ? { invitationId } : {}) }),
      ).toMatchObject({
        outcome: 'rejected',
        code: 'LEVEL_NOT_ALLOWED',
      });
    }
    const join = { ...forPlayer(friend), invitationId: personalInvitation };
    expect(await roster.join(join)).toMatchObject({ outcome: 'applied' });
    expect(requests.at(-1)?.admissionContext).toMatchObject({
      kind: 'PERSONAL_INVITE',
      reference: personalInvitation,
    });
    await withTenantTransaction(pool, tenantId, async (client) => {
      const result = await client.query(
        'select use_count from eligibility.personal_invitations where tenant_id=$1 and id=$2',
        [tenantId, personalInvitation],
      );
      expect(result.rows).toEqual([{ use_count: 1 }]);
    });
    levels.set(subject(waiting), 6);
    expect(
      await roster.joinWaitlist({ ...forPlayer(waiting), invitationId: waitlistInvitation }),
    ).toMatchObject({
      outcome: 'rejected',
      code: 'LEVEL_NOT_ALLOWED',
    });
    levels.set(subject(waiting), 4);
    const firstQueue = await roster.joinWaitlist({
      ...forPlayer(waiting),
      invitationId: waitlistInvitation,
    });
    expect(firstQueue).toMatchObject({ outcome: 'applied' });
    expect(await roster.leaveWaitlist(forPlayer(waiting))).toMatchObject({ outcome: 'applied' });
    levels.set(subject(waiting), 6);
    expect(
      await roster.joinWaitlist({ ...forPlayer(waiting), invitationId: waitlistInvitation }),
    ).toMatchObject({ outcome: 'rejected', code: 'LEVEL_NOT_ALLOWED' });
    levels.set(subject(waiting), 4);
    const queued = await roster.joinWaitlist({
      ...forPlayer(waiting),
      invitationId: waitlistInvitation,
    });
    if (queued.outcome !== 'applied' || !queued.waitlistEntryId) throw new Error('WAITLIST failed');
    expect(queued.waitlistEntryId).not.toBe(
      firstQueue.outcome === 'applied' ? firstQueue.waitlistEntryId : null,
    );
    const readWaitlistInvitation = () =>
      withTenantTransaction(pool, tenantId, async (client) => {
        const { rows } = await client.query<{ personal_invitation_id: string; use_count: number }>(
          `select w.personal_invitation_id, i.use_count
             from games.waitlist_entries w
             join eligibility.personal_invitations i
               on i.tenant_id = w.tenant_id and i.id = w.personal_invitation_id
            where w.tenant_id = $1 and w.id = $2`,
          [tenantId, queued.waitlistEntryId],
        );
        return rows;
      });
    expect(await readWaitlistInvitation()).toEqual([
      { personal_invitation_id: waitlistInvitation, use_count: 0 },
    ]);
    expect(await roster.leave(forPlayer(friend))).toMatchObject({ outcome: 'applied' });

    const runCycle = () =>
      runGameLifecycleProcessManagerCycle({
        repository: games,
        rosterRepository: roster,
        tenantId,
        workerId: 'native-d04-test',
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        batchSize: 1,
      });
    const queueState = () =>
      withTenantTransaction(
        pool,
        tenantId,
        async (client) =>
          (
            await client.query<{
              state: string;
              terminal_at: Date | null;
              revision: string;
              participations: number;
              promotion_events: number;
              reservations: number;
              promotion_decisions: number;
            }>(
              `select w.state, w.terminal_at, g.revision::text,
           (select count(*)::int from games.participations p
             where p.tenant_id=w.tenant_id and p.game_id=w.game_id and p.user_id=w.user_id) as participations,
           (select count(*)::int from audit.outbox_events e
             where e.tenant_id=w.tenant_id and e.aggregate_id=w.game_id and e.event_type='game.waitlist.promoted.v1') as promotion_events,
           (select count(*)::int from games.seat_reservations r where r.tenant_id=w.tenant_id and r.game_id=w.game_id) as reservations,
           (select count(*)::int from eligibility.decisions d where d.tenant_id=w.tenant_id and d.activity_id=w.game_id and d.action='PROMOTE_WAITLIST') as promotion_decisions
         from games.waitlist_entries w join games.games g on g.tenant_id=w.tenant_id and g.id=w.game_id
         where w.tenant_id=$1 and w.game_id=$2 and w.id=$3`,
              [tenantId, gameId, queued.waitlistEntryId],
            )
          ).rows[0],
      );
    const beforePromotion = await queueState();
    expect(beforePromotion).toMatchObject({
      state: 'ACTIVE',
      terminal_at: null,
      participations: 0,
      promotion_events: 0,
      reservations: 0,
      promotion_decisions: 0,
    });
    levels.set(subject(waiting), 6);
    outage = true;
    const callCount = requests.length;
    expect(await runCycle()).toMatchObject({ claimed: 1, applied: 1, retryScheduled: 0 });
    expect(await queueState()).toMatchObject({
      state: 'PROMOTED',
      participations: 1,
      promotion_events: 1,
      reservations: 0,
      promotion_decisions: 0,
    });
    expect(await games.create(create)).toMatchObject({
      outcome: 'applied',
      gameId,
      replayed: true,
    });
    expect(await roster.join(join)).toMatchObject({ outcome: 'applied', replayed: true });
    expect(requests).toHaveLength(callCount);
    expect(await readWaitlistInvitation()).toEqual([
      { personal_invitation_id: waitlistInvitation, use_count: 0 },
    ]);
    expect(await readAnchor()).toEqual(originalAnchor);
    expect(await runCycle()).toMatchObject({ claimed: 0, applied: 0 });
    outage = false;

    const control = {
      ...create,
      ...command(),
      visibility: 'PUBLIC',
      inviteeUserIds: [],
      capacity: 4,
    } as const;
    mode = 'OFF';
    const off = await games.create(control);
    expect(off).toMatchObject({ outcome: 'applied' });
    if (off.outcome !== 'applied') throw new Error('OFF create failed');
    mode = 'SHADOW';
    const shadow = await roster.join({ ...command(), actorUserId: stranger, gameId: off.gameId });
    expect(shadow).toMatchObject({ outcome: 'applied' });
    mode = 'ENFORCE';
    const historical = await roster.join({
      ...command(),
      actorUserId: waiting,
      gameId: off.gameId,
    });
    expect(historical).toMatchObject({
      outcome: 'rejected',
      code: 'LEVEL_NOT_ALLOWED',
    });
  }, 15_000);
});
