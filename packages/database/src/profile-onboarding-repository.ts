import { createHash } from 'node:crypto';
import { DEFAULT_PLAYER_NAME, personalNamePart, publicPlayerName } from '@phub/domain';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { queryOne, withTenantTransaction } from './connection.js';
import { hasOwnPlayerCard, resolveOwnPlayer } from './player-identity-repository.js';
import { readCupLevel } from './player-level-repository.js';

export interface OnboardingFields {
  firstName: string;
  lastName: string;
  gender: 'M' | 'F';
  birthDate: string;
  city: 'Москва' | 'Питер' | 'Сочи' | 'Завидово';
  email: string;
  level: number;
}
export interface OnboardingState {
  userId: string;
  missing: (keyof OnboardingFields | 'phone')[];
  displayName: string;
  preliminaryLevel: number | null;
  city: OnboardingFields['city'] | null;
}
export interface OnboardingCommand {
  tenantId: string;
  userId: string;
  correlationId: string;
  idempotencyKey: string;
  fields: Partial<OnboardingFields>;
}
export interface ProfileOnboardingRepository {
  get(tenantId: string, userId: string): Promise<OnboardingState>;
  save(input: OnboardingCommand): Promise<OnboardingState | 'conflict'>;
}
interface Row extends QueryResultRow {
  display_name: string;
  phone: boolean;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  gender: OnboardingFields['gender'] | null;
  birth_date: string | null;
  city: OnboardingFields['city'] | null;
  estimate: string | null;
  receipts: Record<string, string>;
}
export function onboardingNames(row: Pick<Row, 'first_name' | 'last_name' | 'display_name'>) {
  const safe = publicPlayerName(row.display_name);
  const [first, ...rest] = safe === DEFAULT_PLAYER_NAME ? [] : safe.split(' ');
  const last = rest.join(' ');
  return {
    firstName: row.first_name ?? (first && personalNamePart(first) ? first : null),
    lastName: row.last_name ?? (personalNamePart(last) ? last : null),
  };
}
async function read(
  client: PoolClient,
  tenant: string,
  user: string,
  linked: boolean,
  lock: boolean,
) {
  const row = await queryOne<Row>(
    client,
    `select display_name,phone_e164 is not null as phone,email,
 onboarding_first_name as first_name,onboarding_last_name as last_name,
 onboarding_gender as gender,onboarding_birth_date::text as birth_date,onboarding_city as city,
 onboarding_estimate::text as estimate,onboarding_receipts as receipts
 from profile.user_summaries where tenant_id=$1 and user_id=$2 ${lock ? 'for update' : ''}`,
    [tenant, user],
  );
  if (!row) throw new Error('ONBOARDING_UNAVAILABLE');
  const owner = linked && !row.phone ? await resolveOwnPlayer(client, tenant, user) : undefined;
  const names = onboardingNames(row);
  const missing: OnboardingState['missing'] = [];
  if (!row.phone && !owner && !(linked && (await hasOwnPlayerCard(client, tenant, user))))
    missing.push('phone');
  if (!names.firstName) missing.push('firstName');
  if (!names.lastName) missing.push('lastName');
  if (!row.gender) missing.push('gender');
  if (!row.birth_date) missing.push('birthDate');
  if (!row.city) missing.push('city');
  if (!row.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(row.email.trim())) missing.push('email');
  if (row.estimate === null && !(await readCupLevel(client, tenant, owner ?? user)))
    missing.push('level');
  const state: OnboardingState = {
    userId: user,
    missing,
    city: row.city,
    displayName: publicPlayerName(row.display_name),
    preliminaryLevel: row.estimate === null ? null : Number(row.estimate),
  };
  return { state, names, receipts: row.receipts };
}
function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
export function createProfileOnboardingRepository(
  pool: Pool,
  linked: boolean,
): ProfileOnboardingRepository {
  return {
    get(tenant, user) {
      return withTenantTransaction(
        pool,
        tenant,
        async (client) => (await read(client, tenant, user, linked, false)).state,
        'read-snapshot',
      );
    },
    save({ tenantId, userId, fields, idempotencyKey, correlationId }) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const { state, names, receipts } = await read(client, tenantId, userId, linked, true);
        const key = digest(idempotencyKey);
        const hash = digest(JSON.stringify([tenantId, userId, key, fields]));
        if (receipts[key]) return receipts[key] === hash ? state : 'conflict';
        // Every successful command fills at least one empty field. No arbitrary edits or unbounded receipts.
        const keys = Object.keys(fields) as (keyof OnboardingFields)[];
        if (
          !keys.length ||
          keys.some((k) => !state.missing.includes(k)) ||
          state.missing.includes('phone')
        )
          return 'conflict';
        const first = fields.firstName ?? names.firstName;
        const last = fields.lastName ?? names.lastName;
        if (!first || !last) return 'conflict';
        await client.query(
          `update profile.user_summaries set
 onboarding_first_name=$3,onboarding_last_name=$4,display_name=$3 || ' ' || $4,
 onboarding_gender=coalesce($5,onboarding_gender),onboarding_birth_date=coalesce($6::date,onboarding_birth_date),
 onboarding_city=coalesce($7,onboarding_city),email=coalesce($8,email),
 onboarding_estimate=coalesce($9::numeric,onboarding_estimate),
 onboarding_receipts=onboarding_receipts || jsonb_build_object($10::text,$11::text),updated_at=now()
 where tenant_id=$1 and user_id=$2`,
          [
            tenantId,
            userId,
            first,
            last,
            fields.gender ?? null,
            fields.birthDate ?? null,
            fields.city ?? null,
            fields.email ?? null,
            fields.level ?? null,
            key,
            hash,
          ],
        );
        await client.query(
          `insert into audit.audit_log(tenant_id,actor_id,action,resource_type,resource_id,result,correlation_id,new_value)
 values($1,$2,'PROFILE_ONBOARDING_SAVED','PROFILE',$2,'SUCCESS',$3,$4::jsonb)`,
          [tenantId, userId, correlationId, JSON.stringify({ fields: keys })],
        );
        await client.query(
          `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
 values($1,'profile.onboarding.saved.v1',$2,$3,$4::jsonb)`,
          [tenantId, userId, correlationId, JSON.stringify({ userId, fields: keys })],
        );
        return (await read(client, tenantId, userId, linked, false)).state;
      });
    },
  };
}
