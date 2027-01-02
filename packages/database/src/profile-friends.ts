import type { Pool } from 'pg';
import { friendAction, gameChoices } from './friend-actions.js';
import { readDirectory, type FriendArchive } from './friend-directory.js';
import {
  createProfileFriendshipRepository,
  type ProfileFriendshipRepository,
} from './profile-friendship-repository.js';

export type { FriendArchive } from './friend-directory.js';

// The API needs game eligibility and archive readers. Keep their imports out of the
// shared database entry point used by the frozen migration tooling and by workers.
export function createProfileFriendsRepository(
  pool: Pool,
  archive?: FriendArchive,
): Required<ProfileFriendshipRepository> {
  return {
    ...createProfileFriendshipRepository(pool),
    directory: (tenant, viewer, q, extended) =>
      readDirectory(pool, tenant, viewer, q, extended, archive),
    gamesForFriend: (tenant, viewer, peer) => gameChoices(pool, tenant, viewer, peer),
    act: (cmd) => friendAction(pool, cmd),
  };
}
