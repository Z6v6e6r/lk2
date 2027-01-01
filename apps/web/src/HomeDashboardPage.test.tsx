// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  BookingRecommendationPage,
  HomeBase,
  HomeDashboard,
  UserUpcomingBookings,
} from './auth-gateway.js';
import { HomeDashboardPage, UpcomingBookingCard } from './HomeDashboardPage.js';
import { stubIntersectionObserver } from './intersection-observer.test-helper.js';

const dashboard: HomeDashboard = {
  snapshot: {
    version: 'home-v1-promotions',
    generatedAt: '2026-07-17T12:00:00.000Z',
    staleAt: '2026-07-17T12:05:00.000Z',
    source: 'LOCAL_PROJECTION',
  },
  profile: {
    userId: '49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
    displayName: 'Анна Петрова',
    avatarUrl: null,
    balanceMinor: 0,
    currency: 'RUB',
    level: { label: 'C', value: 3, assessmentRequired: false },
  },
  counters: { unreadChats: 0, upcomingEvents: 0, activeSubscriptions: 0 },
  quickActions: [],
  upcoming: [],
  subscriptions: [],
  communities: [],
  promotion: null,
  promotions: {
    rotationEnabled: true,
    intervalSeconds: 6,
    items: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        eyebrow: 'Акция',
        title: 'Первая акция',
        description: 'Первая активная акция.',
        actionLabel: 'Подробнее',
        route: '/promotions/first',
        tone: 'lime',
        imageUrl: 'https://media.padlhub.test/desktop-first.webp',
        mobileImageUrl: 'https://media.padlhub.test/mobile-first.webp',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        eyebrow: 'Акция',
        title: 'Вторая акция',
        description: 'Вторая активная акция.',
        actionLabel: 'Подробнее',
        route: 'https://padlhub.ru/promo/second',
        tone: 'lime',
        imageUrl: 'https://media.padlhub.test/desktop-second.webp',
        mobileImageUrl: 'https://media.padlhub.test/mobile-second.webp',
      },
    ],
  },
  locations: [],
  additionalLinks: [],
  capabilities: {
    canCreateGame: false,
    canManageTournaments: false,
    canViewCommunities: false,
  },
};

const homeBase: HomeBase = {
  snapshot: {
    version: 'home-base-v1-promotions',
    generatedAt: dashboard.snapshot.generatedAt,
    source: 'LOCAL_PROJECTION',
    completeness: 'PARTIAL',
  },
  viewerUserId: dashboard.profile.userId,
  quickActions: dashboard.quickActions,
  communities: {
    status: 'READY',
    revision: '1',
    observedAt: dashboard.snapshot.generatedAt,
    staleAt: dashboard.snapshot.staleAt,
    value: dashboard.communities,
  },
  promotions: {
    status: 'READY',
    revision: '1',
    observedAt: dashboard.snapshot.generatedAt,
    staleAt: dashboard.snapshot.staleAt,
    value: {
      hero: dashboard.promotions,
      standard: dashboard.promotions,
    },
  },
  locations: dashboard.locations,
  additionalLinks: dashboard.additionalLinks,
  capabilities: dashboard.capabilities,
};

const defaultUpcoming: UserUpcomingBookings = {
  state: 'READY',
  version: dashboard.snapshot.version,
  generatedAt: dashboard.snapshot.generatedAt,
  staleAt: dashboard.snapshot.staleAt,
  items: dashboard.upcoming,
};

const independentSectionProps = {
  viewerFallback: {
    id: dashboard.profile.userId,
    displayName: dashboard.profile.displayName,
  },
  viewer: { state: 'READY' as const, value: dashboard.profile },
  upcoming: { state: 'READY' as const, value: defaultUpcoming },
  onRetryViewer: vi.fn(),
  onRetryUpcoming: vi.fn(),
};

