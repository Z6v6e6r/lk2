import { profilePhotoDeliveryUrl, publicPlayerName } from '@phub/domain';
import type { Pool, PoolClient } from 'pg';
import { historyOwnerAllowed } from './activity-history-repository.js';
import { queryOne, withTenantTransaction } from './connection.js';
import { emptyRecord, friendMatches, leaders, type SharedGame } from './friend-matches.js';
import { GAME_TEST_COURT_PUBLIC_FILTER, GAME_TEST_COURT_SCOPE } from './game-repository.js';
import { profileReachableSql } from './profile-reachability-repository.js';
import type { FriendshipStatus } from './profile-friendship-repository.js';

export interface DirectoryQuery {
  tab: 'friends' | 'requests' | 'recent' | 'players';
  sort: 'games' | 'date' | 'name';
  search?: string | undefined;
  after?: string | undefined;
  friend?: string | undefined;
  archive?: boolean | undefined;
}
export interface FriendArchiveSlot {
  id: string;
  gameId: string | null;
  start: number;
  end: number;
  venue: string;
  key: string | null;
}
export type FriendArchive = (
  tenantId: string,
  userId: string,
  slots: FriendArchiveSlot[],
  extend: boolean,
) => Promise<{
  matches: Map<
    string,
    {
      players: string[];
      confirmed: boolean;
      sets: { teamA: number; teamB: number; slots: readonly number[] }[];
    }
  >;
  remaining: boolean;
  owner: string;
}>;
type Link = {
  user_id: string;
  status: FriendshipStatus;
  request_id: string | null;
  created_at: Date;
};
type Peer = {
  id: string;
  display_name: string;
  delivery_id: string | null;
  level_label: string | null;
  level_value: number | null;
};
const excluded = GAME_TEST_COURT_SCOPE.courts.map((c) => "'" + c.id + "'").join(',');
const visible = `u.status='ACTIVE' and u.id<>$2 and not exists(select 1 from messaging.user_blocks b where b.tenant_id=$1
 and ((b.blocker_user_id=$2 and b.blocked_user_id=u.id) or (b.blocked_user_id=$2 and b.blocker_user_id=u.id)))`;

// One snapshot for friendship, visibility, lineup and result. Keep the stream compact even
// when the stored cards include media or the history contains years of matches.
const historySql = `with history as materialized (
 select distinct on (h.game_id) h.game_id,h.venue_name
 from booking.activity_history_projection h where h.tenant_id=$1 and h.user_id=$2 and h.kind='GAME'
 and h.status='COMPLETED' and h.game_id is not null and (h.source_mapping_id is null or ${historyOwnerAllowed()})
 order by h.game_id,h.occurred_at desc,h.id
)
select g.id,g.starts_at as played,h.venue_name as venue, g.result_state='CONFIRMED' as confirmed,
 array(select p.user_id from games.participations p where p.tenant_id=$1 and p.game_id=g.id and p.state='ACTIVE') as participants,
 coalesce((select jsonb_agg(jsonb_build_array(
  array(select sp.user_id from games.result_set_players sp where sp.tenant_id=$1 and sp.game_id=g.id and sp.result_id=r.id and sp.set_number=s.set_number and sp.team='A'),
  array(select sp.user_id from games.result_set_players sp where sp.tenant_id=$1 and sp.game_id=g.id and sp.result_id=r.id and sp.set_number=s.set_number and sp.team='B'),
  s.team_a_score,s.team_b_score) order by s.set_number)
  from games.results r join games.result_sets s on s.tenant_id=r.tenant_id and s.game_id=r.game_id and s.result_id=r.id
  where r.tenant_id=$1 and r.game_id=g.id and r.state='CONFIRMED' and g.result_state='CONFIRMED'),'[]') as sets
 from games.participations own join games.games g on g.tenant_id=own.tenant_id and g.id=own.game_id
 left join history h on h.game_id=g.id
 where own.tenant_id=$1 and own.user_id=$2 and own.state='ACTIVE' and g.sport_code='PADEL'
 and g.lifecycle_state='FINISHED' and g.ends_at<=now()
 and not(g.result_state in ('AWAITING_SUBMISSION','DISPUTED','PENDING_CONFIRMATION') and g.ends_at+interval '12 hours'>now())
 and (g.tenant_id<>'${GAME_TEST_COURT_SCOPE.tenantId}' or g.court_id is null or g.court_id not in (${excluded}))
 and not exists(select 1 from integration.legacy_game_merge_redirects r where r.tenant_id=$1 and r.source_game_id=g.id)
 and not exists(select 1 from games.card_projections c where c.tenant_id=$1 and c.game_id=g.id and not (${GAME_TEST_COURT_PUBLIC_FILTER}))
 and not exists(select 1 from booking.activity_history_projection h where h.tenant_id=$1 and h.user_id=$2 and h.game_id=g.id and h.status='CANCELLED')
 order by g.starts_at desc,g.id desc`;

