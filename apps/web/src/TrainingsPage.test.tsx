// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TrainingsPage } from './TrainingsPage.js';
import type { BookingRecommendationActivity } from './booking-activity-kind.js';
import type {
  AuthGateway,
  EventCatalogItem,
  EventCatalogPage,
  EventCatalogQuery,
} from './auth-gateway.js';

type TrainingCatalogItem = Extract<EventCatalogItem, { readonly activity: unknown }>;

const stationId = '11111111-1111-4111-8111-111111111111';

function training(
  overrides: Partial<BookingRecommendationActivity> = {},
): BookingRecommendationActivity {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'TRAINING',
    title: 'Падел групповая тренировка',
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 7_200_000).toISOString(),
    timezone: 'Europe/Moscow',
    station: {
      id: stationId,
      name: 'Терехово',
      shortAddress: 'г Москва, ул Нижние Мнёвники, д 12а',
    },
    court: {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Корт №2',
    },
    category: {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Для начинающих',
    },
    levelRange: { from: 'D', to: 'D+' },
    capacity: { total: 6, open: 3 },
    host: {
      displayName: 'Мария Орлова',
      avatarUrl:
        '/public/api/v1/local-padel/booking-activities/22222222-2222-4222-8222-222222222222/host-avatar',
      role: 'TRAINER',
    },
    route: '/trainings?event=22222222-2222-4222-8222-222222222222',
    ...overrides,
  };
}

function catalogItem(
  activity: BookingRecommendationActivity,
  kind: TrainingCatalogItem['kind'] = 'GROUP_TRAINING',
): TrainingCatalogItem {
  return { kind, activity };
}

function catalogPage(
  items: readonly TrainingCatalogItem[],
  options: { readonly nextCursor?: string | null; readonly totalMatched?: number } = {},
): EventCatalogPage {
  const activities = items.map((item) => item.activity);
  const categories = [
    ...new Map(
      activities.flatMap((activity) =>
        activity.category ? [[activity.category.id, activity.category.name] as const] : [],
      ),
    ),
  ].map(([id, name]) => ({
    id,
    name,
    count: activities.filter((activity) => activity.category?.id === id).length,
  }));
  const stations = [
    ...new Map(activities.map((activity) => [activity.station.id, activity.station.name] as const)),
  ].map(([id, name]) => ({
    id,
    name,
    count: activities.filter((activity) => activity.station.id === id).length,
  }));
  return {
    state: 'READY',
    snapshotVersion: 'a'.repeat(64),
    generatedAt: new Date().toISOString(),
    staleAt: new Date(Date.now() + 60_000).toISOString(),
    items: [...items],
    nextCursor: options.nextCursor ?? null,
    sourceStatus: [{ source: 'SCHEDULE', localDate: null, state: 'READY', errorCode: null }],
    totalMatched: options.totalMatched ?? items.length,
    facets: {
      kinds: [
        { kind: 'COACH_GAME', count: items.filter((item) => item.kind === 'COACH_GAME').length },
        {
          kind: 'GROUP_TRAINING',
          count: items.filter((item) => item.kind === 'GROUP_TRAINING').length,
        },
        { kind: 'SPLIT', count: items.filter((item) => item.kind === 'SPLIT').length },
      ],
      categories,
      stations,
    },
  };
}

