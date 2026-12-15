// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { TournamentDirectoryPage } from './TournamentDirectoryPage.js';
import { tournamentDetailRange, readTournamentDirectory } from './tournament-detail-range.js';
import type { AuthGateway } from './auth-gateway.js';
afterEach(cleanup);
describe('Android dated tournament directory', () => {
  it('preserves Moscow local day across UTC midnight without deriving owner date from startsAt', async () => {
    expect(tournamentDetailRange(new Date('2026-11-01T20:59:59Z'))).toEqual({
      dateFrom: '2026-11-01',
      dateTo: '2026-11-17',
    });
    expect(tournamentDetailRange(new Date('2026-11-01T21:00:00Z'))).toEqual({
      dateFrom: '2026-11-02',
      dateTo: '2026-11-18',
    });
    const list = vi
      .fn<NonNullable<AuthGateway['listPublicTournamentSummaries']>>()
      .mockResolvedValue({ items: [] });
    render(<TournamentDirectoryPage gateway={{ listPublicTournamentSummaries: list }} />);
    expect(await screen.findByText('В выбранные дни турниров пока нет.')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]?.[0]).toMatchObject({
      ...tournamentDetailRange(),

      limit: 50,
      availability: 'INCLUDE_FULL',
    });
  });
  it('unavailable discovery remains explicit and cannot show signup', async () => {
    const list = vi
      .fn<NonNullable<AuthGateway['listPublicTournamentSummaries']>>()
      .mockRejectedValue(new TypeError('offline'));
    render(<TournamentDirectoryPage gateway={{ listPublicTournamentSummaries: list }} />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(screen.queryByRole('button', { name: 'Записаться на турнир' })).not.toBeInTheDocument();
  });
});
it('reads 268 events across 16 days with a dense day, overlap and a transient failure', async () => {
  const range = { dateFrom: '2026-12-12', dateTo: '2026-12-28' };
  const list = vi
    .fn<NonNullable<AuthGateway['listPublicTournamentSummaries']>>()
    .mockRejectedValueOnce({ status: 503 })
    .mockImplementation(({ cursor }) => {
      const offset = Number(cursor ?? 0);
      const items = Array.from({ length: 268 }, (_, i) => ({
        id: String(i),
        startsAt: '2026-12-' + String(i < 58 ? 12 : 13 + Math.floor((i - 58) / 14)),
      })) as Awaited<
        ReturnType<NonNullable<AuthGateway['listPublicTournamentSummaries']>>
      >['items'];
      return Promise.resolve({
        items: items.slice(offset, offset + 50),
        ...(offset + 50 < items.length ? { nextCursor: String(offset + 49) } : {}),
      });
    });
  const items = await readTournamentDirectory(list, range, new AbortController().signal);
  expect(new Set(items.map((i) => i.id)).size).toBe(268);
  expect(items).toHaveLength(268);
  expect(items.at(-1)?.startsAt).toBe('2026-12-27');
  expect(list).toHaveBeenCalledTimes(7);
});

it('keeps full tournaments, expires started cards and removes withdrawn events on refresh', async () => {
  vi.useFakeTimers();
  try {
    const item = {
      id: 'sample',
      title: 'Тестовый турнир',
      format: 'Мексикано',
      startsAt: new Date(Date.now() + 60_000).toISOString(),
      endsAt: new Date(Date.now() + 600_000).toISOString(),
      venue: 'Станция',
      trainerName: null,
      organizer: null,
      levelRange: null,
      status: 'FULL' as const,
      capacity: { total: 4, registered: 4, open: 0, waitlist: 0 },
      route: '/tournaments',
    };
    const list = vi
      .fn<NonNullable<AuthGateway['listPublicTournamentSummaries']>>()
      .mockResolvedValueOnce({
        items: [item, { ...item, id: 'withdrawn', title: 'Отозванный', startsAt: item.endsAt }],
      })
      .mockResolvedValue({
        items: [{ ...item, id: 'new', title: 'Новый турнир', startsAt: item.endsAt }],
      });
    await act(async () => {
      render(<TournamentDirectoryPage gateway={{ listPublicTournamentSummaries: list }} />);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Тестовый турнир')).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.queryByText('Тестовый турнир')).toBeNull();
    expect(screen.getByText('Отозванный')).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240_000);
    });
    expect(screen.queryByText('Отозванный')).toBeNull();
    expect(screen.getByText('Новый турнир')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
