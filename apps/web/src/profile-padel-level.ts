import type { PlayerLevelState, UserProfile } from '@phub/api-sdk';
import { padelGradeForScore } from '@phub/domain';

/** Selects only a verified PADEL projection for the signed-in player. */
export function confirmedPadelProfileLevel(
  state: PlayerLevelState,
  viewerId: string,
): NonNullable<UserProfile['level']> | null {
  const level = state?.currentLevel;
  const score = level?.numericValue;
  // MIGRATED and VIVA can describe historical provenance of a confirmed CUP delivery.
  if (
    state?.sportCode !== 'PADEL' ||
    state.projectionStatus !== 'PROJECTED' ||
    level?.playerId !== viewerId ||
    level.sportCode !== 'PADEL' ||
    !['MANUAL', 'CALCULATED', 'MIGRATED', 'VIVA'].includes(level.source) ||
    typeof score !== 'number' ||
    !Number.isFinite(score) ||
    score < 1 ||
    score > 7 ||
    level.code !== padelGradeForScore(score)
  ) {
    return null;
  }
  return { label: level.code, value: score, assessmentRequired: false };
}

const deliveryIntervalMs = 5 * 60_000;

// Poll only the authenticated LK2 read model. A pending result can outlast
// one pull cycle. Serialize requests and discard responses after a session change.
export function watchOwnPadelLevel(
  read: () => Promise<PlayerLevelState>,
  viewerId: string,
  publish: (level: UserProfile['level'] | null, pending: boolean) => void,
): () => void {
  let active = true;
  let reading = false;
  let timer: number | undefined;
  let misses = 0;
  const refresh = async () => {
    if (!active || reading || document.hidden) return;
    reading = true;
    window.clearTimeout(timer);
    let level: UserProfile['level'] | null = null;
    let pending = false;
    try {
      const state = await read();
      level = confirmedPadelProfileLevel(state, viewerId);
      pending = state.projectionStatus === 'PENDING';
    } catch {
      // A failed read cannot establish that an earlier proof is still valid.
    }
    reading = false;
    if (!active) return;
    publish(level, pending);
    // Cover the first five-minute pull, then back off for unrated players.
    if (level) misses = 0;
    const delay =
      level || misses >= 8 ? deliveryIntervalMs : Math.min(5_500 * 2 ** misses++, 60_000);
    timer = window.setTimeout(() => void refresh(), delay);
  };
  const onVisibilityChange = () => {
    if (document.hidden) window.clearTimeout(timer);
    else void refresh();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  void refresh();
  return () => {
    active = false;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