function readyUpcoming(items: UserUpcomingBookings['items']): {
  readonly state: 'READY';
  readonly value: UserUpcomingBookings;
} {
  return { state: 'READY', value: { ...defaultUpcoming, items } };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Home return to profile', () => {
  it('opens the explicit canonical game association from My bookings despite a legacy route', () => {
    render(
      <UpcomingBookingCard
        item={{
          id: '88888888-8888-4888-8888-888888888888',
          gameId: '11111111-1111-4111-8111-111111111111',
          kind: 'game',
          title: 'Утренняя игра',
          startsAt: '2026-11-15T04:00:00Z',
          venue: 'Терехово',
          status: 'confirmed',
          route: '/games?event=88888888-8888-4888-8888-888888888888',
        }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Открыть' })).toHaveAttribute(
      'href',
      '/games/11111111-1111-4111-8111-111111111111',
    );
  });
  it.each(['default', 'v2', 'v3'] as const)(
    'returns %s Home to its profile without changing the selected tab',
    async (layoutVariant) => {
      let nextFrame: FrameRequestCallback | undefined;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        nextFrame = callback;
        return 1;
      });
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
      const activateUpcoming = vi.fn();
      const { container } = render(
        <HomeDashboardPage
          {...independentSectionProps}
          dashboard={homeBase}
          layoutVariant={layoutVariant}
          tenantName="ПадлхАБ"
          notificationUnreadCount={0}
          logoutBusy={false}
          onActivateUpcoming={activateUpcoming}
          onLogout={vi.fn()}
        />,
      );
      await act(async () => {
        await Promise.resolve();
      });
      const hero = container.querySelector('.fh-hero') as HTMLElement;
      let bottom = 400;
      vi.spyOn(hero, 'getBoundingClientRect').mockImplementation(() => ({ bottom }) as DOMRect);
      act(() => nextFrame?.(0));
      expect(screen.queryByRole('button', { name: 'Вернуться к шапке профиля' })).toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
      bottom = -1;
      fireEvent.scroll(window);
      act(() => nextFrame?.(0));

      const button = screen.getByRole('button', { name: 'Вернуться к шапке профиля' });
      const tablist = screen.getByRole('tablist', { name: 'Раздел записей' });
      expect(within(tablist).getAllByRole('tab')).toHaveLength(2);
      expect(tablist).not.toContainElement(button);
      fireEvent.click(button);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
      expect(screen.getByRole('tab', { name: 'Мои записи' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(activateUpcoming).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(container.querySelector('.fh-profile'));

      vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
      fireEvent.click(button);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' });
      bottom = 400;
      fireEvent.scroll(window);
      act(() => nextFrame?.(0));
      expect(screen.queryByRole('button', { name: 'Вернуться к шапке профиля' })).toBeNull();
    },
  );
});

describe('Home club and community switch', () => {
  it('keeps both selectors and the full directory outside the scrolling tiles', async () => {
    const club = {
      id: 'a8df730b-6a67-41a5-8772-48bca84f73bc',
      title: 'Парк',
      route: '/locations/a8df730b-6a67-41a5-8772-48bca84f73bc',
      courtCount: 4,
      imageUrl: 'https://media.padlhub.test/park.webp',
    };
    const secondId = 'c90add71-e3ca-49b0-aa22-fc989beae762';
    const loadPage = vi.fn().mockResolvedValue({
      items: [
        {
          id: secondId,
          title: 'Лига',
          route: `/communities/${secondId}`,
          logoUrl: null,
          isVerified: true,
          unreadChatCount: 2,
        },
      ],
      nextCursor: 'another-page',
    });
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
          locations: [
            club,
            {
              ...club,
              id: secondId,
              title: 'Летний клуб',
              route: `/locations/${secondId}`,
              imageUrl: null,
            },
          ],
        }}
        loadCommunityPage={loadPage}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const track = screen.getByRole('region', { name: 'Мои сообщества' });
    const clubs = screen.getByRole('button', { name: 'Клубы', pressed: false });
    const communities = screen.getByRole('button', { name: 'Сообщества', pressed: true });
    expect(track).not.toContainElement(clubs);
    expect(track).not.toContainElement(communities);
    expect(
      await within(track).findByRole('link', { name: 'Открыть сообщество «Лига»' }),
    ).toBeVisible();
    expect(within(track).getByText('Лига')).toBeVisible();
    const all = screen.getByRole('link', { name: 'Все сообщества' });
    expect(all).toHaveAttribute('href', '/communities');
    expect(all).not.toHaveTextContent(/\S/);
    expect(all.querySelectorAll('rect')).toHaveLength(4);
    expect(track).not.toContainElement(all);
    track.scrollLeft = 30;
    fireEvent.click(clubs);
    expect(track.scrollLeft).toBe(0);
    expect(clubs).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(track)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([club.route, `/locations/${secondId}`]);
    const allClubs = screen.getByRole('link', { name: 'Все клубы' });
    expect(allClubs).toHaveAttribute('href', '/locations');
    expect(allClubs).toHaveTextContent('Все клубы');
    expect(screen.queryByRole('link', { name: 'Все сообщества' })).toBeNull();
    expect(
      within(track).getByRole('link', { name: 'Открыть клуб «Парк»' }).querySelector('img'),
    ).toHaveAttribute('src', club.imageUrl);
    expect(within(track).getByText('ЛК')).toBeVisible();
    fireEvent.scroll(track);
    fireEvent.click(communities);
    expect(
      within(track).getByRole('group', { name: 'Лига, непрочитанных сообщений: 2' }),
    ).toBeVisible();
    expect(loadPage).toHaveBeenCalledOnce();
  });

  it('keeps the club directory reachable without a Home selection or community response', async () => {
    const loadPage = vi.fn().mockRejectedValue(new Error('unavailable'));
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          communities: { status: 'UNAVAILABLE' },
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        loadCommunityPage={loadPage}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.getByText('Загружаем сообщества…')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Клубы' }));
    expect(screen.getByText('Откройте каталог клубов')).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Все клубы' })).toHaveAttribute(
      'href',
      '/locations',
    );
    expect(screen.queryByText('Сообщества временно недоступны.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сообщества' }));
    expect(await screen.findByText('Сообщества временно недоступны.')).toBeVisible();
  });

  it('keeps the accessible directory link and uses the Figma search icon geometry', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        layoutVariant="v2"
        dashboard={{
          ...homeBase,
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const search = screen.getByRole('link', { name: 'Найти сообщество' });
    expect(search).toHaveAttribute('href', '/communities');
    expect(search.querySelector('span')).toHaveAttribute('aria-hidden', 'true');
    expect(search.querySelector('svg')).toHaveAttribute('viewBox', '0 0 16 16');
    expect(search.querySelector('circle')).toHaveAttribute('cx', '7.25');
    expect(search.querySelector('circle')).toHaveAttribute('cy', '7.25');
    expect(search.querySelector('circle')).toHaveAttribute('r', '4.5');
    expect(search.querySelector('circle')).toHaveAttribute('stroke-width', '1.2');
    expect(search.querySelector('path')).toHaveAttribute('d', 'm10.625 10.625 2.625 2.625');
  });
});

