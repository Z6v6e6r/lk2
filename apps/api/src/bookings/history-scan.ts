import { createHash, randomUUID } from 'node:crypto';
import type { ActivityHistorySyncState, HistoryAdminTarget } from '@phub/database';
import type { VivaAdminHistoryPage } from '@phub/viva-adapter';

const size = 50;
export const restartCode = 'HISTORY_SCAN_CHANGED';
const hash = (key: string) => createHash('sha256').update(key).digest('base64url').slice(0, 22);

interface Window {
  page: number;
  size: number;
}
interface Checkpoint {
  owner: string;
  generation: string;
  total: number;
  // Only opaque booking digests live in integration state. No provider IDs in the DTO.
  auditPage?: number;
  auditDue?: boolean;
  seen?: string[];
  lastTime?: number;
  seams?: number[];
  next?: Window;
}

export interface AdminProgress {
  target: HistoryAdminTarget;
  expectedRevision: string | null;
  revision: string;
  generation: string;
  next?: Window;
  exhaustive: boolean;
}

function changed(): never {
  throw new Error(restartCode);
}

// Offset pagination is unstable for bookings starting at the same instant. Re-read a
// differently aligned window across the seam, not the same two truncated groups.
function overlap(offset: number): Window {
  let best = { page: 0, size: 49 };
  let margin = 0;
  for (let width = 49; width >= 25; width--) {
    const gap = Math.min(offset % width, width - (offset % width));
    if (gap > margin && Math.floor(offset / width) <= 1000) {
      margin = gap;
      best = { page: Math.floor(offset / width), size: width };
    }
  }
  if (!margin) changed();
  return best;
}

export function historyScan(target: HistoryAdminTarget, state: ActivityHistorySyncState) {
  const owner = createHash('sha256')
    .update(target.providerTenantKey + ':' + target.providerClientId)
    .digest('hex');
  const old =
    state.sourceRevision?.startsWith('admin1:') &&
    state.lastErrorCode !== restartCode &&
    state.lastErrorCode !== 'CLIENT_ADMIN_READ_RESPONSE_INVALID'
      ? (JSON.parse(state.sourceRevision.slice(7)) as Checkpoint)
      : undefined;
  const prior = old?.owner === owner ? old : undefined;
  const request = prior?.next ?? { page: prior?.auditDue ? (prior.auditPage ?? 1) : 0, size };
  const advance = (page: VivaAdminHistoryPage): AdminProgress => {
    if (page.page !== request.page || page.size !== request.size) changed();
    const keys = page.bookingKeys.map(hash);
    const finish = (checkpoint: Checkpoint, exhaustive: boolean): AdminProgress => ({
      target,
      expectedRevision: state.sourceRevision,
      revision: 'admin1:' + JSON.stringify(checkpoint),
      generation: checkpoint.generation,
      exhaustive,
      ...(checkpoint.next ? { next: checkpoint.next } : {}),
    });
    const continuing = prior?.next ? prior : undefined;
    if (continuing && continuing.total !== page.totalElements) changed();
    const base = {
      owner,
      generation: continuing?.generation ?? randomUUID(),
      total: page.totalElements,
    };
    if (!continuing && page.page === 0 && page.isLastPage)
      return finish({ ...base, seen: keys }, true);
    if (!continuing && prior && state.coverageStatus === 'COMPLETE') {
      // Alternate the head and a rotating older window. A late cancellation can
      // change an old booking without changing either the first page or total.
      const known = new Set(prior.seen);
      const growth = page.totalElements - prior.total;
      const added = keys.filter((key) => !known.has(key));
      if (prior.auditDue) {
        if (growth !== 0 || added.length || known.size !== base.total) changed();
        return finish(
          { ...base, seen: [...known], auditPage: page.isLastPage ? 1 : page.page + 1 },
          false,
        );
      }
      if (
        known.size === prior.total &&
        growth >= 0 &&
        growth <= size / 2 &&
        added.length === growth
      ) {
        return finish(
          { ...base, seen: [...known, ...added], auditDue: true, auditPage: prior.auditPage ?? 1 },
          false,
        );
      }
    }
    const seen = new Set(continuing?.seen);
    for (const key of keys) seen.add(key);
    if (continuing && request.page === 0) {
      if (seen.size !== base.total) changed();
      return finish({ ...base, seen: [...seen] }, true);
    }
    const seams = [...(continuing?.seams ?? [])];
    if (request.size === size) {
      if (continuing?.lastTime !== undefined && page.firstTime !== undefined) {
        if (continuing.lastTime < page.firstTime) changed();
        if (continuing.lastTime === page.firstTime) seams.push(page.page * size);
      }
      if (!page.isLastPage) {
        return finish(
          {
            ...base,
            seen: [...seen],
            seams,
            ...(page.lastTime !== undefined ? { lastTime: page.lastTime } : {}),
            next: { page: page.page + 1, size },
          },
          false,
        );
      }
    }
    if (seen.size === base.total)
      return finish({ ...base, seen: [...seen], next: { page: 0, size } }, false);
    const offset = seams.shift();
    if (offset === undefined || seen.size > base.total) changed();
    return finish({ ...base, seen: [...seen], seams, next: overlap(offset) }, false);
  };
  return { request, advance };
}
