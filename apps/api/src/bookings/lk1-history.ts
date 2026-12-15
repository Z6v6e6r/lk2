import { withTenantTransaction, type ActivityHistoryItem } from '@phub/database';
import { readArchivedGames, type ArchivedGame } from '@phub/legacy-games-adapter';
import type { Pool } from 'pg';

type Viewer = { readonly tenantId: string; readonly userId: string };

async function archiveViewer(pool: Pool, viewer: Viewer) {
  return withTenantTransaction(pool, viewer.tenantId, async (client) => {
    const { rows } = await client.query<{ external_id: string; id: string }>(
      `
      select p.external_id, p.id from integration.external_entity_map p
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
  });
}

export function createLk1HistoryReader(pool: Pool, onFailure: () => void) {
  let retryAfter = 0;
  return async (
    input: Viewer & { readonly items: readonly ActivityHistoryItem[] },
  ): Promise<ReadonlyMap<string, ArchivedGame>> => {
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
      const viewer = await archiveViewer(pool, input);
      if (!viewer || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(viewer.external_id))
        return new Map();
      const games = await readArchivedGames({
        viewerId: viewer.external_id,
        slots,
      });
      const current = await archiveViewer(pool, input);
      if (current?.id === viewer.id && current.external_id === viewer.external_id) return games;
    } catch {
      retryAfter = Date.now() + 30_000;
      onFailure();
    }
    return new Map();
  };
}
