import type { Pool } from 'pg';
import { historyOwnerAllowed } from './activity-history-repository.js';
import { GAME_TEST_COURT_PUBLIC_FILTER, GAME_TEST_COURT_SCOPE } from './game-repository.js';
import { queryOne, withTenantTransaction } from './connection.js';

export interface ProfileCounters {
  readonly games: number | null;
  readonly tournaments: number | null;
  readonly historyComplete: boolean;
  readonly friends: number | null;
  readonly communities: number | null;
}

type DirectoryMode = 'legacy' | 'local' | 'mock';

export interface ProfileCountersRepository {
  get(tenantId: string, userId: string): Promise<ProfileCounters | undefined>;
  refreshBatch(tenantId: string): Promise<number>;
  observeLegacy(tenantId: string, userId: string, total: number, observedAt: string): Promise<void>;
}

// A single PostgreSQL snapshot for the batch. No card DTOs, provider calls or history pages.
// History can include provider rows without a canonical game id. Never add two
// overlapping totals. For incomplete history the larger confirmed set is a lower bound.
function friendCount(viewer: string) {
  return `(select count(*)::int from profile.friendships f
   join identity.users u on u.tenant_id=f.tenant_id and u.id=case when f.left_user_id=${viewer} then f.right_user_id else f.left_user_id end and u.status='ACTIVE'
   where f.tenant_id=$1 and (f.left_user_id=${viewer} or f.right_user_id=${viewer})
   and not exists(select 1 from messaging.user_blocks b where b.tenant_id=$1 and
    ((b.blocker_user_id=${viewer} and b.blocked_user_id=u.id) or (b.blocked_user_id=${viewer} and b.blocker_user_id=u.id))))`;
}

function totalsSql(local: boolean): string {
  const excludedCourts = GAME_TEST_COURT_SCOPE.courts
    .map((court) => `'${court.id}'::uuid`)
    .join(', ');
  const visibleGame = `g.lifecycle_state='FINISHED'
          and (g.tenant_id <> '${GAME_TEST_COURT_SCOPE.tenantId}'::uuid or g.court_id is null or g.court_id not in (${excludedCourts}))
          and not (g.result_state in ('AWAITING_SUBMISSION','PENDING_CONFIRMATION','DISPUTED')
                   and g.ends_at + interval '12 hours' > now())
          and not exists (select 1 from integration.legacy_game_merge_redirects r
                           where r.tenant_id=g.tenant_id and r.source_game_id=g.id)
          and not exists (select 1 from games.card_projections c where c.tenant_id=g.tenant_id
                           and c.game_id=g.id and not (${GAME_TEST_COURT_PUBLIC_FILTER}))`;
  return `select d.user_id,
    greatest(played.history_total,played.known_games) as completed_games,
    (select count(distinct coalesce(h.tournament_id,h.id))::int
       from booking.activity_history_projection h
      where h.tenant_id=$1 and h.user_id=d.user_id and h.kind='TOURNAMENT'
        and h.status='COMPLETED') as tournament_participations,
    coalesce(s.coverage_status='COMPLETE' and played.known_games=played.linked,false) as history_complete,
    ${friendCount('d.user_id')} as friends,
    ${
      local
        ? `(select count(*)::int from communities.memberships m
      join communities.communities c on c.tenant_id=m.tenant_id and c.id=m.community_id
     where m.tenant_id=$1 and m.user_id=d.user_id and m.status='ACTIVE' and c.status='ACTIVE')`
        : 'null::int'
    } as local_communities
   from due d left join integration.user_activity_history_sync_state s
     on s.tenant_id=$1 and s.user_id=d.user_id
   cross join lateral (
     with history as materialized (
       select h.game_id,h.id from booking.activity_history_projection h
        left join games.games g on g.tenant_id=h.tenant_id and g.id=h.game_id
        where h.tenant_id=$1 and h.user_id=d.user_id and h.kind='GAME'
          and h.status='COMPLETED' and (h.game_id is null or (${visibleGame}))
     ), known as (
       select game_id from history where game_id is not null
       union
       select g.id from games.participations p
         join games.games g on g.tenant_id=p.tenant_id and g.id=p.game_id
        where p.tenant_id=$1 and p.user_id=d.user_id and p.state='ACTIVE' and ${visibleGame}
     )
     select count(distinct coalesce(game_id,id))::int as history_total,
            count(distinct game_id)::int as linked,
            (select count(*)::int from known) as known_games
       from history
   ) played`;
}

