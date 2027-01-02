import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { it, expect } from 'vitest';
import { readDirectory } from './friend-directory.js';
import { friendAction, gameChoices } from './friend-actions.js';
import { createProfileFriendsRepository } from './profile-friends.js';
import { createProfileCountersRepository } from './profile-counters-repository.js';
import { readGameFriendInvitation } from './game-repository.js';
import { withTenantTransaction } from './connection.js';

const ci = process.env.GITHUB_ACTIONS === 'true' && process.env.APP_ENV === 'ci';
const url = ci ? process.env.DATABASE_URL : process.env.FRIENDS_TEST_DATABASE_URL;
if (ci && (!url || process.env.TIMEWEB_STANDARD_DOCKER_VERIFY !== '1'))
  throw new Error('Missing disposable CI database');
it.skipIf(!url)(
  'runs the shared directory, request and concurrent invitation flow on disposable PG16',
  async () => {
    const endpoint = new URL(url!);
    const allowed = ci
      ? endpoint.host === 'localhost:5432' &&
        endpoint.username === 'phub' &&
        endpoint.pathname === '/phub'
      : endpoint.hostname === '127.0.0.1' && endpoint.pathname === '/friends228';
    if (!allowed || endpoint.protocol !== 'postgresql:' || endpoint.search || endpoint.hash)
      throw new Error('Disposable localhost database required');
    const pool = new Pool({ connectionString: url });
    const tenant = randomUUID(),
      actor = randomUUID(),
      recipient = randomUUID(),
      outsider = randomUUID(),
      other = randomUUID(),
      game = randomUUID(),
      past = randomUUID();
    const friends = [recipient, other, ...Array.from({ length: 29 }, () => randomUUID())];
    const roster = [actor, recipient, other, outsider];
    const query = { tab: 'friends', sort: 'name' } as const;
    const repo = createProfileFriendsRepository(pool);
    const command = {
      tenantId: tenant,
      actor,
      recipient,
      id: game,
      action: 'SEND' as const,
      key: randomUUID(),
      correlation: randomUUID(),
    };
    try {
      await pool.query(
        "insert into identity.tenants(id,tenant_key,display_name) values($1,$2,'test')",
        [tenant, 'friends-' + tenant],
      );
      const users = [actor, ...friends, outsider];
      await pool.query(
        "insert into identity.users(tenant_id,id,status) select $1,id,'ACTIVE' from unnest($2::uuid[]) id",
        [tenant, users],
      );
      await pool.query(
        "insert into identity.user_access_profiles(tenant_id,user_id,permissions) select $1,id,array['profile.read','games.play'] from unnest($2::uuid[]) id",
        [tenant, users],
      );
      await pool.query(
        `insert into profile.user_summaries(tenant_id,user_id,display_name,phone_e164)
 select $1,id,case when i=32 then 'Ясень' else 'Друг '||i end,'+7999000'||lpad(i::text,4,'0') from unnest($2::uuid[]) with ordinality as players(id,i)`,
        [tenant, users],
      );
      const page = () => repo.directory(tenant, actor, query, false);
      expect((await page())?.friends).toBe(0);
      for (const [start, end] of [
        [0, 1],
        [1, 5],
        [5, 31],
      ] as const) {
        await pool.query(
          'insert into profile.friendships(tenant_id,left_user_id,right_user_id,created_by) select $1,least($2::uuid,id),greatest($2::uuid,id),$2 from unnest($3::uuid[]) id',
          [tenant, actor, friends.slice(start, end)],
        );
        expect((await page())?.friends).toBe(end);
      }
      const first = await page();
      expect(first?.items).toHaveLength(24);
      expect(first?.partial).toBe(true);
      expect(
        (await readDirectory(pool, tenant, actor, { ...query, after: first!.next! }, false))?.items,
      ).toHaveLength(7);
      expect(
        (await readDirectory(pool, tenant, actor, { ...query, search: 'Ясень' }, false))?.items[0]
          ?.userId,
      ).toBe(friends.at(-1));
      expect(
        (await createProfileCountersRepository(pool, 'mock').get(tenant, actor))?.friends,
      ).toBe(31);
      await pool.query(
        `insert into games.games(tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,starts_at,ends_at,timezone,capacity,payment_mode)
 values ($1,$2,$3,'Open','FRIENDLY','PUBLIC','SCHEDULED',gen_random_uuid(),now()+interval '2 days',now()+interval '2 days 1 hour','Europe/Moscow',4,'NO_PAYMENT')`,
        [tenant, game, actor],
      );
      await pool.query(
        `insert into games.games(tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,created_at,starts_at,ends_at,started_at,finished_at,timezone,capacity,payment_mode,result_state)
 values ($1,$2,$3,'Played','FRIENDLY','PUBLIC','FINISHED',gen_random_uuid(),now()-interval '4 days',now()-interval '3 days',now()-interval '3 days'+interval '1 hour',now()-interval '3 days',now()-interval '2 days','Europe/Moscow',4,'NO_PAYMENT','CONFIRMED')`,
        [tenant, past, actor],
      );
      await pool.query(
        `insert into games.participations(tenant_id,game_id,user_id,role) select $1,$2,id,'PLAYER' from unnest($3::uuid[]) id`,
        [tenant, past, roster],
      );
      const sub = randomUUID(),
        result = randomUUID();
      await pool.query(
        `insert into games.result_submissions(tenant_id,game_id,id,submitted_by_user_id,state,score_payload,roster_snapshot,terminal_at) values($1,$2,$3,$4,'CONFIRMED','{}','{}',now())`,
        [tenant, past, sub, actor],
      );
      await pool.query(
        "insert into games.results(tenant_id,game_id,id,submission_id,score_payload) values($1,$2,$3,$4,'{}')",
        [tenant, past, result, sub],
      );
      await pool.query('insert into games.result_sets values ($1,$2,$3,1,6,2),($1,$2,$3,2,2,6)', [
        tenant,
        past,
        result,
      ]);
      for (const [i, ids] of [roster, [actor, other, recipient, outsider]].entries()) {
        await pool.query(
          `insert into games.result_set_players select $1,$2,$3,$4,id,case when i<3 then 'A' else 'B' end,(i-1)%2+1 from unnest($5::uuid[]) with ordinality as p(id,i)`,
          [tenant, past, result, i + 1, ids],
        );
      }
      const detail = await readDirectory(
        pool,
        tenant,
        actor,
        { ...query, friend: recipient },
        false,
      );
      expect(detail?.history[0]).toMatchObject({ role: 'rotation', pair: 'W', vs: 'L' });
      expect(detail?.total).toBe(1);
      expect(
        (
          await readDirectory(pool, tenant, actor, { tab: 'recent', sort: 'date' }, false)
        )?.items.map((p) => p.userId),
      ).toEqual([outsider]);
      await pool.query(
        `insert into games.card_projections(tenant_id,game_id,aggregate_revision,projection_revision,lifecycle_state,visibility,starts_at,ends_at,base_payload)
 select tenant_id,id,revision,1,lifecycle_state,visibility,starts_at,ends_at,'{}' from games.games where tenant_id=$1 and id=$2`,
        [tenant, game],
      );
      await pool.query(
        'insert into notifications.tenant_runtime_settings(tenant_id,in_app_enabled) values($1,true)',
        [tenant],
      );
      expect(await repo.gamesForFriend(tenant, actor, recipient)).toMatchObject([
        { status: 'AVAILABLE' },
      ]);
      expect(await friendAction(pool, { ...command, recipient: outsider })).toBeNull();
      expect(await friendAction(pool, { ...command, actor: other })).toBeNull();
      expect(await friendAction(pool, { ...command, tenantId: randomUUID() })).toBeNull();
      await pool.query(
        'update notifications.tenant_runtime_settings set in_app_enabled=false where tenant_id=$1',
        [tenant],
      );
      expect(await friendAction(pool, command)).toBeNull();
      await pool.query(
        'update notifications.tenant_runtime_settings set in_app_enabled=true where tenant_id=$1',
        [tenant],
      );
      await pool.query(
        "insert into games.participations(tenant_id,game_id,user_id,role) values ($1,$2,$3,'PLAYER')",
        [tenant, game, other],
      );
      expect(await friendAction(pool, { ...command, recipient: other })).toBeNull();
      await pool.query(
        'delete from games.participations where tenant_id=$1 and game_id=$2 and user_id=$3',
        [tenant, game, other],
      );
      await pool.query(
        'update games.card_projections set aggregate_revision=aggregate_revision+1 where tenant_id=$1 and game_id=$2',
        [tenant, game],
      );
      expect(await friendAction(pool, command)).toBeNull();
      await pool.query(
        'update games.card_projections set aggregate_revision=aggregate_revision-1 where tenant_id=$1 and game_id=$2',
        [tenant, game],
      );
      const rejected = async () => {
        expect(await gameChoices(pool, tenant, actor, recipient)).toEqual([]);
        expect(await friendAction(pool, command)).toBeNull();
      };
      await pool.query(
        'update games.games set lk1_rating_from=300000,lk1_rating_until=400000 where tenant_id=$1 and id=$2',
        [tenant, game],
      );
      await rejected();
      await pool.query(
        'update games.games set lk1_rating_from=null,lk1_rating_until=null where tenant_id=$1 and id=$2',
        [tenant, game],
      );
      await pool.query(
        "insert into games.participations(tenant_id,game_id,user_id,role) select $1,$2,id,'PLAYER' from unnest($3::uuid[]) id",
        [tenant, game, friends.slice(1, 5)],
      );
      await rejected();
      await pool.query('delete from games.participations where tenant_id=$1 and game_id=$2', [
        tenant,
        game,
      ]);
      await pool.query(
        "update identity.user_access_profiles set permissions=array['profile.read'] where tenant_id=$1 and user_id=$2",
        [tenant, recipient],
      );
      await rejected();
      await pool.query(
        "update identity.user_access_profiles set permissions=array['profile.read','games.play'] where tenant_id=$1 and user_id=$2",
        [tenant, recipient],
      );
      expect(
        (await pool.query('select 1 from notifications.inbox_items where tenant_id=$1', [tenant]))
          .rowCount,
      ).toBe(0);
      const sends = await Promise.all(
        [command, command, { ...command, key: randomUUID() }].map((c) => repo.act(c)),
      );
      expect(sends.filter((s) => s && !s.replayed)).toHaveLength(1);
      expect(sends.every((s) => s?.status === 'SENT')).toBe(true);
      const verify = async () => {
        expect(
          await withTenantTransaction(pool, tenant, (c) =>
            readGameFriendInvitation(c, tenant, game, outsider),
          ),
        ).toEqual({ restricted: false, invited: false });
        for (const table of ['participations', 'seat_reservations', 'friend_invitations'])
          expect(
            (
              await pool.query(
                'select 1 from games.' + table + ' where tenant_id=$1 and game_id=$2',
                [tenant, game],
              )
            ).rowCount,
          ).toBe(0);
        expect(
          (
            await pool.query('select user_id from notifications.inbox_items where tenant_id=$1', [
              tenant,
            ])
          ).rows,
        ).toEqual([{ user_id: recipient }]);
      };
      await verify();
      expect(await friendAction(pool, { ...command, action: 'REVOKE' })).toBeNull();
      const cutoff = (closed: boolean) =>
        pool.query(
          "update games.games set join_cutoff_at=case when $3 then now()-interval '1 minute' end where tenant_id=$1 and id=$2",
          [tenant, game, closed],
        );
      await cutoff(true);
      expect(
        await friendAction(pool, { ...command, key: randomUUID(), action: 'REVOKE' }),
      ).toBeNull();
      expect(
        (
          await pool.query(
            'select dismissed_at,deep_link from notifications.inbox_items where tenant_id=$1',
            [tenant],
          )
        ).rows,
      ).toEqual([{ dismissed_at: null, deep_link: '/games/' + game }]);
      await cutoff(false);
      expect(
        (await friendAction(pool, { ...command, key: randomUUID(), action: 'REVOKE' }))?.status,
      ).toBe('REVOKED');
      expect((await gameChoices(pool, tenant, actor, recipient))[0]?.status).toBe('REVOKED');
      expect(await friendAction(pool, { ...command, key: randomUUID() })).toBeNull();
      await verify();
      // A late worker is covered by the projector tests. Here the original prompt
      // already reached the inbox before the command acquired the request lock.
      const rule = randomUUID();
      await pool.query(
        `with t as (insert into notifications.templates
           (tenant_id,template_key,version,category,channels,title_template,body_template)
           values ($1,'test.friend',1,'FRIENDSHIP',array['IN_APP'],'Request','Respond') returning id)
         insert into notifications.trigger_rules (tenant_id,id,rule_key,source_event_type,template_id)
         select $1,$2,'test.friend','profile.friend_request.created.v1',id from t`,
        [tenant, rule],
      );
      const project = async (id: string, user: string) => {
        const intent = randomUUID();
        await pool.query(
          `with n as (insert into notifications.intents
             (tenant_id,id,recipient_user_id,source_event_id,trigger_rule_id,template_id,dedupe_key,render_data,rendered_title,rendered_body)
             select $1,$2,$3,gen_random_uuid(),id,template_id,$4,jsonb_build_object('aggregateId',$5::text),'Request','Respond'
             from notifications.trigger_rules where tenant_id=$1 and id=$6 returning id)
           insert into notifications.inbox_items(tenant_id,intent_id,user_id,category,title,body,deep_link)
           select $1,id,$3,'FRIENDSHIP','Request','Respond','/notifications' from n`,
          [tenant, intent, user, randomUUID(), id, rule],
        );
        return async () =>
          (
            await pool.query<{
              title: string;
              deep_link: string | null;
              read: boolean;
              closed: boolean;
            }>(
              'select title, deep_link, read_at is not null as read, dismissed_at is not null as closed from notifications.inbox_items where tenant_id=$1 and intent_id=$2',
              [tenant, intent],
            )
          ).rows[0];
      };
      const requested = await repo.request({
        actorUserId: actor,
        targetUserId: outsider,
        tenantId: tenant,
        idempotencyKey: randomUUID(),
        requestHash: 'a'.repeat(64),
        correlationId: randomUUID(),
      });
      if (requested.outcome !== 'applied') throw new Error(requested.outcome);
      const withdraw = {
        ...command,
        action: 'WITHDRAW' as const,
        id: requested.friendship.requestId!,
        recipient: outsider,
        key: randomUUID(),
      };
      const prompt = await project(withdraw.id, outsider);
      const unrelated = await project(randomUUID(), outsider);
      expect(await friendAction(pool, { ...withdraw, actor: other })).toBeNull();
      expect(await prompt()).toMatchObject({ read: false, closed: false });
      expect((await friendAction(pool, withdraw))?.status).toBe('WITHDRAWN');
      expect(await prompt()).toEqual({
        read: true,
        closed: true,
        deep_link: null,
        title: 'Заявка отозвана',
      });
      expect(await unrelated()).toMatchObject({
        read: false,
        closed: false,
        deep_link: '/notifications',
      });
      expect((await repo.listIncoming(tenant, outsider, 10)).items).toEqual([]);

      const deferred = randomUUID();
      await pool.query(
        'insert into profile.deferred_friend_requests(tenant_id,id,requester_user_id,target_user_id,source_player_association_id) values ($1,$2,$3,$4,$5)',
        [tenant, deferred, actor, outsider, 'a'.repeat(64)],
      );
      const requests = await readDirectory(
        pool,
        tenant,
        actor,
        { tab: 'requests', sort: 'date' },
        false,
      );
      expect(requests?.items[0]).toMatchObject({ status: 'PENDING_DEFERRED', requestId: deferred });
      expect(
        (await friendAction(pool, { ...withdraw, id: deferred, key: randomUUID() }))?.status,
      ).toBe('WITHDRAWN');
      for (const action of ['DECLINE', 'ACCEPT'] as const) {
        const incoming = await repo.request({
          actorUserId: outsider,
          targetUserId: actor,
          tenantId: tenant,
          idempotencyKey: randomUUID(),
          requestHash: 'a'.repeat(64),
          correlationId: randomUUID(),
        });
        if (incoming.outcome !== 'applied') throw new Error(incoming.outcome);
        expect((await page())?.incoming).toBe(1);
        const item = (await repo.listIncoming(tenant, actor, 24)).items[0]!;
        expect(item.requestId).toBe(incoming.friendship.requestId);
        const readPrompt = await project(item.requestId, actor);
        const respond = {
          actorUserId: actor,
          tenantId: tenant,
          requestId: item.requestId,
          action,
          idempotencyKey: randomUUID(),
          correlationId: randomUUID(),
        };
        expect((await repo.respond(respond)).outcome).toBe('applied');
        expect(await readPrompt()).toEqual({
          read: true,
          closed: true,
          deep_link: null,
          title: action === 'ACCEPT' ? 'Заявка принята' : 'Заявка отклонена',
        });
        expect((await page())?.incoming).toBe(0);
        expect((await page())?.friends).toBe(action === 'ACCEPT' ? 32 : 31);
      }
      const providers = roster.map(() => randomUUID());
      const owner = randomUUID(),
        slot = randomUUID();
      await pool.query(
        `insert into integration.external_entity_map(id,tenant_id,internal_id,external_id,external_system,entity_type,sync_status,last_synced_at)
      select case when id=$2 then $3::uuid else gen_random_uuid() end,$1,id,ext,'VIVA','viva_profile','synced',now() from unnest($4::uuid[],$5::text[]) as p(id,ext)`,
        [tenant, actor, owner, roster, providers],
      );
      await pool.query(
        `insert into booking.activity_history_projection(tenant_id,user_id,id,kind,status,occurred_at,starts_at,ends_at,title,venue_name,source_revision,synced_at)
        values ($1,$2,$3,'GAME','COMPLETED',now()-interval '1 year',now()-interval '1 year',now()-interval '1 year'+interval '1 hour','Past','Club','1',now())`,
        [tenant, actor, slot],
      );
      const players = providers.map((id) =>
        createHash('sha256')
          .update('phub-local-public-clone-v1:player:' + id)
          .digest('hex'),
      );
      const readArchive = () =>
        readDirectory(pool, tenant, actor, { ...query, friend: recipient }, false, () =>
          Promise.resolve({
            owner,
            remaining: false,
            matches: new Map([
              [
                slot,
                { players, confirmed: true, sets: [{ teamA: 6, teamB: 1, slots: [0, 1, 2, 3] }] },
              ],
            ]),
          }),
        );
      expect((await readArchive())?.total).toBe(2);
      await pool.query(
        "update integration.external_entity_map set sync_error_code='STALE' where tenant_id=$1 and internal_id=$2",
        [tenant, other],
      );
      expect(await readArchive()).toMatchObject({ total: 1, partial: true });
      const pastGames = Array.from({ length: 300 }, () => randomUUID());
      await pool.query(
        `insert into games.games(tenant_id,id,organizer_user_id,title,kind,visibility,lifecycle_state,station_id,created_at,starts_at,ends_at,started_at,finished_at,timezone,capacity,payment_mode,result_state)
        select $1,id,$2,'Played','FRIENDLY','PUBLIC','FINISHED',gen_random_uuid(),now()-interval '400 days',d,d+interval '1 hour',d,d+interval '1 hour','Europe/Moscow',4,'NO_PAYMENT','AWAITING_SUBMISSION'
        from (select id,now()-interval '1 day'*(i+4) d from unnest($3::uuid[]) with ordinality as p(id,i)) t`,
        [tenant, actor, pastGames],
      );
      await pool.query(
        `insert into games.participations(tenant_id,game_id,user_id,role)
        select $1,g,u,'PLAYER' from unnest($2::uuid[]) g cross join unnest($3::uuid[]) u`,
        [tenant, pastGames, roster],
      );
      const history = await readDirectory(
        pool,
        tenant,
        actor,
        { ...query, friend: recipient },
        false,
      );
      expect(history?.total).toBe(301);
      expect(history?.history).toHaveLength(24);
      const next = await readDirectory(
        pool,
        tenant,
        actor,
        { ...query, friend: recipient, after: history!.next! },
        false,
      );
      expect(new Set([...history!.history, ...next!.history].map((row) => row.id)).size).toBe(48);
      await pool.query(
        'insert into messaging.user_blocks(tenant_id,blocker_user_id,blocked_user_id) values($1,$2,$3)',
        [tenant, other, actor],
      );
      expect(await gameChoices(pool, tenant, actor, other)).toEqual([]);
      expect((await page())?.friends).toBe(31);
      expect(
        await readDirectory(pool, tenant, actor, { ...query, friend: other }, false),
      ).toBeNull();
    } finally {
      await pool.end();
    }
  },
  30000,
);
