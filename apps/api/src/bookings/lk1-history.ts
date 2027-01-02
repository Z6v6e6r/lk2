import {
  historyOwnerAllowed,
  withTenantTransaction,
  type ActivityHistoryItem,
} from '@phub/database';
import { profilePhotoDeliveryUrl } from '@phub/domain';
import {
  numericPlayerGrade,
  readArchivedGames,
  type ArchivedGame,
} from '@phub/legacy-games-adapter';
import type { Pool, PoolClient } from 'pg';

type Viewer = { readonly tenantId: string; readonly userId: string };

type Slot = { id: string; key: string | null; start: number; end: number; venue: string };

export function archiveViewer(pool: Pool, viewer: Viewer, slots: Slot[], requireFull = false) {
  return withTenantTransaction(pool, viewer.tenantId, async (client) => {
    const profile = await findArchiveMapping(client, viewer);
    if (!profile || (requireFull && profile.external_version === 'level-only-v1')) return;
    const keyed = slots.filter((slot) => slot.key !== null);
    const bookings = new Map<string, string>();
    if (keyed.length) {
      // Bind the private booking hint to this exact historical projection.
      // Never put the provider reference or its digest in the public response.
      const { rows } = await client.query<{ id: string; booking_key: string }>(
        `select h.id, encode(sha256(convert_to('phub-history:booking:' || lower(m.external_id), 'UTF8')), 'hex') as booking_key
          from booking.activity_history_projection h
          join integration.external_entity_map m on m.tenant_id=h.tenant_id
            and m.id=h.source_mapping_id and m.internal_id=h.id
          join jsonb_to_recordset($3::jsonb) as s(id uuid, key text, start_ms bigint, end_ms bigint, venue text)
            on h.id=s.id and h.details->>'occurrenceKey'=s.key
            and extract(epoch from h.starts_at)*1000=s.start_ms and extract(epoch from h.ends_at)*1000=s.end_ms
            and h.venue_name=s.venue
          where h.tenant_id=$1 and h.user_id=$2 and h.kind='GAME' and h.status='COMPLETED'
            and h.game_id is null and not (h.details ? 'archiveBlocked')
            and m.external_system='VIVA' and m.entity_type='booking_history'
            and m.sync_status='synced' and m.sync_error_code is null and m.last_synced_at is not null
            and m.external_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
            and ${historyOwnerAllowed()}`,
        [
          viewer.tenantId,
          viewer.userId,
          JSON.stringify(
            keyed.map(({ id, key, start, end, venue }) => ({
              id,
              key,
              start_ms: start,
              end_ms: end,
              venue,
            })),
          ),
        ],
      );
      for (const row of rows) bookings.set(row.id, row.booking_key);
    }
    return { ...profile, bookings };
  });
}

export async function findArchiveMapping(client: PoolClient, viewer: Viewer) {
  const { rows } = await client.query<{
    external_id: string;
    id: string;
    external_version: string | null;
  }>(
    `
      select p.external_id, p.id, p.external_version from integration.external_entity_map p
      join identity.tenants t on t.id=p.tenant_id and t.active and t.tenant_key='local-padel'
      join identity.users u on u.tenant_id=p.tenant_id and u.id=p.internal_id and u.status='ACTIVE'
      join integration.identity_provider_bindings b on b.tenant_id=p.tenant_id
        and b.provider='VIVA' and b.provider_tenant_key='iSkq6G'
      where p.tenant_id=$1 and p.internal_id=$2 and p.external_system='VIVA' and p.entity_type='viva_profile'
        and p.sync_status='synced' and p.sync_error_code is null and p.last_synced_at is not null
        and not exists (select 1 from integration.external_entity_map other
          where other.tenant_id=p.tenant_id and other.external_system=p.external_system
            and other.entity_type=p.entity_type and other.id<>p.id
            and (other.internal_id=p.internal_id or lower(other.external_id)=lower(p.external_id)))
      limit 2`,
    [viewer.tenantId, viewer.userId],
  );
  return rows.length === 1 ? rows[0] : undefined;
}

type ArchiveCard = NonNullable<ArchivedGame['card']>;
export interface HistoryScore extends Pick<ArchivedGame, 'status' | 'result'> {
  readonly card?: Pick<ArchiveCard, 'kind' | 'sets' | 'viewerSlot'> & {
    readonly players: readonly {
      readonly displayName: string;
      readonly levelValue: number | null;
      readonly level: ReturnType<typeof numericPlayerGrade> | null;
      readonly avatarUrl: string | null;
    }[];
  };
}

