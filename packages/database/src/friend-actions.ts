import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction, queryOne } from './connection.js';
import {
  GAME_TEST_COURT_PUBLIC_FILTER,
  lockGameFriendPair,
  sendGameInbox,
} from './game-repository.js';
import { canReceiveGameMessage } from './game-roster-repository.js';
import { finishFriendRequestPrompt } from './profile-friendship-repository.js';
import { profileReachableSql } from './profile-reachability-repository.js';

export interface FriendAction {
  tenantId: string;
  actor: string;
  recipient: string;
  id: string;
  action: 'SEND' | 'REVOKE' | 'WITHDRAW';
  key: string;
  correlation: string;
}
type GameChoice = {
  id: string;
  title: string;
  starts_at: Date;
  sent_at: Date | null;
  revoked_at: Date | null;
};
async function choices(
  client: PoolClient,
  tenant: string,
  actor: string,
  peer: string,
  only?: string,
) {
  const { rows } = await client.query<GameChoice>(
    `
 select g.id,g.title,g.starts_at,m.sent_at,m.revoked_at
 from games.games g
 join profile.friendships f on f.tenant_id=g.tenant_id and f.left_user_id=least($2::uuid,$3::uuid) and f.right_user_id=greatest($2::uuid,$3::uuid)
 join identity.users u on u.tenant_id=g.tenant_id and u.id=$3 and u.status='ACTIVE'
 join identity.user_access_profiles a on a.tenant_id=u.tenant_id and a.user_id=u.id and 'games.play'=any(a.permissions)
 left join profile.game_messages m on m.tenant_id=g.tenant_id and m.game_id=g.id and m.recipient_id=$3 and m.sender_id=$2
 where g.tenant_id=$1 and g.organizer_user_id=$2 and ($4::uuid is null or g.id=$4)
 and g.visibility='PUBLIC' and g.lifecycle_state='SCHEDULED' and g.sport_code='PADEL'
 and g.starts_at>clock_timestamp() and coalesce(g.join_cutoff_at,g.starts_at)>clock_timestamp()
 and exists(select 1 from games.card_projections c where c.tenant_id=$1 and c.game_id=g.id and c.aggregate_revision=g.revision and ${GAME_TEST_COURT_PUBLIC_FILTER})
 and not exists(select 1 from integration.legacy_game_merge_redirects r where r.tenant_id=$1 and r.source_game_id=g.id)
 and not exists(select 1 from games.friend_invitations i where i.tenant_id=g.tenant_id and i.game_id=g.id)
 and not exists(select 1 from messaging.user_blocks b where b.tenant_id=$1 and
 ((b.blocker_user_id=$2 and b.blocked_user_id=$3) or (b.blocker_user_id=$3 and b.blocked_user_id=$2)))
 and ${profileReachableSql({ tenantParam: '$1', userParam: 'u.id' })}
 and (m.sent_at is not null or (exists(select 1 from notifications.tenant_runtime_settings rt where rt.tenant_id=$1 and rt.in_app_enabled)
 and not exists(select 1 from notifications.user_preferences pref where pref.tenant_id=$1 and pref.user_id=$3 and pref.category='GAME' and pref.channel='IN_APP' and not pref.enabled)))
 order by g.starts_at,g.id`,
    [tenant, actor, peer, only ?? null],
  );
  const items = [];
  for (const row of rows) {
    if (!row.sent_at && !(await canReceiveGameMessage(client, tenant, row.id, peer))) continue;
    items.push({
      id: row.id,
      title: row.title,
      startsAt: row.starts_at.toISOString(),
      status: row.revoked_at
        ? ('REVOKED' as const)
        : row.sent_at
          ? ('SENT' as const)
          : ('AVAILABLE' as const),
    });
  }
  return items;
}
export function gameChoices(pool: Pool, tenant: string, actor: string, peer: string) {
  return withTenantTransaction(
    pool,
    tenant,
    (c) => choices(c, tenant, actor, peer),
    'read-snapshot',
  );
}
class DeliveryUnavailable extends Error {}
export async function friendAction(pool: Pool, cmd: FriendAction) {
  const { tenantId, actor, recipient, id, action, key, correlation } = cmd;
  const values = [tenantId, actor, recipient, id];
  if (actor === recipient) return null;
  try {
    return await withTenantTransaction(pool, tenantId, async (client) => {
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        tenantId + ':friend-action:' + actor + ':' + key,
      ]);
      const prior = await queryOne<{ action: string; resource_id: string; recipient_id: string }>(
        client,
        'select action,resource_id,recipient_id from profile.friend_actions where tenant_id=$1 and actor_id=$2 and command_key=$3',
        [tenantId, actor, key],
      );
      const status = action === 'WITHDRAW' ? 'WITHDRAWN' : action === 'SEND' ? 'SENT' : 'REVOKED';
      if (prior)
        return prior.action === action &&
          prior.resource_id === id &&
          prior.recipient_id === recipient
          ? { status, replayed: true }
          : null;
      if (
        action !== 'WITHDRAW' &&
        !(await queryOne(
          client,
          'select 1 from games.games where tenant_id=$1 and organizer_user_id=$2 and id=$3 for update',
          [tenantId, actor, id],
        ))
      )
        return null;
      await lockGameFriendPair(client, tenantId, actor, recipient);
      let changed = true;
      if (action === 'WITHDRAW') {
        // An owner withdrawal closes the pending request without acting as the recipient.
        // DECLINED is the existing terminal non-friend state. Audit separates the two intents.
        const request = await client.query(
          `update profile.friend_requests set state='DECLINED',responded_at=now()
    where tenant_id=$1 and requester_user_id=$2 and target_user_id=$3 and id=$4 and state='PENDING'`,
          values,
        );
        if (request.rowCount) {
          await finishFriendRequestPrompt(client, tenantId, id, recipient, 'WITHDRAWN');
        } else {
          const deferred = await client.query(
            `update profile.deferred_friend_requests set state='CANCELLED',settled_at=now(),settled_reason='WITHDRAWN'
     where tenant_id=$1 and requester_user_id=$2 and target_user_id=$3 and id=$4 and state='PENDING'`,
            values,
          );
          if (!deferred.rowCount) return null;
        }
      } else if (action === 'SEND') {
        const [choice] = await choices(client, tenantId, actor, recipient, id);
        if (!choice || choice.status === 'REVOKED') return null;
        changed = choice.status === 'AVAILABLE';
        if (changed) {
          await client.query(
            `insert into profile.game_messages(tenant_id,sender_id,recipient_id,game_id) values($1,$2,$3,$4)`,
            values,
          );
          if (!(await sendGameInbox(client, tenantId, id, [recipient], correlation)))
            throw new DeliveryUnavailable();
        }
      } else {
        const res = await client.query(
          `update profile.game_messages m set revoked_at=now()
     from games.games g where m.tenant_id=$1 and m.sender_id=$2 and m.recipient_id=$3 and m.game_id=$4
       and m.revoked_at is null and g.tenant_id=m.tenant_id and g.id=m.game_id
       and g.lifecycle_state='SCHEDULED' and g.starts_at>clock_timestamp()
       and coalesce(g.join_cutoff_at,g.starts_at)>clock_timestamp()`,
          values,
        );
        if (!res.rowCount) return null;
        await client.query(
          `update notifications.inbox_items i set read_at=coalesce(i.read_at,now()),dismissed_at=now(),
    title='Приглашение отозвано',body='Организатор отозвал приглашение в игру.',deep_link=null
    from notifications.intents n where n.tenant_id=$1 and n.dedupe_key=concat('game-friend-invite:',$2::uuid,':',$3::uuid)
     and i.tenant_id=n.tenant_id and i.intent_id=n.id and i.user_id=$3`,
          [tenantId, id, recipient],
        );
      }
      await client.query(
        `insert into profile.friend_actions(tenant_id,actor_id,recipient_id,resource_id,action,command_key) values($1,$2,$3,$4,$5,$6)`,
        [...values, action, key],
      );
      if (changed) {
        await client.query(
          `insert into audit.audit_log(tenant_id,actor_id,resource_id,action,resource_type,result,correlation_id) values($1,$2,$3,$4,$5,'SUCCESS',$6)`,
          [
            tenantId,
            actor,
            id,
            'PROFILE_FRIEND_' + action,
            action === 'WITHDRAW' ? 'PROFILE_FRIEND_REQUEST' : 'GAME',
            correlation,
          ],
        );
        await client.query(
          `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
    values ($1,$2,$3,$4,$5::jsonb)`,
          [
            tenantId,
            'profile.friend_action.' + action.toLowerCase() + '.v1',
            id,
            correlation,
            JSON.stringify({ actor, recipient, status }),
          ],
        );
      }
      return { status, replayed: !changed };
    });
  } catch (error) {
    if (error instanceof DeliveryUnavailable) return null;
    throw error;
  }
}
