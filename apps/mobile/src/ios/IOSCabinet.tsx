import { MonthlyPurchasePanel } from '../../../web/src/MonthlyPurchasePanel.js';
import { ProfileLeaguesPage } from '../../../web/src/ProfileLeaguesPage.js';
import { ProfileGamesPage } from '../../../web/src/ProfileGamesPage.js';
import { ProfileLevelHistoryPage } from '../../../web/src/ProfileLevelHistoryPage.js';
import type {
  ProfileSettingsInputs,
  ProfileSettingsResults,
  ProfileSettingsResource,
} from '../../../web/src/native-profile-settings.js';
import { SubscriptionsPage } from '../../../web/src/SubscriptionsPage.js';
import { TrainingsPage } from '../../../web/src/TrainingsPage.js';
import { createIOSTrainingGateway } from './training-gateway.js';
import { TournamentChatPage } from '../../../web/src/TournamentChatPage.js';
import { createIOSTournamentChatGateway } from './tournament-chat-gateway.js';
import { IOSStationChats } from './IOSStationChats.js';
import { IOSGameCancel } from './IOSGameCancel.js';
import '../native-quarter-create.css';
import { QuarterCreatePanel } from '../../../web/src/QuarterCreatePanel.js';
import { createIOSQuarterGateway } from './quarter-gateway.js';
import { registerPlugin } from '@capacitor/core';
import {
  createAndroidPushController,
  initialAndroidPushState,
  type AndroidPushPlugin,
} from '../android-push.js';
import { TournamentDirectoryPage } from '../../../web/src/TournamentDirectoryPage.js';
import { TournamentDetailPage } from '../../../web/src/TournamentDetailPage.js';
import { createIOSTournamentGateway } from './tournament-gateway.js';
import { IOSNotifications } from './IOSNotifications.js';
import { IOSChats } from './IOSChats.js';
import { IOSDirectStart } from './IOSDirectStart.js';
import {
  IOSDirectController,
  directRecipient,
  readOtherProfile,
  playerIdPattern,
} from './direct-start.js';
import { readIOSConversations } from './chat-data.js';
import {
  CHATS_UNREAD_REFRESH_INTERVAL_MS,
  setChatsUnreadCount,
  totalUnreadConversations,
} from '../../../web/src/chats-unread.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AuthenticatedSession, PublicGameCardPage } from '@phub/api-sdk';
import {
  HomeDashboardPage,
  MainBottomNavigation,
  UpcomingBookingCard,
} from '../../../web/src/HomeDashboardPage.js';
import type {
  HomeSectionEnvelope,
  MainNavigationSection,
} from '../../../web/src/HomeDashboardPage.js';
import { ProfilePage } from '../../../web/src/ProfilePage.js';
import { LocationsPage } from '../../../web/src/LocationsPage.js';
import { LocationDetailPage } from '../../../web/src/LocationDetailPage.js';
import { GameCard } from '../../../web/src/GameCard.js';
import { ActivityHistoryPanel } from '../../../web/src/ActivityHistory.js';
import { createCabinetData, selfProfile } from './cabinet-data.js';
import type { CabinetData } from './cabinet-data.js';
import { useCabinetRoute } from './cabinet-navigation.js';
import type { IOSSession } from './session.js';
import '../../../web/src/styles.css';
import '../styles.css';
import './cabinet.css';

const unavailable = 'Не удалось загрузить данные. Проверьте связь и попробуйте ещё раз.';
type Query<T> = {
  readonly value: T | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly receivedAt: number;
  readonly retry: () => void;
};

