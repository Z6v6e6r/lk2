import { randomUUID } from 'node:crypto';

import type { WorkerConfig } from '@phub/config';
import { createLegacyGameImportRepository } from '@phub/database';
import type { LegacyGamesMongoAdapter } from '@phub/legacy-games-adapter';
import type { Logger } from 'pino';
import type { Pool } from 'pg';

import { synchronizeLegacyParticipantPhotos } from './legacy-participant-photo-sync.js';
import type { ProfilePhotoObjectStore } from './profile-photo-sync.js';
import { listLegacyHistoryParticipantPhotoAliases } from './viva-home-repository.js';

export interface LegacyGamesRosterSyncCycleResult {
  readonly attempted: number;
  readonly imported: number;
  readonly synced: number;
  readonly bootstrapped: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly skipped: number;
  readonly avatarsStored: number;
  readonly avatarsUnchanged: number;
  readonly avatarsFailed: number;
}

function isoAtOffset(now: Date, days: number): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

/**
 * Imports previously unseen aggregates, then mirrors participants only for migration-owned
 * Games. The repository uses aggregate revisions to quarantine any game touched locally.
 */
export async function runLegacyGamesRosterSyncCycle(input: {
  readonly pool: Pool;
  readonly config: WorkerConfig;
  readonly logger: Logger;
  readonly source: Pick<LegacyGamesMongoAdapter, 'read'> &
    Partial<Pick<LegacyGamesMongoAdapter, 'readParticipantPhotos' | 'readTrustedRosterWindow'>>;
  readonly profilePhotoStore: ProfilePhotoObjectStore;
  readonly now?: Date;
}): Promise<LegacyGamesRosterSyncCycleResult> {
  if (!input.config.LEGACY_GAMES_ROSTER_SYNC_ENABLED) {
    return {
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
    };
  }
  const now = input.now ?? new Date();
  const correlationId = `legacy-games-roster-sync-${randomUUID()}`;
  const window = {
    from: isoAtOffset(now, -input.config.LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS),
    to: isoAtOffset(now, input.config.LEGACY_GAMES_ROSTER_SYNC_LOOKAHEAD_DAYS),
    limit: input.config.LEGACY_GAMES_ROSTER_SYNC_LIMIT,
  };
  const trusted =
    input.config.LEGACY_GAMES_ROSTER_SYNC_SOURCE === 'mongo'
      ? await input.source.readTrustedRosterWindow?.(window)
      : undefined;
  const snapshots = trusted?.snapshots ?? (await input.source.read(window));
  const repository = createLegacyGameImportRepository(
    input.pool,
    input.config.LEGACY_GAME_WRITER_SCOPE,
  );
  const tenantKey = input.config.LEGACY_GAMES_ROSTER_SYNC_TENANT_KEY as string;
  const imported = await repository.importSnapshots({
    tenantKey,
    snapshots,
    ...(trusted ? { trustedCreateAnchors: trusted.createAnchors } : {}),
    ...(trusted?.organizers?.length ? { trustedOrganizers: trusted.organizers } : {}),
    correlationId,
    now,
  });
  const anchorConflicts = imported.conflicts ?? [];
  const conflictingExternalIds = new Set(
    anchorConflicts.map(({ externalId }) => externalId.trim()),
  );
  const sourceIds = (snapshot: (typeof snapshots)[number]) =>
    [snapshot.externalId, ...(snapshot.externalAliases ?? [])].map((id) => id.trim());
  for (const snapshot of snapshots) {
    if (!conflictingExternalIds.has(snapshot.externalId.trim())) continue;
    for (const id of sourceIds(snapshot)) conflictingExternalIds.add(id);
  }
  const canSynchronize = (snapshot: (typeof snapshots)[number]) =>
    !sourceIds(snapshot).some((id) => conflictingExternalIds.has(id));
  const acceptedSnapshots = conflictingExternalIds.size
    ? snapshots.filter(canSynchronize)
    : snapshots;
  const mirrored = await repository.synchronizeParticipants({
    tenantKey,
    snapshots: acceptedSnapshots,
    correlationId,
    now,
  });
  const historicalPhotoSnapshots =
    input.config.LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS >
    input.config.LEGACY_GAMES_ROSTER_SYNC_LOOKBACK_DAYS
      ? await input.source.read({
          from: isoAtOffset(now, -input.config.LEGACY_GAMES_PROFILE_PHOTO_SYNC_LOOKBACK_DAYS),
          to: now.toISOString(),
          limit: 500,
        })
      : [];
  const photoSnapshots = [
    ...new Map(
      [...historicalPhotoSnapshots.filter(canSynchronize), ...acceptedSnapshots].map((snapshot) => [
        snapshot.externalId,
        snapshot,
      ]),
    ).values(),
  ];
  const historyParticipantAliases = await listLegacyHistoryParticipantPhotoAliases({
    pool: input.pool,
    tenantId: imported.tenantId,
  });
  const historyParticipantPhotos = input.source.readParticipantPhotos
    ? await input.source.readParticipantPhotos({
        participantExternalIds: historyParticipantAliases,
      })
    : [];
  const avatarSync = await synchronizeLegacyParticipantPhotos({
    pool: input.pool,
    tenantId: imported.tenantId,
    snapshots: photoSnapshots,
    participants: historyParticipantPhotos,
    config: input.config,
    store: input.profilePhotoStore,
    logger: input.logger,
    correlationId,
    fetchedAt: now.toISOString(),
  });
  const result = {
    attempted: snapshots.length,
    imported: imported.imported.length,
    synced: mirrored.synced.length,
    bootstrapped: mirrored.bootstrapped,
    unchanged: mirrored.unchanged,
    conflicts: mirrored.conflicts + anchorConflicts.length,
    skipped: mirrored.skipped,
    avatarsStored: avatarSync.stored,
    avatarsUnchanged: avatarSync.unchanged,
    avatarsFailed: avatarSync.failed,
  };
  input.logger.info(
    {
      tenantId: mirrored.tenantId,
      correlationId,
      ...result,
      ...(anchorConflicts.length
        ? { createAnchorConflicts: anchorConflicts.map(({ gameId, code }) => ({ gameId, code })) }
        : {}),
    },
    'legacy Games roster synchronization completed',
  );
  return result;
}
