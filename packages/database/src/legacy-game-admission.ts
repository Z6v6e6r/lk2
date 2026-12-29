import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { lockGameFriendPair, readGameFriendInvitation } from './game-repository.js';

const locator = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const bound = z
  .number()
  .min(1)
  .max(7)
  .refine((x) => Number(x.toFixed(5)) === x);
const manifest = z
  .object({
    tenantKey: locator,
    tenantId: z.uuid().toLowerCase(),
    handoffId: locator.refine((x) => x.length >= 16 && x.length <= 128),
    policyRevision: z.number().int().positive(),
    games: z
      .array(
        z
          .object({
            legacyId: locator,
            canonicalId: z.uuid().toLowerCase(),
            minLevel: bound.nullable(),
            maxLevel: bound.nullable(),
          })
          .strict()
          .refine((g) =>
            g.minLevel === null
              ? g.maxLevel === null
              : g.maxLevel !== null && g.minLevel <= g.maxLevel,
          ),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .refine((s) =>
    ['canonicalId', 'legacyId'].every(
      (key) =>
        new Set(s.games.map((g) => (key === 'canonicalId' ? g.canonicalId : g.legacyId))).size ===
        s.games.length,
    ),
  );
export function parseLegacyGameScope(raw?: string) {
  if (raw === undefined) return undefined;
  try {
    return manifest.parse(JSON.parse(raw));
  } catch {
    throw Error('GAME_OWNER_SCOPE_INVALID');
  }
}
export type LegacyGameScope = ReturnType<typeof parseLegacyGameScope>;
export function assignedGame(scope: LegacyGameScope, tenantId: string, gameId: string) {
  if (scope?.tenantId !== tenantId.toLowerCase()) return;
  const game = scope.games.find((g) => g.canonicalId === gameId.toLowerCase());
  if (game)
    return {
      ...game,
      tenantKey: scope.tenantKey,
      tenantId: scope.tenantId,
      handoffId: scope.handoffId,
      policyRevision: scope.policyRevision,
    };
}
type Assignment = NonNullable<ReturnType<typeof assignedGame>>;
export interface LevelReceipt {
  clientId: string;
  issuedAt: number;
  requestId: string;
  sourceRevision: string;
  revision: number;
  handoffId: string;
  policyRevision: number;
  legacyId: string;
  actorUserId: string;
}
interface Actor {
  tenantId: string;
  gameId: string;
  actorUserId: string;
}
export async function inspectGameAccess(
  client: PoolClient,
  owner: Assignment,
  actor: Actor,
  invitationId?: string,
) {
  // The caller has locked the game. A disabled mirror alone is not a handoff.
  const rows = await client.query<{
    external_id: string;
    organizer_user_id: string;
    visibility: string;
    revision: string;
    phone_e164: string | null;
  }>(
    `select profile.external_id,g.organizer_user_id,g.visibility,g.revision,p.phone_e164
 from games.games g
 join integration.legacy_game_roster_sync_state s on s.tenant_id=g.tenant_id and s.game_id=g.id and s.mode='DISABLED'
 join integration.external_entity_map m on m.tenant_id=g.tenant_id and m.internal_id=g.id
 and m.external_system='LK_LEGACY_SNAPSHOT' and m.entity_type='game' and m.external_id=$3
 and m.sync_status='synced' and m.sync_error_code is null and m.last_synced_at is not null
 join identity.users u on u.tenant_id=g.tenant_id and u.id=$4 and u.status='ACTIVE'
 join profile.user_summaries p on p.tenant_id=u.tenant_id and p.user_id=u.id
 join integration.external_entity_map profile on profile.tenant_id=u.tenant_id and profile.internal_id=u.id
 and profile.external_system='VIVA' and profile.entity_type='viva_profile'
 and profile.sync_status='synced' and profile.sync_error_code is null and profile.last_synced_at is not null
 where g.tenant_id=$1 and g.id=$2 and g.lifecycle_state='SCHEDULED'
 and not exists(select 1 from integration.legacy_game_merge_redirects r where r.tenant_id=$1 and r.source_game_id=$2)
 for share of s,m,u,p,profile`,
    [actor.tenantId, actor.gameId, owner.legacyId, actor.actorUserId],
  );
  const row = rows.rows[0];
  if (
    !row ||
    rows.rowCount !== 1 ||
    owner.canonicalId !== actor.gameId.toLowerCase() ||
    owner.tenantId !== actor.tenantId.toLowerCase()
  )
    return null;
  if (row.visibility === 'PRIVATE') {
    await lockGameFriendPair(client, actor.tenantId, row.organizer_user_id, actor.actorUserId);
    if (
      !(await readGameFriendInvitation(client, actor.tenantId, actor.gameId, actor.actorUserId))
        .invited
    )
      return null;
  }
  if (invitationId) {
    const result = await client.query(
      `select id from eligibility.personal_invitations
 where tenant_id=$1 and activity_type='GAME' and activity_id=$2 and recipient_player_id=$3 and id=$4
 and invitation_type='PERSONAL' and status='ACTIVE' and created_by=$5 and created_by<>recipient_player_id
 and exists(select 1 from identity.users issuer where issuer.tenant_id=$1 and issuer.id=$5 and issuer.status='ACTIVE' for share)
 and revoked_at is null and expires_at>clock_timestamp() and use_count=0 and max_uses=1 for update`,
      [actor.tenantId, actor.gameId, actor.actorUserId, invitationId, row.organizer_user_id],
    );
    if (result.rowCount !== 1) return null;
  }
  return { clientId: row.external_id, revision: Number(row.revision), phone: row.phone_e164 };
}

// Called under the same game lock as the capacity, idempotency and roster writes.
export async function recordGameAdmission(
  client: PoolClient,
  owner: Assignment,
  input: Actor & { levelReceipt?: LevelReceipt; invitationId?: string; clientId?: string },
  action: 'JOIN' | 'JOIN_WAITLIST',
) {
  const proof = input.levelReceipt;
  if (
    !proof ||
    proof.handoffId !== owner.handoffId ||
    proof.legacyId !== owner.legacyId ||
    proof.policyRevision !== owner.policyRevision ||
    proof.actorUserId !== input.actorUserId ||
    (action === 'JOIN_WAITLIST' && input.invitationId)
  )
    return null;
  const access = await inspectGameAccess(client, owner, input, input.invitationId);
  if (
    !access ||
    proof.revision !== access.revision ||
    proof.clientId !== access.clientId ||
    (input.clientId !== undefined && input.clientId !== access.clientId)
  )
    return null;
  const decisionId = randomUUID();
  const saved = await client.query(
    `insert into eligibility.decisions
 (tenant_id,id,player_id,activity_type,activity_id,action,status,rule_code,outcome,reason_code,policy_version,constraint_source,invitation_id,details)
 select $1,$2,$3,'GAME',$4,$5,'ALLOWED','LEVEL_RANGE',$6,$7,$8,'CUP_D04',$9,$10::jsonb
 where exists(select 1 from games.games g where g.tenant_id=$1 and g.id=$4 and coalesce(g.join_cutoff_at,g.starts_at)>clock_timestamp())
 and clock_timestamp() between to_timestamp($11::double precision/1000) and to_timestamp($11::double precision/1000)+interval '10 seconds'`,
    [
      input.tenantId,
      decisionId,
      input.actorUserId,
      input.gameId,
      action,
      input.invitationId ? 'BYPASS' : 'PASS',
      input.invitationId ? 'PERSONAL_INVITE_BYPASS' : 'ELIGIBLE',
      owner.policyRevision,
      input.invitationId ?? null,
      JSON.stringify({
        mode: 'ENFORCE',
        requestId: proof.requestId,
        handoffId: owner.handoffId,
        sourceRevision: proof.sourceRevision,
        canonicalRevision: proof.revision,
        clientId: proof.clientId,
      }),
      proof.issuedAt,
    ],
  );
  if (saved.rowCount !== 1) return null;
  return {
    decisionId,
    validatedInvitationId: input.invitationId,
    waitlistInvitationId: undefined,
    deniedCode: undefined,
  };
}

export async function acceptedGameEntry(
  client: PoolClient,
  owner: Assignment,
  actor: Actor,
  entryId: string,
) {
  const access = await inspectGameAccess(client, owner, actor);
  if (!access) return null;
  const result = await client.query<{ id: string }>(
    `select d.id from games.waitlist_entries e
 join eligibility.decisions d on d.tenant_id=e.tenant_id and d.activity_type='GAME' and d.activity_id=e.game_id
 and d.player_id=e.user_id and d.id=e.eligibility_decision_id and d.action='JOIN_WAITLIST'
 where e.tenant_id=$1 and e.game_id=$2 and e.user_id=$3 and e.id=$4 and e.state='ACTIVE'
 and d.status='ALLOWED' and d.outcome='PASS' and d.constraint_source='CUP_D04'
 and d.rule_code='LEVEL_RANGE' and d.details->>'mode'='ENFORCE'
 and d.details->>'handoffId'=$5 and d.details->>'clientId'=$6`,
    [actor.tenantId, actor.gameId, actor.actorUserId, entryId, owner.handoffId, access.clientId],
  );
  const decisionId = result.rows[0]?.id;
  return decisionId
    ? { decisionId, validatedInvitationId: undefined, deniedCode: undefined }
    : null;
}