function gateway(firstPage: EventCatalogPage): AuthGateway {
  return {
    listEventCatalog: vi.fn().mockResolvedValue(firstPage),
    continueEventCatalog: vi.fn().mockResolvedValue(
      catalogPage([], {
        nextCursor: null,
        totalMatched: firstPage.totalMatched ?? firstPage.items.length,
      }),
    ),
  } as unknown as AuthGateway;
}

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
} {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TrainingsPage', () => {
  it('shows the current group catalog including coach games with trainer and slot cards', async () => {
    const groupTraining = training();
    const coachGame = training({
      id: '55555555-5555-4555-8555-555555555555',
      title: 'Игра + тренер',
      category: {
        id: '66666666-6666-4666-8666-666666666666',
        name: 'Игра + тренер',
      },
      route: '/trainings?event=55555555-5555-4555-8555-555555555555',
    });
    const api = gateway(
      catalogPage([catalogItem(groupTraining), catalogItem(coachGame, 'COACH_GAME')]),
    );

    render(<TrainingsPage gateway={api} />);

    expect(await screen.findByText(groupTraining.title)).toBeInTheDocument();
    expect(screen.getAllByText(coachGame.title)).toHaveLength(2);
    expect(api.listEventCatalog).toHaveBeenCalledTimes(1);
    expect(api.listEventCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'TRAININGS',
        kinds: ['COACH_GAME', 'GROUP_TRAINING', 'SPLIT'],
        availability: 'INCLUDE_FULL',
        limit: 20,
      }),
      expect.any(AbortSignal),
    );
    expect(screen.getByRole('heading', { name: 'Тренировки' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Групповые тренировки' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Индивидуальные тренировки' })).toHaveAttribute(
      'href',
      '/coaches',
    );

    const card = screen.getByText(groupTraining.title).closest('article');
    expect(card).not.toBeNull();
    expect(within(card!).getByText('Тренировка').parentElement).toHaveClass(
      'booking-activity-card__kind--training',
    );
    expect(
      within(card!).getByText(`${groupTraining.station.name} · ${groupTraining.court?.name}`),
    ).toBeInTheDocument();
    expect(
      within(card!).queryByText('г Москва, ул Нижние Мнёвники, д 12а'),
    ).not.toBeInTheDocument();
    const trainerSlots = within(card!).getByLabelText('Тренер и свободные места');
    expect(within(trainerSlots).getByRole('img', { name: /Мария Орлова/ })).toBeInTheDocument();
    expect(
      within(within(trainerSlots).getByLabelText('Свободных мест: 3')).getAllByLabelText(
        'Свободное место',
      ),
    ).toHaveLength(3);
  });

  it('sends the selected PadlHub category to the server catalog query', async () => {
    const beginner = training();
    const advanced = training({
      id: '77777777-7777-4777-8777-777777777777',
      title: 'Тактическая тренировка',
      category: {
        id: '88888888-8888-4888-8888-888888888888',
        name: 'Тактика',
      },
      levelRange: { from: 'C', to: 'B' },
      route: '/trainings?event=77777777-7777-4777-8777-777777777777',
    });
    const initialPage = catalogPage([catalogItem(beginner), catalogItem(advanced)]);
    const filteredPage = catalogPage([catalogItem(advanced)]);
    const api = gateway(initialPage);
    vi.mocked(api.listEventCatalog)
      .mockResolvedValueOnce(initialPage)
      .mockResolvedValueOnce(filteredPage);
    const user = userEvent.setup();

    render(<TrainingsPage gateway={api} />);
    await screen.findByText(beginner.title);

    await user.click(screen.getByRole('button', { name: 'Все типы' }));
    const categoryFilter = screen.getByRole('group', { name: 'Типы тренировок' });
    await user.click(within(categoryFilter).getByRole('checkbox', { name: 'Тактика' }));

    await waitFor(() =>
      expect(api.listEventCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ categoryIds: [advanced.category!.id], limit: 20 }),
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(screen.queryByText(beginner.title)).not.toBeInTheDocument());
    expect(screen.getByText(advanced.title)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Убрать фильтр Тактика' })).toBeInTheDocument();
  });

  it('loads a 20 plus 1 catalog through the opaque continuation cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2035-04-02T10:00:00Z'));
    const activities = Array.from({ length: 21 }, (_, index) =>
      training({
        id: `22222222-2222-4222-8222-${String(index + 1).padStart(12, '0')}`,
        title: `Тренировка ${index + 1}`,
        route: `/trainings?event=${index + 1}`,
      }),
    );
    const firstPage = catalogPage(
      activities.slice(0, 20).map((item) => catalogItem(item)),
      {
        nextCursor: 'opaque-page-2',
        totalMatched: 21,
      },
    );
    const secondPage = catalogPage([catalogItem(activities[20]!)], {
      nextCursor: null,
      totalMatched: 21,
    });
    const api = gateway(firstPage);
    vi.mocked(api.continueEventCatalog).mockResolvedValueOnce(secondPage);
    const user = userEvent.setup();

    render(<TrainingsPage gateway={api} />);
    expect(await screen.findByText('Тренировка 20')).toBeInTheDocument();
    expect(screen.queryByText('Тренировка 21')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Показать ещё' }));

    await waitFor(() =>
      expect(api.continueEventCatalog).toHaveBeenCalledWith('opaque-page-2', 20, 'TRAININGS'),
    );
    expect(await screen.findByText('Тренировка 21')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).not.toBeInTheDocument();

    vi.mocked(api.listEventCatalog).mockResolvedValueOnce({
      ...firstPage,
      nextCursor: 'fresh-page-2',
    });
    vi.mocked(api.continueEventCatalog).mockResolvedValueOnce(
      catalogPage([catalogItem(training({ id: 'replaced', title: 'Новая вторая страница' }))]),
    );
    vi.setSystemTime(new Date('2035-04-02T10:05:01Z'));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText('Новая вторая страница')).toBeVisible();
    expect(screen.queryByText('Тренировка 21')).toBeNull();
    expect(api.continueEventCatalog).toHaveBeenLastCalledWith('fresh-page-2', 20, 'TRAININGS');
  });

  it.each([
    { now: '2035-04-01T20:30:00Z', nextDate: '2035-04-02' },
    { now: '2035-04-01T22:30:00Z', nextDate: '2035-04-03' },
  ])(
    'starts a new dated query and ignores the previous late response at $now',
    async ({ now, nextDate }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      const oldPage = deferred<EventCatalogPage>();
      const datedPage = deferred<EventCatalogPage>();
      const api = gateway(catalogPage([]));
      vi.mocked(api.listEventCatalog)
        .mockImplementationOnce(() => oldPage.promise)
        .mockImplementationOnce(() => datedPage.promise);
      const user = userEvent.setup();

      render(<TrainingsPage gateway={api} />);
      await waitFor(() => expect(api.listEventCatalog).toHaveBeenCalledTimes(1));
      const dateButtons = within(screen.getByLabelText('Выбор даты')).getAllByRole('button');

      await user.click(dateButtons[2]!);

      await waitFor(() => expect(api.listEventCatalog).toHaveBeenCalledTimes(2));
      const datedQuery = vi.mocked(api.listEventCatalog).mock.calls[1]?.[0] as EventCatalogQuery;
      expect(datedQuery.localDates).toEqual([nextDate]);
      const current = training({
        id: '99999999-9999-4999-8999-999999999999',
        title: 'Тренировка новой даты',
      });
      const stale = training({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        title: 'Устаревшая тренировка',
      });
      act(() => datedPage.resolve(catalogPage([catalogItem(current)])));
      expect(await screen.findByText(current.title)).toBeInTheDocument();

      act(() => oldPage.resolve(catalogPage([catalogItem(stale)])));
      await waitFor(() => expect(screen.queryByText(stale.title)).not.toBeInTheDocument());
      expect(screen.getByText(current.title)).toBeInTheDocument();
    },
  );
});

