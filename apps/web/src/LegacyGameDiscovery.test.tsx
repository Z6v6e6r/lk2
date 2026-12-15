// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import {
  ApiClientError,
  LEGACY_GAME_DISCOVERY_MAX_AGE_MS,
  type LegacyGameDiscoveryPage,
} from '@phub/api-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LegacyGameDiscovery, LegacyGameDiscoveryDetail } from './LegacyGameDiscovery.js';

const id = '1'.repeat(64);
const title = 'Тестовый матч';
const station = 'Тестовая станция';
const earlierMoscowDate = '2026-12-06';
const matchMoscowDate = '2026-12-07';

function snapshot(items: LegacyGameDiscoveryPage['items']): LegacyGameDiscoveryPage {
  const timestamp = new Date().toISOString();
  return {
    state: 'READY',
    observedAt: timestamp,
    lastSuccessfulAt: timestamp,
    canonicalProjectionGaps: 0,
    errorCode: null,
    items,
  };
}

function item(overrides: Partial<LegacyGameDiscoveryPage['items'][number]> = {}) {
  return {
    id,
    title,
    station,
    stationId: '1c5f5032-8528-4a80-9b96-9f38bcf6fe40',
    timeZone: 'Europe/Moscow',
    price: { amountMinor: 125050, currency: 'RUB', unit: 'PER_PARTICIPANT' },
    freePlaces: 1,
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
  it('renders the public grade, status and non-binding split estimate without JOIN', async () => {
    await act(() => {
      render(
        <LegacyGameDiscovery
          load={() =>
            Promise.resolve(
              snapshot([
                item({
                  levelRange: 'D–C+',
                  price: null,
                  estimatedJoinRub: 1313,
                  court: 'Корт №4',
                  freePlaces: 0,
                }),
              ]),
            )
          }
        />,
      );
      return Promise.resolve();
    });
    expect(screen.getByText('Запланирована')).toBeVisible();
    expect(screen.getByText('Уровень · D–C+')).toBeVisible();
    expect(screen.getByText(/Ориентировочно 1\s*313\s*₽ за участника/u)).toBeVisible();
    expect(screen.getByText(/Тестовая станция · Корт №4/u)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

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
    expect(within(card).getByText(/Свободных мест 1 из 4/)).toBeInTheDocument();
    expect(within(card).getByText(/1\s*250,5\s*₽ за участника/)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Подробнее/ })).toHaveAttribute(
      'href',
      `/games/discovery/${id}`,
    );
    expect(within(card).queryByRole('button')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(within(card).getByText(/Игрок A, Игрок В/)).toBeInTheDocument();
    expect(within(card).getByText(/Итоговый счёт 6:4/)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Подробнее/ })).toHaveAttribute(
      'href',
      `/games/discovery/${id}`,
    );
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

  it('opens the read-only detail and distinguishes an incomplete scan from removal', async () => {
    const initial = snapshot([item({ freePlaces: null, price: null })]);
    const load = vi
      .fn<() => Promise<LegacyGameDiscoveryPage>>()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({
        ...initial,
        state: 'UNAVAILABLE',
        observedAt: null,
        errorCode: 'SOURCE_LIMIT',
        items: [],
      })
      .mockImplementationOnce(() => Promise.resolve(snapshot([])));
    await act(() => {
      render(<LegacyGameDiscoveryDetail id={id} load={load} />);
      return Promise.resolve();
    });
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeVisible();
    expect(screen.getByText('Цена не подтверждена')).toBeVisible();
    expect(screen.getByText('Свободные места не подтверждены')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole('status')).toHaveTextContent(/полный список.*Последнее обновление/);
    expect(screen.queryByText('Игра больше недоступна.')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole('status')).toHaveTextContent('Игра больше недоступна.');
  });

  it('keeps unverified availability visible when known full matches are filtered out', async () => {
    const load = vi
      .fn<() => Promise<LegacyGameDiscoveryPage>>()
      .mockResolvedValue(
        snapshot([
          item({ freePlaces: null }),
          item({ id: '2'.repeat(64), title: 'Полный матч', freePlaces: 0 }),
        ]),
      );
    await act(() => {
      render(<LegacyGameDiscovery load={load} includeFull={false} />);
      return Promise.resolve();
    });
    expect(screen.getByText('Свободные места не подтверждены')).toBeVisible();
    expect(screen.queryByText('Полный матч')).toBeNull();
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
it('shows a station photo on the new card and retains the game when the photo fails', async () => {
  const cardImageUrl =
    '/public/api/v1/local-padel/location-media/11111111-1111-4111-8111-111111111111';
  const load = () => Promise.resolve(snapshot([item({ cardImageUrl })]));
  const { container } = render(<LegacyGameDiscovery load={load} />);
  await act(async () => {
    await Promise.resolve();
  });
  const image = container.querySelector('img.legacy-game-discovery__photo')!;
  expect(image).toHaveAttribute('src', cardImageUrl);
  image.dispatchEvent(new Event('error'));
  expect(image).not.toBeVisible();
  expect(screen.getByText(title)).toBeVisible();
});
