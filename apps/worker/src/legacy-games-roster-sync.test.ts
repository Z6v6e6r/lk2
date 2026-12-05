import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  importSnapshots: vi.fn(),
  synchronizeParticipants: vi.fn(),
  synchronizeLegacyParticipantPhotos: vi.fn(),
  listLegacyHistoryParticipantPhotoAliases: vi.fn(),
}));

vi.mock('@phub/database', () => ({
  createLegacyGameImportRepository: () => ({
    importSnapshots: mocks.importSnapshots,
    synchronizeParticipants: mocks.synchronizeParticipants,
  }),
}));

vi.mock('./legacy-participant-photo-sync.js', () => ({
  synchronizeLegacyParticipantPhotos: mocks.synchronizeLegacyParticipantPhotos,
}));

vi.mock('./viva-home-repository.js', () => ({
  listLegacyHistoryParticipantPhotoAliases: mocks.listLegacyHistoryParticipantPhotoAliases,
}));

import { runLegacyGamesRosterSyncCycle } from './legacy-games-roster-sync.js';

describe('legacy Games roster synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('copies participant photos after the import creates local player mappings', async () => {
    const now = new Date('2026-07-25T09:00:00.000Z');
    const snapshots = [
      {
        externalId: 'legacy-game-1',
        participants: [
          {
            externalId: 'legacy-player-1',
            avatarSourceUrl: 'https://562807.selcdn.ru/smstretching/player-one',
          },
        ],
      },
    ];
    const historicalSnapshots = [
      {
        externalId: 'legacy-history-game-1',
        participants: [
          {
            externalId: 'legacy-history-player-1',
            avatarSourceUrl: 'https://562807.selcdn.ru/smstretching/history-player-one',
          },
        ],
      },
    ];
    mocks.importSnapshots.mockResolvedValue({
      tenantId: '86afbe01-0318-4dd2-bc25-303b7bf0d430',
      imported: ['legacy-game-1'],
    });
    mocks.synchronizeParticipants.mockResolvedValue({
      tenantId: '86afbe01-0318-4dd2-bc25-303b7bf0d430',
      synced: ['legacy-game-1'],
      bootstrapped: 1,
      unchanged: 0,
      conflicts: 0,
      skipped: 0,
    });
    mocks.synchronizeLegacyParticipantPhotos.mockResolvedValue({
      stored: 1,
      unchanged: 0,
      failed: 0,
    });
    mocks.listLegacyHistoryParticipantPhotoAliases.mockResolvedValue(['legacy-history-player-1']);
    const historyParticipantPhotos = [
      {
        externalId: 'canonical-history-player-1',
        externalAliases: ['legacy-history-player-1'],
        avatarSourceUrl: 'https://562807.selcdn.ru/smstretching/history-player-one',
      },
    ];
    const source = {
      read: vi.fn().mockResolvedValueOnce(snapshots).mockResolvedValueOnce(historicalSnapshots),
      readParticipantPhotos: vi.fn().mockResolvedValue(historyParticipantPhotos),
    };
    const logger = { info: vi.fn() };

    await expect(
      runLegacyGamesRosterSyncCycle({
        pool: {} as never,
        config: {
          LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
          LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS: 1,
          LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS: 42,
          LEGACY_GAMES_ROSTER_SYNC_LIMIT: 200,
          LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS: 30,
          LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'local-padel',
        } as never,
        logger: logger as never,
        source,
        profilePhotoStore: {} as never,
        now,
      }),
    ).resolves.toMatchObject({
      attempted: 1,
      imported: 1,
      synced: 1,
      avatarsStored: 1,
      avatarsUnchanged: 0,
      avatarsFailed: 0,
    });

    expect(mocks.synchronizeParticipants).toHaveBeenCalledBefore(
      mocks.synchronizeLegacyParticipantPhotos,
    );
    expect(source.readParticipantPhotos).toHaveBeenCalledWith({
      participantExternalIds: ['legacy-history-player-1'],
    });
    expect(mocks.synchronizeLegacyParticipantPhotos).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: '86afbe01-0318-4dd2-bc25-303b7bf0d430',
        snapshots: [...historicalSnapshots, ...snapshots],
        participants: historyParticipantPhotos,
        fetchedAt: now.toISOString(),
      }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ avatarsStored: 1 }),
      'legacy Games roster synchronization completed',
    );
  });

  it('keeps CREATE anchor conflicts out of the roster and photo snapshot passes', async () => {
    const conflicting = { externalId: 'legacy-game-1', externalAliases: ['legacy-game-alias'] };
    const unrelated = { externalId: 'legacy-game-2' };
    const historicalAlias = { externalId: 'legacy-game-alias' };
    const historicalUnrelated = { externalId: 'legacy-history-game-2' };
    const code = 'LEGACY_GAME_CREATE_ANCHOR_CONFLICT';
    const gameId = 'local-game-1';
    mocks.importSnapshots.mockResolvedValue({
      tenantId: 'fixture-tenant',
      imported: [],
      conflicts: [{ code, gameId, externalId: conflicting.externalId }],
    });
    mocks.synchronizeParticipants.mockResolvedValue({
      tenantId: 'fixture-tenant',
      synced: [],
      bootstrapped: 0,
      unchanged: 1,
      conflicts: 0,
      skipped: 0,
    });
    mocks.synchronizeLegacyParticipantPhotos.mockResolvedValue({
      stored: 0,
      unchanged: 0,
      failed: 0,
    });
    mocks.listLegacyHistoryParticipantPhotoAliases.mockResolvedValue([]);
    const source = {
      readTrustedRosterWindow: vi.fn().mockResolvedValue({
        snapshots: [conflicting, unrelated],
        createAnchors: [{ externalId: conflicting.externalId }],
      }),
      read: vi.fn().mockResolvedValue([historicalAlias, historicalUnrelated]),
    };
    const logger = { info: vi.fn() };
    await expect(
      runLegacyGamesRosterSyncCycle({
        pool: {} as never,
        config: {
          LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
          LEGACY_GAMES_ROSTER_SYNC_SOURCE: 'mongo',
          LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS: 1,
          LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS: 42,
          LEGACY_GAMES_ROSTER_SYNC_LIMIT: 200,
          LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS: 30,
          LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'fixture-tenant',
        } as never,
        logger: logger as never,
        source,
        profilePhotoStore: {} as never,
        now: new Date('2026-07-25T09:00:00.000Z'),
      }),
    ).resolves.toMatchObject({ attempted: 2, conflicts: 1, unchanged: 1, skipped: 0 });
    expect(mocks.synchronizeParticipants).toHaveBeenCalledWith(
      expect.objectContaining({ snapshots: [unrelated] }),
    );
    expect(mocks.synchronizeLegacyParticipantPhotos).toHaveBeenCalledWith(
      expect.objectContaining({ snapshots: [historicalUnrelated, unrelated] }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ createAnchorConflicts: [{ code, gameId }] }),
      'legacy Games roster synchronization completed',
    );
  });

  it.each(['mongo', 'public'] as const)(
    'uses private CREATE and organizer observations only for %s source',
    async (kind) => {
      const snapshots = [{ externalId: 'legacy-game', participants: [] }];
      const createAnchors = [{ externalId: 'legacy-game', ratingNumeric: 4 }];
      const organizers = [
        {
          externalId: 'legacy-game',
          externalVersion: 'a'.repeat(64),
          providerTenantKey: 'fixture-viva',
          organizerClientId: 'fixture-organizer',
        },
      ];
      mocks.importSnapshots.mockResolvedValue({ tenantId: 'fixture-tenant', imported: [] });
      mocks.synchronizeParticipants.mockResolvedValue({
        synced: [],
        bootstrapped: 0,
        unchanged: 0,
        conflicts: 0,
        skipped: 0,
      });
      mocks.synchronizeLegacyParticipantPhotos.mockResolvedValue({
        stored: 0,
        unchanged: 0,
        failed: 0,
      });
      mocks.listLegacyHistoryParticipantPhotoAliases.mockResolvedValue([]);
      const source = {
        read: vi.fn().mockResolvedValue(snapshots),
        readTrustedRosterWindow: vi
          .fn()
          .mockResolvedValue({ snapshots, createAnchors, organizers }),
      };
      await runLegacyGamesRosterSyncCycle({
        pool: {} as never,
        config: {
          LEGACY_GAMES_ROSTER_SYNC_ENABLED: true,
          LEGACY_GAMES_ROSTER_SYNC_SOURCE: kind,
          LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS: 1,
          LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS: 42,
          LEGACY_GAMES_ROSTER_SYNC_LIMIT: 200,
          LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS: 1,
          LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY: 'fixture-tenant',
        } as never,
        logger: { info: vi.fn() } as never,
        source,
        profilePhotoStore: {} as never,
      });
      const importInput: unknown = mocks.importSnapshots.mock.calls[0]?.[0];
      expect(importInput).toMatchObject({ snapshots });
      if (kind === 'mongo') {
        expect(source.readTrustedRosterWindow).toHaveBeenCalledOnce();
        expect(source.read).not.toHaveBeenCalled();
        expect(importInput).toMatchObject({
          trustedCreateAnchors: createAnchors,
          trustedOrganizers: organizers,
        });
      } else {
        expect(source.readTrustedRosterWindow).not.toHaveBeenCalled();
        expect(source.read).toHaveBeenCalledOnce();
        expect(importInput).not.toHaveProperty('trustedCreateAnchors');
        expect(importInput).not.toHaveProperty('trustedOrganizers');
      }
      expect(mocks.synchronizeParticipants.mock.calls[0]?.[0]).not.toHaveProperty(
        'trustedCreateAnchors',
      );
      expect(mocks.synchronizeParticipants.mock.calls[0]?.[0]).not.toHaveProperty(
        'trustedOrganizers',
      );
    },
  );

  it('does no source or storage work when the roster bridge is disabled', async () => {
    const source = { read: vi.fn() };

    await expect(
      runLegacyGamesRosterSyncCycle({
        pool: {} as never,
        config: { LEGACY_GAMES_ROSTER_SYNC_ENABLED: false } as never,
        logger: {} as never,
        source,
        profilePhotoStore: {} as never,
      }),
    ).resolves.toEqual({
      attempted: 0,
      imported: 0,
      synced: 0,
      bootstrapped: 0,
      unchanged: 0,
      conflicts: 0,
      skipped: 0,
      avatarsStored: 0,
      avatarsUnchanged: 0,
      avatarsFailed: 0,
    });

    expect(source.read).not.toHaveBeenCalled();
    expect(mocks.listLegacyHistoryParticipantPhotoAliases).not.toHaveBeenCalled();
    expect(mocks.synchronizeLegacyParticipantPhotos).not.toHaveBeenCalled();
  });
});
