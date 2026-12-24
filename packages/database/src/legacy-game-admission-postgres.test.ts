import { createHash, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import { withTenantTransaction } from './connection.js';
import { createGameRepository } from './game-repository.js';
import { createGameRosterRepository } from './game-roster-repository.js';

const connectionString = process.env.GAME_ELIGIBILITY_TEST_DATABASE_URL;
const describePostgres = connectionString ? describe : describe.skip;

import { parseLegacyGameScope } from './legacy-game-admission.js';
import { createLegacyGameRosterBridgeRepository } from './legacy-game-roster-bridge-repository.js';
describePostgres('LK1 scoped roster owner', () => {
  const pool = new Pool({ connectionString, max: 5 });
  const games = createGameRepository(pool);
  afterAll(async () => pool.end());
  it.each(['NO_PAYMENT', 'SPLIT'])(
    'binds %s to the locked actor, reservation and accepted entry',
    async (mode) => {
      const tenantId = randomUUID();
      const organizerId = randomUUID();
      const playerId = randomUUID();
      const waitingId = randomUUID();
      const nextPlayerId = randomUUID();
      const stationId = randomUUID();
      const invitationId = randomUUID();
      await pool.query(
        'insert into identity.tenants (id, tenant_key, display_name) values ($1, $2, $3)',
        [tenantId, `eligibility-${tenantId}`, 'Eligibility fixture'],
      );
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          "insert into identity.users (tenant_id, id, status) select $1, id, 'ACTIVE' from unnest($2::uuid[]) id",
          [tenantId, [organizerId, playerId, waitingId, nextPlayerId]],
        );
        await client.query(
          "insert into locations.profiles (tenant_id, id, slug, title, publication_status, created_by, updated_by, published_at) values ($1, $2, $3, 'Test station', 'PUBLISHED', $4, $4, now())",
          [tenantId, stationId, `eligibility-${stationId}`, organizerId],
        );
        await client.query(
          "insert into eligibility.level_policies (tenant_id, sport_code, activity_type, mode, version) values ($1, 'PADEL', 'GAME', 'OFF', 1)",
          [tenantId],
        );
      });
      const command = () => {
        const id = randomUUID();
        return {
          idempotencyKey: id,
          requestHash: createHash('sha256').update(id).digest('hex'),
          correlationId: id,
        };
      };
      const startsAt = new Date(Date.now() + 86_400_000);
      const created = await games.create({
        tenantId,
        actorUserId: organizerId,
        ...command(),
        title: 'Invitation promotion fixture',
        kind: 'FRIENDLY',
        visibility: 'PUBLIC',
        stationId,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
        timezone: 'Europe/Moscow',
        capacity: 2,
        waitlistEnabled: true,
        joinCutoffAt: new Date(startsAt.getTime() - 1_800_000).toISOString(),
        paymentMode: 'NO_PAYMENT',
      });
      expect(created.outcome).toBe('applied');
      if (created.outcome !== 'applied') throw new Error('GAME_FIXTURE_FAILED');
      const gameId = created.gameId;

      const legacyId = 'legacy-game',
        tenantKey = 'eligibility-' + tenantId,
        handoffId = randomUUID();
      const assignment = { legacyId, canonicalId: gameId, minLevel: 3, maxLevel: 4 };
      const scope = parseLegacyGameScope(
        JSON.stringify({ tenantId, tenantKey, handoffId, policyRevision: 2, games: [assignment] }),
      );
      const roster = createGameRosterRepository(pool, { legacyGameScope: scope });
      const bridge = createLegacyGameRosterBridgeRepository(pool, scope);
      const actors = [playerId, waitingId, nextPlayerId];
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query('update games.games set payment_mode=$3 where tenant_id=$1 and id=$2', [
          tenantId,
          gameId,
          mode,
        ]);
        await client.query(
          "insert into integration.legacy_game_roster_sync_state (tenant_id,game_id,source_external_version,last_synced_game_revision,mode) values ($1,$2,'test',1,'DISABLED')",
          [tenantId, gameId],
        );
        for (const [system, type, id, external] of [
          ['LK_LEGACY_SNAPSHOT', 'game', gameId, legacyId],
          ['VIVA', 'exercise', gameId, 'exercise'],
          ...actors.map((id) => ['VIVA', 'viva_profile', id, id]),
        ]) {
          await client.query(
            "insert into integration.external_entity_map (tenant_id,external_system,entity_type,internal_id,external_id,last_synced_at,sync_status) values ($1,$2,$3,$4,$5,now(),'synced')",
            [tenantId, system, type, id, external],
          );
        }
        for (const id of actors) {
          await client.query(
            "insert into profile.user_summaries (tenant_id,user_id,display_name) values ($1,$2,'Test')",
            [tenantId, id],
          );
          await client.query(
            "insert into integration.external_identity_map (tenant_id,user_id,provider,issuer,subject) values ($1,$2,'VIVA','test',$3)",
            [tenantId, id, id],
          );
        }
        await client.query(
          "insert into eligibility.personal_invitations (tenant_id,id,activity_type,activity_id,invitation_type,recipient_player_id,expires_at,created_by) values ($1,$2,'GAME',$3,'PERSONAL',$4,now()+interval '1 hour',$5)",
          [tenantId, invitationId, gameId, playerId, organizerId],
        );
      });
      async function context(actorUserId: string) {
        const resolved = await bridge.resolve({
          tenantId,
          issuer: 'test',
          subject: actorUserId,
          externalGameId: legacyId,
        });
        if (resolved.outcome !== 'resolved') throw Error('Missing fixture');
        return resolved.context;
      }
      async function request(actorUserId: string) {
        const ctx = await context(actorUserId);
        return {
          tenantId,
          actorUserId,
          gameId,
          clientId: actorUserId,
          ...command(),
          expectedRevision: ctx.gameRevision,
          levelReceipt: {
            clientId: actorUserId,
            actorUserId,
            issuedAt: Date.now(),
            requestId: randomUUID(),
            sourceRevision: '1',
            revision: ctx.gameRevision,
            handoffId,
            legacyId,
            policyRevision: 2,
          },
        };
      }
      expect(await bridge.readOwnAdmission!(await context(playerId), invitationId)).toBeTruthy();
      expect(await bridge.readOwnAdmission!(await context(waitingId), invitationId)).toBeNull();
      const attempt =
        mode === 'SPLIT' ? bridge.reserveSplit!.bind(bridge) : roster.join.bind(roster);
      const direct = { tenantId, actorUserId: playerId, clientId: playerId, gameId, ...command() };
      await expect(attempt(direct)).resolves.toMatchObject({ outcome: 'rejected' });
      await expect(
        attempt({ ...direct, ...command(), gameId: gameId.toUpperCase() }),
      ).resolves.toMatchObject({ outcome: 'rejected' });
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          "update eligibility.personal_invitations set status='REVOKED',revoked_at=now() where tenant_id=$1 and id=$2",
          [tenantId, invitationId],
        );
      });
      expect(await bridge.readOwnAdmission!(await context(playerId), invitationId)).toBeNull();
      await withTenantTransaction(pool, tenantId, (client) =>
        client.query("update games.games set visibility='PRIVATE' where tenant_id=$1 and id=$2", [
          tenantId,
          gameId,
        ]),
      );
      expect(await bridge.readOwnAdmission!(await context(playerId))).toBeNull();
      await expect(attempt(await request(playerId))).resolves.toMatchObject({
        outcome: 'rejected',
      });
      await withTenantTransaction(pool, tenantId, (client) =>
        client.query("update games.games set visibility='PUBLIC' where tenant_id=$1 and id=$2", [
          tenantId,
          gameId,
        ]),
      );
      const stale = await request(playerId);
      stale.levelReceipt.issuedAt -= 30000;
      await expect(attempt(stale)).resolves.toMatchObject({ outcome: 'rejected' });
      const a = await request(playerId),
        b = await request(nextPlayerId);
      const results = await Promise.all([attempt(a), attempt(b)]);
      expect(results.filter((r) => r.outcome === 'applied')).toHaveLength(1);
      const result = results.find((r) => r.outcome === 'applied');
      if (!result || result.outcome !== 'applied') throw Error('Seat unavailable');
      const winner = results[0] === result ? playerId : nextPlayerId;
      const waiting = await roster.joinWaitlist(await request(waitingId));
      if (waiting.outcome !== 'applied' || !waiting.waitlistEntryId)
        throw Error('Queue unavailable: ' + waiting.outcome);
      if (mode === 'NO_PAYMENT') {
        await roster.leave({ tenantId, gameId, actorUserId: winner, ...command() });
      } else {
        await withTenantTransaction(pool, tenantId, (client) =>
          client.query(
            "update games.seat_reservations set state='EXPIRED', payment_state='EXPIRED', terminal_at=now() where tenant_id=$1 and id=$2",
            [tenantId, result.reservationId],
          ),
        );
      }
      const promote = {
        tenantId,
        gameId,
        commandId: randomUUID(),
        waitlistEntryId: waiting.waitlistEntryId,
        ...command(),
      };
      await withTenantTransaction(pool, tenantId, (client) =>
        client.query(
          "update integration.legacy_game_roster_sync_state set mode='MIRROR' where tenant_id=$1 and game_id=$2",
          [tenantId, gameId],
        ),
      );
      await expect(createGameRosterRepository(pool).promoteWaitlist(promote)).rejects.toThrow(
        'GAME_QUEUE_ADMISSION_UNAVAILABLE',
      );
      await expect(roster.promoteWaitlist(promote)).rejects.toThrow(
        'GAME_QUEUE_ADMISSION_UNAVAILABLE',
      );
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query(
          "update integration.legacy_game_roster_sync_state set mode='DISABLED' where tenant_id=$1 and game_id=$2",
          [tenantId, gameId],
        );
        await client.query(
          'update profile.user_summaries set level_value=1 where tenant_id=$1 and user_id=$2',
          [tenantId, waitingId],
        );
      });
      await expect(roster.promoteWaitlist(promote)).resolves.toMatchObject({
        outcome: 'applied',
        replayed: false,
      });
      await expect(roster.promoteWaitlist(promote)).resolves.toMatchObject({
        outcome: 'applied',
        replayed: true,
      });
      if (mode === 'NO_PAYMENT') {
        expect(await bridge.readOwnPromotion!(await context(waitingId))).toMatchObject({
          waitlist_entry_id: waiting.waitlistEntryId,
        });
        return;
      }
      const viewer = { tenantId, gameId, actorUserId: waitingId, clientId: waitingId };
      const seat = await bridge.dispatchedSeat!(viewer);
      if (!seat?.offer) throw Error('Expected accepted offer');
      const original = {
        ...viewer,
        exerciseId: 'exercise',
        paymentRef: 'original',
        reservationId: seat.reservationId,
      };
      expect(await bridge.checkout!({ ...original, actorUserId: winner })).toBeNull();
      const claims = await Promise.all([bridge.checkout!(original), bridge.checkout!(original)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const bound = {
        ...original,
        result: {
          bookingId: 'booking',
          operationId: 'transaction',
          operationType: 'TRANSACTION' as const,
          amountMinor: 100,
        },
      };
      expect(await bridge.checkout!(bound)).toBeTruthy();
      expect(await bridge.checkout!({ ...bound, paymentRef: 'other' })).toBeNull();
      expect(await bridge.checkout!(original)).toBeNull();
      expect(
        await bridge.dispatchedSeat!({ ...viewer, proofReservationId: seat.reservationId }),
      ).toMatchObject({ checkout: { operationId: 'transaction' } });
    },
  );
});
