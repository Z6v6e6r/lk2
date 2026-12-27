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
  it('switches from four to ten with a stable summary, selects a point and appends the last partial page once', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page(0, 10, 'next'))
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(page(10, 3));
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    expect(screen.getByRole('heading', { name: 'История уровня' })).toBeVisible();
    const back = screen.getByRole('link', { name: 'Назад в профиль' });
    expect(back).toHaveAttribute('href', '/profile');
    back.focus();
    expect(await screen.findAllByRole('listitem')).toHaveLength(4);
    expect(back).toHaveFocus();
    expect(screen.getByText('4 события')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('10 событий'));
    fireEvent.click(screen.getByText(/Ранее · 6 событий/));
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    fireEvent.click(within(screen.getAllByRole('listitem')[1]!).getByRole('button'));
    expect(screen.getByText('До изменения')).toBeVisible();
    fireEvent.click(screen.getByText('Показать на графике'));
    expect(screen.getByRole('slider')).toHaveValue('8');
    expect(screen.getByText('До уровня', { exact: false })).toHaveTextContent('До уровня B — 0,22');
    fireEvent.click(screen.getByText('Текущий уровень'));
    expect(screen.getByText('0,21548')).toBeVisible();
    expect(screen.getByText('C+ · 3,78452')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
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
    await screen.findByRole('button', { name: /^3 декабря 2026 г\., Рейтинговая игра/ });
    expect(load.mock.calls).toEqual([[undefined], ['next'], ['next']]);
    expect(screen.getAllByRole('listitem')).toHaveLength(13);
    expect(screen.queryByRole('button', { name: /Показать ещё/ })).not.toBeInTheDocument();
    expect(screen.getByText('10 событий')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Точный вклад в рейтинг' }));
    expect(within(screen.getByRole('dialog')).getAllByText('+0,10000')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(screen.getByRole('button', { name: /^3 декабря 2026 г\., Рейтинговая игра/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать на графике' }));
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('3,66452'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'К последним' }));
    expect(screen.getByRole('slider')).toHaveValue('9');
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
    fireEvent.click(await screen.findByText(/Ранее · 6 событий/));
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
    fireEvent.click(await screen.findByText(/Ранее · 6 событий/));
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

  it('shows real contributions and grade transitions without rounding the underlying rating', async () => {
    const data = page(0, 4);
    const numbers = [2.96316, 2.92732, 3.01337, 2.87, 2.88108];
    data.items.forEach((row, i) => {
      row.levelValue = numbers[i]!;
      row.previousValue = numbers[i + 1]!;
      row.levelLabel = i === 2 ? 'C' : 'D+';
      if (i === 3) row.kind = 'CORRECTION';
    });
    render(<ProfileLevelHistoryPage userId={userId} load={vi.fn().mockResolvedValue(data)} />);
    await screen.findByText('D+ → C');
    expect(screen.getByText('C → D+')).toBeVisible();
    expect(screen.getByText('+0,093')).toBeVisible();
    fireEvent.click(within(screen.getAllByRole('listitem')[0]!).getByRole('button'));
    expect(screen.getByText(/Вы отыграли 42%/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(screen.getByRole('button', { name: 'Точный вклад в рейтинг' }));
    const dialog = within(screen.getByRole('dialog'));
    for (const value of ['+0,09316', '−0,01108', '+0,08208'])
      expect(dialog.getByText(value)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CORRECTION' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('listitem')).getByRole('button'));
    fireEvent.click(screen.getByText('Показать на графике'));
    expect(screen.getByRole('slider')).toHaveValue('0');
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('2,87000'),
    );
  });
  it('does not round a value just below a promotion to the next grade or lose a tiny change', async () => {
    const data = page(0, 1);
    Object.assign(data.items[0]!, {
      levelLabel: 'D+',
      levelValue: 2.99999,
      previousValue: 2.99998,
    });
    render(<ProfileLevelHistoryPage userId={userId} load={vi.fn().mockResolvedValue(data)} />);
    const hero = await screen.findByRole('button', { name: /Текущий уровень/ });
    expect(hero).toHaveTextContent('2,99999');
    expect(hero).toHaveTextContent('0,00001');
    expect(within(screen.getByRole('listitem')).getByText('+0,00001')).toBeVisible();
  });
  it('isolates late responses after the viewer changes', async () => {
    let finish!: (value: ProfileLevelChanges) => void;
    const pending = new Promise<ProfileLevelChanges>((resolve) => {
      finish = resolve;
    });
    const view = render(<ProfileLevelHistoryPage userId={userId} load={() => pending} />);
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем');
    const next = { ...page(0, 0), userId: 'next-viewer' };
    view.rerender(
      <ProfileLevelHistoryPage userId="next-viewer" load={vi.fn().mockResolvedValue(next)} />,
    );
    await screen.findByText('Изменений уровня пока нет.');
    finish(page(0, 3));
    await pending;
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('resets an unchanged cursor without duplicating rows', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(page(0, 2, 'repeat'))
      .mockResolvedValueOnce(page(2, 2, 'repeat'))
      .mockResolvedValueOnce(page(0, 1));
    render(<ProfileLevelHistoryPage userId={userId} load={load} />);
    fireEvent.click(await screen.findByText(/Показать ещё/));
    expect(await screen.findByRole('alert')).toHaveTextContent('Обновите историю');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByText('Обновить историю'));
    expect(await screen.findAllByRole('listitem')).toHaveLength(1);
    expect(load.mock.calls).toEqual([[undefined], ['repeat'], [undefined]]);
  });
  it('ignores unknown baselines, keeps zero and includes tournaments and other changes', async () => {
    const data = page(0, 3);
    Object.assign(data.items[0]!, {
      kind: 'TOURNAMENT',
      levelValue: 4.7,
      previousValue: 4.7,
      levelLabel: 'B+',
      changedAt: '2026-12-15T21:15:00Z',
    });
    Object.assign(data.items[1]!, {
      kind: 'OTHER',
      levelValue: 4.7,
      previousValue: 4.68,
      levelLabel: 'B+',
    });
    Object.assign(data.items[2]!, {
      kind: 'INITIAL',
      levelValue: 4.68,
      previousValue: null,
      levelLabel: 'B',
    });
    render(<ProfileLevelHistoryPage userId={userId} load={vi.fn().mockResolvedValue(data)} />);
    await screen.findByRole('button', { name: /16 декабря 2026 г., Турнир/ });
    expect(screen.getByText('B → B+')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Точный вклад в рейтинг' }));
    const sums = within(screen.getByRole('dialog'));
    expect(sums.getByText('0,00000')).toBeVisible();
    expect(sums.getAllByText('+0,02000')).toHaveLength(2);
    expect(sums.queryByText('Начальный уровень')).toBeNull();
  });
  it('keeps the PNG download available when a browser blocks the file share check', async () => {
    const share = vi.fn();
    const revoke = vi.fn();
    const gradient = { addColorStop: vi.fn() };
    const ctx = {
      fillRect: vi.fn(),
      fillText: vi.fn(),
      createLinearGradient: () => gradient,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((fn) =>
      fn(new Blob([], { type: 'image/png' })),
    );
    vi.stubGlobal(
      'Image',
      class {
        async decode() {}
      },
    );
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:level', revokeObjectURL: revoke });
    vi.stubGlobal('navigator', {
      share,
      canShare: () => {
        throw new DOMException('Unavailable', 'NotAllowedError');
      },
    });
    try {
      render(
        <ProfileLevelHistoryPage userId={userId} load={vi.fn().mockResolvedValue(page(0, 1))} />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Поделиться уровнем' }));
      const link = await screen.findByRole('link', { name: 'Сохранить PNG' });
      expect(link).toHaveAttribute('href', 'blob:level');
      expect(link).toHaveAttribute('download', 'PadlHub-Level.png');
      expect(share).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      expect(revoke).toHaveBeenCalledWith('blob:level');
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
