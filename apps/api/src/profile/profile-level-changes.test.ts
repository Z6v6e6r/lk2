import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCupLevelHistorySource } from '@phub/legacy-games-adapter';
import { createLevelChanges } from './profile-level-changes.js';

vi.mock('@phub/legacy-games-adapter', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createCupLevelHistorySource: vi.fn(),
}));

const config = { ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: true, PLAYER_IDENTITY_LINK_ENABLED: true };
const mapping = { id: 'mapping', external_id: '31111111-1111-4111-8111-111111111111' };
const pair = {
  actor_id: 'actor',
  player_id: 'owner',
  actor_identity_id: 'social',
  owner_identity_id: 'otp',
  projection_mapping_id: mapping.id,
  external_id: mapping.external_id,
  phone_e164: 'synthetic',
  issuer: 'issuer',
  provider_tenant_key: 'provider',
  actor_subject: 'actor-subject',
  owner_subject: 'owner-subject',
};
const link = {
  ...pair,
  proof_hash: createHash('sha256')
    .update(
      JSON.stringify([
        'player-identity-v1',
        'tenant',
        pair.actor_id,
        pair.player_id,
        pair.actor_identity_id,
        pair.owner_identity_id,
        pair.projection_mapping_id,
        pair.external_id,
        pair.phone_e164,
        pair.issuer,
        pair.provider_tenant_key,
        pair.actor_subject,
        pair.owner_subject,
      ]),
    )
    .digest('hex'),
};

function fixture(tenantId = 'tenant', actorId = 'actor') {
  const links = vi.fn(() => [link]);
  const claims = vi.fn<() => unknown[]>(() => []);
  const ownerMappings = vi.fn(() => [mapping]);
  const query = vi.fn((sql: string, args?: string[]) => {
    let rows: unknown[] = [];
    if (sql.includes("g.entity_type='viva_player_claim'")) {
      expect(sql).toContain("g.sync_status='synced'");
      expect(sql).toContain('g.sync_error_code is null');
      expect(sql).toContain('identity.player_identity_links');
      expect(args).toEqual([tenantId, actorId]);
      rows = claims();
    } else if (sql.includes('identity.player_identity_links')) {
      expect(sql).toContain('link.revoked_at is null');
      expect(args).toEqual([tenantId, actorId]);
      rows = links();
    } else if (sql.includes('select p.external_id')) {
      expect(args?.[0]).toBe(tenantId);
      if (args?.[1] === 'owner') rows = ownerMappings();
    }
    return Promise.resolve({ rows, rowCount: rows.length });
  });
  const pool = { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool;
  const list = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(createCupLevelHistorySource).mockReturnValue({ list });
  return { pool, query, list, links, ownerMappings, claims };
}

describe('level history for the authenticated player', () => {
  beforeEach(() => vi.resetAllMocks());
  it('uses the verified PADEL owner on both pages and keeps the login as cursor principal', async () => {
    const { pool, list, links, query } = fixture();
    const history = createLevelChanges(config, pool)!;
    for (const cursor of [undefined, 'cursor']) {
      await expect(history.list('tenant', 'actor', cursor)).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
      expect(list).toHaveBeenLastCalledWith(
        'tenant',
        'actor',
        'owner:mapping',
        mapping.external_id,
        cursor,
      );
    }
    expect(links).toHaveBeenCalledTimes(4);
    expect(
      query.mock.calls.filter(([sql]) => sql === 'begin isolation level repeatable read read only'),
    ).toHaveLength(4);
    expect(query.mock.calls.filter(([sql]) => sql === 'commit')).toHaveLength(4);
  });
  it('revalidates the signed Viva player on each history page and discards a revoked read', async () => {
    const { pool, links, claims, list } = fixture();
    links.mockReturnValue([]);
    const signed = {
      actor_identity: pair.actor_identity_id,
      issuer: pair.issuer,
      subject: pair.actor_subject,
      provider_tenant_key: pair.provider_tenant_key,
      mapping: mapping.id,
      player_id: pair.player_id,
      external_id: mapping.external_id,
      external_version:
        'clientId:' +
        createHash('sha256')
          .update(
            JSON.stringify([
              'level-claim-v1',
              'tenant',
              'actor',
              pair.actor_identity_id,
              pair.issuer,
              pair.actor_subject,
              pair.provider_tenant_key,
              mapping.id,
              pair.player_id,
              mapping.external_id,
              'clientId',
            ]),
          )
          .digest('hex'),
    };
    const history = createLevelChanges(config, pool)!;
    claims.mockReturnValueOnce([{ ...signed, subject: 'other' }]);
    await expect(history.list('tenant', 'actor')).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
    claims.mockReturnValueOnce([signed]).mockReturnValueOnce([signed]);
    await expect(history.list('tenant', 'actor')).resolves.toEqual({ items: [], nextCursor: null });
    expect(list).toHaveBeenCalledWith(
      'tenant',
      'actor',
      'owner:mapping',
      mapping.external_id,
      undefined,
    );
    claims.mockReturnValueOnce([signed]).mockReturnValueOnce([]);
    await expect(history.list('tenant', 'actor', 'cursor')).rejects.toThrow('OWNER_CHANGED');
    expect(list).toHaveBeenCalledTimes(2);
  });
  it('does not use a link while disabled', async () => {
    const { pool, links, list } = fixture();
    await expect(
      createLevelChanges({ ...config, PLAYER_IDENTITY_LINK_ENABLED: false }, pool)!.list(
        'tenant',
        'actor',
      ),
    ).resolves.toBeNull();
    expect(links).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });
  it('refuses missing, ambiguous or stale proof and ambiguous owner mappings before calling CUP', async () => {
    const { pool, links, list, ownerMappings } = fixture();
    const history = createLevelChanges(config, pool)!;
    links
      .mockReturnValueOnce([])
      .mockReturnValueOnce([link, link])
      .mockReturnValueOnce([{ ...link, actor_subject: 'changed' }]);
    ownerMappings.mockReturnValueOnce([mapping, mapping]);
    for (let i = 0; i < 4; i++) await expect(history.list('tenant', 'actor')).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
  it.each([
    ['other-tenant', 'actor'],
    ['tenant', 'other-actor'],
  ] as const)(
    'rejects a proof issued for a different tenant or actor (%s, %s)',
    async (tenantId, actorId) => {
      const { pool, links, list } = fixture(tenantId, actorId);
      links.mockReturnValueOnce([{ ...link, actor_id: actorId }]);
      await expect(createLevelChanges(config, pool)!.list(tenantId, actorId)).resolves.toBeNull();
      expect(list).not.toHaveBeenCalled();
    },
  );
  it('discards the result if the link is revoked during the private read', async () => {
    const { pool, links, list } = fixture();
    links.mockReturnValueOnce([link]).mockReturnValueOnce([]);
    await expect(createLevelChanges(config, pool)!.list('tenant', 'actor')).rejects.toThrow(
      'OWNER_CHANGED',
    );
    expect(list).toHaveBeenCalledOnce();
  });
});