export function createProfileCountersRepository(
  pool: Pool,
  mode: DirectoryMode,
): ProfileCountersRepository {
  const local = mode === 'local';
  const totals = totalsSql(local);
  return {
    get(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // Normally just a primary-key lookup. On a first visit before the worker's first
        // pass, use the same local indexed calculation for this viewer only.
        await client.query("set local statement_timeout = '500ms'");
        const fields = `case when (history_complete or completed_games>0) and allowed then completed_games end as games,
                 case when (history_complete or tournament_participations>0) and allowed then tournament_participations end as tournaments,
                 (history_complete and allowed) as "historyComplete",${friendCount('$2')} as friends,
                 ${local ? 'local_communities' : mode === 'legacy' ? 'legacy_communities' : 'null::int'} as communities`;
        const saved = await queryOne<ProfileCounters & Record<string, unknown>>(
          client,
          `with guard as materialized (select ${historyOwnerAllowed()} as allowed) select ${fields} from profile.player_counters cross join guard
            where tenant_id=$1 and user_id=$2 and calculated_at is not null
              ${local ? 'and local_communities is not null' : ''}`,
          [tenantId, userId],
        );
        if (saved) return saved;
        return queryOne<ProfileCounters & Record<string, unknown>>(
          client,
          `
          with due as (select id as user_id from identity.users where tenant_id=$1 and id=$2 and status='ACTIVE'),
          totals as (${totals}),guard as materialized (select ${historyOwnerAllowed()} as allowed)
          select ${fields} from totals cross join guard
          left join (select user_id,legacy_communities from profile.player_counters
                     where tenant_id=$1 and user_id=$2) saved using (user_id)`,
          [tenantId, userId],
        );
      });
    },
    refreshBatch(tenantId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        await client.query("set local statement_timeout = '5s'");
        const lock = await queryOne<{ acquired: boolean }>(
          client,
          'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as acquired',
          ['profile-counters:' + tenantId],
        );
        if (!lock?.acquired) return 0;
        const result = await client.query(
          `
          with due as materialized (
            select u.id as user_id from identity.users u
            left join profile.player_counters p on p.tenant_id=u.tenant_id and p.user_id=u.id
            left join integration.user_activity_history_sync_state s on s.tenant_id=u.tenant_id and s.user_id=u.id
            where u.tenant_id=$1 and u.status='ACTIVE' and (
              (s.last_success_at is not null and p.calculated_at is null)
              or (exists (
              select 1 from identity.refresh_sessions r where r.tenant_id=u.tenant_id and r.user_id=u.id
                and r.revoked_at is null and r.rotated_at is null and r.expires_at>now()
            ) and (p.calculated_at is null or p.calculated_at < now() - interval '1 minute')))
            order by p.calculated_at nulls first,u.id limit 128
          ), totals as (${totals})
          insert into profile.player_counters
            (tenant_id,user_id,completed_games,tournament_participations,history_complete,friends,local_communities,calculated_at)
          select $1,user_id,completed_games,tournament_participations,history_complete,friends,local_communities,statement_timestamp()
            from totals
          on conflict (tenant_id,user_id) do update set
            completed_games=excluded.completed_games, tournament_participations=excluded.tournament_participations,
            history_complete=excluded.history_complete, friends=excluded.friends,
            local_communities=excluded.local_communities,calculated_at=excluded.calculated_at`,
          [tenantId],
        );
        return result.rowCount ?? 0;
      });
    },
    async observeLegacy(tenantId, userId, total, observedAt) {
      // Only a successful full directory read can replace this field. A late older read
      // must not overwrite a newer observation or touch the worker-owned local fields.
      await withTenantTransaction(pool, tenantId, async (client) => {
        await client.query("set local statement_timeout = '1s'");
        await client.query(
          `insert into profile.player_counters
          (tenant_id,user_id,legacy_communities,legacy_observed_at) values ($1,$2,$3,$4)
          on conflict (tenant_id,user_id) do update set
            legacy_communities=excluded.legacy_communities,legacy_observed_at=excluded.legacy_observed_at
          where profile.player_counters.legacy_observed_at is null
             or profile.player_counters.legacy_observed_at < excluded.legacy_observed_at`,
          [tenantId, userId, total, observedAt],
        );
      });
    },
  };
}
