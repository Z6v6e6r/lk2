set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table games.friend_invitations
  add column personal_invitation_id uuid,
  add foreign key (tenant_id, personal_invitation_id)
    references eligibility.personal_invitations (tenant_id, id);

-- Only an existing friend issuance may mint a grant. The API/worker role keeps
-- its existing friend UPDATE access and does not receive eligibility INSERT.
create function games.issue_friend_personal_grant() returns trigger
  language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if current_setting('app.game_friend_level_grant_enabled', true) is distinct from 'on'
     or new.tenant_id is distinct from nullif(current_setting('app.tenant_id', true), '')::uuid
     or (new.tenant_id, new.game_id, new.recipient_user_id)
        is distinct from (old.tenant_id, old.game_id, old.recipient_user_id)
     or old.personal_invitation_id is not null then
    return new;
  end if;

  insert into eligibility.personal_invitations
    (tenant_id, activity_type, activity_id, invitation_type, recipient_player_id,
     expires_at, created_by)
  select game.tenant_id, 'GAME', game.id, 'PERSONAL', new.recipient_user_id,
         coalesce(game.join_cutoff_at, game.starts_at), game.organizer_user_id
    from games.games game
    join identity.users organizer
      on organizer.tenant_id = game.tenant_id and organizer.id = game.organizer_user_id
     and organizer.status = 'ACTIVE'
    join identity.users recipient
      on recipient.tenant_id = game.tenant_id and recipient.id = new.recipient_user_id
     and recipient.status = 'ACTIVE'
    join profile.friendships friendship
      on friendship.tenant_id = game.tenant_id
     and friendship.left_user_id = least(game.organizer_user_id, new.recipient_user_id)
     and friendship.right_user_id = greatest(game.organizer_user_id, new.recipient_user_id)
   where game.tenant_id = new.tenant_id and game.id = new.game_id
     and game.visibility = 'PRIVATE'
     and game.payment_mode = 'NO_PAYMENT'
     and game.lifecycle_state = 'SCHEDULED'
     and coalesce(game.join_cutoff_at, game.starts_at) > now()
     and not exists (
       select 1 from messaging.user_blocks block where block.tenant_id = game.tenant_id
        and ((block.blocker_user_id = game.organizer_user_id and block.blocked_user_id = recipient.id)
          or (block.blocker_user_id = recipient.id and block.blocked_user_id = game.organizer_user_id))
     )
  returning id into new.personal_invitation_id;
  return new;
end
$$;

revoke all on function games.issue_friend_personal_grant() from public;
create trigger game_friend_personal_grant_issue
  before update of issued_at on games.friend_invitations
  for each row when (old.issued_at is null and new.issued_at is not null)
  execute function games.issue_friend_personal_grant();
