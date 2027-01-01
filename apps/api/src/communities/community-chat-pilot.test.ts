import { createHash } from 'node:crypto';
import {
  createCommunityDirectoryService,
  LegacyCommunityReadRepository,
  communityMembershipPageSchema,
} from '@phub/communities';
import { describe, expect, it, vi } from 'vitest';
import { StationMessageOwnerClient } from './station-message-owner-client.js';
import { StationStreamOwnerClient } from './station-stream-owner-client.js';
import { pilotActor, pilotGroup, pilotBridge, pilotDirectory } from './community-chat-pilot.js';

const tenantId = '11111111-1111-4111-8111-111111111111',
  userId = '22222222-2222-4222-8222-222222222222',
  second = '33333333-3333-4333-8333-333333333333',
  id = '44444444-4444-4444-8444-444444444444';
const external = 'group_1',
  clientId = 'member-1';
const pilot = {
  tenantId,
  userIds: [userId, second],
  groupDigest: createHash('sha256').update(external).digest('hex'),
};
const actor = {
  userId,
  tenantId,
  sessionId: 'session',
  tenantKey: 'test',
  limit: 20,
  correlationId: 'test',
};
const member = { id: clientId, status: 'ACTIVE' };
const group = { id: external, name: 'Team', visibility: 'OPEN', members: [member] };
const empty = { items: [], totalCount: 0, leagueCount: 0 };
function fixture(rows: unknown[], scope = pilot) {
  const inner = {
    getViewerIdentity: vi.fn(() => Promise.resolve({ clientId, phoneE164: 'discard' })),
    resolveCommunityIds: vi.fn(() => Promise.resolve(new Map([[external, id]]))),
    getCommunityExternalId: vi.fn((_tenant: string, key: string) =>
      Promise.resolve(key === id ? external : 'other'),
    ),
    getCommunityExternalIds: vi.fn((_tenant: string, ids: readonly string[]) =>
      Promise.resolve(new Map(ids.map((key) => [key, key === id ? external : 'other']))),
    ),
  };
  const bridge = pilotBridge(scope, inner),
    local = { listMemberships: vi.fn(() => Promise.resolve(empty)) },
    total = vi.fn(),
    token = vi.fn(() => Promise.resolve('delegated')),
    transport = vi.fn(() => Promise.resolve(Response.json({ communities: rows })));
  const repository = new LegacyCommunityReadRepository({
    bridge,
    pilotGroup: (key) => pilotGroup(scope, key),
    token,
    fetchImplementation: transport,
    baseUrl: 'https://owner.invalid',
    timeoutMs: 1000,
    maxAttempts: 1,
    circuitFailureThreshold: 3,
    circuitResetMs: 1000,
    cacheTtlMs: 0,
    staleTtlMs: 0,
    onMembershipTotal: total,
  });
  const service = createCommunityDirectoryService(repository);
  return {
    repository,
    directory: pilotDirectory(scope, local, service),
    inner,
    bridge,
    local,
    total,
    token,
    transport,
  };
}
describe('one community chat in local mode', () => {
  it('keeps the previous second account out of a solo pilot even with a known group UUID', async () => {
    const solo = { ...pilot, userIds: [userId] };
    const f = fixture([group, { ...group, id: 'other' }], solo);
    const transport = vi.fn();
    const options = {
      bridge: f.bridge,
      allowActor: (who: { tenantId: string; userId: string }) => pilotActor(solo, who),
      baseUrl: 'https://owner.invalid',
      token: f.token,
      timeoutMs: 1000,
      fetchImplementation: transport,
      hasOpenMembership: f.repository.hasOpenPilotMembership.bind(f.repository),
    };
    const messages = new StationMessageOwnerClient(options);
    const stream = new StationStreamOwnerClient(options);
    for (const input of [{ userId: second }, { tenantId: second }]) {
      const other = { ...actor, communityId: id, ...input };
      expect(await f.directory.listMemberships(other)).toEqual(empty);
      expect(await f.bridge.getViewerIdentity(other.tenantId, other.userId)).toEqual({});
      await expect(stream.history(other, 20)).rejects.toMatchObject({ status: 403 });
      await expect(messages.send(other, { requestId: second, text: 'test' })).rejects.toMatchObject(
        {
          status: 403,
        },
      );
    }
    expect(f.inner.getViewerIdentity).not.toHaveBeenCalled();
    expect(f.inner.getCommunityExternalId).not.toHaveBeenCalled();
    expect(f.token).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
    const request = { ...actor, communityId: id };
    await expect(stream.summaries(actor, [id, second])).rejects.toMatchObject({ status: 403 });
    await expect(
      messages.status({ ...request, communityId: second }, second),
    ).rejects.toMatchObject({
      status: 403,
    });
    expect(f.token).not.toHaveBeenCalled();
    f.token.mockRejectedValueOnce(new Error('delegation unavailable'));
    await expect(messages.send(request, { requestId: second, text: 'test' })).rejects.toMatchObject(
      {
        status: 503,
      },
    );
    expect(transport).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
    expect(await f.directory.listMemberships(actor)).toMatchObject({
      totalCount: 1,
      items: [{ id, route: '/chats/communities/' + id }],
    });
  });

  it('refuses direct owner requests after closure even when the previous mapping still exists', async () => {
    const f = fixture([{ ...group, visibility: 'CLOSED' }]);
    const transport = vi.fn(),
      options = {
        bridge: f.bridge,
        baseUrl: 'https://owner.invalid',
        token: f.token,
        timeoutMs: 1000,
        fetchImplementation: transport,
        hasOpenMembership: f.repository.hasOpenPilotMembership.bind(f.repository),
      };
    const request = { ...actor, communityId: id };
    await expect(
      new StationMessageOwnerClient(options).status(request, second),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      new StationStreamOwnerClient(options).summaries(actor, [id]),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.transport).toHaveBeenCalledTimes(2);
    expect(transport).not.toHaveBeenCalled();
  });

  it('checks current visibility before direct access without creating new mappings', async () => {
    const rows = [{ ...group }];
    const f = fixture(rows);
    expect(await f.repository.hasOpenPilotMembership(actor, 'delegated')).toBe(true);
    rows[0] = { ...group, visibility: 'CLOSED' };
    expect(await f.repository.hasOpenPilotMembership(actor, 'delegated')).toBe(false);
    expect(await f.repository.hasOpenPilotMembership({ ...actor, userId: id }, 'delegated')).toBe(
      false,
    );
    expect(f.inner.resolveCommunityIds).not.toHaveBeenCalled();
    expect(f.transport).toHaveBeenCalledTimes(2);
  });

  it('exposes one direct chat route without projecting the filtered membership count or reusing stale membership', async () => {
    const rows = [{ ...group, id: 'other' }, group];
    const f = fixture(rows);
    expect(pilotActor(pilot, { ...actor, userId: second })).toBe(true);
    const result = communityMembershipPageSchema.parse(await f.directory.listMemberships(actor));
    expect(result).toMatchObject({
      totalCount: 1,
      items: [{ id, route: '/chats/communities/' + id, title: 'Team' }],
    });
    expect(f.inner.resolveCommunityIds).toHaveBeenCalledWith(tenantId, [external]);
    expect(f.total).not.toHaveBeenCalled();
    rows.pop();
    expect(await f.directory.listMemberships(actor)).toEqual(empty);
    expect(f.transport).toHaveBeenCalledTimes(2);
  });
  it('never sends unrelated users, tenants, pages, local data or errors to the remote directory', async () => {
    const f = fixture([group]);
    for (const input of [
      { userId: id },
      { tenantId: id },
      { cursor: 'later' },
      { sessionId: '' },
      { tenantKey: '' },
    ])
      expect(await f.directory.listMemberships({ ...actor, ...input })).toEqual(empty);
    f.local.listMemberships.mockResolvedValueOnce({ ...empty, totalCount: 1 });
    expect(await f.directory.listMemberships(actor)).toMatchObject({ totalCount: 1 });
    f.local.listMemberships.mockRejectedValueOnce(new Error('local'));
    await expect(f.directory.listMemberships(actor)).rejects.toThrow('local');
    expect(f.token).not.toHaveBeenCalled();
  });
  it('rejects ambiguous records, missing delegation and inactive, banned or private membership', async () => {
    for (const change of [
      { visibility: 'CLOSED' },
      { visibility: null },
      { archived: true },
      { bannedMembers: [member] },
      { members: [] },
      { members: [{ id: clientId }] },
      { members: [{ ...member, status: 'LEFT' }] },
      { members: [member, member] },
      { members: [{ ...member, id: 'another' }] },
    ]) {
      const f = fixture([{ ...group, ...change }]);
      expect(await f.directory.listMemberships(actor)).toEqual(empty);
      expect(f.inner.resolveCommunityIds).not.toHaveBeenCalled();
    }
    const f = fixture([group, group]);
    await expect(f.directory.listMemberships(actor)).rejects.toThrow();
    expect(f.inner.resolveCommunityIds).not.toHaveBeenCalled();
    f.token.mockRejectedValueOnce(new Error('delegation unavailable'));
    await expect(f.directory.listMemberships(actor)).rejects.toThrow();
    expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it('rejects foreign tenants, stale UUIDs, mixed batches and non-exact external IDs in both directions', async () => {
    const { bridge, inner } = fixture([]);
    expect(await bridge.getViewerIdentity(tenantId, id)).toEqual({});
    expect(await bridge.getViewerIdentity(tenantId, userId)).toEqual({ clientId });
    expect(await bridge.getCommunityExternalId?.(second, id)).toBeUndefined();
    expect(await bridge.getCommunityExternalId?.(tenantId, second)).toBeUndefined();
    expect(await bridge.getCommunityExternalId?.(tenantId, id)).toBe(external);
    expect(await bridge.getCommunityExternalIds?.(tenantId, [id, second])).toEqual(new Map());
    expect(inner.getCommunityExternalIds).not.toHaveBeenCalled();
    expect(await bridge.getCommunityExternalIds?.(tenantId, [second])).toEqual(new Map());
    expect(await bridge.getCommunityExternalIds?.(tenantId, [id])).toEqual(
      new Map([[id, external]]),
    );
    for (const ids of [[external, 'other'], [external + ' '], [external.toUpperCase()], []])
      expect(await bridge.resolveCommunityIds(tenantId, ids)).toEqual(new Map());
    expect(inner.resolveCommunityIds).not.toHaveBeenCalled();
  });
});