const slotsSql = `select h.id,h.game_id, h.starts_at, h.ends_at,h.venue_name,h.details->>'occurrenceKey' as key,
 (h.details @> '{"archiveBlocked":true}' or h.details->>'result' is not null or h.details->>'sets' is not null or exists(
 select 1 from games.games g join games.participations p on p.tenant_id=g.tenant_id and p.game_id=g.id and p.user_id=$2 and p.state='ACTIVE'
 where g.tenant_id=$1 and h.game_id is null and g.starts_at=h.starts_at and g.lifecycle_state='FINISHED')) as blocked
 from booking.activity_history_projection h where h.tenant_id=$1 and h.user_id=$2 and h.kind='GAME' and h.status='COMPLETED'
 and (h.game_id is null or exists(select 1 from games.games g join games.participations p on p.game_id=g.id and p.tenant_id=g.tenant_id and p.user_id=$2 and p.state='ACTIVE'
 where g.tenant_id=$1 and g.id=h.game_id and g.lifecycle_state='FINISHED' and g.result_state='AWAITING_SUBMISSION' and g.starts_at=h.starts_at and g.ends_at=h.ends_at and g.ends_at+interval '12 hours'<=now() and g.sport_code='PADEL'
 and (g.tenant_id<>'${GAME_TEST_COURT_SCOPE.tenantId}' or g.court_id is null or g.court_id not in (${excluded}))
 and not exists(select 1 from integration.legacy_game_merge_redirects r where r.tenant_id=$1 and r.source_game_id=g.id)
 and not exists(select 1 from games.card_projections c where c.tenant_id=$1 and c.game_id=g.id and not (${GAME_TEST_COURT_PUBLIC_FILTER}))))
 and (h.source_mapping_id is null or ${historyOwnerAllowed()}) order by h.starts_at desc,h.id desc`;
