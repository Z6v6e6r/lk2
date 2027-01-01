import { describe, it, expect, vi } from 'vitest';
import type { ActivityHistorySyncState } from '@phub/database';
import {
  VivaClientAdminReadError,
  VivaClientPhoneLookupError,
  type VivaAdminHistoryPage,
} from '@phub/viva-adapter';
import { historyScan, restartCode, type AdminProgress } from './history-scan.js';
import { syncHistoryWindow } from './history-background.js';

const target = {
  tenantId: 'tenant',
  userId: 'viewer',
  providerClientId: 'private-id',
  providerTenantKey: 'site',
};
const state = (progress?: AdminProgress): ActivityHistorySyncState => ({
  userId: 'viewer',
  coverageStatus: progress && !progress.next ? 'COMPLETE' : 'PARTIAL',
  freshness: 'STALE',
  sourceRevision: progress?.revision ?? 'browser',
  nextProviderCursor: '7',
  oldestSyncedAt: null,
  lastSuccessAt: null,
  staleAt: null,
  lastErrorCode: null,
  updatedAt: null,
});
function windowOf(page: number, totalElements = 101, size = 50): VivaAdminHistoryPage {
  const bookingKeys = Array.from(
    { length: Math.min(size, totalElements - page * size) },
    (_, i) => 'booking-' + (page * size + i),
  );
  const isLastPage = (page + 1) * size >= totalElements;
  return {
    records: [],
    bookingKeys,
    page,
    size,
    totalElements,
    isLastPage,
    nextPage: isLastPage ? null : page + 1,
    firstTime: 20,
    lastTime: 20,
  };
}
const step = (p?: AdminProgress) => historyScan(target, state(p));
describe('background history coverage', () => {
  it('starts fresh on browser state, resumes, repairs tied dates and requires the final stable head', () => {
    const initial = step();
    expect(initial.request).toEqual({ page: 0, size: 50 });
    const first = initial.advance(windowOf(0));
    expect(first.revision).not.toContain('private-id');
    expect(first.revision).not.toContain('booking-');
    expect(first.next).toEqual({ page: 1, size: 50 });
    const second = windowOf(1);
    const p2 = step(first).advance({
      ...second,
      bookingKeys: ['booking-49', ...second.bookingKeys.slice(1)],
    });
    const repair = step(step(p2).advance(windowOf(2)));
    const { page, size } = repair.request;
    expect(size).toBeLessThan(50);
    expect(page * size).toBeLessThan(50);
    expect((page + 1) * size).toBeGreaterThan(50);
    const verify = repair.advance(windowOf(page, 101, size));
    expect(verify.next).toEqual({ page: 0, size: 50 });
    const head = windowOf(0);
    const done = step(verify).advance({ ...head, bookingKeys: [...head.bookingKeys].reverse() });
    expect(done.exhaustive).toBe(true);
    expect(done.next).toBeUndefined();
    const fresh = step(done).advance(head);
    expect(fresh.exhaustive).toBe(false);
    expect(fresh.next).toBeUndefined();
    expect(step(fresh).request.page).toBe(1);
    const audited = step(fresh).advance(windowOf(1));
    expect(step(audited).request.page).toBe(0);
    expect(step(step(audited).advance(head)).request.page).toBe(2);
  });
  it('cannot seal a moving or incomplete snapshot and restarts for a new owner', () => {
    const first = step().advance(windowOf(0));
    expect(() => step(first).advance(windowOf(1, 102))).toThrow(restartCode);
    expect(() => step(first).advance(windowOf(2))).toThrow(restartCode);
    expect(
      historyScan({ ...target, providerClientId: 'different' }, state(first)).request.page,
    ).toBe(0);
    expect(historyScan(target, { ...state(first), lastErrorCode: restartCode }).request.page).toBe(
      0,
    );
    expect(step().advance(windowOf(0, 0))).toMatchObject({ exhaustive: true });
    const last = step(step(first).advance(windowOf(1))).advance(windowOf(2));
    expect(() => step(last).advance({ ...windowOf(0), bookingKeys: ['changed'] })).toThrow(
      restartCode,
    );
  });
  it('prioritizes recovered history immediately and shares provider throttling', async () => {
    const options = {
      redis: { set: vi.fn().mockResolvedValue('OK'), eval: vi.fn().mockResolvedValue(1) },
      recover: vi.fn().mockResolvedValue(target.userId),
      next: vi.fn().mockResolvedValue(target),
      repository: { getSyncState: vi.fn().mockResolvedValue(state()), recordSyncFailure: vi.fn() },
      source: { listPastActivities: vi.fn().mockResolvedValue(windowOf(0)) },
      projector: { project: vi.fn() },
      report: vi.fn(),
    };
    await syncHistoryWindow(options);
    expect(options.next).toHaveBeenCalledWith(target.userId);
    expect(options.source.listPastActivities).toHaveBeenCalledWith(
      expect.objectContaining({ page: 0 }),
    );
    expect(options.report).toHaveBeenCalledWith('PARTIAL');
    options.recover.mockRejectedValueOnce(
      new VivaClientPhoneLookupError('CLIENT_PHONE_LOOKUP_UNAVAILABLE', true, 429, 90000),
    );
    await syncHistoryWindow(options);
    expect(options.source.listPastActivities).toHaveBeenCalledTimes(1);
    expect(options.redis.eval.mock.calls.at(-1)?.[4]).toBeGreaterThanOrEqual(90000);
    options.recover.mockRejectedValueOnce(new Error('private'));
    await syncHistoryWindow(options);
    expect(options.source.listPastActivities).toHaveBeenCalledTimes(2);
    options.redis.set.mockResolvedValue(null);
    await syncHistoryWindow(options);
    expect(options.recover).toHaveBeenCalledTimes(3);
  });
  it.each([401, 403, 429, 503])(
    'stops, respects backoff and never publishes on HTTP %i',
    async (status) => {
      const redis = { set: vi.fn().mockResolvedValue('OK'), eval: vi.fn() };
      const repository = {
        getSyncState: vi.fn().mockResolvedValue(state()),
        recordSyncFailure: vi.fn(),
      };
      const source = {
        listPastActivities: vi
          .fn()
          .mockRejectedValue(
            new VivaClientAdminReadError('CLIENT_ADMIN_READ_UNAVAILABLE', false, status, 65000),
          ),
      };
      const projector = { project: vi.fn() };
      const report = vi.fn();
      const options = {
        next: () => Promise.resolve(target),
        source,
        projector,
        repository,
        redis,
        report,
      };
      await syncHistoryWindow(options);
      expect(projector.project).not.toHaveBeenCalled();
      const delay: unknown = redis.eval.mock.calls[0]?.[4];
      if (status === 401 || status === 403) {
        expect(delay).toBe(-1);
        expect(report).toHaveBeenCalledWith('HISTORY_ADMIN_AUTH_STOPPED');
      } else {
        if (status === 429) expect(delay).toBeGreaterThanOrEqual(65000);
        expect(repository.recordSyncFailure).toHaveBeenCalledWith(
          expect.objectContaining({ expectedRevision: 'browser' }),
        );
      }
      redis.set.mockResolvedValue(null);
      await syncHistoryWindow(options);
      expect(source.listPastActivities).toHaveBeenCalledTimes(1);
    },
  );
});
