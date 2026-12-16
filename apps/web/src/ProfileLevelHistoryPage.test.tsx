// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { ApiClientError, type ProfileLevelChanges } from '@phub/api-sdk';
import { ProfileLevelHistoryPage } from './ProfileLevelHistoryPage.js';

afterEach(cleanup);
const userId = 'viewer';
function page(
  start: number,
  length: number,
  nextCursor: string | null = null,
): ProfileLevelChanges {
  return {
    userId,
    status: 'READY',
    nextCursor,
    items: Array.from({ length }, (_, i) => ({
      changedAt: new Date(Date.UTC(2026, 11, 15 - i - start)).toISOString(),
      levelLabel: 'C+',
      levelValue: (378452 - (start + i) * 1000) / 1e5,
      previousValue: (377452 - (start + i) * 1000) / 1e5,
      kind: 'GAME',
    })),
  };
}
describe('ProfileLevelHistoryPage', () => {
  it('keeps the first ten summary, selects a point and appends the last partial page once', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page(0, 10, 'next'))
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(page(10, 3));
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    expect(await screen.findByRole('heading', { name: 'История уровня' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Назад в профиль' })).toHaveAttribute(
      'href',
      '/profile',
    );
    expect(await screen.findAllByRole('listitem')).toHaveLength(10);
    fireEvent.click(screen.getAllByRole('button', { name: /Рейтинговая игра/ })[1]!);
    expect(screen.getByText('До изменения')).toBeVisible();
    fireEvent.click(screen.getByText('Показать на графике'));
    expect(screen.getByRole('slider')).toHaveValue('8');
    expect(screen.getByText('56,9%')).toBeVisible();
    expect(screen.getByText('До уровня B осталось 0,21548')).toBeVisible();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } });
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('3,69452'),
    );
    const more = screen.getByRole('button', { name: /Показать ещё/ });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByText('3 декабря 2026 г.');
    expect(load.mock.calls).toEqual([[undefined], ['next'], ['next']]);
    expect(screen.getAllByRole('listitem')).toHaveLength(13);
    expect(screen.queryByRole('button', { name: /Показать ещё/ })).not.toBeInTheDocument();
    expect(screen.getByText('за последние 10 изменений')).toBeVisible();
    expect(screen.getByText('↗ +0,10000')).toBeVisible();
  });
  it('handles initial assignment, a single point and highest grade without a fake delta', async () => {
    const data = page(0, 1);
    Object.assign(data.items[0]!, {
      kind: 'INITIAL',
      previousValue: null,
      levelValue: 5.7,
      levelLabel: 'A',
    });
    render(<ProfileLevelHistoryPage userId={userId} load={vi.fn().mockResolvedValue(data)} />);
    expect(await screen.findByText('Высшая категория')).toBeVisible();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(
      within(screen.getByRole('listitem')).getByText('Первичное определение уровня'),
    ).toBeVisible();
    expect(screen.queryByText(/\+0,/)).toBeNull();
  });
  it('restarts on a rejected cursor and handles an unlinked profile', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page(0, 10, 'stale'))
      .mockRejectedValueOnce(
        new ApiClientError('invalid', 400, 'PROFILE_LEVEL_HISTORY_QUERY_INVALID', 'test'),
      )
      .mockResolvedValueOnce({ ...page(0, 0), status: 'UNLINKED' });
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    fireEvent.click(await screen.findByText(/Показать ещё/));
    fireEvent.click(await screen.findByText('Обновить историю'));
    expect(await screen.findByText('История уровня пока недоступна.')).toBeVisible();
    expect(screen.queryByText(/свяжите ID/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(load.mock.calls).toEqual([[undefined], ['stale'], [undefined]]);
  });
  it('clears prior rows on a lost binding and reloads from the start without manual linking', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page(0, 10, 'next'))
      .mockResolvedValueOnce({ ...page(0, 0), status: 'UNLINKED' })
      .mockResolvedValueOnce(page(0, 1));
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    fireEvent.click(await screen.findByText(/Показать ещё/));
    expect(await screen.findByText('История уровня пока недоступна.')).toBeVisible();
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить историю' }));
    expect(await screen.findByRole('listitem')).toBeVisible();
    expect(load.mock.calls).toEqual([[undefined], ['next'], [undefined]]);
  });
  it('keeps a foreign response out and distinguishes empty history', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ ...page(0, 1), userId: 'other' })
      .mockResolvedValueOnce(page(0, 0));
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText('Изменений уровня пока нет.')).toBeVisible();
  });
});
