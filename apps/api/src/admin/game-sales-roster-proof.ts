// The private test sale is scheduled at revision 2. Three guest places and
// up to three departures give at most nine moves (revisions 3–11). A transaction
// can start before another and acquire the game lock later: use the writers'
// revisions for ordering. Within a membership the writer also checks the
// join timestamp before accepting that player's exit.
// Member identifiers never leave this statement.
export const cancellationRosterProof = `
with scheduled as (
  select se.occurred_at
  from games.sale_commands sc
  join audit.audit_log sa on sa.tenant_id=sc.tenant_id and sa.id=sc.id
  join audit.outbox_events se on se.tenant_id=sc.tenant_id and se.id=sc.event_id
  where sc.tenant_id=g.tenant_id and sc.aggregate_id=g.id and sc.operation='localGame.confirm'
    and sc.aggregate_version=2 and sa.actor_id=sc.actor_id and sa.action=sc.operation
    and sa.resource_type='local_game' and sa.resource_id=g.id and sa.result='success'
    and sa.new_value=jsonb_build_object('gameId',g.id,'version',2,'state','SCHEDULED')
    and se.event_type='game.scheduled.v1' and se.aggregate_id=g.id
    and se.correlation_id=sa.correlation_id and se.occurred_at>=cap.captured_at::timestamptz
    and se.occurred_at<ca.occurred_at
    and se.payload=jsonb_build_object('gameId',g.id,'aggregateRevision','2',
      'causationId',sc.id,'actorUserId',null,'organizerUserId',o.payer_id)
), members as (
  select m.id,m.user_id,m.role,m.state,m.payment_state,m.left_at,m.joined_at,m.updated_at
  from games.participations m where m.tenant_id=g.tenant_id and m.game_id=g.id
), roster as (
  select count(*) filter(where m.state='ACTIVE') n,
    count(*) filter(where m.state='LEFT') exits,
    jsonb_agg(m.user_id order by m.id) filter(where m.state='ACTIVE') cancellation_users,
    count(*)=count(distinct m.id)
    and count(*) filter(where m.role='ORGANIZER')=1
    and bool_and((m.updated_at<ca.occurred_at and m.joined_at<ca.occurred_at and (
      (m.role='ORGANIZER' and m.user_id=o.payer_id and m.payment_state='PAID'
        and m.state='ACTIVE' and m.left_at is null
        and m.joined_at<=s.occurred_at and m.updated_at>=s.occurred_at)
      or (m.role='PLAYER' and m.user_id<>o.payer_id and m.payment_state='NOT_REQUIRED'
        and m.joined_at>=s.occurred_at and (
          (m.state='ACTIVE' and m.left_at is null and m.updated_at=m.joined_at)
          or (m.state='LEFT' and m.left_at>=s.occurred_at and m.left_at>=m.joined_at
            and m.updated_at=m.left_at))))) is true) valid
  from members m cross join scheduled s
), operations(command_type,action,event_type,relation) as (
  values ('game.join.v1','GAME_JOIN_V1','game.participation.confirmed.v1','PARTICIPANT'),
         ('game.leave.v1','GAME_LEAVE_V1','game.participation.left.v1','NONE')
), commands as (
  select j.id,j.actor_user_id,j.result_payload,j.completed_at,j.state,op.*
  from games.command_idempotency j join operations op on op.command_type=j.command_type
  where j.tenant_id=g.tenant_id and j.aggregate_id=g.id and j.state<>'FAILED'
), events as (
  select ev.id,ev.event_type,ev.payload,ev.occurred_at,ev.correlation_id
  from audit.outbox_events ev where ev.tenant_id=g.tenant_id and ev.aggregate_id=g.id
    and ev.event_type in ('game.scheduled.v1','game.participation.confirmed.v1',
      'game.participation.left.v1','game.roster.completed.v1','game.roster.reopened.v1')
), successes as (
  select a.id,a.actor_id,a.action,a.correlation_id,a.occurred_at,a.new_value
  from audit.audit_log a where a.tenant_id=g.tenant_id and a.resource_id=g.id
    and a.resource_type='GAME' and a.action in ('GAME_JOIN_V1','GAME_LEAVE_V1') and a.result='SUCCESS'
), moves as (
  select m.id,j.id command_id,j.command_type,m.user_id,seq.revision,
    ev.id event_id,ev.occurred_at,ev.correlation_id,a.id audit_id
  from members m
  join commands j on j.actor_user_id=m.user_id and j.state='COMPLETED'
    and j.completed_at=case when j.command_type='game.join.v1' then m.joined_at else m.left_at end
  join generate_series(3,11) seq(revision) on j.result_payload->'revision'=to_jsonb(seq.revision)
  join events ev on ev.event_type=j.event_type
    and ev.occurred_at=date_trunc('milliseconds',j.completed_at)
    and ev.payload=jsonb_build_object('gameId',g.id,'aggregateRevision',seq.revision::text,
      'causationId',j.id,'actorUserId',m.user_id,'userId',m.user_id,'participationId',m.id)
  join successes a on a.actor_id=m.user_id and a.action=j.action and a.correlation_id=ev.correlation_id
    and a.occurred_at=j.completed_at and a.new_value=jsonb_build_object('revision',seq.revision,
      'viewerRelation',j.relation,'participationId',m.id)
  where m.role='PLAYER' and seq.revision<g.revision
    and j.result_payload=jsonb_build_object('outcome','applied',
      'commandId',j.id,'gameId',g.id,'revision',seq.revision,'viewerRelation',j.relation,
      'participationId',m.id,'committedAt',
      to_char(j.completed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
), lifetimes as (
  select m.id,m.user_id,m.state,m.joined_at,m.left_at,
    case when m.role='ORGANIZER' then 2 else j.revision end first_revision,
    l.revision exit_revision
  from members m
  left join moves j on j.id=m.id and j.command_type='game.join.v1'
  left join moves l on l.id=m.id and l.command_type='game.leave.v1'
), frames as (
  select mv.revision,mv.command_id,mv.command_type,mv.user_id,mv.occurred_at,mv.correlation_id,
    count(*) size,count(distinct l.user_id) people,jsonb_agg(l.user_id order by l.joined_at,l.id) users
  from moves mv join lifetimes l on l.first_revision<=mv.revision
    and (l.exit_revision is null or mv.revision<l.exit_revision)
  group by mv.revision,mv.command_id,mv.command_type,mv.user_id,mv.occurred_at,mv.correlation_id
), milestones as (
  select f.*,case when f.command_type='game.join.v1' then 'game.roster.completed.v1'
    else 'game.roster.reopened.v1' end event_type
  from frames f where (f.command_type='game.join.v1' and f.size=4)
    or (f.command_type='game.leave.v1' and f.size=3)
)
select jsonb_build_object('size',ro.n,'exits',ro.exits,'gameVersion',g.revision,'valid',(
  g.capacity=4 and ro.n between 1 and 4 and ro.exits between 0 and 3 and ro.valid
  and g.revision=2+ro.n+2*ro.exits
  and cg.payload->'participantUserIds'=ro.cancellation_users
  and (select count(*)=1 from scheduled)
  and (select count(*)=1 from games.sale_commands sc where sc.tenant_id=g.tenant_id
    and sc.aggregate_id=g.id and sc.operation='localGame.confirm')
  and (select count(*)=1 from events where event_type='game.scheduled.v1')
  and (select count(*) from commands)=g.revision-3
  and (select count(*) from successes)=g.revision-3
  and (select count(*) from events where event_type in
    ('game.participation.confirmed.v1','game.participation.left.v1'))=g.revision-3
  and (select count(*)=g.revision-3 and count(distinct revision)=count(*)
    and count(distinct command_id)=count(*) and count(distinct event_id)=count(*)
    and count(distinct audit_id)=count(*) from moves)
  and (select count(*)=ro.n+ro.exits and count(distinct id)=count(*)
    and bool_and((first_revision is not null and (
      (state='ACTIVE' and exit_revision is null)
      or (state='LEFT' and exit_revision>first_revision))) is true) from lifetimes)
  and not exists(select from lifetimes prior join lifetimes next
    on prior.user_id=next.user_id and prior.first_revision<next.first_revision
    where prior.exit_revision is null or prior.exit_revision>=next.first_revision
      or prior.left_at>next.joined_at)
  and (select count(*)=g.revision-3 and count(*) filter(where size not between 1 and 4)=0
    and coalesce(bool_and(size=people),true) from frames)
  and (select count(*) from events where event_type in
    ('game.roster.completed.v1','game.roster.reopened.v1'))=(select count(*) from milestones)
  and not exists(select from milestones ms where 1<>(select count(*) from events ev
    where ev.event_type=ms.event_type and ev.correlation_id=ms.correlation_id
      and ev.occurred_at=ms.occurred_at and ev.payload=jsonb_build_object(
        'gameId',g.id,'aggregateRevision',ms.revision::text,'causationId',ms.command_id,
        'actorUserId',ms.user_id,'participantUserIds',ms.users)))
)) from roster ro`;
