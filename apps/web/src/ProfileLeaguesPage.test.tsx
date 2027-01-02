// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileLeaguesPage } from './ProfileLeaguesPage.js';
import type { ActivityHistoryItem, ActivityHistoryPage } from './auth-gateway.js';

afterEach(cleanup);
const date = '2027-01-02T08:00:00Z';
function page(items: ActivityHistoryItem[], nextCursor: string | null = null): ActivityHistoryPage {
  return { freshness: 'FRESH', coverage: 'COMPLETE', generatedAt: date, items, nextCursor };
}
function event(i: number): ActivityHistoryItem {
  const startsAt = new Date(Date.parse(date) - i * 3600000).toISOString();
  const place = (i % 4) + 1;
  const diff = i === 0 ? 0 : -i;
  const bonus = [0, 300, 200, 100][place] ?? 0;
  return {
    id: String(i),
    title: 'Турнир ' + i,
    kind: 'TOURNAMENT',
    status: 'COMPLETED',
    startsAt,
    occurredAt: startsAt,
    venue: 'Клуб',
    league: {
      eventId: 't' + i,
      paired: true,
      fieldSize: 8,
      place,
      pointsDiff: diff,
      communities: [{ id: String(i % 2), name: i % 2 ? 'Север' : 'Юг' }],
      score: { version: 'v2', participation: 150, placeBonus: bonus, total: 150 + diff + bonus },
    },
  };
}
function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}
it('keeps archive filters independent, opens medal details and restores selection on the chart', async () => {
  const loadHistory = vi
    .fn()
    .mockResolvedValue(page(Array.from({ length: 12 }, (_, i) => event(i))));
  render(<ProfileLeaguesPage userId="viewer" loadHistory={loadHistory} />);
  const medals = await screen.findByRole('group', { name: 'Медали' });
  expect(within(medals).getByRole('button', { name: 'Золото, 3 турнира' })).toBeVisible();
  const chart = within(screen.getByRole('group', { name: /Места и разница/ }));
  expect(chart.getAllByRole('button')).toHaveLength(10);
  expect(chart.getByRole('button', { pressed: true })).toHaveTextContent('0');
  fireEvent.keyDown(chart.getByRole('button', { pressed: true }), { key: 'ArrowLeft' });
  expect(chart.getByRole('button', { pressed: true })).toHaveTextContent('−1');
  click('Все сообщества');
  click(/Север *6/);
  expect(screen.getAllByRole('row')).toHaveLength(7);
  expect(chart.getAllByRole('button')).toHaveLength(10);
  click('Последние 5 турниров');
  click(/Золото,/);
  const list = within(screen.getByRole('dialog')).getAllByRole('button');
  fireEvent.click(list.at(-1)!);
  expect(screen.getByRole('dialog')).toHaveTextContent('Турнир 8');
  click('К списку медалей');
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Золото');
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button').at(-1)!);
  click('Показать на графике');
  expect(chart.getAllByRole('button')).toHaveLength(12);
  expect(chart.getByRole('button', { pressed: true })).toHaveTextContent('−8');
  expect(loadHistory).toHaveBeenCalledOnce();
});
it('bounds paging, retains rows on failure and resumes the same cursor', async () => {
  const batch = (start: number) => Array.from({ length: 50 }, (_, i) => event(start + i));
  const loadHistory = vi
    .fn()
    .mockResolvedValueOnce(page(batch(0), 'A'))
    .mockResolvedValueOnce(page(batch(50), 'B'))
    .mockResolvedValueOnce(page(batch(100), 'C'))
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(page([event(150)]));
  render(<ProfileLeaguesPage userId="v" loadHistory={loadHistory} />);
  expect(await screen.findByText('150', { selector: '.pl-headline b' })).toBeVisible();
  expect(loadHistory).toHaveBeenCalledTimes(3);
  expect(screen.queryByText('За всё время')).toBeNull();
  fireEvent.click(screen.getByText('Загрузить ещё'));
  fireEvent.click(await screen.findByText('Повторить загрузку'));
  await waitFor(() => expect(screen.getByText('За всё время')).toBeVisible());
  expect(screen.getByText('151', { selector: '.pl-headline b' })).toBeVisible();
  expect(loadHistory.mock.calls.slice(-2)).toEqual(
    Array(2).fill([{ cursor: 'C', kind: 'TOURNAMENT', status: 'COMPLETED', limit: 50 }]),
  );
});
it('halts on a repeated cursor and restarts from the first page', async () => {
  const loadHistory = vi
    .fn()
    .mockResolvedValueOnce(page([], 'A'))
    .mockResolvedValueOnce(page([event(0)], 'A'))
    .mockResolvedValueOnce(page([]));
  render(<ProfileLeaguesPage userId="v" loadHistory={loadHistory} />);
  fireEvent.click(await screen.findByText('Обновить историю'));
  expect(await screen.findByText(/пока нет завершённых/)).toBeVisible();
  expect(loadHistory.mock.calls[2]).toEqual([
    { kind: 'TOURNAMENT', status: 'COMPLETED', limit: 50 },
  ]);
});
it('preserves unknown results and discloses partial coverage even when sharing', async () => {
  const item = { ...event(0) };
  delete item.league;
  const loadHistory = vi
    .fn()
    .mockResolvedValue({ ...page([item]), coverage: 'PARTIAL', freshness: 'STALE' });
  render(<ProfileLeaguesPage userId="v" loadHistory={loadHistory} />);
  expect(await screen.findByText(/Без подтверждённого места/)).toBeVisible();
  expect(screen.getByText(/Пока нет подтверждённых/)).toBeVisible();
  click('Поделиться статистикой');
  expect(screen.getByRole('dialog')).toHaveTextContent('По загруженным турнирам');
  expect(screen.getByRole('dialog')).not.toHaveTextContent('За всё время');
});

it('returns keyboard focus to the medal when the dialog is dismissed', async () => {
  render(
    <ProfileLeaguesPage userId="viewer" loadHistory={() => Promise.resolve(page([event(0)]))} />,
  );
  const trigger = await screen.findByRole('button', { name: /Золото,/ });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  within(dialog).getByRole('button', { name: 'Закрыть' }).focus();
  fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }));
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole('dialog')).toBeNull();
});
