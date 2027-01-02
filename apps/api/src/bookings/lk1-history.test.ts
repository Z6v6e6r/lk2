import { createFriendArchive } from '../profile/friend-archive.js';
import { createLevelChanges } from '../profile/profile-level-changes.js';
import { createCupLevelHistorySource, readArchivedGames } from '@phub/legacy-games-adapter';
import type { ActivityHistoryItem } from '@phub/database';
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLk1HistoryReader } from './lk1-history.js';

vi.mock('@phub/legacy-games-adapter', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readArchivedGames: vi.fn(),
  createCupLevelHistorySource: vi.fn(),
}));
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
    Promise.resolve({
      rows:
        sql.includes('select p.external_id') ||
        sql.includes('photo_key') ||
        sql.includes('booking_key')
          ? responses.shift()
          : [],
    }),
  );
  const pool = { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool;
  const onFailure = vi.fn();
  return { pool, read: createLk1HistoryReader(pool, onFailure), query, onFailure };
}

describe('LK1 history viewer binding', () => {
  beforeEach(() => vi.resetAllMocks());
  it('requires a full owner mapping before reading or reusing archived friend results', async () => {
    const levelOnly = { ...mapping, external_version: 'level-only-v1' };
    const { pool, onFailure } = harness([levelOnly], [mapping], [mapping], [levelOnly]);
    const read = createFriendArchive(pool, onFailure);
    const slots = [{ id: 'one', key: null, start: 1, end: 2, venue: 'Club', gameId: null }];
    vi.mocked(readArchivedGames).mockResolvedValue(new Map());
    expect((await read('tenant', 'viewer', slots, false)).owner).toBe('');
    expect(readArchivedGames).not.toHaveBeenCalled();
    expect((await read('tenant', 'viewer', slots, false)).owner).toBe(mapping.id);
    expect((await read('tenant', 'viewer', slots, false)).owner).toBe('');
    expect(readArchivedGames).toHaveBeenCalledOnce();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('checks canonical ownership before and after the private rating read', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(createCupLevelHistorySource).mockReturnValue({ list });
    const config = {
      ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: true,
      PLAYER_IDENTITY_LINK_ENABLED: true,
    };
    expect(
      createLevelChanges(
        { ...config, ACTIVITY_HISTORY_LK1_RESULTS_ENABLED: false },
        harness().pool,
      ),
    ).toBeUndefined();
    await expect(
      createLevelChanges(config, harness([]).pool)!.list('tenant', 'viewer'),
    ).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
    await expect(
      createLevelChanges(config, harness([mapping], [{ ...mapping, id: 'relinked' }]).pool)!.list(
        'tenant',
        'viewer',
      ),
    ).rejects.toThrow('OWNER_CHANGED');
    await expect(
      createLevelChanges(config, harness([mapping], [mapping]).pool)!.list(
        'tenant',
        'viewer',
        'cursor',
      ),
    ).resolves.toEqual({ items: [], nextCursor: null });
    expect(list).toHaveBeenLastCalledWith(
      'tenant',
      'viewer',
      mapping.id,
      mapping.external_id,
      'cursor',
    );
  });
  it('limits the lookup to the authenticated tenant and active owner of one synced profile', async () => {
    const { read, query } = harness([mapping], [mapping]);
    const archive = new Map<string, never>();
    vi.mocked(readArchivedGames).mockResolvedValue(archive);
    expect(await read(input)).toEqual(archive);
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
  it('binds booking hints to the authenticated projection and drops stale links', async () => {
    const key = 'a'.repeat(64);
    const booking = 'b'.repeat(64);
    const page = { ...input, items: [{ ...input.items[0]!, details: { occurrenceKey: key } }] };
    const hint = [{ id: 'row', booking_key: booking }];
    const archive = new Map([['row', { status: 'PENDING_REVIEW' as const, result: '6:3' }]]);
    vi.mocked(readArchivedGames).mockResolvedValue(archive);
    const { read, query } = harness([mapping], hint, [mapping], hint);
    const scores = await read(page);
    expect(scores).toEqual(archive);
    expect(JSON.stringify([...scores])).not.toContain(booking);
    expect(readArchivedGames).toHaveBeenCalledWith({
      viewerId: mapping.external_id,
      slots: [expect.objectContaining({ key, booking })],
    });
    const sql = query.mock.calls.find(([text]) => text.includes('booking_key'))?.[0];
    for (const clause of [
      'm.id=h.source_mapping_id',
      'm.internal_id=h.id',
      'h.tenant_id=$1',
      'h.user_id=$2',
      "m.entity_type='booking_history'",
      "m.sync_status='synced'",
      "h.details->>'occurrenceKey'=s.key",
      'hs.source_revision',
    ])
      expect(sql).toContain(clause);
    expect((await harness([mapping], hint, [mapping], []).read(page)).size).toBe(0);
    expect(
      (
        await harness(
          [mapping],
          hint,
          [mapping],
          [{ id: 'row', booking_key: 'c'.repeat(64) }],
        ).read(page)
      ).size,
    ).toBe(0);
  });
  it('discards the archive if the viewer link changes during a read', async () => {
    const archive = new Map([['row', { status: 'CONFIRMED' as const, result: '6:4' }]]);
    vi.mocked(readArchivedGames).mockResolvedValue(archive);
    expect((await harness([mapping], [{ ...mapping, id: 'other' }]).read(input)).size).toBe(0);
  });
  it.each(['CONFIRMED', 'PENDING_REVIEW'] as const)(
    'resolves tenant photos without matching keys (%s)',
    async (status) => {
      const tenantId = 'a8df730b-6a67-41a5-8772-48bca84f73bc';
      const delivery = 'e56e59bc-5dc0-4dd4-b121-9e5e00fc52ea';
      const players = ['Анна', 'Ирина', 'Вера', 'Мария'].map((displayName, i) => ({
        displayName,
        photoKey: 'private' + i,
        levelValue: 3.3,
      }));
      vi.mocked(readArchivedGames).mockResolvedValue(
        new Map([
          [
            'row',
            {
              result: '1:6',
              status,
              card: {
                kind: 'RATING',
                viewerSlot: 2,
                players,
                sets: [{ teamA: 1, teamB: 6, slots: [0, 1, 2, 3] }],
              },
            },
          ],
        ]),
      );
      const { read, query } = harness(
        [mapping],
        [{ photo_key: 'private0', delivery_id: delivery }],
        [mapping],
      );
      const value = (await read({ ...input, tenantId })).get('row');
      expect(value?.card?.viewerSlot).toBe(status === 'CONFIRMED' ? 2 : undefined);
      expect(value?.card?.players[0]).toEqual({
        displayName: 'Анна',
        level: 'C',
        levelValue: 3.3,
        avatarUrl: `/public/api/v1/media/profile-photos/${tenantId}/${delivery}`,
      });
      expect(value?.card?.players[1]?.avatarUrl).toBeNull();
      expect(JSON.stringify(value)).not.toContain('private');
      expect(query).toHaveBeenCalledWith(expect.stringContaining('p.tenant_id=$1'), [
        tenantId,
        players.map((p) => p.photoKey),
      ]);
      expect((await harness([mapping], [], []).read(input)).size).toBe(0);
    },
  );
  it('backs off after failure and never logs the driver error', async () => {
    const { read, onFailure } = harness([mapping], [mapping]);
    vi.mocked(readArchivedGames).mockRejectedValue(new Error('private'));
    expect((await read(input)).size).toBe(0);
    await read(input);
    expect(readArchivedGames).toHaveBeenCalledOnce();
    expect(onFailure.mock.calls).toEqual([[]]);
  });
});