describe('Home promotion carousel', () => {
  it('uses the mobile WebP derivative and rotates active CUP promotions', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const heroPromotion = screen.getByRole('region', { name: 'Промо в шапке' });
    expect(
      within(heroPromotion).getByRole('link', { name: 'Акция: Первая акция' }),
    ).toHaveAttribute('href', '/promotions/first');
    expect(screen.queryByRole('region', { name: 'Акции' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const lowerPromotions = screen.getByRole('region', { name: 'Акции' });
    const first = within(lowerPromotions).getByRole('link', { name: 'Первая акция' });
    expect(first).toHaveAttribute('href', '/promotions/first');
    expect(first.querySelector('source')).toHaveAttribute(
      'srcset',
      'https://media.padlhub.test/mobile-first.webp',
    );

    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    expect(
      within(heroPromotion).getByRole('link', { name: 'Акция: Вторая акция' }),
    ).toHaveAttribute('href', 'https://padlhub.ru/promo/second');
    const second = within(lowerPromotions).getByRole('link', { name: 'Вторая акция' });
    expect(second).toHaveAttribute('href', 'https://padlhub.ru/promo/second');
    expect(second.querySelector('source')).toHaveAttribute(
      'srcset',
      'https://media.padlhub.test/mobile-second.webp',
    );
    expect(
      within(heroPromotion).getByRole('button', { name: 'Показать акцию «Вторая акция»' }),
    ).toHaveAttribute('aria-current', 'true');
  });
});

describe('Home progressive navigation', () => {
  it('provides a keyboard-accessible link to each community detail page', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
        dashboard={{
          ...homeBase,
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
          communities: {
            ...homeBase.communities,
            status: 'READY',
            revision: '1',
            observedAt: dashboard.snapshot.generatedAt,
            staleAt: dashboard.snapshot.staleAt,
            value: [
              {
                id,
                title: 'Мой клуб',
                logoUrl: null,
                isVerified: false,
                unreadChatCount: 0,
                route: `/communities/${id}`,
              },
            ],
          },
        }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Открыть сообщество «Мой клуб»' })).toHaveAttribute(
      'href',
      `/communities/${id}`,
    );
  });

  it('keeps local navigation and locations when optional Base sections are unavailable', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          communities: { status: 'UNAVAILABLE' },
          promotions: { status: 'UNAVAILABLE' },
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    expect(screen.getByRole('navigation', { name: 'Разделы клуба' })).toBeVisible();
    expect(screen.getByText('Сообщества временно недоступны.')).toBeVisible();
    const heroPromotion = screen.getByRole('region', { name: 'Промо в шапке' });
    expect(within(heroPromotion).getByRole('img', { name: 'Лето. Падел.' })).toHaveAttribute(
      'width',
      '670',
    );
    expect(screen.queryByText('Акции временно недоступны.')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Локации/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    expect(screen.getAllByText('Акции временно недоступны.')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: /Локации/ })).toBeVisible();
  });

  it('shows the local hero fallback when the CUP promotion deck is empty', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          promotions: {
            status: 'READY',
            revision: 'empty-promotions',
            observedAt: dashboard.snapshot.generatedAt,
            staleAt: dashboard.snapshot.staleAt,
            value: {
              hero: { rotationEnabled: false, intervalSeconds: 6, items: [] },
              standard: { rotationEnabled: false, intervalSeconds: 6, items: [] },
            },
          },
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const heroPromotion = screen.getByRole('region', { name: 'Промо в шапке' });
    expect(within(heroPromotion).getByRole('img', { name: 'Лето. Падел.' })).toBeVisible();
  });

  it('renders stale communities without the technical freshness notice', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          communities: {
            status: 'STALE',
            revision: '1',
            observedAt: dashboard.snapshot.generatedAt,
            staleAt: dashboard.snapshot.staleAt,
            value: dashboard.communities,
          },
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    expect(screen.getByRole('region', { name: 'Мои сообщества' })).toBeVisible();
    expect(screen.queryByText('Показаны последние доступные сообщества.')).not.toBeInTheDocument();
  });

  it('places additional sections after locations and routes certificates to the sale page', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          locations: [
            {
              id: 'a8df730b-6a67-41a5-8772-48bca84f73bc',
              title: 'Селигерская',
              courtCount: 5,
              imageUrl: null,
              route: '/locations/a8df730b-6a67-41a5-8772-48bca84f73bc',
            },
          ],
          additionalLinks: [
            { id: 'promotions', title: 'Все акции', route: '/promotions' },
            {
              id: 'gift_certificates',
              title: 'Подарочные сертификаты',
              route: '/gift-certificates',
            },
            { id: 'offers', title: 'Предложения', route: '/offers' },
          ],
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    expect(screen.queryByRole('region', { name: /локации/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Дополнительные разделы' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const locations = screen.getByRole('region', { name: /локации/i });
    const additional = screen.getByRole('navigation', { name: 'Дополнительные разделы' });
    expect(locations.nextElementSibling).toBe(additional);
    expect(
      within(additional).getByRole('link', { name: 'Подарочные сертификаты' }),
    ).toHaveAttribute('href', '/gift-certificates');
    expect(within(additional).getByRole('link', { name: 'Все акции' })).toHaveAttribute(
      'href',
      '/promotions',
    );
    expect(within(additional).getByRole('link', { name: 'Предложения' })).toHaveAttribute(
      'href',
      '/offers',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Для меня' }));
    expect(screen.queryByRole('region', { name: 'Акции' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /локации/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Дополнительные разделы' }),
    ).not.toBeInTheDocument();
  });

  it('shows the booking recommendations GIF while the personalized feed loads', () => {
    const loadBookingRecommendations = vi.fn(
      () => new Promise<BookingRecommendationPage>(() => undefined),
    );
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const loader = screen.getByRole('status', { name: 'Подбираем игры' });
    expect(loader.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringMatching(/booking-recommendations\.gif$/),
    );
  });

  it('uses the pulse preloader for Home V3 recommendations', () => {
    const loadBookingRecommendations = vi.fn(
      () => new Promise<BookingRecommendationPage>(() => undefined),
    );
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        layoutVariant="v3"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const loader = screen.getByRole('status', { name: 'Подбираем игры' });
    expect(loader).toHaveClass('fh-for-me-loader--pulse');
    expect(loader.querySelector('.fh-loader-pulse')).toBeInTheDocument();
    expect(loader.querySelectorAll('.fh-loader-pulse i')).toHaveLength(3);
    expect(loader.querySelector('img')).not.toBeInTheDocument();
  });

  it('shows only games and trainings and opens recommendations by default', async () => {
    const loadBookingRecommendations = vi.fn().mockResolvedValue({
      version: 'a'.repeat(64),
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    });
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const actions = screen.getByRole('navigation', { name: 'Разделы клуба' });
    expect(within(actions).getByRole('link', { name: 'Играть' })).toHaveAttribute('href', '/games');
    expect(within(actions).queryByRole('link', { name: 'Турниры' })).not.toBeInTheDocument();
    expect(within(actions).getByRole('link', { name: 'Тренироваться' })).toHaveAttribute(
      'href',
      '/trainings',
    );
    expect(
      within(screen.getByRole('tablist', { name: 'Раздел записей' }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Для меня', 'Мои записи']);
    expect(screen.getByRole('tab', { name: 'Мои записи' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(
      screen.getByRole('tab', { name: 'Мои записи' }).querySelector('.fh-booking-presence-dot'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Для меня' })).toHaveAttribute('aria-selected', 'true');
    expect(document.querySelector('.fh-preferences-edit')).toHaveAttribute(
      'href',
      '/profile#booking-preferences-title',
    );
    expect(container.querySelector('.figma-home-shell')).toHaveClass(
      'has-recommendations-scroll-peek',
    );
    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledOnce());
    expect(loadBookingRecommendations).toHaveBeenCalledWith({ limit: 6 });
    expect(screen.queryByText('Подходящие игры')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Настроить' })).not.toBeInTheDocument();
    expect(container.querySelector('.fh-for-me > header')).not.toBeInTheDocument();
    expect(container.querySelector('.fh-for-me .fh-bookings-footer')).not.toBeInTheDocument();
  });

  it('keeps the second Home variant independent and puts promotion before communities', () => {
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        tenantName="ПадлхАБ"
        layoutVariant="v2"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const hero = container.querySelector('.fh-hero--v2');
    const heroChildClasses = [...(hero?.children ?? [])].map((element) => element.className);
    expect(hero).toBeInTheDocument();
    expect(heroChildClasses.indexOf('fh-hero-promotion')).toBeLessThan(
      heroChildClasses.indexOf('fh-hero-communities'),
    );
  });

  it.each(['default', 'v2', 'v3'] as const)(
    'applies cards and rows to the same recommendations in the %s layout',
    async (layoutVariant) => {
      const page: BookingRecommendationPage = {
        version: 'display-test',
        generatedAt: '2026-07-18T09:00:00.000Z',
        staleAt: '2026-07-18T09:05:00.000Z',
        personalization: 'BASIC',
        items: [
          {
            kind: 'TRAINING',
            reasons: [],
            activity: {
              id: '55555555-5555-4555-8555-555555555555',
              kind: 'TRAINING',
              title: 'Тренировка для проверки отображения',
              startsAt: '2026-07-20T09:00:00.000Z',
              endsAt: '2026-07-20T10:00:00.000Z',
              timezone: 'Europe/Moscow',
              station: {
                id: '60000000-0000-4000-8000-000000000001',
                name: 'Тестовая станция',
                shortAddress: null,
              },
              levelRange: null,
              capacity: { total: 4, open: 2 },
              host: null,
              route: '/trainings/55555555-5555-4555-8555-555555555555',
            },
          },
        ],
        nextCursor: null,
      };
      const loadBookingRecommendations = vi.fn().mockResolvedValue(page);
      const props = {
        ...independentSectionProps,
        dashboard: homeBase,
        tenantName: 'ПадлхАБ',
        layoutVariant,
        notificationUnreadCount: 0,
        loadBookingRecommendations,
        logoutBusy: false,
        onLogout: vi.fn(),
      };
      const { container, rerender } = render(
        <HomeDashboardPage {...props} recommendationDisplay="CARDS" />,
      );
      await screen.findByText('Тренировка для проверки отображения');
      expect(container.querySelector('.booking-recommendations')).toHaveClass('is-photo-grid');
      expect(container.querySelector('.recommendation-grid-card')).toBeInTheDocument();
      expect(container.querySelector('.booking-activity-card')).not.toBeInTheDocument();

      // This slice is sparse, so the app also issues its expansion request. Wait for both requests
      // to settle before taking the baseline: a late expansion response would otherwise land after
      // the rerender and look like a fresh request.
      await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledTimes(2));
      const requestsBeforeDisplayChange = loadBookingRecommendations.mock.calls.length;
      rerender(<HomeDashboardPage {...props} recommendationDisplay="ROWS" />);
      expect(container.querySelector('.booking-recommendations')).not.toHaveClass('is-photo-grid');
      expect(container.querySelector('.recommendation-grid-card')).not.toBeInTheDocument();
      expect(container.querySelector('.booking-activity-card')).toHaveTextContent(
        'Тренировка для проверки отображения',
      );
      expect(loadBookingRecommendations).toHaveBeenCalledTimes(requestsBeforeDisplayChange);
    },
  );

  it.each([false, true])(
    'requests the selected date directly and supports retry: %s',
    async (failOnce) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-07-17T12:00:00Z'));
      const item: BookingRecommendationPage['items'][number] = {
        kind: 'TRAINING',
        reasons: [],
        activity: {
          id: '55555555-5555-4555-8555-555555555555',
          kind: 'TRAINING',
          title: 'Групповая тренировка уровень D',
          startsAt: '2026-07-31T09:00:00Z',
          endsAt: '2026-07-31T10:00:00Z',
          timezone: 'Europe/Moscow',
          station: {
            id: '60000000-0000-4000-8000-000000000001',
            name: 'Тестовая станция',
            shortAddress: null,
          },
          levelRange: null,
          capacity: { total: 4, open: 2 },
          host: null,
          route: '/trainings/test',
        },
      };
      const page: BookingRecommendationPage = {
        version: 'date-test',
        generatedAt: '2026-07-17T12:00:00Z',
        staleAt: '2026-07-17T12:05:00Z',
        personalization: 'BASIC',
        items: [],
        nextCursor: null,
      };
      let failed = false;
      const loader = vi.fn((input?: { phase?: string; cursor?: string; localDate?: string }) => {
        if (input?.localDate === '2026-07-31') {
          if (failOnce && !failed) {
            failed = true;
            return Promise.reject(new Error('test read failure'));
          }
          return Promise.resolve({ ...page, items: [item] });
        }
        return Promise.resolve(page);
      });
      render(
        <HomeDashboardPage
          {...independentSectionProps}
          dashboard={homeBase}
          tenantName="ПадлхАБ"
          layoutVariant="v3"
          notificationUnreadCount={0}
          logoutBusy={false}
          onLogout={vi.fn()}
          loadBookingRecommendations={loader}
        />,
      );
      const calendar = within(screen.getByLabelText('Фильтр рекомендаций по дате'));
      expect(calendar.getAllByRole('button')).toHaveLength(16);
      const lastDay = calendar.getByRole('button', { name: /пятница, 31 июля/i });
      fireEvent.click(lastDay);
      expect(
        screen.getByRole('status', { name: 'Загружаем события на выбранную дату' }),
      ).toHaveClass('fh-for-me-loader--pulse');
      if (failOnce) {
        await screen.findByRole('button', { name: 'Повторить поиск' });
        expect(loader.mock.calls.filter(([input]) => input?.localDate)).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Повторить поиск' }));
      }
      await screen.findByRole('link', { name: 'Групповая тренировка D' });
      expect(
        screen.queryByRole('status', { name: 'Загружаем события на выбранную дату' }),
      ).not.toBeInTheDocument();
      expect(loader).toHaveBeenCalledWith({ limit: 14, localDate: '2026-07-31' });
      expect(loader.mock.calls.some(([input]) => input?.cursor)).toBe(false);
      expect(lastDay).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(calendar.getByRole('button', { name: /суббота, 18 июля/i }));
      expect(
        screen.queryByRole('link', { name: 'Групповая тренировка D' }),
      ).not.toBeInTheDocument();
      expect(
        await screen.findByText('На выбранную дату подходящих событий нет.'),
      ).toBeInTheDocument();
      fireEvent.click(calendar.getByRole('button', { name: /суббота, 18 июля/i }));
      expect(calendar.getByRole('button', { name: 'Все даты' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    },
  );

  it('marks the third Home variant and requests its first 14 recommendations', async () => {
    const loadBookingRecommendations = vi.fn().mockResolvedValue({
      version: 'a'.repeat(64),
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    });
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          capabilities: { ...homeBase.capabilities, canViewCommunities: true },
        }}
        tenantName="ПадлхАБ"
        layoutVariant="v3"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledWith({ limit: 14 }));
    expect(container.querySelector('.figma-home-shell')).toHaveClass(
      'is-home-v3',
      'has-recommendations-scroll-peek',
    );
    expect(container.querySelector('.fh-hero--v3')).toHaveClass('fh-hero--v2');
    const hero = container.querySelector('.fh-hero--v3');
    const heroChildClasses = [...(hero?.children ?? [])].map((element) => element.className);
    expect(heroChildClasses.indexOf('fh-hero-communities')).toBeLessThan(
      heroChildClasses.indexOf('fh-hero-promotion'),
    );
    expect(screen.queryByRole('link', { name: 'Все рекомендации' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Настроить' })).not.toBeInTheDocument();
    expect(container.querySelector('.fh-main-box > .fh-promotions')).not.toBeInTheDocument();
    expect(container.querySelector('.fh-main-box > .fh-lower')).not.toBeInTheDocument();
    expect(container.querySelector('.fh-v3-my-extras')).not.toBeInTheDocument();
  });

  it('keeps the Home V3 request unchanged while rendering recommendations as ordinary rows', async () => {
    const loadBookingRecommendations = vi.fn().mockResolvedValue({
      version: 'b'.repeat(64),
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC' as const,
      items: [],
      nextCursor: null,
    });
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        layoutVariant="v3"
        recommendationDisplay="ROWS"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledWith({ limit: 14 }));
    expect(container.querySelector('.figma-home-shell')).toHaveClass(
      'is-home-v3-rows',
      'has-recommendations-scroll-peek',
    );
    expect(container.querySelector('.figma-home-shell')).not.toHaveClass('is-home-v3');
    expect(screen.queryByRole('link', { name: 'Все рекомендации' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Настроить' })).not.toBeInTheDocument();
  });

  it('places promotion, stations, and three links below History in the V3 My bookings tab', () => {
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={{
          ...homeBase,
          locations: [
            {
              id: 'a8df730b-6a67-41a5-8772-48bca84f73bc',
              title: 'Селигерская',
              courtCount: 5,
              imageUrl: null,
              route: '/locations/a8df730b-6a67-41a5-8772-48bca84f73bc',
            },
          ],
          additionalLinks: [
            { id: 'promotions', title: 'Все акции', route: '/promotions' },
            {
              id: 'gift_certificates',
              title: 'Подарочные сертификаты',
              route: '/gift-certificates',
            },
            { id: 'offers', title: 'Предложения', route: '/offers' },
          ],
        }}
        tenantName="ПадлхАБ"
        layoutVariant="v3"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));

    const history = screen.getByRole('button', { name: 'История посещений' });
    const services = screen.getByRole('region', { name: 'Сервисы клуба' });
    const locations = within(services).getByRole('region', { name: /локации/i });
    const promotion = within(services).getByRole('region', { name: 'Акции' });
    const additional = within(services).getByRole('navigation', {
      name: 'Дополнительные разделы',
    });

    expect(container.querySelector('.figma-home-shell')).toHaveClass('has-v3-my-extras');
    expect(history.compareDocumentPosition(services) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect([...services.children]).toEqual([promotion, locations, additional]);
    expect(within(additional).getAllByRole('link')).toHaveLength(3);
    expect(within(additional).getByRole('link', { name: 'Все акции' })).toHaveAttribute(
      'href',
      '/promotions',
    );
    expect(
      within(additional).getByRole('link', { name: 'Подарочные сертификаты' }),
    ).toHaveAttribute('href', '/gift-certificates');
    expect(within(additional).getByRole('link', { name: 'Предложения' })).toHaveAttribute(
      'href',
      '/offers',
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Для меня' }));
    expect(screen.queryByRole('region', { name: 'Сервисы клуба' })).not.toBeInTheDocument();
  });

  it('quietly retries partial CUP days and keeps the larger page and its cursor after bounded attempts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observer = stubIntersectionObserver();
    const page: BookingRecommendationPage = {
      version: 'display-test',
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC',
      items: [
        {
          kind: 'TRAINING',
          reasons: [],
          activity: {
            id: '55555555-5555-4555-8555-555555555555',
            kind: 'TRAINING',
            title: 'Тренировка для проверки отображения',
            startsAt: '2026-07-20T09:00:00.000Z',
            endsAt: '2026-07-20T10:00:00.000Z',
            timezone: 'Europe/Moscow',
            station: {
              id: '60000000-0000-4000-8000-000000000001',
              name: 'Тестовая станция',
              shortAddress: null,
            },
            levelRange: null,
            capacity: { total: 4, open: 2 },
            host: null,
            route: '/trainings/55555555-5555-4555-8555-555555555555',
          },
        },
      ],
      nextCursor: 'next-page',
    };

    const one = page.items[0]!;
    if (one.kind !== 'TRAINING') throw Error('fixture');
    const extra = {
      ...one,
      activity: {
        ...one.activity,
        id: '55555555-5555-4555-8555-555555555556',
        title: 'Второе событие',
      },
    };
    const initial = { ...page, items: [one, extra], incomplete: true, homeComplete: true };
    const load = vi.fn().mockResolvedValue(initial);
    const view = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        earlyRecommendations={{ preview: Promise.resolve(page), initial: Promise.resolve(initial) }}
        loadBookingRecommendations={load}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText('Второе событие')).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90000);
      });
      expect(load).toHaveBeenCalledTimes(3);
      expect(screen.getByText('Второе событие')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Повторить загрузку' })).toBeVisible();
      load.mockResolvedValueOnce({ ...page, items: [], nextCursor: null });
      await act(async () => {
        observer.triggerLoadMoreSentinel();
        await Promise.resolve();
      });
      expect(load).toHaveBeenLastCalledWith({ limit: 12, cursor: 'next-page' });
      expect(screen.getByRole('button', { name: 'Повторить загрузку' })).toBeVisible();
    } finally {
      view.unmount();
      observer.restore();
      vi.useRealTimers();
    }
  });

  it('stops scroll retries after pagination failure and resumes only on explicit retry', async () => {
    const observer = stubIntersectionObserver();
    const page: BookingRecommendationPage = {
      version: 'display-test',
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC',
      items: [
        {
          kind: 'TRAINING',
          reasons: [],
          activity: {
            id: '55555555-5555-4555-8555-555555555555',
            kind: 'TRAINING',
            title: 'Тренировка для проверки отображения',
            startsAt: '2026-07-20T09:00:00.000Z',
            endsAt: '2026-07-20T10:00:00.000Z',
            timezone: 'Europe/Moscow',
            station: {
              id: '60000000-0000-4000-8000-000000000001',
              name: 'Тестовая станция',
              shortAddress: null,
            },
            levelRange: null,
            capacity: { total: 4, open: 2 },
            host: null,
            route: '/trainings/55555555-5555-4555-8555-555555555555',
          },
        },
      ],
      nextCursor: 'next-page',
    };
    const loadBookingRecommendations = vi
      .fn()
      .mockImplementation((request: { cursor?: string }) =>
        request.cursor ? Promise.reject(new Error('offline')) : Promise.resolve(page),
      );
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledTimes(2));
    const feed = container.querySelector('.booking-recommendations') as HTMLElement;
    observer.triggerLoadMoreSentinel();
    await screen.findByRole('button', { name: 'Повторить загрузку' });
    expect(feed).toContainElement(screen.getByRole('alert'));
    for (let i = 0; i < 10; i += 1) observer.triggerLoadMoreSentinel();
    expect(loadBookingRecommendations).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('tab', { name: 'Для меня' }));
    observer.triggerLoadMoreSentinel();
    expect(loadBookingRecommendations).toHaveBeenCalledTimes(3);
    loadBookingRecommendations.mockResolvedValueOnce({ ...page, nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(loadBookingRecommendations).toHaveBeenCalledTimes(4);
    expect(loadBookingRecommendations).toHaveBeenLastCalledWith({ limit: 12, cursor: 'next-page' });
    observer.triggerLoadMoreSentinel();
    expect(loadBookingRecommendations).toHaveBeenCalledTimes(4);
    observer.restore();
  });
  it('keeps an empty preview provisional and retries a failed full read', async () => {
    const page: BookingRecommendationPage = {
      version: 'test',
      generatedAt: '2026-07-18T09:00:00Z',
      staleAt: '2099-07-18T09:05:00Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    };
    let fail!: (result: null) => void;
    const initial = new Promise<null>((resolve) => {
      fail = resolve;
    });
    const load = vi.fn().mockResolvedValue({ ...page, homeComplete: true });
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        earlyRecommendations={{ preview: Promise.resolve(page), initial }}
        loadBookingRecommendations={load}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Подбираем игры')).toBeVisible();
    expect(screen.queryByText(/Пока нет подходящих событий/)).toBeNull();
    fail(null);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByText(/Пока нет подходящих событий/);
    expect(load).toHaveBeenCalledOnce();
  });

  it('does not request a second expansion for a complete server page', async () => {
    const load = vi.fn().mockResolvedValue({ items: [], nextCursor: null, homeComplete: true });
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        loadBookingRecommendations={load}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );
    await screen.findByText(/Пока нет подходящих событий/);
    expect(load).toHaveBeenCalledOnce();
  });

  it('expands a sparse initial recommendation slice once and does not reload on the active tab', async () => {
    const loadBookingRecommendations = vi.fn().mockResolvedValue({
      version: 'a'.repeat(64),
      generatedAt: '2026-07-18T09:00:00.000Z',
      staleAt: '2026-07-18T09:05:00.000Z',
      personalization: 'BASIC',
      items: [],
      nextCursor: null,
    });
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        loadBookingRecommendations={loadBookingRecommendations}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledTimes(2));
    expect(loadBookingRecommendations.mock.calls).toEqual([
      [{ limit: 6 }],
      [{ limit: 6, phase: 'EXPANDED' }],
    ]);
    fireEvent.click(screen.getByRole('tab', { name: 'Для меня' }));
    await vi.waitFor(() => expect(loadBookingRecommendations).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Пока нет подходящих событий'),
    );
    expect(screen.queryByText('Персональная подборка')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Все рекомендации' })).not.toBeInTheDocument();
    expect(document.querySelector('.fh-preferences-edit')).toHaveAttribute(
      'href',
      '/profile#booking-preferences-title',
    );
  });
});

describe('Home viewer profile honesty', () => {
  it('renders a placeholder instead of 0 ₽ when the local profile omits the balance', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        viewer={{
          state: 'READY',
          value: {
            userId: dashboard.profile.userId,
            displayName: dashboard.profile.displayName,
            avatarUrl: null,
          },
        }}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const profileLink = screen
      .getByRole('heading', { level: 1, name: 'Анна Петрова' })
      .closest('a');
    expect(profileLink).not.toBeNull();
    const balanceLine = (profileLink as HTMLElement).querySelector('.fh-profile-copy small');
    expect(balanceLine).not.toBeNull();
    expect(balanceLine).toHaveTextContent('—');
    expect(balanceLine).not.toHaveTextContent('₽');
    expect(within(profileLink as HTMLElement).queryByText(/₽/)).not.toBeInTheDocument();
  });

  it('marks an omitted level as unknown instead of claiming level D', () => {
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        viewer={{
          state: 'READY',
          value: {
            userId: dashboard.profile.userId,
            displayName: dashboard.profile.displayName,
            avatarUrl: null,
          },
        }}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    expect(screen.getByRole('img', { name: 'Анна Петрова, уровень —, прогресс 0%' })).toBeVisible();
  });
});

describe('Home upcoming bookings', () => {
  it('keeps an unavailable booking source distinct from a confirmed empty list', () => {
    const onRetryUpcoming = vi.fn();
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={{
          state: 'UNAVAILABLE',
          message: 'Источник записей временно недоступен.',
        }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onRetryUpcoming={onRetryUpcoming}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));

    expect(screen.getByText('Мои записи временно недоступны')).toBeVisible();
    expect(screen.queryByText('Ближайших записей нет')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(onRetryUpcoming).toHaveBeenCalledOnce();
  });

  it('labels a stale booking envelope without hiding its last valid value', () => {
    const staleItem: UserUpcomingBookings['items'][number] = {
      id: '55555555-5555-4555-8555-555555555555',
      kind: 'training',
      title: 'Последняя доступная тренировка',
      startsAt: '2026-07-20T08:30:00.000Z',
      venue: 'ПадлхАБ · центральный корт',
      status: 'confirmed',
      route: '/trainings/55555555-5555-4555-8555-555555555555',
    };
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={{ state: 'STALE', value: { ...defaultUpcoming, items: [staleItem] } }}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));

    expect(screen.getByText(/Показаны последние доступные записи/)).toBeVisible();
    expect(screen.getByRole('heading', { name: staleItem.title })).toBeVisible();
  });

  it('shows an honest empty state instead of placeholder cards', () => {
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const bookings = screen.getByRole('region', { name: 'Мои записи' });
    expect(within(bookings).getByRole('status')).toHaveTextContent('Ближайших записей нет');
    expect(container.querySelectorAll('.fh-event')).toHaveLength(0);
    expect(screen.queryByText('Название игры')).not.toBeInTheDocument();
    expect(screen.queryByText('Ясенево · Паустовского, 4А')).not.toBeInTheDocument();
  });

  it('renders every card only from the server upcoming fields', () => {
    const upcoming: HomeDashboard['upcoming'] = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        kind: 'training',
        title: 'Тренировка с Марией',
        startsAt: '2026-07-18T10:15:00.000Z',
        venue: 'Селигерская · корт 1',
        status: 'waitlist',
        route: '/trainings/33333333-3333-4333-8333-333333333333',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'tournament',
        title: 'Кубок выходного дня',
        startsAt: '2026-07-19T08:30:00.000Z',
        venue: 'ПадлхАБ · центральный корт',
        status: 'payment_required',
        route: '/tournaments/44444444-4444-4444-8444-444444444444',
      },
    ];
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={readyUpcoming(upcoming)}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const cards = container.querySelectorAll('.fh-event');
    expect(cards).toHaveLength(2);

    const trainingCard = screen.getByRole('article', { name: 'Тренировка с Марией' });
    expect(within(trainingCard).getByText('Тренировка · Лист ожидания')).toBeInTheDocument();
    expect(within(trainingCard).getByText('Селигерская')).toBeInTheDocument();
    expect(trainingCard.querySelector('time')).toHaveAttribute('datetime', upcoming[0]?.startsAt);
    const trainingStartsAt = new Date(upcoming[0]?.startsAt ?? '');
    const trainingWeekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(
      trainingStartsAt,
    );
    expect(trainingCard.querySelector('time')).toHaveTextContent(
      `${new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(trainingStartsAt)}, ${trainingWeekday.endsWith('.') ? trainingWeekday : `${trainingWeekday}.`}, с ${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(trainingStartsAt)}`,
    );
    expect(within(trainingCard).getByRole('link', { name: 'Открыть' })).toHaveAttribute(
      'href',
      '/bookings',
    );

    const tournamentCard = screen.getByRole('article', { name: 'Кубок выходного дня' });
    expect(within(tournamentCard).getByText('Турнир · Нужна оплата')).toBeInTheDocument();
    expect(within(tournamentCard).getByText('ПадлхАБ')).toBeInTheDocument();
    expect(tournamentCard.querySelector('time')).toHaveAttribute('datetime', upcoming[1]?.startsAt);

    expect(container.querySelectorAll('.fh-event img')).toHaveLength(0);
    expect(container.querySelectorAll('.fh-event[href]')).toHaveLength(0);
    expect(screen.queryByText(/Рейтинговая игра|Френдли игра/)).not.toBeInTheDocument();
  });

  it('expands the Home bookings viewport to preview scrolling when more than two cards remain', () => {
    const upcoming: HomeDashboard['upcoming'] = Array.from({ length: 3 }, (_, index) => ({
      id: `${index + 1}3333333-3333-4333-8333-333333333333`,
      kind: 'game' as const,
      title: `Игра ${index + 1}`,
      startsAt: `2026-07-${18 + index}T10:15:00.000Z`,
      venue: 'Селигерская · корт 1',
      status: 'confirmed' as const,
      route: `/games/${index + 1}`,
    }));
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={readyUpcoming(upcoming)}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    expect(container.querySelector('.figma-home-shell')).toHaveClass('has-bookings-scroll-peek');
    expect(container.querySelectorAll('.fh-bookings-list > .fh-booking-entry')).toHaveLength(3);
  });

  it('filters real upcoming bookings across a two-week date rail', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-18T09:00:00.000Z'));
    const upcoming: HomeDashboard['upcoming'] = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        kind: 'training',
        title: 'Субботняя тренировка',
        startsAt: '2026-07-18T10:15:00.000Z',
        venue: 'Селигерская · корт 1',
        status: 'confirmed',
        route: '/trainings/33333333-3333-4333-8333-333333333333',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'game',
        title: 'Воскресный турнир',
        startsAt: '2026-07-19T08:30:00.000Z',
        venue: 'ПадлхАБ · центральный корт',
        status: 'waitlist',
        route: '/tournaments/44444444-4444-4444-8444-444444444444',
      },
    ];
    render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={readyUpcoming(upcoming)}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    const myBookingsTab = screen.getByRole('tab', { name: 'Мои записи' });
    expect(myBookingsTab.querySelector('.fh-booking-presence-dot')).toBeInTheDocument();
    fireEvent.click(myBookingsTab);
    const filter = screen.getByLabelText('Фильтр записей по дате');
    const allDates = within(filter).getByRole('button', { name: 'Все даты' });
    expect(allDates).toHaveAttribute('aria-pressed', 'true');
    const saturday = within(filter).getByRole('button', { name: /суббота, 18 июля/i });
    expect(saturday.querySelector('.fh-booking-presence-dot')).toBeInTheDocument();

    fireEvent.click(saturday);
    expect(allDates).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('article', { name: 'Субботняя тренировка' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Воскресный турнир' })).not.toBeInTheDocument();

    fireEvent.click(within(filter).getByRole('button', { name: /понедельник, 20 июля/i }));
    expect(screen.getByRole('status')).toHaveTextContent('По выбранным фильтрам записей нет');

    fireEvent.click(allDates);
    expect(allDates).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('article', { name: 'Субботняя тренировка' })).toBeVisible();
    expect(screen.getByRole('article', { name: 'Воскресный турнир' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Игры' }));
    expect(screen.queryByRole('article', { name: 'Субботняя тренировка' })).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Воскресный турнир' })).toBeVisible();

    const calendar = filter.querySelector('.fh-calendar');
    expect(calendar).not.toBeNull();
    expect(within(calendar as HTMLDivElement).getAllByRole('button')).toHaveLength(16);
    const lastDay = within(filter).getByRole('button', { name: /суббота, 1 августа/i });
    expect(lastDay).toBeInTheDocument();
    expect(
      within(filter).queryByRole('button', { name: /воскресенье, 2 августа/i }),
    ).not.toBeInTheDocument();
    fireEvent.click(lastDay);
    expect(lastDay).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('По выбранным фильтрам записей нет');
    fireEvent.click(allDates);
    expect(allDates).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('article', { name: 'Воскресный турнир' })).toBeVisible();
  });

  it('visibly explains an unavailable roster without rendering false free seats', () => {
    const item = {
      id: '55555555-5555-4555-8555-555555555555',
      kind: 'game' as const,
      title: 'Игра',
      startsAt: '2026-07-20T09:00:00.000Z',
      venue: 'Корт',
      status: 'confirmed' as const,
      route: '/games/55555555-5555-4555-8555-555555555555',
    };
    const { container, rerender } = render(<UpcomingBookingCard item={item} />);
    expect(screen.getByText('Состав временно недоступен')).toBeVisible();
    expect(
      container.querySelectorAll(
        '.fh-event__roster-placeholder .participant-avatar-stack__open-slot',
      ),
    ).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('Состав временно недоступен');
    rerender(
      <UpcomingBookingCard
        item={{ ...item, participants: [], openSlots: 2, roster: { state: 'UNAVAILABLE' } }}
      />,
    );
    expect(
      container.querySelectorAll(
        '.fh-event__roster-placeholder .participant-avatar-stack__open-slot',
      ),
    ).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('Состав временно недоступен');
    rerender(
      <UpcomingBookingCard
        item={{
          ...item,
          participants: [{ displayName: 'Игрок' }],
          openSlots: 1,
          roster: { state: 'STALE' },
        }}
      />,
    );
    expect(screen.getByText('Состав требует обновления')).toBeVisible();
    expect(container.querySelectorAll('.participant-avatar-stack__item')).toHaveLength(1);
    expect(container.querySelectorAll('.participant-avatar-stack__open-slot')).toHaveLength(1);
  });

  it('renders only roster data supplied by the Home projection', () => {
    const upcoming: HomeDashboard['upcoming'] = [
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'game',
        title: 'Игра с составом',
        startsAt: '2026-07-19T08:30:00.000Z',
        venue: 'ПадлхАБ · центральный корт',
        status: 'confirmed',
        route: '/games/44444444-4444-4444-8444-444444444444',
        participants: [
          {
            profileId: 'b1dc7c9c-1aed-448d-987e-3235a839b505',
            displayName: 'Иван Петров',
            firstName: 'Иван',
            lastName: 'Петров',
            nickname: 'ivan_p',
            avatarUrl: null,
            level: 'D+',
            levelValue: 2.86793,
          },
          {
            profileId: 'c4e17ec7-a696-4355-a0b9-7e1a5644a3a6',
            displayName: 'Мария Орлова',
            firstName: 'Мария',
            lastName: 'Орлова',
            nickname: null,
            avatarUrl: null,
            level: 'C',
            levelValue: 3.43844,
          },
        ],
        openSlots: 2,
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        kind: 'training',
        title: 'Запись без состава',
        startsAt: '2026-07-20T08:30:00.000Z',
        venue: 'ПадлхАБ · центральный корт',
        status: 'confirmed',
        route: '/trainings/55555555-5555-4555-8555-555555555555',
      },
    ];
    const { container } = render(
      <HomeDashboardPage
        {...independentSectionProps}
        dashboard={homeBase}
        upcoming={readyUpcoming(upcoming)}
        tenantName="ПадлхАБ"
        notificationUnreadCount={0}
        logoutBusy={false}
        onLogout={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Мои записи' }));
    const card = screen.getByRole('article', { name: 'Игра с составом' });
    expect(within(card).getByRole('link', { name: 'Открыть' })).toHaveAttribute(
      'href',
      '/games/44444444-4444-4444-8444-444444444444',
    );
    expect(within(card).getByLabelText('Участники записи')).toBeVisible();
    const participantAvatars = within(card).getAllByRole('img');
    expect(participantAvatars).toHaveLength(2);
    expect(participantAvatars[0]).toHaveAccessibleName(
      'Иван Петров · @ivan_p, уровень D+, прогресс 87%',
    );
    expect(participantAvatars[1]).toHaveAccessibleName('Мария Орлова, уровень C, прогресс 44%');
    expect(participantAvatars[0]).toHaveAttribute('data-progress', '87');
    expect(participantAvatars[1]).toHaveAttribute('data-progress', '44');
    expect(participantAvatars[0]).toHaveAttribute('data-size', '48');
    expect(participantAvatars[1]).toHaveAttribute('data-size', '48');
    expect(within(card).getByText('ИП')).toHaveAttribute('data-avatar-initials');
    expect(within(card).getByText('МО')).toHaveAttribute('data-avatar-initials');
    expect(within(card).queryByText('Мария Орлова')).not.toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: /Иван Петров/ })).not.toBeInTheDocument();
    expect(within(card).getAllByLabelText('Свободное место')).toHaveLength(2);
    expect(container.querySelectorAll('.fh-event.has-participants')).toHaveLength(1);
  });
});