function useQuery<T>(load: () => Promise<T>): Query<T> {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    attempt: number;
    query: Omit<Query<T>, 'retry'>;
  } | null>(null);
  useEffect(() => {
    let active = true;
    void load().then(
      (value) => {
        if (active)
          setResult({
            load,
            attempt,
            query: { value, error: null, loading: false, receivedAt: Date.now() },
          });
      },
      () => {
        if (active)
          setResult({
            load,
            attempt,
            query: { value: null, error: unavailable, loading: false, receivedAt: Date.now() },
          });
      },
    );
    return () => {
      active = false;
    };
  }, [load, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return {
    ...(result?.load === load && result.attempt === attempt
      ? result.query
      : { value: null, error: null, loading: true, receivedAt: 0 }),
    retry,
  };
}

function Navigation({ active }: { readonly active?: MainNavigationSection }): React.JSX.Element {
  return <MainBottomNavigation readOnly chatsAvailable {...(active ? { active } : {})} />;
}

function Page({
  title,
  children,
  active,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly active?: MainNavigationSection;
}): React.JSX.Element {
  return (
    <main className="games-page ios-cabinet-page">
      <header className="ios-cabinet-heading">
        <a href="/" aria-label="На главную">
          ←
        </a>
        <h1>{title}</h1>
      </header>
      {children}
      <Navigation {...(active ? { active } : {})} />
    </main>
  );
}

function QueryResult<T>({
  query,
  children,
}: {
  readonly query: Query<T>;
  readonly children: (value: T) => ReactNode;
}): React.JSX.Element {
  if (query.loading) return <p role="status">Загружаем…</p>;
  if (query.error || query.value === null)
    return (
      <div className="ios-cabinet-error">
        <p role="alert">{query.error ?? unavailable}</p>
        <button type="button" onClick={query.retry}>
          Повторить
        </button>
      </div>
    );
  return <>{children(query.value)}</>;
}

function Load<T>({
  load,
  title,
  children,
}: {
  readonly load: () => Promise<T>;
  readonly title: string;
  readonly children: (value: T) => ReactNode;
}): React.JSX.Element {
  const query = useQuery(load);
  return query.value === null ? (
    <Page title={title}>
      <QueryResult query={query}>{children}</QueryResult>
    </Page>
  ) : (
    <>{children(query.value)}</>
  );
}

function section<T>(query: Query<T>, stale = false): HomeSectionEnvelope<T> | null {
  return query.value !== null
    ? { state: stale ? 'STALE' : 'READY', value: query.value }
    : query.error
      ? { state: 'UNAVAILABLE', message: query.error }
      : null;
}

function Home({
  data,
  auth,
  onLogout,
}: {
  readonly data: CabinetData;
  readonly auth: AuthenticatedSession;
  readonly onLogout: () => void;
}): React.JSX.Element {
  const home = useQuery(data.home);
  const viewer = useQuery(data.profile);
  const bookings = useQuery(data.bookings);
  if (home.value === null)
    return (
      <Page title="Главная" active="home">
        <QueryResult query={home}>{() => null}</QueryResult>
        <button type="button" onClick={onLogout}>
          Выйти из аккаунта
        </button>
      </Page>
    );
  return (
    <QueryResult query={home}>
      {(dashboard) => (
        <HomeDashboardPage
          dashboard={dashboard}
          viewerFallback={auth.user}
          viewer={section(viewer)}
          upcoming={section(
            bookings,
            Boolean(
              bookings.value?.staleAt && Date.parse(bookings.value.staleAt) < bookings.receivedAt,
            ),
          )}
          tenantName="ПадлхАБ"
          layoutVariant="v3"
          notificationUnreadCount={0}
          notificationsAvailable={true}
          dateRecommendationsAvailable={false}
          navigation={<Navigation active="home" />}
          loadCommunityPage={data.communities}
          loadBookingRecommendations={data.recommendations}
          loadActivityHistory={data.history}
          logoutBusy={false}
          onRetryViewer={viewer.retry}
          onRetryUpcoming={bookings.retry}
          onLogout={onLogout}
        />
      )}
    </QueryResult>
  );
}

function OtherProfile({
  session,
  viewerId,
  userId,
  onLogout,
}: {
  readonly session: IOSSession;
  readonly viewerId: string;
  readonly userId: string;
  readonly onLogout: () => void;
}) {
  const load = useCallback(
    () => readOtherProfile(session, viewerId, userId),
    [session, viewerId, userId],
  );
  const profile = useQuery(load);
  if (!profile.value)
    return (
      <Page title="Профиль игрока">
        <QueryResult query={profile}>{() => null}</QueryResult>
      </Page>
    );
  return (
    <QueryResult query={profile}>
      {(value) => (
        <ProfilePage
          profile={value}
          logoutBusy={false}
          onLogout={onLogout}
          navigation={<Navigation />}
          publicProfileOrigin={session.configuration.apiBaseUrl}
          notificationsAvailable={false}
          friendsAvailable={false}
          subscriptionRenewalAvailable={false}
        />
      )}
    </QueryResult>
  );
}

function Profile({
  session,
  data,
  origin,
  onLogout,
}: {
  readonly session: IOSSession;
  readonly data: CabinetData;
  readonly origin: string;
  readonly onLogout: () => void;
}): React.JSX.Element {
  const profile = useQuery(data.profile);
  const dashboard = useQuery(data.dashboard);
  const preferences = useQuery(data.preferences);
  const privacy = useQuery(data.privacy);
  const [saved, setSaved] = useState<Partial<ProfileSettingsResults>>({});
  const [busy, setBusy] = useState<Partial<Record<ProfileSettingsResource, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<ProfileSettingsResource, string>>>({});
  const pending = useRef(new Set<ProfileSettingsResource>());
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function save<R extends ProfileSettingsResource>(
    resource: R,
    input: ProfileSettingsInputs[R],
  ): void {
    if (pending.current.has(resource)) return;
    const principal = session.quarterCreatePrincipal();
    if (!principal) return;
    pending.current.add(resource);
    setBusy((v) => ({ ...v, [resource]: true }));
    setErrors((v) => ({ ...v, [resource]: '' }));
    const current = () => alive.current && session.quarterCreatePrincipal() === principal;
    void session
      .updateProfileSettings(resource, input)
      .then(
        (value) => {
          if (current()) setSaved((v) => ({ ...v, [resource]: value }));
        },
        () => {
          if (current())
            setErrors((v) => ({
              ...v,
              [resource]: 'Не удалось сохранить. Обновите профиль и повторите.',
            }));
        },
      )
      .finally(() => {
        pending.current.delete(resource);
        if (current()) setBusy((v) => ({ ...v, [resource]: false }));
      });
  }

  if (profile.value === null)
    return (
      <Page title="Профиль" active="profile">
        <QueryResult query={profile}>{() => null}</QueryResult>
        <button type="button" onClick={onLogout}>
          Выйти из аккаунта
        </button>
      </Page>
    );
  return (
    <QueryResult query={profile}>
      {(value) => (
        <ProfilePage
          profile={selfProfile(value)}
          logoutBusy={false}
          onLogout={onLogout}
          navigation={<Navigation active="profile" />}
          supportAvailable={false}
          publicProfileOrigin={origin}
          notificationsAvailable={true}
          subscriptions={dashboard.value?.subscriptions ?? null}
          friendsAvailable={false}
          subscriptionRenewalAvailable={false}
          subscriptionsUnavailable={dashboard.error !== null}
          communities={dashboard.value ? { items: dashboard.value.communities } : null}
          communitiesError={dashboard.error}
          bookingPreferences={saved.preferences ?? preferences.value}
          bookingPreferencesBusy={busy.preferences || preferences.loading}
          bookingPreferencesError={errors.preferences || preferences.error}
          onSaveBookingPreferences={(input) => save('preferences', input)}
          privacySettings={saved.privacy ?? privacy.value}
          privacyBusy={busy.privacy || privacy.loading}
          privacyError={errors.privacy || privacy.error}
          onSavePrivacy={(input) => save('privacy', input)}
          stationChoices={
            dashboard.value?.locations.map((location) => ({
              id: location.id,
              name: location.title,
            })) ?? []
          }
        />
      )}
    </QueryResult>
  );
}

function Bookings({ data }: { readonly data: CabinetData }): React.JSX.Element {
  const query = useQuery(data.bookings);
  return (
    <Page title="Мои записи" active="games">
      <nav className="ios-cabinet-links" aria-label="Разделы записей">
        <a href="/games">Найти игру</a>
        <a href="/history">История посещений</a>
      </nav>
      <QueryResult query={query}>
        {(bookings) => (
          <>
            {bookings.staleAt && Date.parse(bookings.staleAt) < query.receivedAt ? (
              <p role="status">Данные могут быть неактуальны.</p>
            ) : null}
            {bookings.items.length ? (
              <div className="fh-bookings-list">
                {bookings.items.map((item) => (
                  <UpcomingBookingCard key={item.id} item={item} />
                ))}
              </div>
            ) : (
              <p role="status">Ближайших записей нет.</p>
            )}
          </>
        )}
      </QueryResult>
    </Page>
  );
}

function Games({ data }: { readonly data: CabinetData }): React.JSX.Element {
  const [kind, setKind] = useState<'ALL' | 'COACH_GAME'>('ALL');
  const load = useCallback(
    () =>
      data.games({ limit: 20, availability: 'INCLUDE_FULL', ...(kind === 'ALL' ? {} : { kind }) }),
    [data, kind],
  );
  const query = useQuery(load);
  const [more, setMore] = useState<PublicGameCardPage | null>(null);
  const [moreError, setMoreError] = useState(false);
  const [busy, setBusy] = useState(false);
  const page = more ?? query.value;
  // Filters are locked while a cursor is loading, so pages cannot cross filter snapshots.
  async function next(): Promise<void> {
    if (busy || !page?.nextCursor) return;
    setBusy(true);
    setMoreError(false);
    try {
      const next = await data.games({
        limit: 20,
        availability: 'INCLUDE_FULL',
        cursor: page.nextCursor,
        ...(kind === 'ALL' ? {} : { kind }),
      });
      setMore({
        ...next,
        items: [
          ...page.items,
          ...next.items.filter((game) => !page.items.some((item) => item.id === game.id)),
        ],
      });
    } catch {
      setMoreError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page title="Игры" active="games">
      <p className="ios-cabinet-note">Откройте игру, чтобы проверить доступные условия записи.</p>
      <label className="ios-cabinet-filter">
        Тип игры
        <select
          value={kind}
          disabled={busy}
          onChange={(event) => {
            setMore(null);
            setMoreError(false);
            setKind(event.target.value as typeof kind);
          }}
        >
          <option value="ALL">Все игры</option>
          <option value="COACH_GAME">Игры с тренером</option>
        </select>
      </label>
      <QueryResult query={query}>
        {() => (
          <>
            {page?.items.length ? (
              <div className="ios-cabinet-cards">
                {page.items.map((game) => (
                  <GameCard key={game.id} game={game} readOnly />
                ))}
              </div>
            ) : (
              <p role="status">Открытых игр пока нет.</p>
            )}
            {moreError ? (
              <p role="alert">Не удалось загрузить следующую страницу. Попробуйте ещё раз.</p>
            ) : null}
            {page?.nextCursor ? (
              <button type="button" disabled={busy} onClick={() => void next()}>
                {busy ? 'Загружаем…' : moreError ? 'Повторить' : 'Показать ещё'}
              </button>
            ) : null}
          </>
        )}
      </QueryResult>
    </Page>
  );
}

function Subscriptions({
  data,
  subscriptionId,
}: {
  readonly data: CabinetData;
  readonly subscriptionId?: string;
}): React.JSX.Element {
  return (
    <>
      <SubscriptionsPage
        loadDashboard={data.dashboard}
        {...(subscriptionId ? { subscriptionId } : {})}
      />
      <Navigation active="profile" />
    </>
  );
}

export function IOSCabinet({
  session,
  auth,
}: {
  readonly session: IOSSession;
  readonly auth: AuthenticatedSession;
}): React.JSX.Element {
  const route = useCabinetRoute();
  const tournamentChatGateway = useMemo(() => createIOSTournamentChatGateway(session), [session]);
  const monthlyGateway = useMemo(() => session.monthlyPurchaseGateway(), [session]);
  const quarterGateway = useMemo(() => createIOSQuarterGateway(session), [session]);
  const trainingGateway = useMemo(() => createIOSTrainingGateway(session), [session]);
  const tournamentGateway = useMemo(() => createIOSTournamentGateway(session), [session]);
  const directController = useMemo(
    () => new IOSDirectController(session, auth.user.id),
    [session, auth.user.id],
  );
  useEffect(() => {
    let active = true;
    setChatsUnreadCount(0);
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void readIOSConversations(session).then(
        (page) => {
          if (active) setChatsUnreadCount(totalUnreadConversations(page));
        },
        () => {
          if (active) setChatsUnreadCount(0);
        },
      );
    };
    refresh();
    const timer = window.setInterval(refresh, CHATS_UNREAD_REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      setChatsUnreadCount(0);
    };
  }, [session, auth.user.id]);
  const data = useMemo(() => createCabinetData(session, auth.user.id), [session, auth.user.id]);
  const [push, setPush] = useState(initialAndroidPushState);
  const [logoutError, setLogoutError] = useState<string>();
  const controller = useMemo(
    () =>
      createAndroidPushController(
        {
          getAndroidPushConfiguration: () => session.read((api) => api.getIOSPushConfiguration()),
          registerAndroidPushEndpoint: (input, key) =>
            session.read((api) => api.registerIOSPushEndpoint(input, key)),
          revokeAndroidPushEndpoint: (installation, key) =>
            session.read((api) => api.revokeIOSPushEndpoint(installation, key)),
        },
        setPush,
        registerPlugin<AndroidPushPlugin>('PadlHubIOSPush'),
        'IOS',
      ),
    [session],
  );
  useEffect(() => {
    const stop = controller.mount();
    controller.navigationReady();
    controller.sessionReady();
    return () => {
      controller.sessionExpired();
      stop();
    };
  }, [controller]);
  const path = route.split('?')[0]!;
  const tournamentChat =
    /^\/tournaments\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/chat$/.exec(
      route,
    );
  const detail =
    /^\/(locations|games)\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(
      path,
    );
  const logout = () => {
    session.closeQuarterCreate();
    session.closeTournament();
    setLogoutError(undefined);
    void controller
      .beforeLogout()
      .then(() => session.logout())
      .catch(() =>
        setLogoutError(
          'Не удалось отключить уведомления перед выходом. Проверьте связь и повторите.',
        ),
      );
  };
  let content: ReactNode;
  const chat = /^\/chats\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(
    path,
  );
  if (path === '/') content = <Home data={data} auth={auth} onLogout={logout} />;
  else if (tournamentChat)
    content = (
      <TournamentChatPage
        key={`${auth.context.tenantId}:${auth.context.userId}:${tournamentChat[1]}`}
        tournamentId={tournamentChat[1]!}
        principal={{ tenantId: auth.context.tenantId, userId: auth.context.userId }}
        gateway={tournamentChatGateway}
      />
    );
  else if (path === '/station-chats') content = <IOSStationChats session={session} />;
  else if (path === '/games/new')
    content = (
      <QuarterCreatePanel
        gateway={quarterGateway}
        principal={{ tenantId: auth.context.tenantId, userId: auth.context.userId }}
        navigate={(url) => {
          window.history.pushState(null, '', url);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }}
      />
    );
  else if (path === '/chats/new')
    content = <IOSDirectStart controller={directController} recipient={directRecipient(route)} />;
  else if (path === '/chats' || chat)
    content = (
      <IOSChats
        session={session}
        userId={auth.user.id}
        {...(chat ? { conversationId: chat[1]! } : {})}
      />
    );
  else if (route === '/profile/games')
    content = (
      <ProfileGamesPage
        key={auth.context.tenantId + ':' + auth.user.id}
        userId={auth.user.id}
        loadHistory={data.history}
      />
    );
  else if (route === '/profile/leagues')
    content = (
      <ProfileLeaguesPage
        key={auth.context.tenantId + ':' + auth.user.id}
        userId={auth.user.id}
        loadHistory={data.history}
      />
    );
  else if (route === '/profile/level-history')
    content = (
      <ProfileLevelHistoryPage
        key={auth.context.tenantId + ':' + auth.user.id}
        userId={auth.user.id}
        load={data.levelHistory}
      />
    );
  else if (path === '/profile' || path === `/profile/${auth.user.id}`)
    content = (
      <Profile
        session={session}
        data={data}
        origin={session.configuration.apiBaseUrl}
        onLogout={logout}
      />
    );
  else if (
    route === path &&
    path.startsWith('/profile/') &&
    playerIdPattern.test(path.slice('/profile/'.length))
  )
    content = (
      <OtherProfile
        session={session}
        viewerId={auth.user.id}
        userId={path.slice('/profile/'.length)}
        onLogout={logout}
      />
    );
  else if (path === '/notifications')
    content = (
      <IOSNotifications
        session={session}
        push={push}
        onEnable={() => void controller.enable().catch(() => undefined)}
        onDisable={() => void controller.disable().catch(() => undefined)}
      />
    );
  else if (path === '/trainings') {
    const eventId = new URLSearchParams(route.split('?')[1] ?? '').get('event') ?? undefined;
    content = (
      <TrainingsPage
        gateway={trainingGateway}
        principal={{ tenantId: auth.context.tenantId, userId: auth.context.userId }}
        {...(eventId ? { eventId } : {})}
      />
    );
  } else if (path === '/tournaments') {
    const id = new URLSearchParams(route.split('?')[1] ?? '').get('event');
    content = id ? (
      <TournamentDetailPage
        gateway={tournamentGateway}
        chatAvailable
        tournamentId={id}
        principal={{ tenantId: auth.context.tenantId, userId: auth.context.userId }}
      />
    ) : (
      <TournamentDirectoryPage gateway={tournamentGateway} />
    );
  } else if (
    route === '/bookings?scope=history&kind=GAME' ||
    route === '/bookings?scope=history&kind=TOURNAMENT'
  ) {
    const kind = route.endsWith('=GAME') ? 'GAME' : 'TOURNAMENT';
    content = (
      <Page title="История посещений" active="games">
        <ActivityHistoryPanel key={kind} active initialKind={kind} loadHistory={data.history} />
      </Page>
    );
  } else if (path === '/bookings') content = <Bookings data={data} />;
  else if (path === '/games') content = <Games data={data} />;
  else if (path === '/history')
    content = (
      <Page title="История посещений" active="games">
        <ActivityHistoryPanel active loadHistory={data.history} />
      </Page>
    );
  else if (
    path === '/subscriptions' ||
    /^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      path,
    )
  )
    content = (
      <>
        <MonthlyPurchasePanel
          gateway={monthlyGateway}
          principal={{ tenantId: auth.context.tenantId, userId: auth.context.userId }}
        />
        <Subscriptions
          data={data}
          {...(path === '/subscriptions'
            ? {}
            : { subscriptionId: path.slice('/subscriptions/'.length).toLowerCase() })}
        />
      </>
    );
  else if (path === '/locations')
    content = (
      <Load title="Локации" load={data.locations}>
        {(locations) => <LocationsPage locations={locations} navigation={<Navigation />} />}
      </Load>
    );
  else if (detail?.[1] === 'locations')
    content = (
      <Load title="Локация" load={() => data.location(detail[2]!)}>
        {(location) => <LocationDetailPage location={location} navigation={<Navigation />} />}
      </Load>
    );
  else if (detail?.[1] === 'games')
    content = (
      <Load title="Игра" load={() => data.game(detail[2]!)}>
        {(game) => (
          <Page title="Игра" active="games">
            <IOSGameCancel key={game.id} game={game} session={session} />
            <p className="ios-cabinet-note">Запись и оплата пока недоступны.</p>
          </Page>
        )}
      </Load>
    );
  else
    content = (
      <Page title="Раздел пока недоступен">
        <p>Этот раздел ещё не подключён в приложении.</p>
        <a href="/">Вернуться на главную</a>
      </Page>
    );
  return (
    <div className="ios-cabinet">
      <nav className="native-quarter-navigation" aria-label="Разделы приложения">
        <a href="/station-chats">Чаты сообществ</a>
        <a href="/chats">Личные и игровые чаты</a>
        <a href="/games/new?quarterCreate=1">Игра по подписке</a>
        <a href="/tournaments">Турниры</a>
        <a href="/trainings">Тренировки</a>
      </nav>
      {logoutError ? <p role="alert">{logoutError}</p> : null}
      <div key={path}>{content}</div>
    </div>
  );
}