// Match only active, uniquely synced profiles within this tenant. Neither a source photo URL nor
// a stable association key is part of the score sheet sent to the browser.
async function archivePhotos(pool: Pool, tenantId: string, keys: string[]) {
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{ photo_key: string; delivery_id: string }>(
      `
     select encode(sha256(convert_to('phub-local-public-clone-v1:player:'||lower(p.external_id),'UTF8')),'hex') as photo_key, s.delivery_id
     from integration.external_entity_map p
     join identity.users u on u.tenant_id=p.tenant_id and u.id=p.internal_id and u.status='ACTIVE'
     join integration.user_profile_photo_sync s on s.tenant_id=p.tenant_id and s.user_id=p.internal_id
     where p.tenant_id=$1 and p.external_system='VIVA' and p.entity_type='viva_profile'
       and p.sync_status='synced' and p.sync_error_code is null and p.last_synced_at is not null
       and encode(sha256(convert_to('phub-local-public-clone-v1:player:'||lower(p.external_id),'UTF8')),'hex') = any($2::text[])
       and not exists (select 1 from integration.external_entity_map other
         where other.tenant_id=p.tenant_id and other.external_system=p.external_system
           and other.entity_type=p.entity_type and other.id<>p.id
           and (other.internal_id=p.internal_id or lower(other.external_id)=lower(p.external_id)))`,
      [tenantId, keys],
    );
    return new Map(
      rows.map((r) => [r.photo_key, profilePhotoDeliveryUrl(tenantId, r.delivery_id)]),
    );
  });
}

async function displayScores(
  pool: Pool,
  tenantId: string,
  games: ReadonlyMap<string, ArchivedGame>,
): Promise<ReadonlyMap<string, HistoryScore>> {
  const keys = new Set(
    [...games.values()].flatMap(
      (game) => game.card?.players.map((player) => player.photoKey) ?? [],
    ),
  );
  if (!keys.size)
    return new Map([...games].map(([id, { result, status }]) => [id, { result, status }]));
  const photos = await archivePhotos(pool, tenantId, [...keys]).catch(
    () => new Map<string, string>(),
  );
  const scores = new Map<string, HistoryScore>();
  for (const [id, { result, status, card }] of games) {
    if (!card) {
      scores.set(id, { result, status });
      continue;
    }
    const players = card.players.map(({ displayName, levelValue, photoKey }) => ({
      displayName,
      levelValue,
      level: levelValue === null ? null : numericPlayerGrade(levelValue),
      avatarUrl: photos.get(photoKey) ?? null,
    }));
    scores.set(id, {
      result,
      status,
      card: {
        kind: card.kind,
        players,
        sets: card.sets,
        ...(status === 'CONFIRMED' && card.viewerSlot !== undefined
          ? { viewerSlot: card.viewerSlot }
          : {}),
      },
    });
  }
  return scores;
}

export function createLk1HistoryReader(pool: Pool, onFailure: () => void) {
  let retryAfter = 0;
  return async (
    input: Viewer & { readonly items: readonly ActivityHistoryItem[] },
  ): Promise<ReadonlyMap<string, HistoryScore>> => {
    if (Date.now() < retryAfter) return new Map();
    try {
      const slots = input.items.flatMap((item) => {
        const start = Date.parse(item.startsAt);
        const end = Date.parse(item.endsAt ?? '');
        const key = item.details.occurrenceKey;
        if (
          item.userId !== input.userId ||
          item.kind !== 'GAME' ||
          item.status !== 'COMPLETED' ||
          !item.venueName?.trim() ||
          item.details.archiveBlocked ||
          !(start > 0 && end > start && end <= Date.now()) ||
          (key !== undefined && (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)))
        )
          return [];
        return [{ id: item.id, start, end, venue: item.venueName, key: key ?? null }];
      });
      if (!slots.length || slots.length > 50) return new Map();
      const viewer = await archiveViewer(pool, input, slots);
      if (!viewer || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(viewer.external_id))
        return new Map();
      const games = await readArchivedGames({
        viewerId: viewer.external_id,
        slots: slots.map((slot) => {
          const booking = viewer.bookings.get(slot.id);
          return booking ? { ...slot, booking } : slot;
        }),
      });
      const scores = await displayScores(pool, input.tenantId, games);
      const current = await archiveViewer(pool, input, slots);
      if (
        current?.id === viewer.id &&
        current.external_id === viewer.external_id &&
        slots.every(({ id }) => current.bookings.get(id) === viewer.bookings.get(id))
      )
        return scores;
    } catch {
      retryAfter = Date.now() + 30_000;
      onFailure();
    }
    return new Map();
  };
}
