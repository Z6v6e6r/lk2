// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActivityHistoryLoader } from './ActivityHistory.js';
import type { ActivityHistoryItem, ActivityHistoryPage } from './auth-gateway.js';
import { ProfileLeaguesPage } from './ProfileLeaguesPage.js';
afterEach(cleanup);
const player = { profileId: 'me', displayName: 'Игрок', avatarUrl: null, place: 1 };
function item(index: number): ActivityHistoryItem {
  const startsAt = new Date(Date.UTC(2027, 0, 20, 0, -index)).toISOString();
  return {
    id: String(index),
    kind: 'TOURNAMENT',
    status: 'COMPLETED',
    title: 'Турнир ' + index,
    venue: 'Клуб',
    startsAt,
    occurredAt: startsAt,
    tournamentResult: {
      status: 'CONFIRMED',
      viewer: player,
      podium: [player, { ...player, place: 2 }, { ...player, place: 3 }],
    },
    league: {
      pointsDiff: index === 0 ? 0 : -index,
      communities: [{ id: String(index % 2), name: 'Кубок' }],
    },
  };
}
function page(n: number, offset = 0, nextCursor?: string): ActivityHistoryPage {
  return {
    items: Array.from({ length: n }, (_, i) => item(i + offset)),
    generatedAt: '2027-01-21T00:00:00Z',
    coverage: 'COMPLETE',
    freshness: 'FRESH',
    nextCursor: nextCursor ?? null,
  };
}
function start(loadHistory: ActivityHistoryLoader) {
  return render(<ProfileLeaguesPage userId="me" loadHistory={loadHistory} />);
}
const btn = (name: RegExp | string) => screen.getByRole('button', { name });
const rows = () => document.querySelectorAll('.result');
it.each([0, 1, 5, 8, 9, 10, 21])(
  'renders %i participations without truncating the table',
  async (n) => {
    start(vi.fn().mockResolvedValue(page(n)));
    await screen.findByRole('heading', { name: 'Лиги' });
    expect(rows()).toHaveLength(n);
    expect(document.querySelectorAll('.column')).toHaveLength(Math.min(10, n));
    if (!n) expect(screen.getByText('Завершённых турниров пока нет.')).toBeVisible();
  },
);
it('keeps medal, chart and archive selection synchronized and scopes the filter to rows', async () => {
  start(vi.fn().mockResolvedValue(page(21)));
  fireEvent.click(await screen.findByRole('button', { name: /Золото, 21/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button').at(-1)!);
  fireEvent.click(btn('К списку медалей'));
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button').at(-1)!);
  fireEvent.click(btn('Показать на графике'));
  expect(btn('Все турниры')).toHaveAttribute('aria-pressed', 'true');
  expect(rows()[20]).toHaveClass('selected');
  expect(btn('Предыдущий турнир')).toBeDisabled();
  fireEvent.keyDown(document.querySelector('.column')!, { key: 'End' });
  expect(rows()[0]).toHaveClass('selected');
  expect(btn('Следующий турнир')).toBeDisabled();
  expect(document.querySelector('.league-pick')).toHaveTextContent('· 0');
  fireEvent.click(btn(/Фильтр истории/));
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: /Кубок/ })[1]!);
  expect(btn(/Фильтр истории/)).toHaveTextContent('Кубок №2');
  expect(rows()).toHaveLength(10);
  expect(rows()[0]!.querySelectorAll('[role=cell]')).toHaveLength(6);
  expect(document.querySelectorAll('.column')).toHaveLength(21);
  expect(btn(/Золото, 21/)).toBeVisible();
});
it('automatically follows an empty page and resumes manually after 150', async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce(page(50, 0, 'a'))
    .mockResolvedValueOnce(page(50, 50, 'b'))
    .mockResolvedValueOnce(page(50, 100, 'c'))
    .mockResolvedValueOnce(page(0, 0, 'd'))
    .mockResolvedValueOnce(page(1, 150));
  start(load);
  fireEvent.click(await screen.findByRole('button', { name: 'Загрузить ещё' }));
  expect(load).toHaveBeenCalledTimes(3);
  await waitFor(() => expect(rows()).toHaveLength(151));
  expect(load).toHaveBeenLastCalledWith({
    kind: 'TOURNAMENT',
    status: 'COMPLETED',
    limit: 50,
    cursor: 'd',
  });
  expect(screen.getByText('За всё время')).toBeVisible();
});
it('retains the first 50 on failure and detects repeated cursors, then replaces on refresh', async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce(page(50, 0, 'a'))
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(page(1, 50, 'a'))
    .mockResolvedValueOnce(page(1, 70));
  start(load);
  fireEvent.click(await screen.findByRole('button', { name: 'Загрузить ещё' }));
  expect(rows()).toHaveLength(50);
  fireEvent.click(await screen.findByRole('button', { name: 'Обновить историю' }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(load).toHaveBeenLastCalledWith({ kind: 'TOURNAMENT', status: 'COMPLETED', limit: 50 });
  expect(document.querySelector('.hit')).toHaveAccessibleName(/Турнир 70/);
});
it('labels stale and incomplete coverage even without cursor, including share', async () => {
  start(vi.fn().mockResolvedValue({ ...page(1), coverage: 'PARTIAL', freshness: 'STALE' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Поделиться статистикой' }));
  expect(screen.getByRole('dialog')).toHaveTextContent(/Загружено 1 турнир.*устареть/);
});
it('discards late results for another user', async () => {
  let finish!: (page: ActivityHistoryPage) => void;
  const load = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(page(0));
  const view = start(load);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  view.rerender(<ProfileLeaguesPage userId="other" loadHistory={load} />);
  await screen.findByText('Завершённых турниров пока нет.');
  finish(page(2));
  await Promise.resolve();
  expect(rows()).toHaveLength(0);
});
