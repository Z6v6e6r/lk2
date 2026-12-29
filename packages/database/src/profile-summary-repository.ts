import { randomUUID } from 'node:crypto';

import { publicPlayerName, profilePhotoDeliveryUrl } from '@phub/domain';
import type { Pool, QueryResultRow } from 'pg';

import { queryOne, withTenantTransaction } from './connection.js';
import { PlayerLevelProjectionConflictError } from './player-level-repository.js';

export interface PlayerProfileSummary {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly levelLabel: string | null;
  readonly levelValue: number | null;
}

export interface CupProjectedProfileLevel {
  readonly label: string;
  readonly value: number;
}

export interface ProfileSummaryRepository {
  get(tenantId: string, userId: string): Promise<PlayerProfileSummary | undefined>;
  getPhotoObjectKey(tenantId: string, deliveryId: string): Promise<string | undefined>;
  getPhotoDeliveryState(
    tenantId: string,
    userId: string,
  ): Promise<{ readonly deliveryId: string; readonly syncedAt: string } | undefined>;
  getPhotoDeliveryIds(
    tenantId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  getDisplayNames(
    tenantId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  getCupProjectedLevels(
    tenantId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, CupProjectedProfileLevel>>;
  getCupProjectedLevelsByVivaClientId(
    tenantId: string,
    clientIds: readonly string[],
  ): Promise<ReadonlyMap<string, CupProjectedProfileLevel>>;
  findOwnerAvatarReplay?(
    tenantId: string,
    userId: string,
    key: string,
    digest: string,
  ): Promise<string | undefined>;
  reserveClientAssistedPhoto?(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly objectKey: string;
    readonly contentSha256: string;
    readonly ownerUpload?: boolean;
    readonly requestSha256: string;
    readonly idempotencyKey: string;
    readonly grantId: string;
    readonly grantIssuedAt: string;
    readonly expiresAt: string;
  }): Promise<{ readonly avatarUrl?: string; readonly replayed: boolean }>;
  finalizeClientAssistedPhoto?(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly objectKey: string;
    readonly contentSha256: string;
    readonly ownerUpload?: boolean;
    readonly requestSha256: string;
    readonly idempotencyKey: string;
    readonly grantId: string;
    readonly grantIssuedAt: string;
    readonly syncedAt: string;
    readonly previousObjectRetentionSeconds: number;
    readonly correlationId: string;
  }): Promise<{ readonly avatarUrl: string; readonly replayed: boolean }>;
  removeClientAssistedPhoto?(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly idempotencyKey: string;
    readonly grantId: string;
    readonly grantIssuedAt: string;
    readonly observedAt: string;
    readonly expiresAt: string;
    readonly previousObjectRetentionSeconds: number;
    readonly correlationId: string;
  }): Promise<{ readonly removed: boolean; readonly replayed: boolean }>;
}

export class ProfilePhotoIdempotencyConflictError extends Error {
  public constructor() {
    super('PROFILE_PHOTO_IDEMPOTENCY_CONFLICT');
    this.name = 'ProfilePhotoIdempotencyConflictError';
  }
}

export class ProfilePhotoGrantStaleError extends Error {
  public constructor() {
    super('PROFILE_PHOTO_GRANT_STALE');
    this.name = 'ProfilePhotoGrantStaleError';
  }
}

interface ProfileSummaryRow extends QueryResultRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly photo_url: string | null;
  readonly level_label: string | null;
  readonly level_value: number | string | null;
}

interface ClientPhotoCommandRow extends QueryResultRow {
  readonly owner_upload?: boolean;
  readonly command_kind: 'UPSERT' | 'DELETE';
  readonly idempotency_key: string;
  readonly grant_id: string;
  readonly request_sha256: string | null;
  readonly content_sha256: string | null;
  readonly object_key: string | null;
  readonly grant_issued_at: Date | string;
  readonly avatar_url: string | null;
}

interface CurrentPhotoRow extends QueryResultRow {
  readonly delivery_id: string;
  readonly object_key: string;
  readonly content_sha256: string;
  readonly owner_selected?: boolean;
  readonly source_url: string | null;
  readonly synced_at: Date | string;
  readonly client_grant_issued_at: Date | string | null;
}

interface PhotoObservationWatermarkRow extends QueryResultRow {
  readonly observed_at: Date | string;
}