async function archiveSlots(client: PoolClient, tenant: string, viewer: string) {
  const { rows } = await client.query<{
    id: string;
    game_id: string | null;
    starts_at: Date;
    ends_at: Date | null;
    venue_name: string | null;
    key: string | null;
    blocked: boolean;
  }>(slotsSql, [tenant, viewer]);
  const slots = rows.flatMap((r) =>
    r.ends_at &&
    r.ends_at > r.starts_at &&
    +r.ends_at <= Date.now() &&
    r.venue_name?.trim() &&
    !r.blocked &&
    (r.key === null || /^[a-f0-9]{64}$/.test(r.key))
      ? [
          {
            id: r.id,
            gameId: r.game_id,
            start: +r.starts_at,
            end: +r.ends_at,
            venue: r.venue_name,
            key: r.key,
          },
        ]
      : [],
  );
  return { slots, count: rows.length };
}
async function resolveArchive(
  client: PoolClient,
  tenant: string,
  viewer: string,
  archive: Awaited<ReturnType<FriendArchive>>,
  slots: FriendArchiveSlot[],
) {
  const keys = [...new Set([...archive.matches.values()].flatMap((m) => m.players))];
  const result: SharedGame[] = [];
  if (!keys.length) return result;
  // These opaque keys are derived from provider UUIDs by the trusted reader. Re-prove all
  // four identities in the current tenant, including the owner, after the socket read.
  const { rows } = await client.query<{ key: string; id: string; owner: string }>(
    `select p.internal_id as id,p.id as owner,
 encode(sha256(convert_to('phub-local-public-clone-v1:player:'||lower(p.external_id),'UTF8')),'hex') as key
 from integration.external_entity_map p join identity.users u on u.tenant_id=p.tenant_id and u.id=p.internal_id and u.status='ACTIVE'
 where p.tenant_id=$1 and p.external_system='VIVA' and p.entity_type='viva_profile'
 and p.sync_status='synced' and p.last_synced_at is not null and p.sync_error_code is null
 and p.external_version is distinct from 'level-only-v1'
 and encode(sha256(convert_to('phub-local-public-clone-v1:player:'||lower(p.external_id),'UTF8')),'hex')=any($2::text[])
 and not exists(select 1 from integration.external_entity_map other where other.tenant_id=p.tenant_id and other.external_system=p.external_system
 and other.entity_type=p.entity_type and other.id<>p.id and (other.internal_id=p.internal_id or lower(other.external_id)=lower(p.external_id)))`,
    [tenant, keys],
  );
  if (!rows.some((r) => r.id === viewer && r.owner === archive.owner)) return result;
  const ids = new Map(rows.map((r) => [r.key, r.id]));
  const seen = new Set<string>();
  for (const slot of slots) {
    const game = archive.matches.get(slot.id);
    if (!game) continue;
    const players = game.players.map((k) => ids.get(k) ?? '');
    if (players.includes('') || !players.includes(viewer) || new Set(players).size !== 4) continue;
    const signature = JSON.stringify([slot.start, slot.end, [...players].sort()]);
    if (seen.has(signature)) continue;
    seen.add(signature);
    result.push({
      kind: 'GAME',
      status: 'COMPLETED',
      id: slot.id,
      date: new Date(slot.start).toISOString(),
      venue: slot.venue,
      confirmed: game.confirmed,
      participants: players,
      sets: game.sets.map((s) => [
        s.slots.slice(0, 2).map((i) => players[i]!),
        s.slots.slice(2).map((i) => players[i]!),
        s.teamA,
        s.teamB,
      ]),
    });
  }
  return result;
}

