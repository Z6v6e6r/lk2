import { describe, expect, it, vi } from 'vitest';

import { createStationSupportRepository } from './station-support-repository.js';

const tenantId = '86afbe01-0318-4dd2-bc25-303b7bf0d430';
const userId = '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca';
const stationId = '9b993668-ff54-4cce-8dfd-cad84c4a06fa';

function poolWith(handler: (text: string, values: readonly unknown[]) => unknown) {
  const query = vi.fn((text: string, values: readonly unknown[] = []) => {
    if (
      text === 'begin' ||
      text === 'commit' ||
      text === 'rollback' ||
      text.includes("set_config('app.tenant_id'")
    ) {
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    return Promise.resolve(handler(text, values));
  });
  return { pool: { connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) }, query };
}

describe('station support bindings', () => {
  it('reads the provider and verified phones for the authenticated user in one tenant transaction', async () => {
    const { pool, query } = poolWith((text) => {
      expect(text).toContain('integration.external_entity_map');
      expect(text).toContain("e.external_system = 'VIVA'");
      expect(text).toContain("e.entity_type = 'legacy_viewer_phone'");
      return {
        rows: [{ phone_e164: '+79990000002', provider_phone_e164: '+79990000001' }],
        rowCount: 1,
      };
    });

    const identity = await createStationSupportRepository(pool as never).readViewerIdentity({
      tenantId,
      userId,
    });
    expect(identity).toEqual({
      providerPhoneE164: '+79990000001',
      verifiedPhoneE164: '+79990000002',
    });
    const parameterised = query.mock.calls.find(([text]) =>
      text.includes('profile.user_summaries'),
    );
    expect(parameterised?.[1]).toEqual([tenantId, userId]);
  });

  it('fails closed with null phones when the user has neither link', async () => {
    const { pool } = poolWith(() => ({ rows: [], rowCount: 0 }));
    await expect(
      createStationSupportRepository(pool as never).readViewerIdentity({ tenantId, userId }),
    ).resolves.toEqual({ providerPhoneE164: null, verifiedPhoneE164: null });
  });

  it('fails closed for missing or ambiguous bindings, even when game aliases exist', async () => {
    for (const rows of [[], [{ external_id: 'Piter' }, { external_id: 'Yasenevo' }]]) {
      const { pool, query } = poolWith(() => ({ rows, rowCount: rows.length }));
      await expect(
        createStationSupportRepository(pool as never).readLegacyStationExternalId({
          tenantId,
          stationId,
        }),
      ).resolves.toBeNull();
      const reads = query.mock.calls.filter(([sql]) => sql.includes('external_entity_map'));
      expect(reads).toHaveLength(1);
      expect(reads[0]?.[0]).not.toContain('game_station');
      expect(reads[0]?.[1]).toEqual([tenantId, stationId]);
    }
  });

  it('maps provider station keys back to PadlHub stations without querying for an empty set', async () => {
    const { pool } = poolWith((_text, values) => {
      expect(values[1]).toEqual(['Yasenevo']);
      return { rows: [{ external_id: 'Yasenevo', internal_id: stationId }], rowCount: 1 };
    });
    const repository = createStationSupportRepository(pool as never);
    await expect(
      repository.readStationIdsByLegacyExternalIds({ tenantId, externalIds: ['Yasenevo'] }),
    ).resolves.toEqual(new Map([['Yasenevo', stationId]]));

    const empty = poolWith(() => {
      throw new Error('must not query');
    });
    await expect(
      createStationSupportRepository(empty.pool as never).readStationIdsByLegacyExternalIds({
        tenantId,
        externalIds: [],
      }),
    ).resolves.toEqual(new Map());
    expect(empty.query).not.toHaveBeenCalled();
  });
});

describe('dedicated CUP directory', () => {
  it('uses only the tenant-scoped CUP directory in both directions', async () => {
    const { pool, query } = poolWith((sql, values) => {
      expect(values[0]).toBe(tenantId);
      expect(sql).toContain(
        "tenant_id = $1 and external_system = 'CUP' and entity_type = 'support_station'",
      );
      expect(sql).toContain("sync_status = 'synced' and sync_error_code is null");
      expect(sql).not.toContain('game_station');
      return { rows: [{ external_id: 'novatorskaya', internal_id: stationId }], rowCount: 1 };
    });
    const repo = createStationSupportRepository(pool as never);
    const key = await repo.readLegacyStationExternalId({ tenantId, stationId });
    expect(key).toBe('novatorskaya');
    const mapped = await repo.readStationIdsByLegacyExternalIds({
      tenantId,
      externalIds: [key ?? ''],
    });
    expect(mapped.get('novatorskaya')).toBe(stationId);
    expect(query.mock.calls.filter(([sql]) => sql.includes('support_station'))).toHaveLength(2);
  });
});
