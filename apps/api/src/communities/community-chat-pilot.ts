import { createHash } from 'node:crypto';
import type { CommunityLegacyBridgeRepository, CommunityDirectoryService } from '@phub/communities';
import type { AppConfig } from '@phub/config';

type Pilot = NonNullable<AppConfig['COMMUNITY_CHAT_PILOT']>;
type Principal = { readonly tenantId: string; readonly userId: string };

export function pilotActor(pilot: Pilot, actor: Principal): boolean {
  return pilot.tenantId === actor.tenantId && pilot.userIds.includes(actor.userId);
}

export function pilotGroup(pilot: Pilot, id: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9А-Яа-яЁё._:-]{0,199}$/.test(id) &&
    createHash('sha256').update(id, 'utf8').digest('hex') === pilot.groupDigest
  );
}

// One group in both directions. A stale public UUID or a mixed batch never reaches LK1.
export function pilotBridge(
  pilot: Pilot,
  inner: CommunityLegacyBridgeRepository,
): CommunityLegacyBridgeRepository {
  return {
    async getViewerIdentity(tenantId, userId) {
      if (!pilotActor(pilot, { tenantId, userId })) return {};
      const { clientId } = await inner.getViewerIdentity(tenantId, userId);
      return clientId ? { clientId } : {};
    },
    async resolveCommunityIds(tenantId, ids) {
      if (tenantId !== pilot.tenantId || ids.length !== 1 || !ids[0] || !pilotGroup(pilot, ids[0]))
        return new Map();
      const mapped = await inner.resolveCommunityIds(tenantId, ids);
      return mapped.size === 1 && mapped.has(ids[0]) ? mapped : new Map();
    },
    async getCommunityExternalId(tenantId, id) {
      if (tenantId !== pilot.tenantId) return undefined;
      const external = await inner.getCommunityExternalId?.(tenantId, id);
      return external && pilotGroup(pilot, external) ? external : undefined;
    },
    async getCommunityExternalIds(tenantId, ids) {
      if (tenantId !== pilot.tenantId || ids.length !== 1 || !ids[0]) return new Map();
      const mapped = await inner.getCommunityExternalIds?.(tenantId, ids);
      const external = mapped?.get(ids[0]);
      return mapped?.size === 1 && external && pilotGroup(pilot, external) ? mapped : new Map();
    },
  };
}

// Do not mix local directory pages with the pilot, truncate an existing list or
// turn a local lookup error into authorization to ask another source.
export function pilotDirectory(
  pilot: Pilot,
  local: CommunityDirectoryService,
  scoped: CommunityDirectoryService,
): CommunityDirectoryService {
  return {
    async listMemberships(input) {
      const page = await local.listMemberships(input);
      if (
        !pilotActor(pilot, input) ||
        !input.sessionId ||
        !input.tenantKey ||
        input.cursor ||
        page.totalCount !== 0 ||
        page.items.length ||
        page.nextCursor
      )
        return page;
      const result = await scoped.listMemberships(input);
      if (result.items.length !== 1 || result.nextCursor) return page;
      return {
        ...result,
        items: result.items.map((item) => ({ ...item, route: '/chats/communities/' + item.id })),
      };
    },
  };
}