export async function readDirectory(
  pool: Pool,
  tenant: string,
  viewer: string,
  q: DirectoryQuery,
  extended: boolean,
  reader?: FriendArchive,
) {
  const params = [tenant, viewer];
  // No DB connection is held while consulting the optional archive socket.
  const before = reader
    ? await withTenantTransaction(pool, tenant, (c) => archiveSlots(c, tenant, viewer))
    : undefined;
  const archive =
    reader && before?.slots.length
      ? await reader(tenant, viewer, before.slots, q.archive === true)
      : undefined;
  return withTenantTransaction(
    pool,
    tenant,
    async (client) => {
      const links = await client.query<Link>(
        `with links as (
  select case when left_user_id=$2 then right_user_id else left_user_id end user_id,'FRIEND' as status,null::uuid as request_id,created_at
   from profile.friendships where tenant_id=$1 and $2 in (left_user_id,right_user_id)
  union all select case when requester_user_id=$2 then target_user_id else requester_user_id end,
    case when requester_user_id=$2 then 'PENDING_OUTGOING' else 'PENDING_INCOMING' end,id,created_at
    from profile.friend_requests where tenant_id=$1 and $2 in (requester_user_id,target_user_id) and state='PENDING'
  union all select target_user_id,'PENDING_DEFERRED',id,created_at from profile.deferred_friend_requests
    where tenant_id=$1 and requester_user_id=$2 and state='PENDING')
  select distinct on (links.user_id) links.* from links join identity.users u on u.tenant_id=$1 and u.id=links.user_id
    where ${visible} order by links.user_id,(links.status='FRIEND') desc,(links.status='PENDING_INCOMING') desc,links.created_at desc`,
        params,
      );
      const relations = new Map(links.rows.map((row) => [row.user_id, row]));
      const friends = new Set(
        links.rows.filter((r) => r.status === 'FRIEND').map((r) => r.user_id),
      );
      if (q.friend && !friends.has(q.friend)) return null;
      const stats = friendMatches(viewer, friends, q.friend, q.friend ? q.after : undefined);
      const coverage = await queryOne<{ complete: boolean }>(
        client,
        `select coverage_status='COMPLETE' and stale_at>now() and ${historyOwnerAllowed()}
 and not exists(select 1 from booking.activity_history_projection h where h.tenant_id=$1 and h.user_id=$2 and h.kind='GAME' and h.status='COMPLETED'
 and h.game_id is not null and not exists(select 1 from games.participations p where p.tenant_id=$1 and p.user_id=$2 and p.game_id=h.game_id and p.state='ACTIVE')) as complete
 from integration.user_activity_history_sync_state where tenant_id=$1 and user_id=$2`,
        params,
      );
      const current = await archiveSlots(client, tenant, viewer);
      const resolved =
        archive && JSON.stringify(current.slots) === JSON.stringify(before?.slots)
          ? await resolveArchive(client, tenant, viewer, archive, current.slots)
          : [];
      const linked = new Map(current.slots.map((slot) => [slot.id, slot.gameId]));
      const older = resolved.filter((m) => !linked.get(m.id));
      const sheets = new Map(resolved.map((m) => [linked.get(m.id), m]));
      const { result } = stats;
      result.partial = !coverage?.complete || resolved.length !== current.count;
      let pos = 0;
      const drain = (date: string) => {
        while (older[pos] && older[pos]!.date > date) stats.add(older[pos++]!);
      };
      await client.query('declare shared_matches no scroll cursor for ' + historySql, params);
      for (;;) {
        const { rows } = await client.query<SharedGame & { played: Date }>(
          'fetch 256 from shared_matches',
        );
        for (const row of rows) {
          const date = row.played.toISOString();
          drain(date);
          const sheet = sheets.get(row.id);
          const same =
            sheet?.participants?.length === 4 &&
            row.participants?.length === 4 &&
            sheet.participants.every((id) => row.participants?.includes(id));
          if (sheet && !same) result.partial = true;
          stats.add({
            ...row,
            date,
            kind: 'GAME',
            status: 'COMPLETED',
            ...(same && sheet && !row.confirmed
              ? { sets: sheet.sets, confirmed: sheet.confirmed }
              : {}),
          });
        }
        if (rows.length < 256) break;
      }
      await client.query('close shared_matches');
      drain('');
      const candidateIds = [...new Set([...relations.keys(), ...result.records.keys()])];
      const search = q.search?.trim().toLocaleLowerCase('ru') ?? '';
      const people = await client.query<Peer>(
        `select u.id,s.display_name,
   case when coalesce(pr.visibility_mode,'OPEN')<>'PRIVATE' and coalesce(pr.section_visibility->>'avatar','true')='true' then photo.delivery_id end delivery_id,
   case when lvl.id is not null and coalesce(pr.visibility_mode,'OPEN')<>'PRIVATE' and coalesce(pr.section_visibility->>'levelAndRating','true')='true' then s.level_label end level_label,
   case when lvl.id is not null and coalesce(pr.visibility_mode,'OPEN')<>'PRIVATE' and coalesce(pr.section_visibility->>'levelAndRating','true')='true' and s.level_value between 1 and 7 then s.level_value::float end level_value
   from identity.users u left join profile.user_summaries s on s.tenant_id=u.tenant_id and s.user_id=u.id
   left join eligibility.cup_player_level_projections cup on cup.tenant_id=u.tenant_id and cup.player_id=u.id and cup.sport_code='PADEL'
   left join eligibility.canonical_levels lvl on lvl.tenant_id=cup.tenant_id and lvl.sport_code=cup.sport_code and lvl.id=cup.level_id and lvl.code=s.level_label
   left join integration.user_profile_photo_sync photo on photo.tenant_id=u.tenant_id and photo.user_id=u.id
   left join profile.privacy_settings pr on pr.tenant_id=u.tenant_id and pr.user_id=u.id
   where u.tenant_id=$1 and ${visible} and
    (u.id=any($3::uuid[]) or ($4::text<>'' and strpos(lower(s.display_name),lower($4))>0))
   and (u.id=any($5::uuid[]) or (coalesce(pr.visibility_mode,'OPEN')='OPEN'
    and exists(select 1 from identity.user_access_profiles a where a.tenant_id=u.tenant_id and a.user_id=u.id and 'profile.read'=any(a.permissions))
    and ${profileReachableSql({ tenantParam: '$1', userParam: 'u.id' })}))`,
        [...params, candidateIds, q.tab === 'players' ? search : '', [...relations.keys()]],
      );
      const directory = people.rows.map((row) => {
        const link = relations.get(row.id);
        return {
          userId: row.id,
          displayName: publicPlayerName(row.display_name ?? ''),
          avatarUrl: row.delivery_id ? profilePhotoDeliveryUrl(tenant, row.delivery_id) : null,
          levelLabel: row.level_label,
          levelValue: extended ? row.level_value : null,
          status: link?.status ?? 'NONE',
          requestId: link?.request_id ?? null,
          record: result.records.get(row.id) ?? emptyRecord(),
        };
      });
      const accepted = directory.filter((p) => p.status === 'FRIEND');
      const items = directory.filter((p) => {
        if (q.friend) return p.userId === q.friend;
        if (q.tab === 'friends' && p.status !== 'FRIEND') return false;
        if (q.tab === 'requests' && !p.status.startsWith('PENDING')) return false;
        if (q.tab === 'recent' && (p.status === 'FRIEND' || !p.record.games)) return false;
        if (q.tab === 'players' && (p.status === 'FRIEND' || search.length < 2)) return false;
        return (
          !search ||
          [p.displayName, p.record.venue].some((s) => s?.toLocaleLowerCase('ru').includes(search))
        );
      });
      const date = (p: (typeof items)[number]) =>
        q.tab === 'requests' ? relations.get(p.userId)!.created_at.toISOString() : p.record.last;
      items.sort(
        (a, b) =>
          (q.tab === 'requests'
            ? Number(b.status === 'PENDING_INCOMING') - Number(a.status === 'PENDING_INCOMING')
            : 0) ||
          (q.sort === 'name'
            ? a.displayName.localeCompare(b.displayName, 'ru')
            : (q.sort === 'games' ? b.record.games - a.record.games : 0) ||
              date(b).localeCompare(date(a))) ||
          a.userId.localeCompare(b.userId),
      );
      const start = !q.friend && q.after ? items.findIndex((i) => i.userId === q.after) + 1 : 0;
      if (q.after && !q.friend && !start) return null;
      return {
        friends: accepted.length,
        incoming: directory.filter((p) => p.status === 'PENDING_INCOMING').length,
        total: result.total,
        partial: result.partial,
        moreArchive: archive?.remaining ?? false,
        pair: leaders(accepted, 'pair'),
        vs: leaders(accepted, 'vs'),
        items: items.slice(start, start + 24),
        history: result.history.slice(0, 24),
        next: q.friend
          ? result.history.length > 24
            ? result.history[23]!.id
            : null
          : items.length > start + 24
            ? items[start + 23]!.userId
            : null,
      };
    },
    'read-snapshot',
  );
}
