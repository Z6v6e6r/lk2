import type { Pool, QueryResultRow } from 'pg';

import { withTenantTransaction } from './connection.js';

/** The Android relay supplies only the balance. Existing level columns are ignored on read
 * and cleared on the next accepted update, including when a legacy caller sends a level. */
export interface ProfileProviderObservation {
  readonly balanceMinor?: number;
  readonly currency: 'RUB';
  /** Instant at which the server accepted the provider read. Monotonic across writes. */
  readonly observedAt: string;
}

export interface ProfileProviderObservationRepository {
  get(tenantId: string, userId: string): Promise<ProfileProviderObservation | undefined>;
  /**
   * Upserts an observation only when it is newer than the stored one. Older or equal observations
   * are ignored so a delayed relay of the same job cannot roll the visible profile back.
   */
  put(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly observation: ProfileProviderObservation;
  }): Promise<'accepted' | 'ignored'>;
}

interface ProfileProviderObservationRow extends QueryResultRow {
  readonly balance_minor: number | string | null;
  readonly currency: string;
  readonly observed_at: Date | string;
}

// A provider balance may legitimately be negative (debt), so only readability is required.
function balanceMinor(value: number | string | null): number | undefined {
  if (value === null) return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function observationRow(
  row: ProfileProviderObservationRow,
): ProfileProviderObservation | undefined {
  if (row.currency !== 'RUB') return undefined;
  const observedAt = new Date(row.observed_at);
  if (!Number.isFinite(observedAt.getTime())) return undefined;
  const balance = balanceMinor(row.balance_minor);
  return {
    ...(balance === undefined ? {} : { balanceMinor: balance }),
    currency: 'RUB',
    observedAt: observedAt.toISOString(),
  };
}

function assertObservation(observation: ProfileProviderObservation): void {
  const balance = observation.balanceMinor;
  if (
    observation.currency !== 'RUB' ||
    !Number.isFinite(Date.parse(observation.observedAt)) ||
    (balance !== undefined && !Number.isSafeInteger(balance))
  ) {
    throw new Error('PROFILE_PROVIDER_OBSERVATION_INVALID');
  }
}

export function createProfileProviderObservationRepository(
  pool: Pool,
): ProfileProviderObservationRepository {
  return {
    get(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<ProfileProviderObservationRow>(
          `select balance_minor, currency, observed_at
             from profile.provider_observations
            where tenant_id = $1 and user_id = $2`,
          [tenantId, userId],
        );
        const row = result.rows[0];
        return row ? observationRow(row) : undefined;
      });
    },
    put({ tenantId, userId, observation }) {
      assertObservation(observation);
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<{ readonly observed_at: Date | string }>(
          `insert into profile.provider_observations
             (tenant_id, user_id, level_label, level_value, balance_minor, currency, observed_at,
              updated_at)
           values ($1, $2, null, null, $3, $4, $5, now())
           on conflict (tenant_id, user_id) do update
              set level_label = excluded.level_label,
                  level_value = excluded.level_value,
                  balance_minor = excluded.balance_minor,
                  currency = excluded.currency,
                  observed_at = excluded.observed_at,
                  updated_at = now()
            where profile.provider_observations.observed_at < excluded.observed_at
           returning observed_at`,
          [
            tenantId,
            userId,
            observation.balanceMinor ?? null,
            observation.currency,
            observation.observedAt,
          ],
        );
        return result.rows.length > 0 ? 'accepted' : 'ignored';
      });
    },
  };
}
