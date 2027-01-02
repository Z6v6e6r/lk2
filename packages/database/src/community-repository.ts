import type {
  CommunityLegacyBridgeRepository,
  CommunityDirectoryRepository,
  CommunityDirectoryRepositoryPage,
} from '@phub/communities';
import { communityLogoDeliveryUrl } from '@phub/domain';
import type { Pool, QueryResultRow } from 'pg';

import { withTenantTransaction } from './connection.js';

export type {
  CommunityLegacyBridgeRepository,
  LegacyCommunityViewerIdentity,
} from '@phub/communities';

interface ViewerIdentityRow extends QueryResultRow {
  readonly phone_e164: string | null;
  readonly provider_phone_e164: string | null;
  readonly client_id: string | null;
}

interface CommunityMappingRow extends QueryResultRow {
  readonly external_id: string;
  readonly internal_id: string;
}

interface CommunityLogoRow extends QueryResultRow {
  readonly community_id: string;
  readonly object_key: string;
  readonly delivery_url: string | null;
}

interface CommunityDirectoryRow extends QueryResultRow {
  readonly total_count?: number;
  readonly id: string;
  readonly title: string;
  readonly is_verified: boolean;
  readonly logo_object_key: string | null;
  readonly logo_delivery_url: string | null;
  readonly ranking_position: number | string | null;
  readonly pinned: boolean;
  readonly sort_at: Date | string;
}

export interface CommunityLogoMediaRepository {
  getObjectKey(tenantId: string, communityId: string): Promise<string | undefined>;
}

export function createCommunityLogoMediaRepository(pool: Pool): CommunityLogoMediaRepository {
  return {
    getObjectKey(tenantId, communityId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = (
          await client.query<{ readonly object_key: string } & QueryResultRow>(
            `select logo.object_key
               from integration.community_logo_sync logo
               join identity.tenants tenant
                 on tenant.id = logo.tenant_id and tenant.active = true
              where logo.tenant_id = $1 and logo.community_id = $2`,
            [tenantId, communityId],
          )
        ).rows[0];
        return row?.object_key;
      });
    },
  };
}

function timestamp(value: Date | string): string {
  return new Date(value).toISOString();
}

export function createCommunityLegacyBridgeRepository(
  pool: Pool,
  options: { readonly stableLogoDeliveryEnabled?: boolean; readonly leagueHistory?: boolean } = {},
): CommunityLegacyBridgeRepository {
  return {
    getViewerIdentity(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = (
          await client.query<ViewerIdentityRow>(
            `select p.phone_e164, provider_phone.external_id as provider_phone_e164, legacy.client_id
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
               left join lateral (
                 select e.external_id as client_id
                   from integration.external_entity_map e
                  where e.tenant_id = u.tenant_id
                    and e.external_system = 'VIVA'
                    and e.entity_type = 'viva_profile'
                    and e.internal_id = u.id
                  order by e.last_synced_at desc nulls last, e.id
                  limit 1
               ) legacy on true
              where u.tenant_id = $1 and u.id = $2 and u.status = 'ACTIVE'`,
            [tenantId, userId],
          )
        ).rows[0];
        // A verified phone-login value always wins; the provider-asserted integration link is the
        // fallback that lets an OAuth-only account reach its own legacy viewer identity.
        const viewerPhone = row?.phone_e164 ?? row?.provider_phone_e164 ?? undefined;
        return {
          ...(viewerPhone ? { phoneE164: viewerPhone } : {}),
          ...(row?.client_id ? { clientId: row.client_id } : {}),
        };
      });
    },

    getCommunityExternalId(tenantId, communityId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const rows = (
          await client.query<CommunityMappingRow>(
            `select external_id, internal_id
               from integration.external_entity_map
              where tenant_id = $1
                and internal_id = $2::uuid
                and external_system = 'LK_LEGACY'
                and entity_type = 'community'
              order by last_synced_at desc nulls last, id
              limit 2`,
            [tenantId, communityId],
          )
        ).rows;
        return rows.length === 1 ? rows[0]?.external_id : undefined;
      });
    },

    getCommunityExternalIds(tenantId, communityIds) {
      const canonicalUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      if (
        !canonicalUuid.test(tenantId) ||
        communityIds.length < 1 ||
        communityIds.length > 50 ||
        new Set(communityIds).size !== communityIds.length ||
        communityIds.some((id) => !canonicalUuid.test(id))
      )
        return Promise.reject(new Error('COMMUNITY_MAPPING_INVALID'));
      return withTenantTransaction(pool, tenantId, async (client) => {
        // A local-only membership must not suppress the rest of the viewer's history.
        // Exclude collisions even when the other alias is outside this directory page.
        if (options.leagueHistory) {
          const { rows } = await client.query<CommunityMappingRow>(
            `select m.external_id, m.internal_id from integration.external_entity_map m
             where m.tenant_id = $1 and m.internal_id = any($2::uuid[])
               and m.external_system = 'LK_LEGACY' and m.entity_type = 'community'
               and not exists (
                 select 1 from integration.external_entity_map other
                 where other.tenant_id = m.tenant_id and other.external_system = m.external_system
                   and other.entity_type = m.entity_type and other.id <> m.id
                   and (other.internal_id = m.internal_id or other.external_id = m.external_id)
               ) limit 50`,
            [tenantId, communityIds],
          );
          return new Map(rows.map((row) => [row.internal_id, row.external_id]));
        }
        const rows = (
          await client.query<CommunityMappingRow>(
            `select external_id, internal_id from integration.external_entity_map
            where tenant_id = $1 and internal_id = any($2::uuid[])
              and external_system = 'LK_LEGACY' and entity_type = 'community'
            order by internal_id, id limit 51`,
            [tenantId, communityIds],
          )
        ).rows;
        if (
          rows.length !== communityIds.length ||
          new Set(rows.map((row) => row.internal_id)).size !== rows.length ||
          new Set(rows.map((row) => row.external_id)).size !== rows.length ||
          rows.some((row) => !communityIds.includes(row.internal_id))
        )
          return new Map<string, string>();
        return new Map(rows.map((row) => [row.internal_id, row.external_id]));
      });
    },

    resolveCommunityIds(tenantId, externalIds) {
      const uniqueExternalIds = [...new Set(externalIds.map((id) => id.trim()).filter(Boolean))];
      if (uniqueExternalIds.length === 0) return Promise.resolve(new Map());
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<CommunityMappingRow>(
          `with source as (
             select distinct external_id
               from unnest($2::text[]) as source_ids(external_id)
           )
           insert into integration.external_entity_map (
             tenant_id, external_system, entity_type, internal_id, external_id,
             external_version, last_synced_at, sync_status, sync_error_code
           )
           select $1, 'LK_LEGACY', 'community', gen_random_uuid(), source.external_id,
                  'summary-v1', now(), 'synced', null
             from source
           on conflict (tenant_id, external_system, entity_type, external_id)
           do update set external_version = excluded.external_version,
                         last_synced_at = excluded.last_synced_at,
                         sync_status = 'synced',
                         sync_error_code = null
           returning external_id, internal_id`,
          [tenantId, uniqueExternalIds],
        );
        return new Map(result.rows.map((row) => [row.external_id, row.internal_id]));
      });
    },

    getCommunityLogoUrls(tenantId, communityIds) {
      const uniqueCommunityIds = [...new Set(communityIds)];
      if (uniqueCommunityIds.length === 0) return Promise.resolve(new Map());
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query<CommunityLogoRow>(
          `select community_id::text as community_id, object_key, delivery_url
             from integration.community_logo_sync
            where tenant_id = $1 and community_id = any($2::uuid[])`,
          [tenantId, uniqueCommunityIds],
        );
        return new Map(
          result.rows.flatMap((row) => {
            const logoUrl = options.stableLogoDeliveryEnabled
              ? communityLogoDeliveryUrl(tenantId, row.community_id)
              : row.delivery_url;
            return logoUrl ? [[row.community_id, logoUrl] as const] : [];
          }),
        );
      });
    },
  };
}

