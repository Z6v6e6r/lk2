// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { HomeDashboardPage } from '../HomeDashboardPage.js';
import type { HomeBase, UserUpcomingBookings } from '../auth-gateway.js';
import { GameOrderPage, type GameOrders } from './GameOrderViews.js';

type Ready = Extract<GameOrders, { state: 'ready' }>;
type Entry = Ready['entries'][number];
const active = {
  tenantId: 'tenant-a',
  userId: '00000000-0000-4000-8000-000000000044',
  grantId: 'session-a',
};
const paid = examples.paid as Entry['order'];
const entry: Entry = {
  access: active,
  station: 'Учебная станция',
  court: 'Корт 2',
  timeZone: 'Europe/Moscow',
  order: paid,
  refunds: [],
  result: 'unknown',
};
const previous: Entry = {
  ...entry,
  court: 'Корт 1',
  result: 'missing',
  order: {
    ...paid,
    orderId: '00000000-0000-4000-8000-000000000031',
    gameId: '00000000-0000-4000-8000-000000000032',
    bookingId: '00000000-0000-4000-8000-000000000033',
    bookingStatus: 'completed',
    serviceStatus: 'provided',
    startsAt: '2030-01-14T08:00:00Z',
    endsAt: '2030-01-14T09:30:00Z',
  },
};
function ready(...entries: Entry[]): Ready {
  return {
    state: 'ready',
    active,
    freshUntil: '2030-01-15T09:05:01Z',
    accessUntil: '2030-01-15T09:05:02Z',
    entries,
    onSupport: vi.fn(),
    onOpenOrder: vi.fn(),
    onRefresh: vi.fn(),
  };
}
function page(source: GameOrders, orderId = paid.orderId, viewerId = active.userId) {
  return <GameOrderPage source={source} orderId={orderId} viewerId={viewerId} />;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-15T09:05:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('recovers exactly the authorized order on another device after login, with a minimal support context', () => {
  const onSignIn = vi.fn();
  const view = render(page({ state: 'signed_out', onSignIn }));
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(onSignIn).toHaveBeenCalledWith(paid.orderId);
  const source = ready(previous, entry);
  view.rerender(page(source));
  expect(screen.getByText('Учебная станция · Корт 2')).toBeVisible();
  expect(screen.queryByText(/Корт 1/)).toBeNull();
  expect(screen.getByText(/18:00.*19:30/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /поддержку станции/ }));
  expect(source.onSupport).toHaveBeenCalledWith({
    stationId: paid.stationId,
    orderId: paid.orderId,
  });
  expect(document.body).not.toHaveTextContent(paid.orderId);
  view.rerender(page({ state: 'revoked' }));
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('rejects links that are not order IDs before login', () => {
  const onSignIn = vi.fn();
  render(page({ state: 'signed_out', onSignIn }, '/games?order=other'));
  expect(screen.getByText('Запись недоступна')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([
  ['switch', page(ready(entry), paid.orderId, 'other')],
  ['tenant', page(ready({ ...entry, access: { ...active, tenantId: 'other' } }))],
  ['session', page(ready({ ...entry, access: { ...active, grantId: 'expired' } }))],
  ['foreign payer', page(ready({ ...entry, access: { ...active, userId: 'other' } }))],
  ['foreign order', page(ready(previous))],
  ['ambiguous', page(ready(entry, entry))],
  ['invalid access', page({ ...ready(entry), accessUntil: 'invalid' })],
  ['nonexistent access day', page({ ...ready(entry), accessUntil: '2030-02-31T12:00:00Z' })],
  ['access without zone', page({ ...ready(entry), accessUntil: '2030-02-28T12:00:00' })],
  ['invalid freshness day', page({ ...ready(entry), freshUntil: '2030-02-29T15:00:00+03:00' })],
  ['freshness without zone', page({ ...ready(entry), freshUntil: '2030-02-28T15:00:00' })],
  [
    'impossible booking interval',
    page(
      ready({
        ...entry,
        order: { ...paid, startsAt: '2030-02-31T12:00:00Z', endsAt: '2030-03-04T12:00:00Z' },
      }),
    ),
  ],
  [
    'start without zone',
    page(ready({ ...entry, order: { ...paid, startsAt: '2030-01-16T08:00:00' } })),
  ],
  [
    'end without zone',
    page(ready({ ...entry, order: { ...paid, endsAt: '2030-01-17T19:30:00' } })),
  ],
  ['invalid time', page(ready({ ...entry, timeZone: 'invalid' }))],
  [
    'unknown status',
    page(ready({ ...entry, order: { ...paid, paymentStatus: 'unexpected' as 'unknown' } })),
  ],
  [
    'mixed refund',
    page(
      ready({
        ...entry,
        refunds: [
          {
            ...examples.refund,
            status: 'pending',
            currency: 'RUB',
            orderId: previous.order.orderId,
          },
        ],
      }),
    ),
  ],
] as const)('fails closed without disclosing order metadata for %s', (_, component) => {
  render(component);
  expect(screen.getByText('Запись недоступна')).toBeVisible();
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('drops payment and support information at the freshness cutoff, then removes all data at access expiry', async () => {
  const source = ready(entry);
  render(page(source));
  expect(screen.getByText('Корт забронирован')).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText(/устарели/)).toBeVisible();
  expect(screen.queryByText('Корт забронирован')).toBeNull();
  expect(screen.queryByText('Сумма заказа')).toBeNull();
  expect(screen.queryByRole('button', { name: /поддержку/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }));
  expect(source.onRefresh).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText('Запись недоступна')).toBeVisible();
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
});

it('separates payment uncertainty, court confirmation, document and cancellation', () => {
  const view = render(page(ready({ ...entry, order: examples.unknown.order as Entry['order'] })));
  expect(screen.getByText(/Проверяем платёж. Не оплачивайте повторно/)).toBeVisible();
  expect(screen.getByText(/8\s000\s₽/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Оплатить/ })).toBeNull();
  view.rerender(page(ready({ ...entry, order: { ...paid, bookingStatus: 'review' } })));
  expect(screen.getByText('Платёж получен')).toBeVisible();
  expect(screen.getByText('Уточняем бронирование')).toBeVisible();
  view.rerender(page(ready({ ...entry, order: { ...paid, receiptStatus: 'pending' } })));
  expect(screen.getByText('Корт забронирован')).toBeVisible();
  expect(screen.getByText('Чек формируется')).toBeVisible();
  view.rerender(
    page(
      ready({ ...entry, order: { ...paid, serviceStatus: 'cancelled', refundStatus: 'pending' } }),
    ),
  );
  expect(screen.getByText('Игра отменена')).toBeVisible();
  expect(screen.getByText('Возврат обрабатывается')).toBeVisible();
  expect(screen.queryByText('Корт забронирован')).toBeNull();
  expect(screen.queryByText('Средства возвращены')).toBeNull();
});

it('distinguishes confirmed and pending amounts without counting a requested refund or cancelling the booking', () => {
  const row = examples.refund as Entry['refunds'][number];
  render(
    page(
      ready({
        ...entry,
        order: { ...paid, refundStatus: 'partial' },
        refunds: [
          { ...row, status: 'confirmed' },
          { ...row, refundId: previous.order.orderId, amountMinor: 100000 },
          { ...row, refundId: previous.order.bookingId, status: 'requested' },
        ],
      }),
    ),
  );
  expect(screen.getByText('Корт забронирован')).toBeVisible();
  expect(screen.getByText('Возвращена часть суммы')).toBeVisible();
  expect(screen.getByText(/2\s000\s₽/)).toBeVisible();
  expect(screen.getByText(/1\s000\s₽/)).toBeVisible();
  expect(screen.getByText(/6\s000\s₽/)).toBeVisible();
});

const dashboard: HomeBase = {
  snapshot: {
    version: 'home',
    generatedAt: '2030-01-15T09:04:00Z',
    source: 'LOCAL_PROJECTION',
    completeness: 'PARTIAL',
  },
  viewerUserId: active.userId,
  quickActions: [],
  communities: { status: 'UNAVAILABLE' },
  promotions: { status: 'UNAVAILABLE' },
  locations: [],
  additionalLinks: [],
  capabilities: { canCreateGame: false, canManageTournaments: false, canViewCommunities: false },
};
const training: UserUpcomingBookings['items'][number] = {
  kind: 'training',
  id: '00000000-0000-4000-8000-000000000041',
  title: 'Следующая тренировка',
  startsAt: '2030-01-17T09:00:00Z',
  venue: 'Зал',
  status: 'confirmed',
  route: '/trainings',
};
const upcoming: UserUpcomingBookings = {
  state: 'READY',
  version: 'legacy',
  generatedAt: dashboard.snapshot.generatedAt,
  staleAt: '2030-01-15T09:08:00Z',
  items: [
    training,
    { ...training, kind: 'game', id: paid.bookingId, title: 'Дубликат старой записи' },
    {
      ...training,
      kind: 'game',
      id: '00000000-0000-4000-8000-000000000042',
      title: 'Отдельная старая игра',
    },
  ],
};
const independent = {
  viewerUserId: active.userId,
  upcomingVersion: upcoming.version,
  bookingIds: ['00000000-0000-4000-8000-000000000042'],
};
function home(
  gameOrders: GameOrders,
  available = true,
  access = independent,
  base: typeof dashboard | null = dashboard,
) {
  return (
    <HomeDashboardPage
      dashboard={base}
      viewerFallback={{ id: active.userId, displayName: 'Игрок' }}
      viewer={null}
      tenantName="Учебный клуб"
      logoutBusy={false}
      onLogout={vi.fn()}
      onRetryViewer={vi.fn()}
      onRetryUpcoming={vi.fn()}
      notificationUnreadCount={0}
      upcoming={
        available
          ? { state: 'READY', value: upcoming }
          : { state: 'UNAVAILABLE', message: 'Нет данных' }
      }
      gameOrders={gameOrders}
      legacyGameAccess={access}
    />
  );
}
it('hides both game feeds until the home viewer is known and clears them when the viewer resets', () => {
  const source = ready(entry);
  const view = render(home(source, true, independent, null));
  fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
  const expectHidden = () => {
    expect(screen.queryByRole('article', { name: /Корт 2/ })).toBeNull();
    expect(screen.queryByText('Отдельная старая игра')).toBeNull();
  };
  expectHidden();
  view.rerender(home(source));
  expect(screen.getByRole('article', { name: /Корт 2/ })).toBeVisible();
  expect(screen.getByText('Отдельная старая игра')).toBeVisible();
  view.rerender(home(source, true, independent, null));
  expectHidden();
});
it('keeps upcoming orders, next training and a previous game with no score in separate positions even after staleness', async () => {
  const source = ready(previous, entry);
  render(home(source));
  fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
  const articles = screen.getAllByRole('article');
  const current = screen.getByRole('article', { name: /Корт 2/ });
  const next = screen.getByRole('article', { name: 'Следующая тренировка' });
  const past = screen.getByRole('article', { name: /Корт 1/ });
  expect(articles.indexOf(current)).toBeLessThan(articles.indexOf(next));
  expect(articles.indexOf(next)).toBeLessThan(articles.indexOf(past));
  expect(within(past).getByText(/Результат пока не указан/)).toBeVisible();
  expect(screen.queryByText('Дубликат старой записи')).toBeNull();
  expect(screen.getByText('Отдельная старая игра')).toBeVisible();
  fireEvent.click(within(current).getByRole('button', { name: /Открыть заказ/ }));
  expect(source.onOpenOrder).toHaveBeenCalledWith(paid.orderId);
  fireEvent.click(screen.getByRole('button', { name: 'Тренировки' }));
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  expect(screen.getByText('Следующая тренировка')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Все' }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText(/результат игры не указан/)).toBeVisible();
  expect(screen.getByText(/Корт 2/)).toBeVisible();
  expect(screen.getByText('Следующая тренировка')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Открыть заказ/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Обновить статус' })).toHaveLength(1);
});

it('does not disclose the previous account on a subsequent home render', () => {
  const view = render(home(ready(entry)));
  fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
  expect(screen.getByText(/Учебная станция/)).toBeVisible();
  view.rerender(home({ ...ready(entry), active: { ...active, userId: 'other' } }));
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Открыть заказ/ })).toBeNull();
  expect(screen.getByText('Следующая тренировка')).toBeVisible();
  expect(screen.queryByText('Дубликат старой записи')).toBeNull();
  expect(screen.queryByText('Отдельная старая игра')).toBeNull();
});

it('retains independently authorized legacy games on revocation only for the current viewer and snapshot', () => {
  const view = render(home(ready(entry)));
  fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
  view.rerender(home({ state: 'revoked' }));
  expect(screen.queryByText('Дубликат старой записи')).toBeNull();
  expect(screen.getByText('Отдельная старая игра')).toBeVisible();
  expect(screen.getByText('Следующая тренировка')).toBeVisible();
  view.rerender(home({ state: 'revoked' }, true, { ...independent, upcomingVersion: 'other' }));
  expect(screen.queryByText('Отдельная старая игра')).toBeNull();
  view.rerender(home({ state: 'revoked' }, true, { ...independent, viewerUserId: 'other' }));
  expect(screen.queryByText('Отдельная старая игра')).toBeNull();
});

it.each([
  ['missing entries', undefined],
  ['not an array', {}],
  ['null item', [null]],
  ['missing order', [{ ...entry, order: undefined }]],
  ['invalid station', [{ ...entry, station: 17 }]],
  ['invalid court', [{ ...entry, court: {} }]],
  ['null refund', [{ ...entry, refunds: [null] }]],
  ['not an array of refunds', [{ ...entry, refunds: 'missing' }]],
] as const)(
  'rejects a malformed source without taking down Home or the next training: %s',
  (_, entries) => {
    render(home({ ...ready(), entries: entries as unknown as Ready['entries'] }));
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    expect(screen.getByText('Запись недоступна')).toBeVisible();
    expect(screen.queryByText(/Учебная станция/)).toBeNull();
    expect(screen.queryByText('Дубликат старой записи')).toBeNull();
    expect(screen.getByText('Следующая тренировка')).toBeVisible();
  },
);

it('keeps each independent source visible if the other read fails', () => {
  const view = render(home(ready(entry), false));
  fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
  expect(screen.getByText('Корт забронирован')).toBeVisible();
  const onRefresh = vi.fn();
  view.rerender(home({ state: 'unavailable', onRefresh }));
  expect(screen.getByText('Следующая тренировка')).toBeVisible();
  expect(screen.getByText('Заказы игр временно недоступны')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }));
  expect(onRefresh).toHaveBeenCalledOnce();
});
