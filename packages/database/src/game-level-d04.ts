import { createHmac, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';
import { z } from 'zod';

import { queryOne } from './connection.js';

const policyContract = 'level-game-range-expansion-v2';
const bounds = {
  D: [1, 2],
  'D+': [2, 3],
  C: [3, 3.5],
  'C+': [3.5, 4],
  B: [4, 4.7],
  'B+': [4.7, 5.5],
  A: [5.5, 7],
} as const;

const bindingId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const numericLevel = z
  .number()
  .min(1)
  .max(7)
  .refine((value) => Number(value.toFixed(5)) === value);
const instant = z.iso.datetime({ precision: 3 });
const numericRange = z.object({ minLevel: numericLevel, maxLevel: numericLevel });
const envelope = z.object({
  schemaVersion: z.literal(1),
  policyContract: z.literal(policyContract),
  policySource: z.literal('SETTINGS'),
  policyRevision: z.number().int().min(0).max(2_147_483_647),
  requestId: z.uuid(),
  activityId: bindingId,
  tenantId: bindingId,
  clientId: bindingId,
  gameContextRevision: bindingId,
  action: z.enum(['CREATE_GAME', 'JOIN_GAME', 'PROMOTE_GAME_WAITLIST']),
  individualRuleState: z.enum(['RESOLVED', 'UNRESOLVED']),
  evaluatedAt: instant,
  mode: z.enum(['OFF', 'SHADOW', 'ENFORCE']),
  decision: z.enum(['ALLOW', 'DENY']),
  code: z.enum([
    'GUARD_DISABLED',
    'ELIGIBLE',
    'UNRESTRICTED',
    'OUT_OF_RANGE',
    'LEVEL_UNKNOWN',
    'LEVEL_IDENTITY_CONFLICT',
    'SOURCE_UNAVAILABLE',
  ]),
  retryable: z.boolean(),
  enforced: z.boolean(),
  shadow: z.boolean(),
  corridorApplied: z.boolean(),
  anchor: z.null(),
  individualRange: numericRange.nullable(),
  networkRange: numericRange
    .extend({ organizerLevel: z.null(), clampedLower: z.boolean(), clampedUpper: z.boolean() })
    .nullable(),
  effectiveRange: numericRange.nullable(),
  rule: numericRange.nullable(),
  player: z.object({ level: numericLevel }).nullable(),
  admission: z
    .object({
      kind: z.literal('PERSONAL_INVITE'),
      reference: z.uuid(),
      verifiedAt: instant,
    })
    .optional(),
  reason: z.string().optional(),
});

type Anchor = {
  organizerClientId: string;
  ratingNumeric: number;
  scale: 'padel-rating-grade-v1';
  capturedAt: string;
  source: 'CUP_CANONICAL';
};
type Envelope = z.infer<typeof envelope>;
type Rule = z.infer<typeof numericRange> | null | undefined;
export type GameLevelD04Rejection =
  'PLAYER_LEVEL_REQUIRED' | 'PLAYER_LEVEL_UNKNOWN' | 'LEVEL_NOT_ALLOWED';
export const gameLevelD04Unavailable = 'PARTICIPATION_LEVEL_UNAVAILABLE';
type Verdict = {
  readonly mode: Envelope['mode'];
  readonly code: Envelope['code'];
  readonly policyRevision: number;
  readonly anchor: Anchor | null;
  readonly personalInvitationId?: string;
  readonly deniedCode?: GameLevelD04Rejection;
};
type Admission = {
  tenantId: string;
  playerId: string;
  gameId: string;
  revision: string;
  levelFrom?: string | null;
  levelTo?: string | null;
  minimumLevelId?: string | null;
  maximumLevelId?: string | null;
  expectedProviderClientId?: string;
  expectedProviderMappingId?: string;
  verifiedInvitationId?: string;
  action: Envelope['action'];
};

export interface GameLevelD04 {
  readonly appliesTo: (tenantId: string) => boolean;
  evaluate(client: PoolClient, input: Admission): Promise<Verdict | null>;
}

export function gameLevelD04FromConfig(config: {
  CUP_GAME_ELIGIBILITY_TENANT_ID?: string | undefined;
  CUP_GAME_ELIGIBILITY_ORIGIN?: string | undefined;
  CUP_GAME_ELIGIBILITY_TOKEN?: string | undefined;
}): GameLevelD04 | undefined {
  const tenantId = config.CUP_GAME_ELIGIBILITY_TENANT_ID;
  const origin = config.CUP_GAME_ELIGIBILITY_ORIGIN;
  const token = config.CUP_GAME_ELIGIBILITY_TOKEN;
  if (!tenantId || !origin || !token) return undefined;
  return createGameLevelD04({ tenantId, origin, token });
}

export function validGameLevelD04Origin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      value === url.origin &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

function readIndividualRule(
  input: Pick<Admission, 'levelFrom' | 'levelTo' | 'minimumLevelId' | 'maximumLevelId'>,
): Rule {
  const { levelFrom, levelTo, minimumLevelId, maximumLevelId } = input;
  if (!levelFrom && !levelTo && !minimumLevelId && !maximumLevelId) return null;
  const lower =
    levelFrom && Object.hasOwn(bounds, levelFrom)
      ? bounds[levelFrom as keyof typeof bounds][0]
      : undefined;
  const upper =
    levelTo && Object.hasOwn(bounds, levelTo)
      ? bounds[levelTo as keyof typeof bounds][1]
      : undefined;
  return lower !== undefined && upper !== undefined && lower <= upper
    ? { minLevel: lower, maxLevel: upper }
    : undefined;
}

export function isValidGameLevelD04IndividualRule(rule: unknown): boolean {
  if (rule === null) return true;
  const parsed = numericRange.strict().safeParse(rule);
  return parsed.success && parsed.data.minLevel <= parsed.data.maxLevel;
}

async function resolveIdentity(client: PoolClient, input: Admission) {
  const result = await client.query<{
    client_id: string;
    tenant_key: string;
    mapping_id: string;
    phone_e164: string | null;
  }>(
    `select m.external_id as client_id, b.provider_tenant_key as tenant_key, m.id as mapping_id, profile.phone_e164
       from integration.external_entity_map m
       join identity.users u on u.tenant_id=m.tenant_id and u.id=m.internal_id and u.status='ACTIVE'
       join identity.tenants t on t.id=m.tenant_id and t.active
       join integration.identity_provider_bindings b on b.tenant_id=m.tenant_id and b.provider='VIVA'
       left join profile.user_summaries profile on profile.tenant_id=u.tenant_id and profile.user_id=u.id
      where m.tenant_id=$1 and m.internal_id=$2 and m.external_system='VIVA'
        and m.entity_type='viva_profile' and m.sync_status='synced'
        and m.sync_error_code is null and m.last_synced_at is not null
        and not exists (
          select 1 from integration.external_entity_map other
           where other.tenant_id=m.tenant_id and other.external_system='VIVA'
             and other.entity_type='viva_profile' and other.id<>m.id
             and (other.internal_id=m.internal_id or other.external_id=m.external_id)
        )
      limit 2`,
    [input.tenantId, input.playerId],
  );
  return result.rows.length === 1 ? result.rows[0] : undefined;
}

async function readSavedIndividualRule(client: PoolClient, input: Admission): Promise<Rule> {
  const row = await queryOne<{
    individual_min_level: string | null;
    individual_max_level: string | null;
  }>(
    client,
    `select individual_min_level, individual_max_level
       from integration.game_level_d04_anchors
      where tenant_id=$1 and game_id=$2 and individual_rule_bound`,
    [input.tenantId, input.gameId],
  );
  if (!row) return undefined;
  if (row.individual_min_level === null && row.individual_max_level === null) return null;
  return numericRange.parse({
    minLevel: Number(row.individual_min_level),
    maxLevel: Number(row.individual_max_level),
  });
}

export async function insertGameLevelD04Anchor(
  client: PoolClient,
  tenantId: string,
  gameId: string,
  anchor: Anchor,
  individualRule?: Exclude<Rule, undefined>,
): Promise<void> {
  await client.query(
    `insert into integration.game_level_d04_anchors
       (tenant_id, game_id, organizer_client_id, rating_numeric, captured_at,
        individual_rule_bound, individual_min_level, individual_max_level)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      tenantId,
      gameId,
      anchor.organizerClientId,
      anchor.ratingNumeric,
      anchor.capturedAt,
      individualRule !== undefined,
      individualRule?.minLevel ?? null,
      individualRule?.maxLevel ?? null,
    ],
  );
}

async function readReply(response: Response): Promise<Envelope | null> {
  if (
    response.status !== 200 ||
    !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
    !response.body
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      length += part.value.byteLength;
      if (length > 16_384) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const result = envelope.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    return result.success ? result.data : null;
  } finally {
    reader.releaseLock();
  }
}

const denials = {
  LEVEL_UNKNOWN: 'PLAYER_LEVEL_REQUIRED',
  LEVEL_IDENTITY_CONFLICT: 'PLAYER_LEVEL_UNKNOWN',
  OUT_OF_RANGE: 'LEVEL_NOT_ALLOWED',
} as const;

function effectiveRangeMatches(result: Envelope, individual: Rule): boolean {
  const { networkRange, rule, effectiveRange } = result;
  return Boolean(
    individual &&
    networkRange &&
    rule &&
    effectiveRange &&
    result.corridorApplied &&
    rule.minLevel <= individual.minLevel &&
    rule.maxLevel >= individual.maxLevel &&
    rule.minLevel === networkRange.minLevel &&
    rule.maxLevel === networkRange.maxLevel &&
    rule.minLevel === effectiveRange.minLevel &&
    rule.maxLevel === effectiveRange.maxLevel,
  );
}

export function createGameLevelD04(options: {
  tenantId: string;
  origin: string;
  token: string;
  fetchImpl?: typeof fetch;
}): GameLevelD04 {
  if (!validGameLevelD04Origin(options.origin) || !/^[\x21-\x7e]{24,512}$/.test(options.token)) {
    throw new Error('CUP_GAME_ELIGIBILITY_CONFIG_INVALID');
  }
  const url = options.origin + '/api/internal/game-eligibility/evaluate';
  const fetchImpl = options.fetchImpl ?? fetch;
  let circuitUntil = 0;
  return {
    appliesTo: (tenantId) => tenantId === options.tenantId,
    async evaluate(client, input) {
      if (input.tenantId !== options.tenantId || Date.now() < circuitUntil) return null;
      const identity = await resolveIdentity(client, input);
      if (
        !identity ||
        !bindingId.safeParse(identity.client_id).success ||
        !bindingId.safeParse(identity.tenant_key).success
      )
        return null;
      if (
        (input.expectedProviderClientId !== undefined &&
          input.expectedProviderClientId !== identity.client_id) ||
        (input.expectedProviderMappingId !== undefined &&
          input.expectedProviderMappingId !== identity.mapping_id)
      )
        return null;
      const saved =
        input.action === 'CREATE_GAME' ? undefined : await readSavedIndividualRule(client, input);
      const individual = saved === undefined ? readIndividualRule(input) : saved;
      const verifiedInvite = input.verifiedInvitationId;
      const phone = verifiedInvite ? identity.phone_e164 : null;
      if (
        verifiedInvite &&
        (input.action !== 'JOIN_GAME' ||
          !z.uuid().safeParse(verifiedInvite).success ||
          !phone ||
          !/^\+[1-9]\d{7,14}$/.test(phone))
      )
        return null;
      const body = {
        requestId: randomUUID(),
        activityId: input.gameId,
        tenantId: identity.tenant_key,
        clientId: identity.client_id,
        action: input.action,
        minLevel: individual?.minLevel ?? null,
        maxLevel: individual?.maxLevel ?? null,
        ...(phone ? { phone } : {}),
        policyContract,
        gameContext: {
          revision: input.revision,
          individualRuleState: individual === undefined ? 'UNRESOLVED' : 'RESOLVED',
        },
      };
      const admission =
        phone && verifiedInvite
          ? {
              kind: 'PERSONAL_INVITE' as const,
              reference: verifiedInvite,
              verifiedAt: new Date().toISOString(),
            }
          : null;
      const proof = admission
        ? createHmac('sha256', options.token)
            .update(
              JSON.stringify([
                'level-game-admission-v1',
                body.tenantId,
                body.activityId,
                body.action,
                body.clientId,
                phone,
                body.minLevel,
                body.maxLevel,
                body.gameContext.revision,
                admission.kind,
                admission.reference,
                admission.verifiedAt,
                body.requestId,
              ]),
            )
            .digest('hex')
        : undefined;
      const started = Date.now();
      let result: Envelope | null;
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(1500),
          headers: {
            'content-type': 'application/json',
            'x-cup-game-eligibility-token': options.token,
          },
          body: JSON.stringify({
            ...body,
            ...(admission ? { admissionContext: { ...admission, proof } } : {}),
          }),
        });
        if (response.redirected || response.url !== url) return null;
        result = await readReply(response);
        if (!result && response.status >= 500) circuitUntil = Date.now() + 1000;
      } catch {
        circuitUntil = Date.now() + 1000;
        return null;
      }
      if (!result) return null;
      const evaluated = Date.parse(result.evaluatedAt);
      if (
        result.requestId !== body.requestId ||
        result.activityId !== body.activityId ||
        result.tenantId !== body.tenantId ||
        result.clientId !== body.clientId ||
        result.action !== body.action ||
        result.gameContextRevision !== body.gameContext.revision ||
        result.individualRuleState !== body.gameContext.individualRuleState ||
        (individual
          ? result.individualRange?.minLevel !== individual.minLevel ||
            result.individualRange?.maxLevel !== individual.maxLevel
          : result.individualRange !== null) ||
        evaluated < started - 1000 ||
        evaluated > Date.now() + 1000 ||
        Date.now() - evaluated >= 10_000 ||
        result.enforced !== (result.mode === 'ENFORCE') ||
        result.shadow !== (result.mode === 'SHADOW')
      )
        return null;
      const latest = await resolveIdentity(client, input);
      if (
        !latest ||
        latest.client_id !== identity.client_id ||
        latest.tenant_key !== identity.tenant_key ||
        latest.mapping_id !== identity.mapping_id ||
        (admission !== null && latest.phone_e164 !== identity.phone_e164) ||
        Date.now() - evaluated >= 10_000
      )
        return null;
      const { mode, code, policyRevision, rule, player } = result;
      const base = { mode, code, policyRevision, anchor: null };
      const noRange =
        !result.corridorApplied &&
        result.networkRange === null &&
        rule === null &&
        result.effectiveRange === null;
      if (mode === 'OFF') {
        return result.decision === 'ALLOW' &&
          code === 'GUARD_DISABLED' &&
          !result.retryable &&
          noRange &&
          player === null &&
          result.admission === undefined
          ? base
          : null;
      }
      if (result.admission !== undefined || (admission && individual !== null)) {
        return admission &&
          result.admission?.kind === admission.kind &&
          result.admission.reference === admission.reference &&
          result.admission.verifiedAt === admission.verifiedAt &&
          result.reason === 'PERSONAL_INVITE_LEVEL_EXEMPT' &&
          result.decision === 'ALLOW' &&
          code === 'ELIGIBLE' &&
          !result.retryable &&
          player === null &&
          (noRange || effectiveRangeMatches(result, individual))
          ? { ...base, personalInvitationId: admission.reference }
          : null;
      }
      if (code === 'SOURCE_UNAVAILABLE') {
        return result.decision === 'DENY' &&
          result.retryable &&
          mode === 'SHADOW' &&
          player === null &&
          (noRange || effectiveRangeMatches(result, individual))
          ? base
          : null;
      }
      if (code === 'GUARD_DISABLED' || result.retryable) return null;
      if (code === 'UNRESTRICTED') {
        return result.decision === 'ALLOW' && individual === null && noRange && player === null
          ? base
          : null;
      }
      if (!rule || !effectiveRangeMatches(result, individual)) return null;
      const inside =
        player !== null && player.level >= rule.minLevel && player.level <= rule.maxLevel;
      if (code === 'ELIGIBLE') {
        return result.decision === 'ALLOW' &&
          (input.action === 'CREATE_GAME' ? player === null : inside)
          ? base
          : null;
      }
      if (
        input.action === 'CREATE_GAME' ||
        result.decision !== 'DENY' ||
        (code === 'OUT_OF_RANGE' ? player === null || inside : player !== null)
      )
        return null;
      return mode === 'SHADOW' ? base : { ...base, deniedCode: denials[code] };
    },
  };
}
