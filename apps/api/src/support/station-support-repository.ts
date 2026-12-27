import type { Pool } from 'pg';

import { withTenantTransaction } from '@phub/database';

/**
 * Read-only bindings the station-support boundary needs. Nothing here is a PadlHub business
 * aggregate: the support dialogs stay owned by the legacy provider, and the viewer identity is
 * resolved server-side from integration custody rather than accepted from the caller.
 */
export interface StationSupportViewerIdentity {
  /** The phone the provider profile reported; it is the key the legacy CUP dialog already stores. */
  readonly providerPhoneE164: string | null;
  /** The verified phone login, which outranks the provider value as an identity but may be newer. */
  readonly verifiedPhoneE164: string | null;
}

export interface StationSupportRepository {
  /**
   * Both viewer phones in one read. The provider phone identifies existing CUP dialogs, while the
   * verified login phone is the stronger identity for a client the provider has not seen yet; the
   * caller decides, so neither value is silently dropped.
   */
  readViewerIdentity(input: {
    readonly tenantId: string;
    readonly userId: string;
  }): Promise<StationSupportViewerIdentity>;
  /** Legacy station key for a PadlHub station UUID, or null when no usable binding exists. */
  readLegacyStationExternalId(input: {
    readonly tenantId: string;
    readonly stationId: string;
  }): Promise<string | null>;
  /** Reverse binding: legacy station key to PadlHub station UUID for the caller's own dialogs. */
  readStationIdsByLegacyExternalIds(input: {
    readonly tenantId: string;
    readonly externalIds: readonly string[];
  }): Promise<ReadonlyMap<string, string>>;
}

// CUP keys are unique in both directions under migrations 0001 and 0042. An
// absent, pending or retired chat binding must not revive any game aliases.
const STATION_DIRECTORY = `select internal_id, external_id
  from integration.external_entity_map
 where tenant_id = $1 and external_system = 'CUP' and entity_type = 'support_station'
   and sync_status = 'synced' and sync_error_code is null
   and external_id ~ '^[A-Za-z0-9_-]{1,120}$'`;

export function createStationSupportRepository(pool: Pool): StationSupportRepository {
  return {
    readViewerIdentity(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const row = (
          await client.query<{ phone_e164: string | null; provider_phone_e164: string | null }>(
            `select p.phone_e164, provider_phone.external_id as provider_phone_e164
               from identity.users u
               left join profile.user_summaries p
                 on p.tenant_id = u.tenant_id and p.user_id = u.id
               left join lateral (
                 select e.external_id
                   from integration.external_entity_map e
                  where e.tenant_id = u.tenant_id
                    and e.external_system = 'VIVA'
                    and e.entity_type = 'legacy_viewer_phone'
                    and e.internal_id = u.id
                  order by e.last_synced_at desc nulls last, e.id
                  limit 1
               ) provider_phone on true
              where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'`,
            [input.tenantId, input.userId],
          )
        ).rows[0];
        return {
          providerPhoneE164: row?.provider_phone_e164 ?? null,
          verifiedPhoneE164: row?.phone_e164 ?? null,
        };
      });
    },

    readLegacyStationExternalId(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const rows = (
          await client.query<{ external_id: string }>(`${STATION_DIRECTORY} and internal_id = $2`, [
            input.tenantId,
            input.stationId,
          ])
        ).rows;
        return rows.length === 1 ? rows[0]!.external_id : null;
      });
    },

    readStationIdsByLegacyExternalIds(input) {
      const externalIds = [...new Set(input.externalIds.filter(Boolean))].slice(0, 200);
      if (externalIds.length === 0) return Promise.resolve(new Map());
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const rows = (
          await client.query<{ external_id: string; internal_id: string }>(
            `${STATION_DIRECTORY} and external_id = any($2::text[])`,
            [input.tenantId, externalIds],
          )
        ).rows;
        return new Map(rows.map((row) => [row.external_id, row.internal_id]));
      });
    },
  };
}