it('anchors the seven-day TRAININGS window to Moscow at the UTC day boundary', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2035-04-01T22:30:00Z'));
    const api = gateway(catalogPage([]));
    render(<TrainingsPage gateway={api} />);
    await waitFor(() => expect(api.listEventCatalog).toHaveBeenCalled());
    expect(api.listEventCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        localDates: [
          '2035-04-02',
          '2035-04-03',
          '2035-04-04',
          '2035-04-05',
          '2035-04-06',
          '2035-04-07',
          '2035-04-08',
        ],
      }),
      expect.any(AbortSignal),
    );
  } finally {
    vi.useRealTimers();
  }
});
it('navigates past the first week even when the current week is empty', async () => {
  const api = gateway(catalogPage([]));
  const user = userEvent.setup();
  render(<TrainingsPage gateway={api} />);
  const next = screen.getByRole('button', { name: 'Вперёд' });
  await waitFor(() => expect(next).toBeEnabled());
  await user.click(next);
  await waitFor(() => expect(api.listEventCatalog).toHaveBeenCalledTimes(2));
  const dates = vi.mocked(api.listEventCatalog).mock.calls.map(([q]) => q.localDates);
  expect(dates[1]).toHaveLength(7);
  expect(Date.parse(dates[1]![0]!) - Date.parse(dates[0]![0]!)).toBe(7 * 86400000);
});

it('refreshes an open directory across Moscow midnight, removing cancelled and started classes and showing added and moved classes', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-04-01T20:58:00Z'));
  const api = gateway(
    catalogPage([
      catalogItem(training({ title: 'Отменяемая' })),
      catalogItem(
        training({
          title: 'Уже началась',
          id: 'old',
          startsAt: new Date(Date.now() - 1000).toISOString(),
        }),
      ),
      catalogItem(training({ id: 'moved', title: 'Прежнее время' })),
    ]),
  );
  await act(async () => {
    render(<TrainingsPage gateway={api} />);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText('Отменяемая')).toBeVisible();
  expect(screen.queryByText('Уже началась')).toBeNull();
  vi.mocked(api.listEventCatalog).mockResolvedValue(
    catalogPage([
      catalogItem(training({ id: 'new', title: 'Новая группа' })),
      catalogItem(
        training({
          id: 'moved',
          title: 'Новое время',
          startsAt: '2035-04-01T23:00:00Z',
          endsAt: '2035-04-02T00:00:00Z',
        }),
      ),
    ]),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
  });
  expect(screen.queryByText('Отменяемая')).toBeNull();
  expect(screen.queryByText('Прежнее время')).toBeNull();
  expect(screen.getByText('Новая группа')).toBeVisible();
  expect(screen.getByText('Новое время')).toBeVisible();
  expect(vi.mocked(api.listEventCatalog).mock.lastCall?.[0].localDates[0]).toBe('2035-04-02');
});

it.each(['CATALOG_CURSOR_INVALID', 'CATALOG_CURSOR_EXPIRED'])(
  'restarts from the first page after %s',
  async (code) => {
    const api = gateway(catalogPage([catalogItem(training())], { nextCursor: 'previous-session' }));
    vi.mocked(api.continueEventCatalog).mockRejectedValueOnce(
      Object.assign(new Error('invalid'), { code }),
    );
    const user = userEvent.setup();
    render(<TrainingsPage gateway={api} />);
    await user.click(await screen.findByRole('button', { name: 'Показать ещё' }));
    const restart = await screen.findByRole('button', { name: 'Обновить список' });
    expect(screen.queryByRole('button', { name: 'Повторить загрузку' })).toBeNull();
    vi.mocked(api.listEventCatalog).mockResolvedValueOnce(
      catalogPage([catalogItem(training({ title: 'Свежее расписание' }))]),
    );
    await user.click(restart);
    expect(await screen.findByText('Свежее расписание')).toBeVisible();
    expect(api.continueEventCatalog).toHaveBeenCalledTimes(1);
    expect(api.listEventCatalog).toHaveBeenCalledTimes(2);
  },
);
