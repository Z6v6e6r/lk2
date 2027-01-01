// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileGamesPage } from './ProfileGamesPage.js';
import { appendGames, gameStats, gameVerdict } from './profile-games-model.js';
import type { ActivityHistoryItem, ActivityHistoryPage } from './auth-gateway.js';

afterEach(cleanup);
const date = '2026-12-11T06:00:00Z';
const players = ['Иван', 'Иван', 'Иван', 'Иван'].map((displayName) => ({
  displayName,
  level: null,
  levelValue: null,
  avatarUrl: null,
}));
function archived(i: number, win = true): ActivityHistoryItem {
  const startsAt = new Date(Date.parse(date) + i * 86400000).toISOString();
  return {
    id: String(i),
    kind: 'GAME',
    status: 'COMPLETED',
    startsAt,
    occurredAt: startsAt,
    title: 'Открытая игра',
    venue: 'Нагатинская',
    result: win ? '6:2' : '2:6',
    gameResultStatus: 'CONFIRMED',
    gameScorecard: {
      kind: 'RATING',
      players,
      viewerSlot: 0,
      sets: [{ teamA: win ? 6 : 2, teamB: win ? 2 : 6, slots: [0, 1, 2, 3] }],
    },
  };
}
function page(items: ActivityHistoryItem[], nextCursor: string | null = null): ActivityHistoryPage {
  return { freshness: 'FRESH', coverage: 'COMPLETE', generatedAt: date, items, nextCursor };
}

describe('personal game results', () => {
  it('uses the viewer on each side independently of rotation and ignores other players', () => {
    const first = { teamA: 6, teamB: 4, teamAUserIds: ['me', 'b'], teamBUserIds: ['c', 'd'] };
    const other = { teamA: 2, teamB: 6, teamAUserIds: ['b', 'd'], teamBUserIds: ['c', 'me'] };
    const item = {
      ...archived(0),
      game: {
        id: 'game',
        resultSummary: { state: 'CONFIRMED', sets: [first, other] },
      } as NonNullable<ActivityHistoryItem['game']>,
    };
    expect(gameVerdict(item, 'me')).toBe(true);
    expect(gameVerdict(item, 'd')).toBe(false);
    expect(gameVerdict(item, 'c')).toBeNull();
    expect(gameVerdict(item, 'outside')).toBeNull();
    for (const state of ['DISPUTED', 'VOID', 'PENDING_CONFIRMATION'] as const)
      expect(
        gameVerdict(
          { ...item, game: { ...item.game, resultSummary: { state, sets: [first] } } },
          'me',
        ),
      ).toBeNull();
  });
  it('requires an unambiguous archive slot and a confirmed score, including slot zero', () => {
    const g = archived(0);
    const card = g.gameScorecard!;
    expect(gameVerdict(g, 'me')).toBe(true);
    expect(gameVerdict({ ...g, gameScorecard: { ...card, viewerSlot: 3 } }, 'me')).toBe(false);
    expect(
      gameVerdict(
        {
          ...g,
          gameScorecard: {
            ...card,
            sets: [...card.sets, { teamA: 1, teamB: 6, slots: [1, 3, 0, 2] }],
          },
        },
        'me',
      ),
    ).toBe(true);
    expect(
      gameVerdict(
        {
          ...g,
          gameScorecard: {
            ...card,
            sets: [...card.sets, { teamA: 1, teamB: 6, slots: [1, 0, 0, 2] }],
          },
        },
        'me',
      ),
    ).toBeNull();
    expect(
      gameVerdict({ ...g, gameScorecard: { players, sets: card.sets, kind: card.kind } }, 'me'),
    ).toBeNull();
    expect(gameVerdict({ ...g, gameResultStatus: 'PENDING_REVIEW' }, 'me')).toBeNull();
    expect(gameVerdict({ ...g, status: 'CANCELLED' }, 'me')).toBeNull();
    expect(gameVerdict({ ...g, kind: 'TRAINING' }, 'me')).toBeNull();
  });
  it('orders distinct games, separates the window from the current and best streaks', () => {
    const items = Array.from({ length: 26 }, (_, i) => archived(i, i !== 13)).reverse();
    const stats = gameStats([...items, archived(25)], 'me', 10);
    expect(stats).toMatchObject({ total: 26, wins: 10, losses: 0, record: 13 });
    expect(stats.current?.items).toHaveLength(12);
    expect(gameStats(items, 'me', 20).runs.map((r) => r.items.length)).toEqual([7, 1, 12]);
    expect(gameStats(items, 'me', 30).wins).toBe(25);
  });
  it('stops at a repeated empty boundary and marks partial data', () => {
    const first = page([archived(1)], 'same');
    expect(appendGames(first, first)).toMatchObject({
      nextCursor: null,
      coverage: 'PARTIAL',
      items: first.items,
    });
  });
});
describe('profile games page', () => {
  it('shares pages with the list, keeps statistics while filtering and opens games from the score', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page([archived(0)], 'older'))
      .mockResolvedValueOnce(page([archived(-1, false), archived(-2)], null))
      .mockResolvedValue(page([]));
    render(<ProfileGamesPage userId="me" loadHistory={load} />);
    expect(await screen.findByText('67%')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith({
      kind: 'GAME',
      status: 'COMPLETED',
      limit: 50,
      cursor: 'older',
    });
    expect(screen.getByText('11 декабря · 09:00')).toBeVisible();
    expect(screen.queryByText('Результат внесён')).toBeNull();
    const first = screen.getAllByRole('article')[0]!;
    const dialog = first.querySelector('dialog')!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    fireEvent.click(within(first).getByRole('table'));
    expect(within(dialog).getByText('Счёт по сетам')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Тренировки' }));
    expect(await screen.findByText('История пока пуста')).toBeVisible();
    expect(screen.getByText('67%')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Игры' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(load).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущая серия' }));
    expect(screen.getByText('1 поражение')).toBeVisible();
    fireEvent.click(screen.getByText('1 поражение'));
    expect(within(screen.getByRole('dialog')).getByRole('article')).toBeVisible();
  });
  it('does not present an error or missing results as a zero percent win rate', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(page([]));
    render(<ProfileGamesPage userId="me" loadHistory={load} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Нет игр для расчёта')).toBeVisible();
    expect(screen.queryByText('0%')).toBeNull();
  });
  it('uses the existing route for a linked archive and labels incomplete coverage', async () => {
    const load = vi.fn().mockResolvedValue({
      ...page([{ ...archived(0), route: '/games/example' }]),
      coverage: 'PARTIAL',
    });
    render(<ProfileGamesPage userId="me" loadHistory={load} />);
    expect(await screen.findByRole('link', { name: 'Открытая игра' })).toHaveAttribute(
      'href',
      '/games/example',
    );
    expect(screen.getByText(/по загруженной части/)).toBeVisible();
    expect(screen.queryByText(/Рекорд/)).toBeNull();
  });
});
