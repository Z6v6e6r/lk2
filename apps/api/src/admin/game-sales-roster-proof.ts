// Strict SC-27 subset: the private sale starts with its paying organizer,
// is scheduled at revision 2 and admits only direct, unpaid joins before
// cancellation. Reject edits/leaves instead of inferring a historical roster
// from a current ACTIVE filter. No member identifiers leave the SQL statement.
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
  select count(*) n,jsonb_agg(m.user_id order by m.id) cancellation_users,
    jsonb_agg(m.user_id order by m.joined_at,m.id) completed_users,
    count(*)=count(distinct m.user_id) and count(*)=count(distinct m.id)
    and count(*) filter(where m.role='ORGANIZER')=1
    and bool_and((m.state='ACTIVE' and m.left_at is null and m.joined_at<=m.updated_at
      and m.updated_at<ca.occurred_at and (
        (m.role='ORGANIZER' and m.user_id=o.payer_id and m.payment_state='PAID'
          and m.joined_at<=s.occurred_at and m.updated_at>=s.occurred_at)
        or (m.role='PLAYER' and m.user_id<>o.payer_id and m.payment_state='NOT_REQUIRED'
          and m.joined_at>=s.occurred_at and m.updated_at=m.joined_at))) is true) valid
  from members m cross join scheduled s
), commands as (
  select j.id,j.actor_user_id,j.result_payload,j.completed_at
  from games.command_idempotency j where j.tenant_id=g.tenant_id and j.aggregate_id=g.id
    and j.command_type='game.join.v1' and j.state='COMPLETED'
), events as (
  select ev.event_type,ev.payload,ev.occurred_at,ev.correlation_id
  from audit.outbox_events ev where ev.tenant_id=g.tenant_id and ev.aggregate_id=g.id
    and ev.event_type in ('game.scheduled.v1','game.participation.confirmed.v1',
      'game.participation.left.v1','game.roster.completed.v1','game.roster.reopened.v1')
), successes as (
  select a.actor_id,a.correlation_id,a.occurred_at,a.new_value
  from audit.audit_log a where a.tenant_id=g.tenant_id and a.resource_id=g.id
    and a.resource_type='GAME' and a.action='GAME_JOIN_V1' and a.result='SUCCESS'
), admissions as (
  select m.id,j.id command_id,m.user_id,j.completed_at,seq.revision,ev.occurred_at,ev.correlation_id
  from members m
  join commands j on j.actor_user_id=m.user_id and j.completed_at=m.joined_at
  join generate_series(3,5) seq(revision) on j.result_payload->'revision'=to_jsonb(seq.revision)
  join events ev on ev.event_type='game.participation.confirmed.v1'
    and ev.occurred_at=date_trunc('milliseconds',j.completed_at)
    and ev.payload=jsonb_build_object('gameId',g.id,'aggregateRevision',seq.revision::text,
      'causationId',j.id,'actorUserId',m.user_id,'userId',m.user_id,'participationId',m.id)
  join successes a on a.actor_id=m.user_id and a.correlation_id=ev.correlation_id
    and a.occurred_at=j.completed_at and a.new_value=jsonb_build_object('revision',seq.revision,
      'viewerRelation','PARTICIPANT','participationId',m.id)
  where m.role='PLAYER' and j.result_payload=jsonb_build_object('outcome','applied',
    'commandId',j.id,'gameId',g.id,'revision',seq.revision,'viewerRelation','PARTICIPANT',
    'participationId',m.id,'committedAt',
      to_char(j.completed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
)
select jsonb_build_object('size',ro.n,'gameVersion',g.revision,'valid',(
  g.capacity=4 and ro.n between 1 and 4 and ro.valid and g.revision=2+ro.n
  and cg.payload->'participantUserIds'=ro.cancellation_users
  and (select count(*)=1 from scheduled)
  and (select count(*)=1 from games.sale_commands sc where sc.tenant_id=g.tenant_id
    and sc.aggregate_id=g.id and sc.operation='localGame.confirm')
  and (select count(*)=1 from events where event_type='game.scheduled.v1')
  and not exists(select from events where event_type in ('game.participation.left.v1','game.roster.reopened.v1'))
  and (select count(*) from commands)=ro.n-1
  and (select count(*) from successes)=ro.n-1
  and (select count(*) from events where event_type='game.participation.confirmed.v1')=ro.n-1
  and (select count(*)=ro.n-1 and count(distinct id)=ro.n-1 and count(distinct command_id)=ro.n-1
    and count(distinct revision)=ro.n-1 and count(*) filter(where revision>ro.n+1)=0
    and array_agg(completed_at order by revision) is not distinct from array_agg(completed_at order by completed_at)
    from admissions)
  and (select count(*) from events where event_type='game.roster.completed.v1')=
    case when ro.n=4 then 1 else 0 end
  and (ro.n<4 or exists(select from admissions adm join events ev
    on ev.correlation_id=adm.correlation_id and ev.occurred_at=adm.occurred_at
    where adm.revision=5 and ev.event_type='game.roster.completed.v1'
      and ev.payload=jsonb_build_object('gameId',g.id,'aggregateRevision','5',
        'causationId',adm.command_id,'actorUserId',adm.user_id,
        'participantUserIds',ro.completed_users)))
)) from roster ro`;