/**
 * `pg` returns `timestamptz` columns as `Date`, and `Date.prototype.toString` drops milliseconds.
 * Comparing a driver `Date` through `String(value)` therefore truncates it to the second and makes
 * an exact client replay look like a different command: the upload command stays pending and every
 * attempt is rejected as a conflict. Normalize both sides to epoch milliseconds instead.
 */
function timestampMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function commandMatches(
  row: ClientPhotoCommandRow,
  input: {
    readonly idempotencyKey: string;
    readonly grantId: string;
    readonly ownerUpload?: boolean;
    readonly requestSha256: string;
    readonly contentSha256: string;
    readonly objectKey: string;
    readonly grantIssuedAt: string;
  },
): boolean {
  return (
    row.command_kind === 'UPSERT' &&
    row.idempotency_key === input.idempotencyKey &&
    row.grant_id === input.grantId &&
    row.request_sha256 === input.requestSha256 &&
    row.content_sha256 === input.contentSha256 &&
    row.object_key === input.objectKey &&
    Boolean(row.owner_upload) === Boolean(input.ownerUpload) &&
    (input.ownerUpload === true ||
      timestampMs(row.grant_issued_at) === timestampMs(input.grantIssuedAt))
  );
}

function deleteCommandMatches(
  row: ClientPhotoCommandRow,
  input: {
    readonly idempotencyKey: string;
    readonly grantId: string;
    readonly grantIssuedAt: string;
  },
): boolean {
  return (
    row.command_kind === 'DELETE' &&
    row.idempotency_key === input.idempotencyKey &&
    row.grant_id === input.grantId &&
    timestampMs(row.grant_issued_at) === timestampMs(input.grantIssuedAt)
  );
}

/**
 * A media grant authorizes exactly one command, so a stored command that is not an exact replay is
 * never a valid retry. Its cause decides the stable error code, and the browser and the operator
 * must both be able to tell the two apart:
 * - the same command key was reused for another payload or another grant → idempotency conflict;
 * - a different command key already consumed this grant → stale grant.
 */
function consumedCommandError(
  row: Pick<ClientPhotoCommandRow, 'grant_id' | 'idempotency_key'>,
  input: { readonly grantId: string; readonly idempotencyKey: string },
): ProfilePhotoGrantStaleError | ProfilePhotoIdempotencyConflictError {
  return row.idempotency_key === input.idempotencyKey
    ? new ProfilePhotoIdempotencyConflictError()
    : new ProfilePhotoGrantStaleError();
}

function grantIsStale(current: CurrentPhotoRow | undefined, grantIssuedAt: string): boolean {
  if (!current) return false;
  const issuedAt = Date.parse(grantIssuedAt);
  if (current.client_grant_issued_at && issuedAt <= timestampMs(current.client_grant_issued_at)) {
    return true;
  }
  return Boolean(current.source_url && issuedAt <= timestampMs(current.synced_at));
}

function watermarkIsStale(
  watermark: PhotoObservationWatermarkRow | undefined,
  observationAt: string,
): boolean {
  return Boolean(watermark && Date.parse(observationAt) <= timestampMs(watermark.observed_at));
}

