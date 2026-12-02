import { createHash, randomUUID } from 'node:crypto';

import {
  createGameRosterRepository,
  createLegacyGameRosterBridgeRepository,
  withTenantTransaction,
} from '@phub/database';
import Fastify from 'fastify';
import { Pool } from 'pg';
import { expect, it } from 'vitest';

import { registerLegacyGameRosterBridgeRoutes } from './legacy-game-roster-bridge-routes.js';

const connectionString = process.env.JOIN_SETTLEMENT_TEST_DATABASE_URL;
if (connectionString) {
  const url = new URL(connectionString);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('_verify')
  )
    throw new Error('A disposable loopback *_verify database is required');
}

it.skipIf(!connectionString)(
  'reads canonical payment across callback races, duplicates and a fresh owner process',
  async () => {
    const pool = new Pool({ connectionString, max: 6 });
    const roster = createGameRosterRepository(pool);
    const app = Fastify({ genReqId: () => randomUUID() });
    const tenantId = randomUUID();
    const gameId = randomUUID();
    const playerId = randomUUID();
    const rivalId = randomUUID();
    const organizerId = randomUUID();
    const tenantKey = 'join-verify-' + tenantId.slice(0, 8);
    const providerTenantKey = 'viva-fixture-' + tenantId.slice(0, 8);
    const legacyGameId = 'fixture-legacy-game';
    const issuer = 'https://identity.example.invalid/fixture';
    const phone = '+79990000001';
    const clientId = 'fixture-viva-client';
    const integrationToken = 'synthetic-only-integration-credential';
    const bookingId = 'fixture-viva-booking';
    const transactionId = 'fixture-viva-transaction';
    const exerciseId = 'fixture-viva-exercise';
    const amountMinor = 70000;
    const binding = { clientId, exerciseId, bookingId, transactionId, amountMinor };
    const auth = {
      authorization: 'Bearer fixture-owner',
      'x-phub-legacy-roster-token': integrationToken,
    };
    const base = {
      tenantId,
      gameId,
      actorUserId: playerId,
      exerciseId,
      bookingId,
      transactionId,
      amountMinor,
    };
    registerLegacyGameRosterBridgeRoutes(app, {
      enabled: true,
      integrationToken,
      identityVerifier: {
        verify: (bearer) => {
          const rival = bearer === 'Bearer fixture-rival';
          return Promise.resolve({
            issuer,
            subject: rival ? 'fixture-rival' : 'fixture-owner',
            tenantKey: bearer === 'Bearer fixture-wrong-tenant' ? tenantKey : providerTenantKey,
            clientId: rival ? 'fixture-viva-rival' : clientId,
            phoneNorm: rival ? '79990000002' : '79990000001',
            authorizedParty: 'fixture',
          });
        },
      },
      contextRepository: createLegacyGameRosterBridgeRepository(pool),
      rosterRepository: roster,
      commandHandlers: [
        (request) => {
          request.tenantId = tenantId;
          return Promise.resolve();
        },
      ],
    });

    const call = (payload: object, headers = auth, key = 'fixture-join-read-v1') =>
      app.inject({
        method: 'POST',
        url: `/internal/api/v1/${tenantKey}/legacy-games/${legacyGameId}/roster-commands`,
        headers: { ...headers, 'idempotency-key': key },
        payload,
      });
    const read = { command: 'READ_PAID_JOIN_SETTLEMENT', ...binding };
    try {
      await pool.query(
        'insert into identity.tenants(id,tenant_key,display_name) values($1,$2,$2)',
        [tenantId, tenantKey],
      );
      await withTenantTransaction(pool, tenantId, async (db) => {
        await db.query(
          "insert into integration.identity_provider_bindings(tenant_id,provider,provider_tenant_key) values($1,'VIVA',$2)",
          [tenantId, providerTenantKey],
        );
        await db.query(
          "insert into identity.users(tenant_id,id,status) select $1,id,'ACTIVE' from unnest($2::uuid[]) id",
          [tenantId, [organizerId, playerId, rivalId]],
        );
        await db.query(
          `insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164)
        values($1,$2,'Fixture Owner',$3),($1,$4,'Fixture Rival','+79990000002')`,
          [tenantId, playerId, phone, rivalId],
        );
        await db.query(
          `insert into integration.external_identity_map(tenant_id,id,issuer,subject,user_id,provider)
        values($1,$2,$3,'fixture-owner',$4,'VIVA'),($1,$5,$3,'fixture-rival',$6,'VIVA')`,
          [tenantId, randomUUID(), issuer, playerId, randomUUID(), rivalId],
        );
        await db.query(
          `insert into games.games(tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,
        starts_at,ends_at,timezone,capacity,waitlist_enabled,payment_mode)
        values($1,$2,$3,'Fixture JOIN settlement','FRIENDLY','PUBLIC','SCHEDULED',$4,
        now()+interval '2 hours',now()+interval '3 hours','Europe/Moscow',4,false,'SPLIT')`,
          [tenantId, gameId, organizerId, randomUUID()],
        );
        await db.query(
          "insert into games.participations(tenant_id,game_id,user_id,role) values($1,$2,$3,'ORGANIZER')",
          [tenantId, gameId, organizerId],
        );
        await db.query(
          `insert into integration.external_entity_map(tenant_id,id,external_system,entity_type,internal_id,external_id,external_version,sync_status,last_synced_at)
        values($1,$2,'LK_LEGACY_SNAPSHOT','game',$3,$4,'fixture-v1','synced',now()),
          ($1,$5,'VIVA','exercise',$3,$6,'fixture-v1','synced',now())`,
          [tenantId, randomUUID(), gameId, legacyGameId, randomUUID(), exerciseId],
        );
      });

      const operationId = randomUUID();
      const now = Date.now();
      const reserve = await roster.beginPaidJoin({
        tenantId,
        gameId,
        actorUserId: playerId,
        operationId,
        idempotencyKey: 'synthetic-' + operationId,
        correlationId: randomUUID(),
        requestHash: createHash('sha256').update(operationId).digest('hex'),
        expectedRevision: 1,
        reservationTtlSeconds: 600,
        subscriptionInstanceId: 'fixture-subscription',
        price: {
          amountMinor,
          currency: 'RUB',
          basePriceMinor: 100000,
          freeMinutes: 0,
          paidMinutes: 60,
          evaluatedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60000).toISOString(),
        },
      });
      expect(reserve.outcome).toBe('reserved');
      if (reserve.outcome !== 'reserved') throw new Error(JSON.stringify(reserve));
      const reservationId = reserve.reservationId;
      // The production graph also has historical reservations from before the
      // guarded paid-JOIN command. Rehearse confirmation of that persisted shape.
      await withTenantTransaction(pool, tenantId, async (db) => {
        await db.query(
          `update eligibility.payment_snapshots snap set snapshot=jsonb_build_object(
            'decisionId', decision.id, 'status', decision.status, 'ruleCode', decision.rule_code,
            'outcome', decision.outcome, 'reasonCode', decision.reason_code, 'policyVersion', decision.policy_version,
            'levelScaleVersion', decision.level_scale_version, 'constraintSource', decision.constraint_source,
            'invitationId', decision.invitation_id, 'details', decision.details,
            'evaluatedAt', decision.evaluated_at, 'paymentMode', 'SPLIT')
            - case when $3::boolean then '' else 'decisionId' end
            from eligibility.decisions decision
            where snap.tenant_id=$1 and snap.operation_id=$2
              and decision.tenant_id=snap.tenant_id and decision.id=snap.decision_id`,
          [tenantId, operationId, 'saveLegacyPaidJoinCheckout' in roster],
        );
        await db.query(
          `update games.command_idempotency set command_type='game.join.v1', state='COMPLETED',
            completed_at=now(), result_payload=jsonb_build_object(
              'viewerRelation','SEAT_RESERVED','reservationId',$3::text,'gameId',$4::text)
           where tenant_id=$1 and id=$2`,
          [tenantId, operationId, reservationId, gameId],
        );
      });

      const rejected = await call(read, { ...auth, authorization: 'Bearer fixture-wrong-tenant' });
      expect(rejected.statusCode).toBe(403);
      expect(rejected.json()).toMatchObject({ code: 'LEGACY_TENANT_ACCESS_DENIED' });
      expect((await call(read)).json()).toEqual({ ...binding, legacyGameId, state: 'PENDING' });
      const callback = {
        command: 'CONFIRM_PAYMENT',
        reservationId,
        evidence: {
          provider: 'VIVA',
          operationType: 'TRANSACTION',
          operationId: transactionId,
          bookingId,
          exerciseId,
          clientPhoneE164: phone,
          status: 'CONFIRMED',
          verifiedAt: new Date().toISOString(),
          amountMinor,
          currency: 'RUB',
        },
      };
      const [confirmation, racing] = await Promise.all([
        call(callback, auth, 'fixture-join-callback-v1'),
        call(read),
      ]);
      expect(confirmation.statusCode, confirmation.body).toBe(200);
      expect(['PENDING', 'CONFIRMED']).toContain(racing.json<{ state: string }>().state);
      const duplicate = await call(callback, auth, 'fixture-join-callback-v1');
      expect(duplicate.statusCode, duplicate.body).toBe(200);
      expect(duplicate.json<{ replayed: boolean }>().replayed).toBe(true);
      const originalId = confirmation.json<{ commandId: string }>().commandId;
      const aliases = await Promise.all([
        call(callback, auth, 'fixture-join-callback-alias-a'),
        call(callback, auth, 'fixture-join-callback-alias-b'),
      ]);
      for (const response of aliases) {
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ commandId: originalId, replayed: true });
      }
      const effects = await pool.query(
        `select
           (select count(*)::int from games.participations
             where tenant_id=$1 and game_id=$2 and state='ACTIVE' and payment_state='PAID') as players,
           (select count(*)::int from audit.outbox_events
             where tenant_id=$1 and aggregate_id=$2 and event_type='game.participation.confirmed.v1') as outbox,
           (select count(*)::int from audit.audit_log where tenant_id=$1 and resource_id=$2
             and action='GAME_PAYMENT_CONFIRM_V1' and result='SUCCESS') as audit,
           (select count(*)::int from games.command_idempotency where tenant_id=$1 and aggregate_id=$2
             and command_type='game.payment.confirm.v1' and result_payload->>'commandId'=$3) as commands`,
        [tenantId, gameId, originalId],
      );
      expect(effects.rows[0]).toEqual({ players: 1, outbox: 1, audit: 1, commands: 3 });

      await withTenantTransaction(pool, tenantId, async (db) => {
        await db.query(
          `update games.command_idempotency set result_payload=jsonb_set(result_payload,'{commandId}',to_jsonb($3::text))
            where tenant_id=$1 and id=$2`,
          [tenantId, originalId, randomUUID()],
        );
      });
      const corrupt = await call(callback, auth, 'fixture-join-callback-corrupt-identity');
      expect(corrupt.statusCode).toBe(500);
      await withTenantTransaction(pool, tenantId, async (db) => {
        await db.query(
          `update games.command_idempotency set result_payload=jsonb_set(result_payload,'{commandId}',to_jsonb(id::text))
            where tenant_id=$1 and id=$2`,
          [tenantId, originalId],
        );
      });
      const retried = await call(callback, auth, 'fixture-join-callback-corrupt-identity');
      expect(retried.statusCode, retried.body).toBe(200);
      expect(retried.json()).toMatchObject({ commandId: originalId, replayed: true });

      const after = await call(read);
      expect(after.statusCode, after.body).toBe(200);
      expect(after.json()).toEqual({ ...binding, legacyGameId, state: 'CONFIRMED', reservationId });
      const restarted = createGameRosterRepository(pool);
      expect(await restarted.readLegacyJoinSettlement(base)).toEqual({
        state: 'CONFIRMED',
        reservationId,
      });
      expect(await restarted.readLegacyJoinSettlement({ ...base, actorUserId: rivalId })).toEqual({
        state: 'PENDING',
      });
      expect(
        (await call(read, { ...auth, authorization: 'Bearer fixture-rival' })).statusCode,
      ).toBe(409);
      expect(
        (await call(read, { ...auth, 'x-phub-legacy-roster-token': 'invalid' })).statusCode,
      ).toBe(403);
      for (const wrong of [
        { transactionId: 'other-transaction' },
        { amountMinor: amountMinor + 1 },
        { exerciseId: 'other-exercise' },
        { bookingId: 'other-booking' },
      ]) {
        expect((await call({ ...read, ...wrong })).statusCode).toBe(409);
      }

      const count = await pool.query<{ n: number }>(
        `select count(*)::integer as n from games.payment_confirmation_evidence
      where tenant_id=$1 and game_id=$2 and resolution='APPLIED'`,
        [tenantId, gameId],
      );
      expect(count.rows[0]?.n).toBe(1);
      await pool.query(
        "update games.participations set state='LEFT', left_at=now() where tenant_id=$1 and game_id=$2 and user_id=$3",
        [tenantId, gameId, playerId],
      );
      expect((await call(read)).statusCode).toBe(409);
    } finally {
      await app.close();
      await pool.end();
    }
  },
);
