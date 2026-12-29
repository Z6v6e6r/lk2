// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerLevelState } from '@phub/api-sdk';
import { watchOwnPadelLevel } from './profile-padel-level.js';

const pending: PlayerLevelState = {
  sportCode: 'PADEL',
  scaleVersion: 1,
  levels: [],
  currentLevel: null,
  projectionStatus: 'PENDING',
};
const projected: PlayerLevelState = {
  ...pending,
  projectionStatus: 'PROJECTED',
  currentLevel: {
    playerId: 'viewer',
    sportCode: 'PADEL',
    levelId: 'fixture',
    code: 'B+',
    title: 'B+',
    rank: 60,
    source: 'CALCULATED',
    numericValue: 4.70001,
    scaleVersion: 1,
    updatedAt: '2026-11-25T00:00:00.000Z',
  },
};

describe('visible own profile level', () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it('continues past the first pull and refreshes a projected level after a revocation', async () => {
    vi.useFakeTimers();
    const publish = vi.fn();
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(pending);
    stop = watchOwnPadelLevel(read, 'viewer', publish);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(publish).toHaveBeenNthCalledWith(1, null, false);
    expect(publish).toHaveBeenLastCalledWith(null, true);
    expect(read.mock.calls.length).toBeLessThan(10);
    read.mockResolvedValue(projected);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(publish).toHaveBeenLastCalledWith(
      { value: 4.70001, label: 'B+', assessmentRequired: false },
      false,
    );
    read.mockResolvedValue(pending);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(publish).toHaveBeenLastCalledWith(null, true);
    read.mockResolvedValue(projected);
    await vi.advanceTimersByTimeAsync(5_500);
    expect(publish).toHaveBeenLastCalledWith(
      { value: 4.70001, label: 'B+', assessmentRequired: false },
      false,
    );
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses while hidden, serializes reads and drops the previous session response', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const publish = vi.fn();
    let finish!: (value: PlayerLevelState) => void;
    const read = vi.fn(
      () =>
        new Promise<PlayerLevelState>((resolve) => {
          finish = resolve;
        }),
    );
    stop = watchOwnPadelLevel(read, 'viewer', publish);
    expect(read).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(read).toHaveBeenCalledOnce();
    stop();
    finish(projected);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(publish).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
  });
});