function levelValue(value: number | string | null): number | null {
  if (value === null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 10 ? parsed : null;
}

export function createProfileSummaryRepository(pool: Pool): ProfileSummaryRepository {
  function readCupProjectedLevels(
    tenantId: string,
    ids: readonly string[],
    byVivaClientId: boolean,
  ): Promise<ReadonlyMap<string, CupProjectedProfileLevel>> {
    if (ids.length === 0) return Promise.resolve(new Map());
    const mappingJoin = byVivaClientId
      ? `join integration.external_entity_map mapping
           on mapping.tenant_id = cup.tenant_id and mapping.id = cup.external_mapping_id
          and mapping.internal_id = cup.player_id and mapping.external_system = 'VIVA'
          and mapping.entity_type = 'viva_profile'
         join identity.users actor
           on actor.tenant_id = cup.tenant_id and actor.id = cup.player_id
          and actor.status = 'ACTIVE'`
      : '';
    const idColumn = byVivaClientId ? 'mapping.external_id' : 'cup.player_id';
    const idType = byVivaClientId ? 'text' : 'uuid';
    return withTenantTransaction(pool, tenantId, async (client) => {
      const rows = await client.query<
        Pick<ProfileSummaryRow, 'user_id' | 'level_label' | 'level_value'>
      >(
        `select ${idColumn} as user_id, level.code as level_label, profile.level_value
           from eligibility.cup_player_level_projections cup
           ${mappingJoin}
           join eligibility.canonical_levels level
             on level.tenant_id = cup.tenant_id and level.sport_code = cup.sport_code
            and level.id = cup.level_id
           left join profile.user_summaries profile
             on profile.tenant_id = cup.tenant_id and profile.user_id = cup.player_id
            and profile.level_label = level.code
          where cup.tenant_id = $1 and cup.sport_code = 'PADEL'
            and ${idColumn} = any($2::${idType}[])`,
        [tenantId, [...new Set(ids)]],
      );
      return new Map(
        rows.rows.map((row) => {
          const value = levelValue(row.level_value);
          if (!row.level_label || value === null || value < 1 || value > 7) {
            throw new PlayerLevelProjectionConflictError();
          }
          return [row.user_id, { label: row.level_label, value }];
        }),
      );
    });
  }
  return {
    get(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<ProfileSummaryRow>(
          client,
          `select summary.user_id, summary.display_name, summary.photo_url,
                  case when cup.player_id is not null then summary.level_label end as level_label,
                  case when cup.player_id is not null then summary.level_value end as level_value
             from profile.user_summaries summary
             left join eligibility.cup_player_level_projections cup
               on cup.tenant_id = summary.tenant_id and cup.player_id = summary.user_id
              and cup.sport_code = 'PADEL'
            where summary.tenant_id = $1 and summary.user_id = $2`,
          [tenantId, userId],
        );
        return row
          ? {
              userId: row.user_id,
              displayName: publicPlayerName(row.display_name),
              avatarUrl: row.photo_url,
              levelLabel: row.level_label,
              levelValue: levelValue(row.level_value),
            }
          : undefined;
      });
    },

    getPhotoObjectKey(tenantId, deliveryId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<{ readonly object_key: string } & QueryResultRow>(
          client,
          `select s.object_key
             from integration.user_profile_photo_sync s
             join identity.tenants t on t.id = s.tenant_id and t.active = true
            where s.tenant_id = $1 and s.delivery_id = $2`,
          [tenantId, deliveryId],
        );
        return row?.object_key;
      });
    },

    getPhotoDeliveryIds(tenantId, userIds) {
      if (userIds.length === 0) return Promise.resolve(new Map());
      return withTenantTransaction(pool, tenantId, async (client) => {
        const rows = await client.query<
          { readonly user_id: string; readonly delivery_id: string } & QueryResultRow
        >(
          `select user_id, delivery_id
             from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = any($2::uuid[])`,
          [tenantId, [...new Set(userIds)]],
        );
        return new Map(rows.rows.map((row) => [row.user_id, row.delivery_id]));
      });
    },

    getPhotoDeliveryState(tenantId, userId) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const row = await queryOne<
          { readonly delivery_id: string; readonly synced_at: Date | string } & QueryResultRow
        >(
          client,
          `select delivery_id, synced_at
             from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = $2`,
          [tenantId, userId],
        );
        return row
          ? { deliveryId: row.delivery_id, syncedAt: new Date(row.synced_at).toISOString() }
          : undefined;
      });
    },

    findOwnerAvatarReplay(tenant, user, key, digest) {
      return withTenantTransaction(
        pool,
        tenant,
        async (client) => {
          const row = await queryOne<
            Pick<ClientPhotoCommandRow, 'owner_upload' | 'request_sha256' | 'avatar_url'>
          >(
            client,
            `select owner_upload, request_sha256, avatar_url from integration.profile_photo_client_commands
           where tenant_id=$1 and user_id=$2 and idempotency_key=$3`,
            [tenant, user, key],
          );
          if (row && (!row.owner_upload || row.request_sha256 !== digest))
            throw new ProfilePhotoIdempotencyConflictError();
          return row?.avatar_url ?? undefined;
        },
        'read-snapshot',
      );
    },
    reserveClientAssistedPhoto(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [input.userId]);
        const previousCommand = await queryOne<ClientPhotoCommandRow>(
          client,
          `select owner_upload, command_kind, idempotency_key, grant_id, request_sha256, content_sha256, object_key,
                  grant_issued_at, avatar_url
             from integration.profile_photo_client_commands
            where tenant_id = $1 and user_id = $2
              and (idempotency_key = $3 or grant_id = $4)`,
          [input.tenantId, input.userId, input.idempotencyKey, input.grantId],
        );
        if (previousCommand) {
          if (!commandMatches(previousCommand, input)) {
            throw consumedCommandError(previousCommand, input);
          }
          if (previousCommand.avatar_url) {
            return { avatarUrl: previousCommand.avatar_url, replayed: true };
          }
        }
        const current = await queryOne<CurrentPhotoRow>(
          client,
          `select delivery_id, object_key, content_sha256, source_url, synced_at,
                  client_grant_issued_at, owner_selected
             from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        const watermark = await queryOne<PhotoObservationWatermarkRow>(
          client,
          `select observed_at
             from integration.profile_photo_observation_watermarks
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        let issuedAt = input.grantIssuedAt;
        if (input.ownerUpload) {
          const stamp =
            previousCommand ??
            (await queryOne<{ grant_issued_at: Date }>(
              client,
              'select clock_timestamp() as grant_issued_at',
              [],
            ));
          if (!stamp) throw new ProfilePhotoGrantStaleError();
          issuedAt = new Date(stamp.grant_issued_at).toISOString();
        }
        if (
          (current?.owner_selected && !input.ownerUpload) ||
          grantIsStale(current, issuedAt) ||
          watermarkIsStale(watermark, issuedAt)
        ) {
          throw new ProfilePhotoGrantStaleError();
        }
        if (!previousCommand) {
          await client.query(
            `insert into integration.profile_photo_client_commands (
               tenant_id, user_id, idempotency_key, grant_id, command_kind, request_sha256,
               content_sha256, object_key, grant_issued_at, expires_at, owner_upload
             ) values ($1, $2, $3, $4, 'UPSERT', $5, $6, $7, $8, $9, $10)`,
            [
              input.tenantId,
              input.userId,
              input.idempotencyKey,
              input.grantId,
              input.requestSha256,
              input.contentSha256,
              input.objectKey,
              issuedAt,
              input.expiresAt,
              input.ownerUpload ?? false,
            ],
          );
          if (current?.object_key !== input.objectKey) {
            await client.query(
              `insert into integration.profile_photo_object_gc (tenant_id, object_key, delete_after)
               values ($1, $2, $3)
               on conflict (tenant_id, object_key) do update set
                 delete_after = greatest(integration.profile_photo_object_gc.delete_after,
                                         excluded.delete_after),
                 updated_at = now()`,
              [input.tenantId, input.objectKey, input.expiresAt],
            );
          }
        }
        return { replayed: false };
      });
    },

    finalizeClientAssistedPhoto(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [input.userId]);
        const command = await queryOne<ClientPhotoCommandRow>(
          client,
          `select owner_upload, command_kind, idempotency_key, grant_id, request_sha256, content_sha256, object_key,
                  grant_issued_at, avatar_url
             from integration.profile_photo_client_commands
            where tenant_id = $1 and user_id = $2 and idempotency_key = $3
              and expires_at > now()
            for update`,
          [input.tenantId, input.userId, input.idempotencyKey],
        );
        if (!command || !commandMatches(command, input)) {
          throw new ProfilePhotoIdempotencyConflictError();
        }
        if (command.avatar_url) return { avatarUrl: command.avatar_url, replayed: true };
        const current = await queryOne<CurrentPhotoRow>(
          client,
          `select delivery_id, object_key, content_sha256, source_url, synced_at,
                  client_grant_issued_at, owner_selected
             from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        const watermark = await queryOne<PhotoObservationWatermarkRow>(
          client,
          `select observed_at
             from integration.profile_photo_observation_watermarks
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        const issuedAt =
          input.ownerUpload && command
            ? new Date(command.grant_issued_at).toISOString()
            : input.grantIssuedAt;
        if (
          (current?.owner_selected && !input.ownerUpload) ||
          grantIsStale(current, issuedAt) ||
          watermarkIsStale(watermark, issuedAt)
        ) {
          throw new ProfilePhotoGrantStaleError();
        }
        const deliveryId = current?.delivery_id ?? randomUUID();
        const avatarUrl = profilePhotoDeliveryUrl(input.tenantId, deliveryId);
        const updated = await client.query(
          `update profile.user_summaries
              set photo_url = $3, updated_at = now()
            where tenant_id = $1 and user_id = $2`,
          [input.tenantId, input.userId, avatarUrl],
        );
        if ((updated.rowCount ?? 0) !== 1) throw new Error('PROFILE_SUMMARY_NOT_FOUND');
        await client.query(
          `insert into integration.user_profile_photo_sync (
             tenant_id, user_id, delivery_id, source_url, source_etag, source_last_modified,
             content_sha256, object_key, synced_at, client_grant_issued_at, owner_selected
           ) values ($1, $2, $3, null, null, null, $4, $5, $6, $7, $8)
           on conflict (tenant_id, user_id) do update set
             owner_selected = excluded.owner_selected,
             source_url = null,
             source_etag = null,
             source_last_modified = null,
             content_sha256 = excluded.content_sha256,
             object_key = excluded.object_key,
             synced_at = excluded.synced_at,
             client_grant_issued_at = excluded.client_grant_issued_at,
             updated_at = now()`,
          [
            input.tenantId,
            input.userId,
            deliveryId,
            input.contentSha256,
            input.objectKey,
            input.syncedAt,
            issuedAt,
            input.ownerUpload ?? false,
          ],
        );
        await client.query(
          `insert into integration.profile_photo_observation_watermarks (
             tenant_id, user_id, observed_at
           ) values ($1, $2, $3)
           on conflict (tenant_id, user_id) do update set
             observed_at = greatest(integration.profile_photo_observation_watermarks.observed_at,
                                    excluded.observed_at),
             updated_at = now()`,
          [input.tenantId, input.userId, issuedAt],
        );
        if (current?.object_key && current.object_key !== input.objectKey) {
          await client.query(
            `insert into integration.profile_photo_object_gc (tenant_id, object_key, delete_after)
             values ($1, $2, $3::timestamptz + ($4::text || ' seconds')::interval)
             on conflict (tenant_id, object_key) do update set
               delete_after = least(integration.profile_photo_object_gc.delete_after,
                                    excluded.delete_after),
               updated_at = now()`,
            [
              input.tenantId,
              current.object_key,
              input.syncedAt,
              input.previousObjectRetentionSeconds,
            ],
          );
        }
        await client.query(
          `update integration.profile_photo_client_commands
              set avatar_url = $4, completed_at = now()
            where tenant_id = $1 and user_id = $2 and idempotency_key = $3`,
          [input.tenantId, input.userId, input.idempotencyKey, avatarUrl],
        );
        await client.query(
          `delete from integration.profile_photo_object_gc
            where tenant_id = $1 and object_key = $2`,
          [input.tenantId, input.objectKey],
        );
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id,
             result, correlation_id, new_value
           ) values ($1, $2, 'PROFILE_PHOTO_CLIENT_SYNC', 'PROFILE', $2,
                     'SUCCESS', $3, $4::jsonb)`,
          [
            input.tenantId,
            input.userId,
            input.correlationId,
            JSON.stringify({
              contentSha256: input.contentSha256,
              replayed: current?.content_sha256 === input.contentSha256,
            }),
          ],
        );
        if (input.ownerUpload)
          await client.query(
            `insert into audit.outbox_events(tenant_id,event_type,aggregate_id,correlation_id,payload)
            values($1,'profile.avatar.changed.v1',$2,$3,$4::jsonb)`,
            [
              input.tenantId,
              input.userId,
              input.correlationId,
              JSON.stringify({ userId: input.userId }),
            ],
          );
        return {
          avatarUrl,
          replayed:
            current?.content_sha256 === input.contentSha256 &&
            current.object_key === input.objectKey,
        };
      });
    },

    removeClientAssistedPhoto(input) {
      return withTenantTransaction(pool, input.tenantId, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [input.userId]);
        const previousCommand = await queryOne<ClientPhotoCommandRow>(
          client,
          `select command_kind, idempotency_key, grant_id, request_sha256, content_sha256,
                  object_key, grant_issued_at, avatar_url
             from integration.profile_photo_client_commands
            where tenant_id = $1 and user_id = $2
              and (idempotency_key = $3 or grant_id = $4)
            for update`,
          [input.tenantId, input.userId, input.idempotencyKey, input.grantId],
        );
        if (previousCommand) {
          if (!deleteCommandMatches(previousCommand, input)) {
            throw consumedCommandError(previousCommand, input);
          }
          return { removed: true, replayed: true };
        }
        const current = await queryOne<CurrentPhotoRow>(
          client,
          `select delivery_id, object_key, content_sha256, source_url, synced_at,
                  client_grant_issued_at, owner_selected
             from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        const watermark = await queryOne<PhotoObservationWatermarkRow>(
          client,
          `select observed_at
             from integration.profile_photo_observation_watermarks
            where tenant_id = $1 and user_id = $2
            for update`,
          [input.tenantId, input.userId],
        );
        if (
          current?.owner_selected ||
          grantIsStale(current, input.grantIssuedAt) ||
          watermarkIsStale(watermark, input.grantIssuedAt)
        ) {
          throw new ProfilePhotoGrantStaleError();
        }
        await client.query(
          `insert into integration.profile_photo_client_commands (
             tenant_id, user_id, idempotency_key, grant_id, command_kind,
             grant_issued_at, completed_at, expires_at
           ) values ($1, $2, $3, $4, 'DELETE', $5, now(), $6)`,
          [
            input.tenantId,
            input.userId,
            input.idempotencyKey,
            input.grantId,
            input.grantIssuedAt,
            input.expiresAt,
          ],
        );
        const updated = await client.query(
          `update profile.user_summaries
              set photo_url = null, updated_at = now()
            where tenant_id = $1 and user_id = $2`,
          [input.tenantId, input.userId],
        );
        if ((updated.rowCount ?? 0) !== 1) throw new Error('PROFILE_SUMMARY_NOT_FOUND');
        await client.query(
          `delete from integration.user_profile_photo_sync
            where tenant_id = $1 and user_id = $2`,
          [input.tenantId, input.userId],
        );
        await client.query(
          `insert into integration.profile_photo_observation_watermarks (
             tenant_id, user_id, observed_at
           ) values ($1, $2, $3)
           on conflict (tenant_id, user_id) do update set
             observed_at = greatest(integration.profile_photo_observation_watermarks.observed_at,
                                    excluded.observed_at),
             updated_at = now()`,
          [input.tenantId, input.userId, input.grantIssuedAt],
        );
        if (current?.object_key) {
          await client.query(
            `insert into integration.profile_photo_object_gc (tenant_id, object_key, delete_after)
             values ($1, $2, $3::timestamptz + ($4::text || ' seconds')::interval)
             on conflict (tenant_id, object_key) do update set
               delete_after = least(integration.profile_photo_object_gc.delete_after,
                                    excluded.delete_after),
               updated_at = now()`,
            [
              input.tenantId,
              current.object_key,
              input.observedAt,
              input.previousObjectRetentionSeconds,
            ],
          );
        }
        await client.query(
          `insert into audit.audit_log (
             tenant_id, actor_id, action, resource_type, resource_id,
             result, correlation_id, old_value
           ) values ($1, $2, 'PROFILE_PHOTO_CLIENT_DELETE', 'PROFILE', $2,
                     'SUCCESS', $3, $4::jsonb)`,
          [
            input.tenantId,
            input.userId,
            input.correlationId,
            JSON.stringify({ deliveryId: current?.delivery_id ?? null }),
          ],
        );
        return { removed: true, replayed: false };
      });
    },

    getDisplayNames(tenantId, userIds) {
      if (userIds.length === 0) return Promise.resolve(new Map());
      return withTenantTransaction(pool, tenantId, async (client) => {
        const rows = await client.query<
          { readonly user_id: string; readonly display_name: string } & QueryResultRow
        >(
          `select user_id, display_name
             from profile.user_summaries
            where tenant_id = $1 and user_id = any($2::uuid[])
              and nullif(btrim(display_name), '') is not null`,
          [tenantId, [...new Set(userIds)]],
        );
        return new Map(rows.rows.map((row) => [row.user_id, publicPlayerName(row.display_name)]));
      });
    },

    getCupProjectedLevels(tenantId, userIds) {
      return readCupProjectedLevels(tenantId, userIds, false);
    },

    getCupProjectedLevelsByVivaClientId(tenantId, clientIds) {
      return readCupProjectedLevels(tenantId, clientIds, true);
    },
  };
}
