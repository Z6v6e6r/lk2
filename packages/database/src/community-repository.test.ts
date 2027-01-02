import { describe, expect, it, vi } from 'vitest';

import {
  createCommunityLegacyBridgeRepository,
  createLocalCommunityDirectoryRepository,
} from './community-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';

function poolWithQueries(
  handler: (text: string, values: readonly unknown[]) => { rows: readonly unknown[] },
) {
  const query = vi.fn((text: string, values: readonly unknown[] = []) => {
    if (text === 'begin' || text === 'commit' || text === 'rollback') {
      return Promise.resolve({ rows: [] });
    }
    if (text.includes("set_config('app.tenant_id'")) return Promise.resolve({ rows: [] });
    return Promise.resolve(handler(text, values));
  });
  const release = vi.fn();
  const pool = { connect: vi.fn().mockResolvedValue({ query, release }) };
  return { pool: pool as never, query, release };
}

describe('community repositories', () => {
  it.each([0, 1, 2])(
    'requires exactly one existing tenant/public community mapping (%i rows)',
    async (count) => {
      const { pool, query } = poolWithQueries((sql, values) => {
        expect(sql).toContain("external_system = 'LK_LEGACY'");
        expect(sql).toContain("entity_type = 'community'");
        expect(sql).toContain('tenant_id = $1');
        expect(sql).toContain('internal_id = $2::uuid');
        expect(sql).toContain('limit 2');
        expect(values).toEqual([tenantId, userId]);
        return {
          rows: Array.from({ length: count }, (_, index) => ({
            external_id: `private-${index}`,
            internal_id: userId,
          })),
        };
      });
      expect(
        await createCommunityLegacyBridgeRepository(pool).getCommunityExternalId?.(
          tenantId,
          userId,
        ),
      ).toBe(count === 1 ? 'private-0' : undefined);
      expect(query.mock.calls.some(([sql]) => /insert|update|delete/i.test(sql))).toBe(false);
    },
  );

  it('resolves legacy viewer identity only inside a tenant transaction', async () => {
    const { pool, query, release } = poolWithQueries((text, values) => {
      if (text.includes('from identity.users')) {
        expect(values).toEqual([tenantId, userId]);
        return { rows: [{ phone_e164: '+79990000001', client_id: 'viva-profile-1' }] };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool).getViewerIdentity(tenantId, userId),
    ).resolves.toEqual({ phoneE164: '+79990000001', clientId: 'viva-profile-1' });
    expect(query).toHaveBeenCalledWith("select set_config('app.tenant_id', $1, true)", [tenantId]);
    expect(release).toHaveBeenCalledOnce();
  });

  it('falls back to the provider-asserted legacy viewer phone when PadlHub has no verified one', async () => {
    const { pool } = poolWithQueries((text) => {
      if (text.includes('from identity.users')) {
        return {
          rows: [{ phone_e164: null, provider_phone_e164: '+79104303190', client_id: null }],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool).getViewerIdentity(tenantId, userId),
    ).resolves.toEqual({ phoneE164: '+79104303190' });
  });

  it('prefers the verified phone-login value over the provider link', async () => {
    const { pool } = poolWithQueries((text) => {
      if (text.includes('from identity.users')) {
        return {
          rows: [
            { phone_e164: '+79990000001', provider_phone_e164: '+79104303190', client_id: null },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool).getViewerIdentity(tenantId, userId),
    ).resolves.toEqual({ phoneE164: '+79990000001' });
  });

  it('deduplicates legacy IDs and returns only their PadlHub UUID mapping', async () => {
    const { pool } = poolWithQueries((text, values) => {
      if (text.includes('insert into integration.external_entity_map')) {
        expect(values).toEqual([tenantId, ['legacy-one', 'legacy-two']]);
        return {
          rows: [
            {
              external_id: 'legacy-one',
              internal_id: '11111111-1111-4111-8111-111111111111',
            },
            {
              external_id: 'legacy-two',
              internal_id: '22222222-2222-4222-8222-222222222222',
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    const mapping = await createCommunityLegacyBridgeRepository(pool).resolveCommunityIds(
      tenantId,
      ['legacy-one', ' legacy-two ', 'legacy-one'],
    );
    expect([...mapping]).toEqual([
      ['legacy-one', '11111111-1111-4111-8111-111111111111'],
      ['legacy-two', '22222222-2222-4222-8222-222222222222'],
    ]);
  });

  it('reverse maps a PadlHub community UUID only inside the same tenant and legacy source', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    const { pool } = poolWithQueries((text, values) => {
      if (text.includes('from integration.external_entity_map')) {
        expect(values).toEqual([tenantId, communityId]);
        expect(text).toContain("external_system = 'LK_LEGACY'");
        expect(text).toContain("entity_type = 'community'");
        return { rows: [{ external_id: 'legacy-community-1', internal_id: communityId }] };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool).getCommunityExternalId?.(tenantId, communityId),
    ).resolves.toBe('legacy-community-1');
  });

  it('reads only stable PadlHub delivery URLs for copied community logos', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    const { pool } = poolWithQueries((text, values) => {
      if (text.includes('from integration.community_logo_sync')) {
        expect(values).toEqual([tenantId, [communityId]]);
        return {
          rows: [
            {
              community_id: communityId,
              object_key: `community-logos/${tenantId}/${communityId}/${'a'.repeat(64)}.webp`,
              delivery_url: 'https://media.padlhub.test/community.webp?sig=legacy',
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool, {
        stableLogoDeliveryEnabled: true,
      }).getCommunityLogoUrls?.(tenantId, [communityId]),
    ).resolves.toEqual(
      new Map([[communityId, `/public/api/v1/media/community-logos/${tenantId}/${communityId}`]]),
    );
  });

  it('keeps signed community-logo delivery while the stable flag is disabled', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    const signedUrl = 'https://media.padlhub.test/community.webp?sig=legacy';
    const { pool } = poolWithQueries((text) => {
      if (text.includes('from integration.community_logo_sync')) {
        return {
          rows: [
            {
              community_id: communityId,
              object_key: `community-logos/${tenantId}/${communityId}/${'a'.repeat(64)}.webp`,
              delivery_url: signedUrl,
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createCommunityLegacyBridgeRepository(pool).getCommunityLogoUrls?.(tenantId, [communityId]),
    ).resolves.toEqual(new Map([[communityId, signedUrl]]));
  });

  it('reads active local memberships without exposing storage or external identifiers', async () => {
    const { pool } = poolWithQueries((text, values) => {
      if (text.includes('from communities.memberships')) {
        expect(values).toEqual([tenantId, userId, 21, null, null, null]);
        return {
          rows: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              title: 'Локальное сообщество',
              is_verified: true,
              logo_object_key: null,
              logo_delivery_url: null,
              ranking_position: 4,
              total_count: 1,
              pinned: true,
              sort_at: new Date('2026-07-17T10:00:00.000Z'),
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });

    await expect(
      createLocalCommunityDirectoryRepository(pool).listMemberships({
        tenantId,
        userId,
        correlationId: 'community-local-test',
        limit: 20,
      }),
    ).resolves.toEqual({
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Локальное сообщество',
          logoUrl: null,
          isVerified: true,
          unreadChatCount: 0,
          memberRank: 4,
          pinned: true,
          sortAt: '2026-07-17T10:00:00.000Z',
        },
      ],
      totalCount: 1,
      hasMore: false,
    });
  });

  it('only infers zero leagues from an empty first page, never from a continuation', async () => {
    const { pool } = poolWithQueries((sql) => {
      expect(sql).toContain('m.tenant_id = $1');
      expect(sql).toContain('m.user_id = $2');
      return { rows: [] };
    });
    const repo = createLocalCommunityDirectoryRepository(pool);
    const input = { tenantId, userId, correlationId: 'empty-directory', limit: 20 };
    await expect(repo.listMemberships(input)).resolves.toEqual({
      items: [],
      hasMore: false,
      totalCount: 0,
      leagueCount: 0,
    });
    await expect(
      repo.listMemberships({
        ...input,
        after: { id: userId, pinned: false, sortAt: '2026-07-17T10:00:00.000Z' },
      }),
    ).resolves.toEqual({ items: [], hasMore: false });
  });

  it('publishes a stable local logo only when the rollout flag is enabled', async () => {
    const communityId = '11111111-1111-4111-8111-111111111111';
    const signedUrl = 'https://media.padlhub.test/community.webp?sig=legacy';
    const { pool } = poolWithQueries((text) => {
      if (text.includes('from communities.memberships')) {
        return {
          rows: [
            {
              id: communityId,
              title: 'Локальное сообщество',
              is_verified: true,
              logo_object_key: `community-logos/${tenantId}/${communityId}/${'a'.repeat(64)}.webp`,
              logo_delivery_url: signedUrl,
              ranking_position: null,
              pinned: false,
              sort_at: new Date('2026-07-17T10:00:00.000Z'),
            },
          ],
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    });
    const request = {
      tenantId,
      userId,
      correlationId: 'community-local-logo-test',
      limit: 20,
    };

    const signed = await createLocalCommunityDirectoryRepository(pool).listMemberships(request);
    const stable = await createLocalCommunityDirectoryRepository(pool, {
      stableLogoDeliveryEnabled: true,
    }).listMemberships(request);

    expect(signed.items[0]?.logoUrl).toBe(signedUrl);
    expect(stable.items[0]?.logoUrl).toBe(
      `/public/api/v1/media/community-logos/${tenantId}/${communityId}`,
    );
  });
});

describe('read-only station stream batch mappings', () => {
  it('uses one bounded tenant SELECT without alias insertion', async () => {
    const ids = [userId, '11111111-1111-4111-8111-111111111111'];
    const { pool, query } = poolWithQueries((sql, values) => {
      expect(sql).toContain('tenant_id = $1');
      expect(sql).toContain('any($2::uuid[])');
      expect(sql).toContain('limit 51');
      expect(sql).toContain("external_system = 'LK_LEGACY'");
      expect(sql).toContain("entity_type = 'community'");
      expect(values).toEqual([tenantId, ids]);
      return {
        rows: ids.map((id, index) => ({ internal_id: id, external_id: `private-${index}` })),
      };
    });
    const result = await createCommunityLegacyBridgeRepository(pool).getCommunityExternalIds!(
      tenantId,
      ids,
    );
    expect([...result]).toEqual(ids.map((id, index) => [id, `private-${index}`]));
    expect(query.mock.calls.filter(([sql]) => sql.includes('external_entity_map'))).toHaveLength(1);
    expect(query.mock.calls.some(([sql]) => /insert|update|delete/i.test(sql))).toBe(false);
  });
  it.each(['missing', 'aliases', 'reverse collision', 'foreign'] as const)(
    'rejects %s without partial mapping',
    async (mode) => {
      const ids = [userId, '11111111-1111-4111-8111-111111111111'];
      let rows = ids.map((id, index) => ({ internal_id: id, external_id: `private-${index}` }));
      if (mode === 'missing') rows = rows.slice(0, 1);
      if (mode === 'aliases') rows = [rows[0]!, { ...rows[0]!, external_id: 'other' }];
      if (mode === 'reverse collision') rows[1]!.external_id = rows[0]!.external_id;
      if (mode === 'foreign') rows[1]!.internal_id = tenantId;
      const { pool } = poolWithQueries(() => ({ rows }));
      expect(
        (await createCommunityLegacyBridgeRepository(pool).getCommunityExternalIds!(tenantId, ids))
          .size,
      ).toBe(0);
    },
  );
  it('rejects unbounded duplicate or malformed input before acquiring a connection', async () => {
    const { pool, query } = poolWithQueries(() => {
      throw new Error('must not read');
    });
    for (const ids of [
      [],
      [userId, userId],
      Array.from({ length: 51 }, () => userId),
      ['not-uuid'],
    ])
      await expect(
        createCommunityLegacyBridgeRepository(pool).getCommunityExternalIds!(tenantId, ids),
      ).rejects.toThrow('COMMUNITY_MAPPING_INVALID');
    expect(query).not.toHaveBeenCalled();
  });
});

it('retains the unique LK1 history link alongside a local-only community, excluding global aliases', async () => {
  const ids = [userId, '11111111-1111-4111-8111-111111111111'];
  const { pool } = poolWithQueries((sql, values) => {
    expect(values).toEqual([tenantId, ids]);
    expect(sql).toContain('m.tenant_id = $1 and m.internal_id = any($2::uuid[])');
    expect(sql).toContain('other.tenant_id = m.tenant_id');
    expect(sql).toContain('other.internal_id = m.internal_id or other.external_id = m.external_id');
    expect(sql).toContain('not exists');
    expect(sql).toContain('limit 50');
    return { rows: [{ internal_id: userId, external_id: 'one' }] };
  });
  const reader = createCommunityLegacyBridgeRepository(pool, { leagueHistory: true });
  expect(await reader.getCommunityExternalIds!(tenantId, ids)).toEqual(new Map([[userId, 'one']]));
});
