import { readArchivedGames } from '@phub/legacy-games-adapter';
import type { ActivityHistoryItem } from '@phub/database';
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLk1HistoryReader } from './lk1-history.js';

vi.mock('@phub/legacy-games-adapter', () => ({ readArchivedGames: vi.fn() }));
const mapping = { external_id: '31111111-1111-4111-8111-111111111111', id: 'mapping' };
const input = {
  tenantId: 'tenant',
  userId: 'viewer',
  items: [
    {
      id: 'row',
      kind: 'GAME',
      status: 'COMPLETED',
      userId: 'viewer',
      startsAt: '2025-01-01T10:00:00Z',
      endsAt: '2025-01-01T11:00:00Z',
      venueName: 'Station',
      details: {},
    } as ActivityHistoryItem,
  ],
};
function harness(...responses: unknown[][]) {
  const query = vi.fn((sql: string) =>
    Promise.resolve({ rows: sql.includes('select p.external_id') ? responses.shift() : [] }),
  );
  const pool = { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool;
  const onFailure = vi.fn();
  return { read: createLk1HistoryReader(pool, onFailure), query, onFailure };
}

describe('LK1 history viewer binding', () => {
  beforeEach(() => vi.resetAllMocks());
  it('limits the lookup to the authenticated tenant and active owner of one synced profile', async () => {
    const { read, query } = harness([mapping], [mapping]);
    const archive = new Map<string, never>();
    vi.mocked(readArchivedGames).mockResolvedValue(archive);
    expect(await read(input)).toBe(archive);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("t.tenant_key='local-padel'"), [
      'tenant',
      'viewer',
    ]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("p.sync_status='synced'"), [
      'tenant',
      'viewer',
    ]);
    expect(readArchivedGames).toHaveBeenCalledWith(
      expect.objectContaining({
        viewerId: mapping.external_id,
        slots: [expect.objectContaining({ id: 'row', key: null })],
      }),
    );
  });
  it('does not contact LK1 with a missing or ambiguous identity', async () => {
    for (const rows of [[], [mapping, mapping], [{ ...mapping, external_id: 'invalid' }]]) {
      expect((await harness(rows).read(input)).size).toBe(0);
    }
    expect(readArchivedGames).not.toHaveBeenCalled();
  });
  it('discards the archive if the viewer link changes during a read', async () => {
    const archive = new Map<string, never>();
    vi.mocked(readArchivedGames).mockResolvedValue(archive);
    expect(await harness([mapping], [{ ...mapping, id: 'other' }]).read(input)).not.toBe(archive);
  });
  it('backs off after failure and never logs the driver error', async () => {
    const { read, onFailure } = harness([mapping], [mapping]);
    vi.mocked(readArchivedGames).mockRejectedValue(new Error('private'));
    expect((await read(input)).size).toBe(0);
    await read(input);
    expect(readArchivedGames).toHaveBeenCalledOnce();
    expect(onFailure.mock.calls).toEqual([[]]);
  });
});
