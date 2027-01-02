import { createHash } from 'node:crypto';
import type { FriendArchive } from '@phub/database/profile-friends';
import { readArchivedGames } from '@phub/legacy-games-adapter';
import type { Pool } from 'pg';
import { archiveViewer } from '../bookings/lk1-history.js';

// The private history reader issues opaque player association keys. Discard names, grades
// and photos immediately. Every use revalidates the mappings against the current tenant.
export function createFriendArchive(pool: Pool, onFailure: () => void): FriendArchive {
  type Page = Awaited<ReturnType<FriendArchive>>['matches'];
  const cache = new Map<string, { until: number; page: Page }>();
  let retryAt = 0;
  return async (tenantId, userId, slots, extend) => {
    const matches: Page = new Map();
    const mapping = () => archiveViewer(pool, { tenantId, userId }, slots, true);
    const viewer = await mapping();
    const empty = { owner: '', matches: new Map(), remaining: false };
    if (!viewer || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(viewer.external_id))
      return empty;
    let budget = extend ? 4 : 1;
    let remaining = false;
    for (let offset = 0; offset < slots.length; offset += 32) {
      const batch = slots.slice(offset, offset + 32).map((slot) => {
        const booking = viewer.bookings.get(slot.id);
        return booking ? { ...slot, booking } : slot;
      });
      const key = createHash('sha256')
        .update(JSON.stringify([tenantId, userId, viewer, batch]))
        .digest('hex');
      let cached = cache.get(key);
      if (!cached || cached.until <= Date.now()) {
        if (!budget || Date.now() < retryAt || (!extend && offset > 0)) {
          remaining = true;
          continue;
        }
        budget--;
        try {
          const data = await readArchivedGames({ viewerId: viewer.external_id, slots: batch });
          const page: Page = new Map();
          for (const [id, { card, status }] of data) {
            if (card)
              page.set(id, {
                players: card.players.map((p) => p.photoKey),
                confirmed: status === 'CONFIRMED',
                sets: [...card.sets],
              });
          }
          cached = { page, until: Date.now() + 300000 };
          if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
          cache.set(key, cached);
        } catch {
          retryAt = Date.now() + 30000;
          onFailure();
          remaining = true;
          break;
        }
      }
      for (const [id, score] of cached.page) matches.set(id, score);
    }
    const current = await mapping();
    if (
      current?.id !== viewer.id ||
      current.external_id !== viewer.external_id ||
      slots.some((s) => viewer.bookings.get(s.id) !== current.bookings.get(s.id))
    )
      return empty;
    return { owner: viewer.id, matches, remaining };
  };
}
