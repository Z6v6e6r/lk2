// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import {
  ApiClientError,
  LEGACY_GAME_DISCOVERY_MAX_AGE_MS,
  type LegacyGameDiscoveryPage,
} from '@phub/api-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LegacyGameDiscovery } from './LegacyGameDiscovery.js';

const id = '1c5f5032-8528-4a80-9b96-9f38bcf6fe40';
const title = 'Тестовый матч';
const station = 'Тестовая станция';
const earlierMoscowDate = '2026-12-06';
const matchMoscowDate = '2026-12-07';

function snapshot(items: LegacyGameDiscoveryPage['items']): LegacyGameDiscoveryPage {
  return { state: 'READY', observedAt: new Date().toISOString(), items };
}

function item(overrides: Partial<LegacyGameDiscoveryPage['items'][number]> = {}) {
  return {
    id,
    title,
    station,
    court: null,
    startsAt: '2026-12-06T22:00:00.000Z',
    endsAt: '2026-12-06T23:00:00.000Z',
    kind: 'RATING',
    status: 'SCHEDULED',
    capacity: 4,
    participants: ['Игрок A', 'Игрок Б'],
    result: null,
    ...overrides,
  } satisfies LegacyGameDiscoveryPage['items'][number];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-06T20:50:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('LK1 read-only discovery', () => {
  it('updates roster and confirmed score without command affordances, then withdraws an omitted game', async () => {
    const load = vi
      .fn<() => Promise<LegacyGameDiscoveryPage>>()
      .mockResolvedValueOnce(snapshot([item()]))
      .mockImplementationOnce(() =>
        Promise.resolve(
          snapshot([
            item({
              status: 'FINISHED',
              participants: ['Игрок A', 'Игрок В'],
              result: { teamA: 6, teamB: 4, sets: [{ left: 6, right: 4 }] },
            }),
          ]),
        ),
      )
      .mockImplementationOnce(() => Promise.resolve(snapshot([])));

    await act(() => {
      render(<LegacyGameDiscovery load={load} localDate={matchMoscowDate} />);
      return Promise.resolve();
    });

    const card = screen.getByRole('article');
    expect(within(card).getByText(title)).toBeInTheDocument();
    expect(within(card).getByText(/Игрок A, Игрок Б/)).toBeInTheDocument();
    expect(within(card).queryByRole('link')).toBeNull();
    expect(within(card).queryByRole('button')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(within(card).getByText(/Игрок A, Игрок В/)).toBeInTheDocument();
    expect(within(card).getByText(/Итоговый счёт 6:4/)).toBeInTheDocument();
    expect(within(card).queryByRole('link')).toBeNull();
    expect(within(card).queryByRole('button')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('matches Moscow dates and hides expired cards even during a pending refresh', async () => {
    const load = vi
      .fn<() => Promise<LegacyGameDiscoveryPage>>()
      .mockResolvedValueOnce(snapshot([item()]))
      .mockImplementation(() => new Promise(() => {}));

    const { rerender } = render(<LegacyGameDiscovery load={load} localDate={earlierMoscowDate} />);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('article')).toBeNull();

    rerender(<LegacyGameDiscovery load={load} localDate={matchMoscowDate} />);
    expect(screen.getByText(title)).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(LEGACY_GAME_DISCOVERY_MAX_AGE_MS));
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/временно недоступны/);
  });

  it('keeps canonical empty content when discovery is forbidden', async () => {
    const load = vi
      .fn<() => Promise<LegacyGameDiscoveryPage>>()
      .mockRejectedValue(new ApiClientError('Forbidden', 403, 'AUTH_FORBIDDEN', 'fixture'));
    await act(() => {
      render(<LegacyGameDiscovery load={load} fallback={<p>Подходящих событий пока нет</p>} />);
      return Promise.resolve();
    });
    await act(async () => vi.advanceTimersByTimeAsync(LEGACY_GAME_DISCOVERY_MAX_AGE_MS));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Подходящих событий пока нет')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