export function createLocalCommunityDirectoryRepository(
  pool: Pool,
  options: { readonly stableLogoDeliveryEnabled?: boolean } = {},
): CommunityDirectoryRepository {
  return {
    listMemberships(input): Promise<CommunityDirectoryRepositoryPage> {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        const result = await client.query<CommunityDirectoryRow>(
          `select c.id, c.title, c.is_verified, logo.object_key as logo_object_key,
                  logo.delivery_url as logo_delivery_url,
                  m.ranking_position,${input.after ? '' : ' (count(*) over ())::int as total_count,'}
                  (m.pinned_at is not null) as pinned,
                  greatest(c.updated_at, m.updated_at) as sort_at
             from communities.memberships m
             join communities.communities c
               on c.tenant_id = m.tenant_id and c.id = m.community_id
             left join integration.community_logo_sync logo
               on logo.tenant_id = c.tenant_id and logo.community_id = c.id
            where m.tenant_id = $1
              and m.user_id = $2
              and m.status = 'ACTIVE'
              and c.status = 'ACTIVE'
              and (
                $4::boolean is null
                or ($4 = true and m.pinned_at is null)
                or (
                  (m.pinned_at is not null) = $4
                  and (
                    greatest(c.updated_at, m.updated_at) < $5::timestamptz
                    or (
                      greatest(c.updated_at, m.updated_at) = $5::timestamptz
                      and c.id > $6::uuid
                    )
                  )
                )
              )
            order by (m.pinned_at is not null) desc,
                     greatest(c.updated_at, m.updated_at) desc,
                     c.id
            limit $3`,
          [
            input.tenantId,
            input.userId,
            input.limit + 1,
            input.after?.pinned ?? null,
            input.after?.sortAt ?? null,
            input.after?.id ?? null,
          ],
        );
        const items = result.rows.slice(0, input.limit).map((row) => ({
          id: row.id,
          title: row.title,
          logoUrl: row.logo_object_key
            ? options.stableLogoDeliveryEnabled
              ? communityLogoDeliveryUrl(input.tenantId, row.id)
              : row.logo_delivery_url
            : null,
          isVerified: row.is_verified,
          unreadChatCount: 0,
          ...(row.ranking_position === null ? {} : { memberRank: Number(row.ranking_position) }),
          pinned: row.pinned,
          sortAt: timestamp(row.sort_at),
        }));
        // The local directory has no league classification. Only an empty directory proves zero.
        const totalCount = input.after
          ? undefined
          : result.rows.length
            ? result.rows[0]?.total_count
            : 0;
        return {
          items,
          hasMore: result.rows.length > input.limit,
          ...(totalCount === undefined ? {} : { totalCount }),
          ...(totalCount === 0 ? { leagueCount: 0 } : {}),
        };
      });
    },
  };
}
