import { cancelGameAndRead } from './game-cancel-readback.js';
import { GameSelfLeaveAttempts } from './game-self-leave-attempt.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { BookingActivityCard } from './BookingRecommendations.js';
import { GameCard, type GameCardAction, type GameCardModel } from './GameCard.js';
import { GameDetailView, type GameDetailTab } from './GameDetailView.js';
import { UpcomingGameDetailView } from './UpcomingGameDetailView.js';
import { handleGameDetailBack } from './game-detail-navigation.js';
import { GameJoinSubscriptionPicker } from './GameJoinSubscriptionPicker.js';
import { LegacyGameDiscovery } from './LegacyGameDiscovery.js';
import { MainBottomNavigation, type HomeUpcomingItem } from './HomeDashboardPage.js';
import { TournamentSummaryCard } from './TournamentSummaryCard.js';
import {
  rememberGameChatNavigation,
  type GameChatNavigationScope,
} from './game-chat-navigation.js';
import { profileUserIdForParticipant } from './game-participant-profile.js';
import { waitForGameRevision } from './game-revision-readback.js';
import {
  GameJoinAttemptError,
  beginGameJoinAttempt,
  browserGameJoinAttemptLockManager,
  browserGameJoinAttemptStorage,
  discardGameJoinAttempt,
  loadGameJoinAttempt,
  releaseNotFoundGameJoinAttempt,
  releaseUndispatchedGameJoinAttempt,
  resolveGameJoinAttempt,
  withGameJoinDispatchGuard,
  type GameJoinAttempt,
  type GameJoinAttemptLockManager,
  type GameJoinAttemptPrincipal,
} from './game-join-attempt.js';
import {
  checkGameJoinConditions,
  classifyGameJoinErrorCode,
  classifyGameJoinOperation,
  classifyGameJoinReadbackNotFound,
  ensureFreshGameJoinConsent,
  gameJoinConditionsUnavailableMessage,
  gameJoinServiceBlockedMessage,
  gameJoinPaymentUnavailableMessage,
  gameJoinFlowBlocksPurchase,
  gameJoinRecoveryState,
  gameJoinRequiresPaidFlow,
  gameJoinSubscriptionRequiredMessage,
  readGameJoinCommandResult,
  readGameJoinConditions,
  readUncertainGameJoinError,
  reduceGameJoinFlow,
  type GameJoinCommandResultView,
  type GameJoinFlowState,
} from './game-join-flow.js';
import type {
  AuthGateway,
  EventCatalogItem,
  EventCatalogPage,
  EventCatalogQuery,
  GameCard as ViewerGameCard,
  GameCommandResult,
  LevelAssessmentDefinition,
  PlayerLevelState,
  PublicGameCard,
} from './auth-gateway.js';
import { readGamesListNavigation, saveGamesListNavigation } from './games-list-navigation.js';
import { usePaginatedEventSearch } from './usePaginatedEventSearch.js';

type GamesTab = 'DISCOVER' | 'UPCOMING';

type GameKindFilter = 'GAME' | 'COACH_GAME' | 'TOURNAMENT';
type GameLevelRangeFilter = 'ALL' | 'D_C_PLUS' | 'C_C_PLUS' | 'C_B_PLUS' | 'B_A';
type GameStartAfterFilter = 'ALL' | '18:00';
type CatalogLevel = NonNullable<EventCatalogQuery['levelFrom']>;

const catalogLevels: readonly CatalogLevel[] = ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'];

const gameKindOptions: readonly {
  readonly value: GameKindFilter;
  readonly label: string;
}[] = [
  { value: 'GAME', label: 'Игра' },
  { value: 'COACH_GAME', label: 'Игра + Тренер' },
  { value: 'TOURNAMENT', label: 'Турнир' },
];

const levelRangeFilters = {
  ALL: null,
  D_C_PLUS: { from: 'D', to: 'C+' },
  C_C_PLUS: { from: 'C', to: 'C+' },
  C_B_PLUS: { from: 'C', to: 'B+' },
  B_A: { from: 'B', to: 'A' },
} as const;

const levelRangeLabels: Readonly<Record<GameLevelRangeFilter, string>> = {
  ALL: 'Любой уровень',
  D_C_PLUS: 'D–C+',
  C_C_PLUS: 'C–C+',
  C_B_PLUS: 'C–B+',
  B_A: 'B–A',
};

const weekdayFormatter = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' });
const dayFormatter = new Intl.DateTimeFormat('ru-RU', { day: '2-digit' });
const LEVEL_RECOVERY_STORAGE_KEY = 'phub.pending-level-recovery.v1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isCatalogLevel(value: string): value is CatalogLevel {
  return catalogLevels.some((level) => level === value);
}

function clearPendingLevelRecovery(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(LEVEL_RECOVERY_STORAGE_KEY);
  } catch {
    // The authoritative command result does not depend on browser storage cleanup.
  }
}

function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

type GamesCatalogQuery = Omit<EventCatalogQuery, 'surface' | 'kinds'> & {
  readonly surface: 'GAMES';
  readonly kinds: GameKindFilter[];
};

type GamesCatalogMetadata = Pick<
  EventCatalogPage,
  'state' | 'totalMatched' | 'facets' | 'sourceStatus' | 'staleAt'
>;

function mergeStations(
  current: readonly { readonly id: string; readonly name: string }[],
  incoming: readonly { readonly id: string; readonly name: string }[],
): readonly { readonly id: string; readonly name: string }[] {
  const merged = new Map(current.map((station) => [station.id, station.name]));
  incoming.forEach((station) => merged.set(station.id, station.name));
  return [...merged]
    .map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name, 'ru-RU'));
}

function FilterTypeIcon(): React.JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1.2" />
      <rect x="12" y="2.5" width="5.5" height="5.5" rx="1.2" />
      <rect x="2.5" y="12" width="5.5" height="5.5" rx="1.2" />
      <rect x="12" y="12" width="5.5" height="5.5" rx="1.2" />
    </svg>
  );
}

function FilterStationIcon(): React.JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <path d="M16.5 8.3c0 4.5-6.5 9.2-6.5 9.2S3.5 12.8 3.5 8.3a6.5 6.5 0 1 1 13 0Z" />
      <circle cx="10" cy="8" r="2.2" />
    </svg>
  );
}

function MultiSelectFilter({
  ariaLabel,
  icon,
  options,
  selectedValues,
  summary,
  wide = false,
  onToggle,
}: {
  readonly ariaLabel: string;
  readonly icon: React.JSX.Element;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly selectedValues: readonly string[];
  readonly summary: string;
  readonly wide?: boolean;
  readonly onToggle: (value: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleDocumentClick = (event: MouseEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('click', handleDocumentClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocumentClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className={`games-multiselect${wide ? ' games-multiselect--wide' : ''}`} ref={rootRef}>
      <button
        className="games-multiselect__trigger"
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
      >
        {icon}
        <span>{summary}</span>
        <span className="games-filter-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>
      {open ? (
        <div className="games-multiselect__menu" id={menuId} role="group" aria-label={ariaLabel}>
          {options.map((option) => (
            <label key={option.value}>
              <input
                type="checkbox"
                checked={selectedValues.includes(option.value)}
                onChange={() => onToggle(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FilterSlidersIcon(): React.JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <path d="M2.5 5h6M12.5 5h5M2.5 15h4M10.5 15h7M2.5 10h10M16.5 10h1" />
      <circle cx="10.5" cy="5" r="2" />
      <circle cx="8.5" cy="15" r="2" />
      <circle cx="14.5" cy="10" r="2" />
    </svg>
  );
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    switch ((error as { readonly code?: unknown }).code) {
      case 'GAME_FULL':
        return 'Свободное место уже заняли. Обновили состав игры.';
      case 'GAME_ALREADY_JOINED':
        return 'Вы уже участвуете в этой игре.';
      case 'GAME_JOIN_CUTOFF_PASSED':
        return 'Запись уже закрыта.';
      case 'GAME_REVISION_CONFLICT':
        return 'Состав изменился. Проверьте актуальные места и повторите.';
      case 'GAME_NOT_FOUND':
        return 'Игра больше недоступна.';
      case 'GAME_NOT_CANCELLABLE':
        return 'Игру уже нельзя отменить. Обновили её состояние.';
      case 'GAME_PAYMENT_REQUIRED':
        return 'Платёжный контур этой игры пока недоступен.';
      case 'GAME_PRICE_CONFIRMATION_REQUIRED':
        return 'Цена изменилась или ещё не подтверждена. Подтвердите актуальную цену.';
      case 'GAME_SUBSCRIPTION_SELECTION_REQUIRED':
        return 'Выберите подписку, по которой хотите записаться.';
      case 'GAME_SERVICE_BLOCKED':
        return 'Эта услуга недоступна по правилам клуба. Оплата не снимает этот запрет.';
      case 'GAME_RECONCILIATION_REQUIRED':
        return 'Предыдущая попытка ещё не завершена. Проверьте статус операции.';
      case 'GAME_COMMERCIAL_ATTEMPT_CONFLICT':
        return 'Ключ операции уже использован для другой записи. Проверьте статус исходной операции.';
      case 'GAME_OWNER_UNAVAILABLE':
        return 'Статус операции не подтверждён. Сохраняем попытку и проверяем статус.';
      case 'LEVEL_NOT_ALLOWED':
        return 'Эта игра рассчитана на другой уровень.';
      case 'PLAYER_LEVEL_UNKNOWN':
      case 'LEVEL_SCALE_VERSION_MISMATCH':
        return 'Не удалось подтвердить актуальный уровень. Обновите профиль и повторите.';
      case 'GAME_RESULT_INVALID_ROSTER':
        return 'Состав результата не совпадает с участниками игры.';
      case 'GAME_RESULT_REVIEW_FORBIDDEN':
        return 'Автор результата не может подтвердить его сам.';
      case 'GAME_RESULT_STATE_CONFLICT':
        return 'Результат уже изменился. Обновили карточку игры.';
      default:
        break;
    }
  }
  return 'Не удалось выполнить действие. Проверьте связь и повторите.';
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function selfLeaveRefusal(error: unknown): string | null {
  const code = errorCode(error);
  if (code === 'GAME_PAYMENT_REQUIRED')
    return 'Сервер отклонил выход: возврат по подписке сейчас недоступен.';
  if (code === 'GAME_NOT_LEAVABLE')
    return 'Сервер отклонил выход: текущее участие не допускает эту операцию.';
  if (code === 'IDEMPOTENCY_CONFLICT')
    return 'Сервер отклонил запрос: ключ уже связан с другой операцией.';
  return null;
}

function initialDetailTab(game: ViewerGameCard): GameDetailTab {
  return Date.parse(game.endsAt) <= Date.now() ? 'RESULT' : 'GAME';
}

function withJoinDeadline<T>(pending: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('JOIN_RESPONSE_TIMEOUT')), 8_000);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('JOIN_REQUEST_FAILED'));
      },
    );
  });
}

export interface GamesPageProps {
  readonly onOpenGamePilot?: () => void;
  readonly gateway: AuthGateway;
  readonly gameId?: string;
  readonly eventId?: string;
  readonly chatNavigationScope?: GameChatNavigationScope;
  /**
   * The authenticated principal used to scope durable paid-JOIN custody. Supplied by the shell from
   * the verified session; the chat-navigation scope (tenant key + user id) is only a fallback for
   * callers that do not pass it.
   */
  readonly joinPrincipal?: GameJoinAttemptPrincipal;
}

export function GamesPage(props: GamesPageProps): React.JSX.Element {
  const identity = JSON.stringify([
    props.gameId,
    props.eventId,
    props.joinPrincipal?.tenantId,
    props.joinPrincipal?.userId,
    props.chatNavigationScope?.tenantKey,
    props.chatNavigationScope?.userId,
  ]);
  const [scope, setScope] = useState({ identity, gateway: props.gateway, generation: 0 });
  if (scope.identity !== identity || scope.gateway !== props.gateway) {
    setScope({ identity, gateway: props.gateway, generation: scope.generation + 1 });
  }
  return <GamesPageContent key={scope.generation} {...props} />;
}

function GamesPageContent({
  onOpenGamePilot,
  gateway,
  gameId,
  eventId,
  chatNavigationScope,
  joinPrincipal: providedJoinPrincipal,
}: GamesPageProps): React.JSX.Element {
  const navigationKey = `phub.games-list.v1:${chatNavigationScope?.tenantKey ?? 'local'}:${chatNavigationScope?.userId ?? 'local'}`;
  const [savedNavigation] = useState(() => readGamesListNavigation(navigationKey));
  const restoringNavigation = useRef(savedNavigation);
  const loadedPages = useRef(0);
  const [catalogExpired, setCatalogExpired] = useState(false);
  const [tab, setTab] = useState<GamesTab>(savedNavigation?.tab ?? 'DISCOVER');
  const [selectedKinds, setSelectedKinds] = useState<readonly GameKindFilter[]>(
    savedNavigation?.selectedKinds ?? [],
  );
  const [selectedStationIds, setSelectedStationIds] = useState<readonly string[]>(
    savedNavigation?.selectedStationIds ?? [],
  );
  const [stations, setStations] = useState<
    readonly { readonly id: string; readonly name: string }[]
  >([]);
  const [levelRange, setLevelRange] = useState<GameLevelRangeFilter>(
    savedNavigation?.levelRange ?? 'ALL',
  );
  const [ownLevelFilter, setOwnLevelFilter] = useState<CatalogLevel | null>(
    savedNavigation?.ownLevelFilter ?? null,
  );
  const [ownLevelFilterLoading, setOwnLevelFilterLoading] = useState(false);
  const [startsAfter, setStartsAfter] = useState<GameStartAfterFilter>(
    savedNavigation?.startsAfter ?? 'ALL',
  );
  const [filtersOpen, setFiltersOpen] = useState(savedNavigation?.filtersOpen ?? false);
  const [selectedDate, setSelectedDate] = useState<string | null>(() =>
    savedNavigation ? savedNavigation.selectedDate : dateKey(new Date()),
  );
  const [includeFull, setIncludeFull] = useState(savedNavigation?.includeFull ?? false);
  const [games, setGames] = useState<readonly GameCardModel[]>([]);
  const [detail, setDetail] = useState<ViewerGameCard | null>(null);
  const [eventBooking, setEventBooking] = useState<HomeUpcomingItem | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busyGameId, setBusyGameId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<GameDetailTab>('GAME');
  const joinSelectionScope = JSON.stringify([
    gameId,
    chatNavigationScope?.tenantKey,
    chatNavigationScope?.userId,
  ]);
  const [joinSelection, setJoinSelection] = useState<{
    scope: string;
    gateway: AuthGateway;
    id?: string;
  } | null>(null);
  if (
    joinSelection &&
    (joinSelection.scope !== joinSelectionScope || joinSelection.gateway !== gateway)
  ) {
    setJoinSelection(null);
  }
  const selectedSubscriptionId =
    joinSelection?.scope === joinSelectionScope && joinSelection.gateway === gateway
      ? joinSelection.id
      : undefined;
  const joinConditionsClient = useMemo(
    () =>
      gateway.getGameJoinConditions
        ? { getGameJoinConditions: gateway.getGameJoinConditions }
        : undefined,
    [gateway],
  );
  const [reloadToken, setReloadToken] = useState(0);

  // Paid JOIN custody: a durable attempt keeps the idempotency key + consent after a reload or a lost
  // response. The paid capability is optional so a gateway without it keeps the untouched free JOIN.
  const joinTenantId = providedJoinPrincipal?.tenantId ?? chatNavigationScope?.tenantKey;
  const joinUserId = providedJoinPrincipal?.userId ?? chatNavigationScope?.userId;
  const joinPrincipal = useMemo<GameJoinAttemptPrincipal | null>(
    () => (joinTenantId && joinUserId ? { tenantId: joinTenantId, userId: joinUserId } : null),
    [joinTenantId, joinUserId],
  );
  const joinStorage = useMemo(() => browserGameJoinAttemptStorage(), []);
  const joinLockManager = useMemo<GameJoinAttemptLockManager | undefined>(
    () => browserGameJoinAttemptLockManager(),
    [],
  );
  const leaveAttempts = useMemo(
    () =>
      joinPrincipal && joinStorage && joinLockManager && gateway.getManagedLeaveOperation
        ? new GameSelfLeaveAttempts(
            joinPrincipal,
            joinStorage,
            joinLockManager,
            gateway,
            () => joinPageActive.current,
          )
        : null,
    [joinPrincipal, joinStorage, joinLockManager, gateway],
  );
  const [pendingLeaveGameId, setPendingLeaveGameId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!gameId || !leaveAttempts) return;
    void (async () => {
      try {
        if (!leaveAttempts.load(gameId)) return;
        setPendingLeaveGameId(gameId);
        const result = await leaveAttempts.read(gameId);
        if (!active) return;
        if (result?.operation.noDispatch?.outcome === 'NOT_DISPATCHED') {
          setPendingLeaveGameId(null);
          setNotice('Исходный выход не отправлялся. Можно выбрать новое действие.');
          setReloadToken((n) => n + 1);
        } else if (result?.operation.status === 'SUCCEEDED') {
          setPendingLeaveGameId(null);
          setNotice('Выход из игры подтверждён.');
          setReloadToken((n) => n + 1);
        } else
          setNotice(
            'Выход из игры ещё не подтверждён. Проверьте состояние или повторите исходный запрос.',
          );
      } catch {
        if (active) setNotice('Ответ о выходе пока недоступен. Исходный запрос сохранён.');
      }
    })();
    return () => {
      active = false;
    };
  }, [gameId, leaveAttempts]);
  async function recoverSelfLeave(retry: boolean): Promise<void> {
    if (!pendingLeaveGameId || !leaveAttempts) return;
    setBusyGameId(pendingLeaveGameId);
    try {
      const result = await (retry
        ? leaveAttempts.submit(pendingLeaveGameId)
        : leaveAttempts.read(pendingLeaveGameId));
      if (!joinPageActive.current) return;
      if (result?.operation.noDispatch?.outcome === 'NOT_DISPATCHED') {
        setPendingLeaveGameId(null);
        setError(null);
        setNotice('Исходный выход не отправлялся. Можно выбрать новое действие.');
        setReloadToken((n) => n + 1);
      } else if (result?.operation.status === 'SUCCEEDED') {
        setPendingLeaveGameId(null);
        setNotice('Выход из игры подтверждён.');
        setReloadToken((n) => n + 1);
      } else setNotice('Выход из игры ещё не подтверждён. Новый запрос не создавался.');
    } catch (cause) {
      if (joinPageActive.current) {
        const refusal = selfLeaveRefusal(cause);
        if (refusal) setError(refusal);
        setNotice(
          refusal
            ? 'Исходный ключ сохранён. Новая запись заблокирована до проверки результата.'
            : 'Выход пока не подтверждён. Исходный запрос сохранён.',
        );
      }
    } finally {
      if (joinPageActive.current) setBusyGameId(null);
    }
  }
  const leaveRecoveryControls = pendingLeaveGameId ? (
    <div className="games-message games-level-recovery__actions" role="status">
      <span>Исходный запрос выхода сохранён для проверки. </span>
      <button
        className="games-level-recovery__secondary"
        type="button"
        disabled={busyGameId !== null}
        onClick={() => void recoverSelfLeave(false)}
      >
        Проверить состояние
      </button>{' '}
      <button
        className="games-level-recovery__secondary"
        type="button"
        disabled={busyGameId !== null}
        onClick={() => void recoverSelfLeave(true)}
      >
        Повторить исходный запрос
      </button>
    </div>
  ) : null;
  const canPaidJoin = Boolean(
    typeof gateway.joinPaidGame === 'function' &&
    typeof gateway.getPaidJoinOperation === 'function' &&
    typeof gateway.getGameJoinConditions === 'function' &&
    joinStorage &&
    joinPrincipal,
  );
  const [joinFlow, setJoinFlow] = useState<{
    readonly gameId: string;
    readonly flow: GameJoinFlowState;
  } | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const joinInFlight = useRef(false);
  const directJoinInFlight = useRef(false);
  const joinConditionsInFlight = useRef(false);
  const readbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readbackGeneration = useRef(0);
  const joinPageActive = useRef(true);
  useEffect(() => {
    joinPageActive.current = true;
    return () => {
      joinPageActive.current = false;
    };
  }, []);
  const detailJoinFlow = detail && joinFlow?.gameId === detail.id ? joinFlow.flow : undefined;
  // While custody/consent owns the action the subscription choice must not look like a fresh purchase.
  const joinCustodyActive =
    detailJoinFlow !== undefined &&
    detailJoinFlow.kind !== 'NEEDS_SUBSCRIPTION' &&
    gameJoinFlowBlocksPurchase(detailJoinFlow);
  const [levelRecovery, setLevelRecovery] = useState<{
    readonly action: 'JOIN' | 'JOIN_WAITLIST';
    readonly game: GameCardModel;
  } | null>(null);
  const [levelState, setLevelState] = useState<PlayerLevelState | null>(null);
  const [selectedLevelId, setSelectedLevelId] = useState('');
  const [levelRecoveryMode, setLevelRecoveryMode] = useState<'choice' | 'manual' | 'assessment'>(
    'choice',
  );
  const [levelRecoveryBusy, setLevelRecoveryBusy] = useState<'loading' | 'saving' | null>(null);
  const [levelRecoveryError, setLevelRecoveryError] = useState<string | null>(null);
  const [assessmentDefinition, setAssessmentDefinition] =
    useState<LevelAssessmentDefinition | null>(null);
  const [assessmentAnswers, setAssessmentAnswers] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [assessmentIndex, setAssessmentIndex] = useState(0);
  const pendingViewerGame = useRef<ViewerGameCard | null>(null);
  const invitationId = useMemo(() => {
    if (typeof window === 'undefined' || !gameId) return undefined;
    const candidate = new URLSearchParams(window.location.search).get('invitationId')?.trim();
    return candidate && UUID_PATTERN.test(candidate) ? candidate : undefined;
  }, [gameId]);
  const recoveredCreate = useMemo(() => {
    if (typeof window === 'undefined' || !gameId) return false;
    return new URLSearchParams(window.location.search).get('recovered') === '1';
  }, [gameId]);
  const assessmentQuestions = useMemo(() => {
    if (!assessmentDefinition) return [];
    const base = assessmentDefinition.questions.find(
      (question) => question.id === assessmentDefinition.baseQuestionId,
    );
    if (!base) return [];
    const baseOption = assessmentAnswers[assessmentDefinition.baseQuestionId]?.[0];
    const branchIds = baseOption ? (assessmentDefinition.branches[baseOption] ?? []) : [];
    return [
      base,
      ...branchIds.flatMap((questionId) => {
        const question = assessmentDefinition.questions.find((item) => item.id === questionId);
        return question ? [question] : [];
      }),
    ];
  }, [assessmentAnswers, assessmentDefinition]);
  const currentAssessmentQuestion = assessmentQuestions[assessmentIndex];

  const days = useMemo(
    () =>
      Array.from({ length: 15 }, (_, index) => {
        const date = new Date();
        date.setHours(0, 0, 0, 0);
        date.setDate(date.getDate() + index);
        return {
          key: dateKey(date),
          day: dayFormatter.format(date),
          weekday: weekdayFormatter.format(date).replace('.', ''),
        };
      }),
    [],
  );

  const catalogEnabled = !gameId && !eventId && tab === 'DISCOVER';
  const loadLegacyGameDiscovery =
    catalogEnabled &&
    (selectedKinds.length === 0 || selectedKinds.includes('GAME')) &&
    levelRange === 'ALL' &&
    ownLevelFilter === null
      ? gateway.listLegacyGameDiscovery
      : undefined;
  const mergeLegacyStations = useCallback(
    (incoming: readonly { readonly id: string; readonly name: string }[]) =>
      setStations((current) => mergeStations(current, incoming)),
    [],
  );
  const catalogQuery = useMemo<GamesCatalogQuery>(() => {
    const selectedRange = ownLevelFilter
      ? { from: ownLevelFilter, to: ownLevelFilter }
      : levelRangeFilters[levelRange];
    return {
      surface: 'GAMES',
      localDates: selectedDate ? [selectedDate] : days.map((day) => day.key),
      kinds: selectedKinds.length > 0 ? [...selectedKinds] : ['GAME', 'COACH_GAME', 'TOURNAMENT'],
      ...(selectedStationIds.length > 0 ? { stationIds: [...selectedStationIds].sort() } : {}),
      availability: includeFull ? 'INCLUDE_FULL' : 'EXCLUDE_FULL',
      ...(selectedRange ? { levelFrom: selectedRange.from, levelTo: selectedRange.to } : {}),
      ...(startsAfter === 'ALL' ? {} : { startsAfterLocal: startsAfter }),
      limit: 20,
    };
  }, [
    days,
    includeFull,
    levelRange,
    ownLevelFilter,
    selectedDate,
    selectedKinds,
    selectedStationIds,
    startsAfter,
  ]);
  const catalogQueryKey = useMemo(
    () =>
      `${catalogEnabled ? 'active' : 'inactive'}:${reloadToken}:${JSON.stringify(catalogQuery)}`,
    [catalogEnabled, catalogQuery, reloadToken],
  );
  const loadCatalogPage = useCallback(
    async (
      query: GamesCatalogQuery,
      request: { readonly cursor?: string; readonly signal?: AbortSignal },
    ) => {
      if (!catalogEnabled) return { items: [] as readonly EventCatalogItem[], nextCursor: null };
      const page = request.cursor
        ? await gateway.continueEventCatalog(request.cursor, query.limit)
        : await gateway.listEventCatalog(query);
      if (!request.signal?.aborted) {
        loadedPages.current = request.cursor ? loadedPages.current + 1 : 1;
      }
      return {
        items: page.items,
        nextCursor: page.nextCursor,
        metadata: {
          state: page.state,
          totalMatched: page.totalMatched,
          facets: page.facets,
          sourceStatus: page.sourceStatus,
          staleAt: page.staleAt,
        } satisfies GamesCatalogMetadata,
      };
    },
    [catalogEnabled, gateway],
  );
  const {
    items: catalogItems,
    nextCursor: catalogNextCursor,
    metadata: catalogMetadata,
    loading: catalogLoading,
    loadingMore: catalogLoadingMore,
    error: catalogError,
    errorPhase: catalogErrorPhase,
    loadMore: loadMoreCatalog,
    retry: retryCatalog,
    restart: restartCatalog,
  } = usePaginatedEventSearch<GamesCatalogQuery, EventCatalogItem, GamesCatalogMetadata>({
    queryKey: catalogQueryKey,
    query: catalogQuery,
    loadPage: loadCatalogPage,
    itemKey: (item) =>
      item.kind === 'GAME'
        ? `GAME:${item.game.id}`
        : item.kind === 'TOURNAMENT'
          ? `TOURNAMENT:${item.tournament.id}`
          : `COACH_GAME:${item.activity.id}`,
  });

  useEffect(() => {
    if (gameId || eventId) return;
    const remember = (): void =>
      saveGamesListNavigation(navigationKey, {
        tab,
        selectedKinds,
        selectedStationIds,
        selectedDate,
        levelRange,
        ownLevelFilter,
        startsAfter,
        includeFull,
        filtersOpen,
        pages: Math.max(1, loadedPages.current),
        scrollY: restoringNavigation.current?.scrollY ?? window.scrollY,
      });
    window.addEventListener('pagehide', remember);
    // Capture internal links before a full document navigation (including the detail link).
    const rememberLink = (event: MouseEvent): void => {
      if (event.target instanceof Element && event.target.closest('a[href]')) remember();
    };
    document.addEventListener('click', rememberLink, true);
    return () => {
      window.removeEventListener('pagehide', remember);
      document.removeEventListener('click', rememberLink, true);
    };
  }, [
    gameId,
    eventId,
    navigationKey,
    tab,
    selectedKinds,
    selectedStationIds,
    selectedDate,
    levelRange,
    ownLevelFilter,
    startsAfter,
    includeFull,
    filtersOpen,
  ]);

  useEffect(() => {
    if (gameId || eventId || !catalogMetadata) return;
    const expiresAt = Date.parse(catalogMetadata.staleAt);
    const update = (): void => setCatalogExpired(expiresAt <= Date.now());
    update();
    const timer = window.setTimeout(update, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [gameId, eventId, catalogMetadata]);

  useEffect(() => {
    const saved = restoringNavigation.current;
    if (!saved || gameId || eventId) return;
    const pending =
      tab === 'DISCOVER' ? catalogLoading || catalogLoadingMore : loading || loadingMore;
    const failed = tab === 'DISCOVER' ? catalogError : error;
    const cursor = tab === 'DISCOVER' ? catalogNextCursor : nextCursor;
    if (pending || failed) return;
    if (loadedPages.current < saved.pages && cursor) {
      void loadMore();
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({ top: saved.scrollY, behavior: 'instant' });
      restoringNavigation.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  });

  useEffect(() => {
    if (gameId || eventId) return;
    let active = true;
    void gateway.listLocations().then(
      (result) => {
        if (!active) return;
        setStations((current) =>
          mergeStations(
            current,
            result.items.map((location) => ({ id: location.id, name: location.title })),
          ),
        );
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [eventId, gameId, gateway]);

  useEffect(() => {
    let active = true;

    if (gameId) {
      const search =
        typeof window === 'undefined'
          ? new URLSearchParams()
          : new URLSearchParams(window.location.search);
      const waitForCreatedProjection = search.get('created') === '1';
      const expectedCreatedRevision = Number(search.get('revision'));
      const loadDetail = async (): Promise<ViewerGameCard> => {
        if (
          waitForCreatedProjection &&
          Number.isSafeInteger(expectedCreatedRevision) &&
          expectedCreatedRevision > 0
        ) {
          setNotice('Операция выполнена, данные обновляются…');
          const readback = await waitForGameRevision({
            load: () => gateway.getGame(gameId),
            minimumRevision: expectedCreatedRevision,
          });
          if (readback.status === 'converged') {
            setNotice('Создана игра. Бронирование корта не выполняется автоматически.');
            return readback.game;
          }
          if (readback.status === 'updating' && readback.game) {
            setNotice(
              'Операция выполнена, данные ещё обновляются. Можно безопасно обновить страницу.',
            );
            return readback.game;
          }
          throw Object.assign(new Error('Game readback unavailable'), {
            code: 'GAME_READBACK_UNAVAILABLE',
          });
        }
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await gateway.getGame(gameId);
          } catch (cause) {
            if (
              !waitForCreatedProjection ||
              errorCode(cause) !== 'GAME_NOT_FOUND' ||
              attempt >= 11
            ) {
              throw cause;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      };
      void loadDetail().then(
        (game) => {
          if (!active) return;
          setDetail(game);
          setDetailTab(initialDetailTab(game));
          setError(null);
          setLoading(false);
        },
        (cause: unknown) => {
          if (!active) return;
          setDetail(null);
          setError(errorMessage(cause));
          setLoading(false);
        },
      );
      return () => {
        active = false;
      };
    }

    if (eventId) {
      void gateway.getUpcomingBookings().then(
        (bookings) => {
          if (!active) return;
          const selected = bookings.items.find((item) => {
            if (item.kind !== 'game') return false;
            if (item.id === eventId) return true;
            const query = item.route.split('?')[1];
            return query ? new URLSearchParams(query).get('event') === eventId : false;
          });
          if (selected?.gameId) {
            window.history.replaceState(
              window.history.state,
              '',
              `/games/${encodeURIComponent(selected.gameId)}`,
            );
            window.dispatchEvent(new PopStateEvent('popstate'));
            return;
          }
          setEventBooking(selected ?? null);
          setError(selected ? null : 'Карточка этой игры пока недоступна.');
          setLoading(false);
        },
        (cause: unknown) => {
          if (!active) return;
          setEventBooking(null);
          setError(errorMessage(cause));
          setLoading(false);
        },
      );
      return () => {
        active = false;
      };
    }

    if (tab === 'DISCOVER') {
      return () => {
        active = false;
      };
    }

    void gateway.listMyGames({ scope: tab, limit: 20 }).then(
      (page) => {
        if (!active) return;
        const pending = tab === 'UPCOMING' ? pendingViewerGame.current : null;
        const hasPending = pending ? page.items.some((item) => item.id === pending.id) : false;
        loadedPages.current = 1;
        setGames(pending && !hasPending ? [pending, ...page.items] : page.items);
        setStations((current) =>
          mergeStations(
            current,
            page.items.map((item) => ({ id: item.station.id, name: item.station.name })),
          ),
        );
        if (hasPending) pendingViewerGame.current = null;
        setNextCursor(page.nextCursor ?? null);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!active) return;
        setGames([]);
        setNextCursor(null);
        setError(errorMessage(cause));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [eventId, gameId, gateway, reloadToken, tab]);

  useEffect(() => {
    if (gameId || eventId || tab !== 'UPCOMING' || busyGameId) return;
    const refresh = (): void => {
      if (document.visibilityState === 'visible') setReloadToken((token) => token + 1);
    };
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [gameId, eventId, tab, busyGameId]);

  // Recovery on mount/navigation: custody from a previous tab, reload or lost response is read back
  // by its original key. It never starts a new purchase.
  useEffect(() => {
    if (!detail || !canPaidJoin) return;
    void recoverJoinAttemptOnLoad(detail.id);
    return () => clearJoinReadback();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recovery must run once per loaded game
  }, [detail?.id, canPaidJoin]);

  async function recoverJoinAttemptOnLoad(gameIdValue: string): Promise<void> {
    if (!joinPrincipal || !joinStorage) return;
    let attempt: GameJoinAttempt | null;
    try {
      attempt = loadGameJoinAttempt(joinPrincipal, joinStorage, gameIdValue);
    } catch {
      setJoinFlowFor(gameIdValue, {
        kind: 'FAILED',
        code: 'ATTEMPT_MALFORMED',
        message: 'Сохранённая попытка записи повреждена. Проверьте статус перед новой записью.',
      });
      return;
    }
    if (!attempt) {
      setJoinFlow((current) => (current && current.gameId !== gameIdValue ? null : current));
      return;
    }
    if (attempt.state === 'SUCCEEDED') {
      // A terminal trusted success is convergence evidence, not an open purchase. Retaining it on a
      // later reopen could hide the JOIN entry for the 24h retention window after the player left,
      // so the resolved custody is closed here (main parity) and the card/server state decides.
      await discardJoinCustody(attempt);
      setJoinFlow((current) => (current && current.gameId === gameIdValue ? null : current));
      return;
    }
    if (attempt.dispatchStartedAt === undefined) {
      // Rule (a): no durable dispatch marker means this frozen request never reached the POST. Once
      // it is quiet, close it so a crash between "begin" and "dispatch" cannot block JOIN forever.
      // The release re-reads custody under the ledger lock, so a concurrent tab that is dispatching
      // right now keeps its attempt and this call answers false.
      let released: boolean;
      try {
        released = await releaseUndispatchedGameJoinAttempt(joinPrincipal, attempt, joinStorage);
      } catch {
        released = false;
      }
      if (released) {
        setJoinFlow((current) => (current && current.gameId === gameIdValue ? null : current));
        setNotice(
          'Сохранённая попытка записи не была отправлена на сервер и закрыта. Можно записаться заново.',
        );
        setReloadToken((current) => current + 1);
        return;
      }
    }
    setJoinFlowFor(gameIdValue, gameJoinRecoveryState());
    await pollJoinOperation(gameIdValue, attempt, { remainingAttempts: 3, delayMs: 0 });
  }

  useEffect(
    () => () => {
      // A pending readback timer must not update an unmounted page.
      if (readbackTimer.current !== null) {
        clearTimeout(readbackTimer.current);
        readbackTimer.current = null;
      }
      readbackGeneration.current += 1;
    },
    [],
  );

  async function loadMore(): Promise<void> {
    if (tab === 'DISCOVER') return loadMoreCatalog();
    if (!nextCursor || loadingMore || gameId) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await gateway.listMyGames({ scope: tab, limit: 20, cursor: nextCursor });
      const pageItems = page.items;
      loadedPages.current += 1;
      setGames((current) => [...current, ...pageItems]);
      setStations((current) =>
        mergeStations(
          current,
          pageItems.map((item) => ({ id: item.station.id, name: item.station.name })),
        ),
      );
      setNextCursor(page.nextCursor ?? null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  const selectedStations = useMemo(
    () => stations.filter((station) => selectedStationIds.includes(station.id)),
    [selectedStationIds, stations],
  );
  const visibleEvents = useMemo(
    () =>
      tab === 'DISCOVER'
        ? catalogItems.map((item) =>
            item.kind === 'GAME'
              ? { type: 'GAME' as const, game: item.game }
              : item.kind === 'TOURNAMENT'
                ? { type: 'TOURNAMENT' as const, tournament: item.tournament }
                : { type: 'TRAINING' as const, activity: item.activity },
          )
        : games.map((game) => ({ type: 'GAME' as const, game })),
    [catalogItems, games, tab],
  );
  const activeFilterCount =
    Number(selectedKinds.length > 0) +
    Number(selectedStationIds.length > 0) +
    Number(includeFull) +
    Number(levelRange !== 'ALL') +
    Number(ownLevelFilter !== null) +
    Number(startsAfter !== 'ALL');
  const kindSummary =
    selectedKinds.length === 0
      ? 'Все типы'
      : selectedKinds.length === 1
        ? (gameKindOptions.find((option) => option.value === selectedKinds[0])?.label ??
          'Тип события')
        : `Типы: ${selectedKinds.length}`;
  const stationSummary =
    selectedStations.length === 0
      ? 'Все станции'
      : selectedStations.length === 1
        ? (selectedStations[0]?.name ?? 'Станция')
        : `Станции: ${selectedStations.length}`;

  function beginFilterChange(): void {
    restoringNavigation.current = null;
    setError(null);
  }

  function toggleKind(value: GameKindFilter): void {
    beginFilterChange();
    setSelectedKinds((current) => {
      return current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value];
    });
  }

  function toggleStation(stationId: string): void {
    beginFilterChange();
    setSelectedStationIds((current) => {
      return current.includes(stationId)
        ? current.filter((item) => item !== stationId)
        : [...current, stationId];
    });
  }

  async function toggleOwnLevelFilter(): Promise<void> {
    beginFilterChange();
    if (ownLevelFilter) {
      setOwnLevelFilter(null);
      return;
    }
    if (!gateway.getOwnPlayerLevel || ownLevelFilterLoading) return;

    setOwnLevelFilterLoading(true);
    try {
      const state = await gateway.getOwnPlayerLevel('PADEL');
      const code = state.currentLevel?.code;
      if (!code || !isCatalogLevel(code)) {
        setError('Сначала укажите уровень в профиле, чтобы найти подходящие события.');
        return;
      }
      setLevelRange('ALL');
      setOwnLevelFilter(code);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setOwnLevelFilterLoading(false);
    }
  }

  function resetFilters(): void {
    if (activeFilterCount === 0) return;
    beginFilterChange();
    setSelectedKinds([]);
    setSelectedStationIds([]);
    setIncludeFull(false);
    setLevelRange('ALL');
    setOwnLevelFilter(null);
    setStartsAfter('ALL');
  }

  async function handleParticipantProfileRequest(
    game: GameCardModel,
    participant: GameCardModel['participants'][number],
    participantIndex: number,
  ): Promise<void> {
    if ('userId' in participant && typeof participant.userId === 'string') {
      window.location.assign(`/profile/${encodeURIComponent(participant.userId)}`);
      return;
    }
    setError(null);
    try {
      const viewerGame = await gateway.getGame(game.id);
      const userId = profileUserIdForParticipant(
        game as PublicGameCard,
        participant,
        participantIndex,
        viewerGame,
      );
      if (!userId) {
        setError('Профиль этого участника пока недоступен.');
        return;
      }
      window.location.assign(`/profile/${encodeURIComponent(userId)}`);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function openLevelRecovery(
    action: 'JOIN' | 'JOIN_WAITLIST',
    game: GameCardModel,
  ): Promise<void> {
    if (!gateway.getOwnPlayerLevel || !gateway.setOwnPlayerLevel) {
      setError('Подтвердите уровень в личном кабинете клуба и запишитесь снова.');
      return;
    }
    const pending = {
      action,
      gameId: game.id,
      returnPath:
        typeof window === 'undefined'
          ? `/games/${encodeURIComponent(game.id)}`
          : `${window.location.pathname}${window.location.search}${window.location.hash}`,
      ...(invitationId ? { invitationId } : {}),
    };
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(LEVEL_RECOVERY_STORAGE_KEY, JSON.stringify(pending));
      } catch {
        // In-memory recovery remains available when browser storage is unavailable.
      }
    }
    setLevelRecovery({ action, game });
    setLevelRecoveryMode('choice');
    setLevelState(null);
    setSelectedLevelId('');
    setAssessmentDefinition(null);
    setAssessmentAnswers({});
    setAssessmentIndex(0);
    setLevelRecoveryError(null);
    setLevelRecoveryBusy('loading');
    try {
      const state = await gateway.getOwnPlayerLevel('PADEL');
      setLevelState(state);
      setSelectedLevelId(state.currentLevel?.levelId ?? state.levels[0]?.id ?? '');
    } catch {
      setLevelRecoveryError('Не удалось загрузить шкалу уровней. Повторите позже.');
    } finally {
      setLevelRecoveryBusy(null);
    }
  }

  function clearJoinReadback(): void {
    readbackGeneration.current += 1;
    if (readbackTimer.current !== null) {
      clearTimeout(readbackTimer.current);
      readbackTimer.current = null;
    }
  }

  function joinFlowFor(gameIdValue: string): GameJoinFlowState | undefined {
    return joinFlow && joinFlow.gameId === gameIdValue ? joinFlow.flow : undefined;
  }

  function setJoinFlowFor(gameIdValue: string, flow: GameJoinFlowState): void {
    setJoinFlow({ gameId: gameIdValue, flow });
  }

  async function discardJoinCustody(attempt: GameJoinAttempt | null): Promise<void> {
    if (!attempt || !joinPrincipal || !joinStorage) return;
    try {
      await discardGameJoinAttempt(joinPrincipal, attempt, joinStorage, { allowUnresolved: true });
    } catch {
      // The durable entry stays; a later mount re-reads the same server operation instead of paying again.
    }
  }

  async function markJoinUnresolved(
    attempt: GameJoinAttempt | null,
    operationId?: string,
  ): Promise<void> {
    if (!attempt || !joinPrincipal || !joinStorage) return;
    try {
      await resolveGameJoinAttempt(
        joinPrincipal,
        attempt,
        operationId === undefined ? { state: 'UNKNOWN' } : { state: 'UNKNOWN', operationId },
        joinStorage,
      );
    } catch {
      // Keeping the original entry is safe: it already carries the frozen idempotency key and consent.
    }
  }

  async function bindJoinOperation(
    attempt: GameJoinAttempt | null,
    result: GameJoinCommandResultView,
  ): Promise<GameJoinAttempt> {
    if (!attempt || !joinPrincipal || !joinStorage || result.operation.gameId !== attempt.gameId) {
      throw new GameJoinAttemptError('ATTEMPT_STATE_CHANGED');
    }
    // Resolve against current custody under its lock, not the stale object captured by polling.
    return resolveGameJoinAttempt(
      joinPrincipal,
      attempt,
      { state: 'PENDING', operationId: result.operation.id },
      joinStorage,
    );
  }

  async function completeJoinSuccess(
    gameIdValue: string,
    attempt: GameJoinAttempt | null,
    operationId: string | null,
    minimumRevision: number | null,
  ): Promise<void> {
    if (!joinPageActive.current) return;
    clearJoinReadback();
    const generation = readbackGeneration.current;
    setJoinBusy(true);
    try {
      setJoinFlowFor(gameIdValue, { kind: 'CONFIRMED_UPDATING' });
      if (attempt && joinPrincipal && joinStorage) {
        try {
          await resolveGameJoinAttempt(
            joinPrincipal,
            attempt,
            operationId === null ? { state: 'SUCCEEDED' } : { state: 'SUCCEEDED', operationId },
            joinStorage,
          );
        } catch {
          setJoinFlowFor(gameIdValue, gameJoinRecoveryState());
          return;
        }
      }
      try {
        const [card, bookings] = await Promise.all([
          withJoinDeadline(gateway.getGame(gameIdValue)),
          withJoinDeadline(gateway.getUpcomingBookings()),
        ]);
        if (!joinPageActive.current || generation !== readbackGeneration.current) return;
        if (
          card.id !== gameIdValue ||
          minimumRevision === null ||
          !Number.isSafeInteger(minimumRevision) ||
          card.revision < minimumRevision ||
          !['PARTICIPANT', 'ORGANIZER'].includes(card.viewerRelation) ||
          !card.participants.some((player) => player.userId === joinPrincipal?.userId)
        )
          return;
        if (
          bookings.state !== 'READY' ||
          !Number.isFinite(Date.parse(bookings.staleAt)) ||
          Date.parse(bookings.staleAt) <= Date.now() ||
          !bookings.items.some(
            (item) =>
              item.gameId === gameIdValue &&
              item.status === 'confirmed' &&
              item.roster?.state === 'READY' &&
              (item.roster.revision ?? -1) >= minimumRevision,
          )
        )
          return;
        setDetail(card);
        setGames((current) => current.map((item) => (item.id === card.id ? card : item)));
      } catch {
        // Receipt confirmed, projections unavailable: keep custody and do not offer JOIN.
        return;
      }
      setJoinFlow(null);
      setNotice('Вы в игре. Состав и доступные действия обновлены.');
    } finally {
      if (joinPageActive.current && generation === readbackGeneration.current) setJoinBusy(false);
    }
  }

  async function applyJoinOperationResult(
    gameIdValue: string,
    attempt: GameJoinAttempt | null,
    result: GameJoinCommandResultView,
  ): Promise<void> {
    const boundAttempt = await bindJoinOperation(attempt, result);
    if (!joinPageActive.current) return;
    const classification = classifyGameJoinOperation(result, { paid: true });
    if (classification.trustedSuccess) {
      await completeJoinSuccess(
        gameIdValue,
        boundAttempt,
        result.operation.id,
        result.operation.aggregateRevision,
      );
      return;
    }
    if (classification.custody === 'KEEP') {
      await markJoinUnresolved(boundAttempt, result.operation.id);
      setJoinFlowFor(gameIdValue, classification.state);
      if (classification.state.kind === 'WAIT_FOR_RECONCILIATION') {
        void pollJoinOperation(gameIdValue, boundAttempt, {
          remainingAttempts: 4,
          delayMs: classification.state.retryAfterSeconds * 1000,
        });
      }
      return;
    }
    await discardJoinCustody(boundAttempt);
    setJoinFlowFor(gameIdValue, classification.state);
    setReloadToken((current) => current + 1);
  }

  /**
   * Readback by the original idempotency key. This is the only action allowed after an unknown
   * outcome: it reads the original attempt and explicitly reconciles its receipt without a new purchase.
   */
  async function pollJoinOperation(
    gameIdValue: string,
    attempt: GameJoinAttempt,
    options: { readonly remainingAttempts: number; readonly delayMs: number },
  ): Promise<void> {
    if (!gateway.getPaidJoinOperation || !joinPrincipal || !joinStorage) return;
    const generation = readbackGeneration.current + 1;
    readbackGeneration.current = generation;
    if (options.delayMs > 0) {
      const delayCompleted = await new Promise<boolean>((resolve) => {
        readbackTimer.current = setTimeout(() => {
          readbackTimer.current = null;
          resolve(generation === readbackGeneration.current);
        }, options.delayMs);
      });
      if (!delayCompleted) return;
    }
    if (generation !== readbackGeneration.current) return;
    setJoinBusy(true);
    try {
      let raw = await withJoinDeadline(
        gateway.getPaidJoinOperation(gameIdValue, attempt.idempotencyKey),
      );
      if (generation !== readbackGeneration.current) return;
      if (
        gateway.reconcilePaidJoinOperation &&
        ['UNKNOWN', 'PROCESSING'].includes(raw.operation.status)
      ) {
        raw = await withJoinDeadline(gateway.reconcilePaidJoinOperation(raw.operation.id));
      }
      if (generation !== readbackGeneration.current) return;
      const result = readGameJoinCommandResult(raw);
      if (
        !result ||
        result.operation.gameId !== gameIdValue ||
        (attempt.operationId && result.operation.id !== attempt.operationId)
      ) {
        setJoinFlowFor(gameIdValue, gameJoinRecoveryState());
        return;
      }
      const boundAttempt = await bindJoinOperation(attempt, result);
      if (generation !== readbackGeneration.current) return;
      const classification = classifyGameJoinOperation(result, { paid: true });
      if (classification.trustedSuccess) {
        await completeJoinSuccess(
          gameIdValue,
          boundAttempt,
          result.operation.id,
          result.operation.aggregateRevision,
        );
        return;
      }
      await markJoinUnresolved(boundAttempt, result.operation.id);
      setJoinFlowFor(gameIdValue, classification.state);
      if (classification.state.kind === 'WAIT_FOR_RECONCILIATION') {
        if (options.remainingAttempts > 1) {
          void pollJoinOperation(gameIdValue, boundAttempt, {
            remainingAttempts: options.remainingAttempts - 1,
            delayMs: classification.state.retryAfterSeconds * 1000,
          });
        }
        return;
      }
      if (classification.custody === 'DISCARD') {
        await discardJoinCustody(boundAttempt);
        setReloadToken((current) => current + 1);
      }
    } catch (cause) {
      if (generation !== readbackGeneration.current) return;
      if (errorCode(cause) === 'GAME_OPERATION_NOT_FOUND') {
        // Rule (b): a GET can overtake the POST or race another tab, so a 404 releases custody only
        // after the attempt has been quiet. Before that the frozen key stays authoritative.
        const plan = classifyGameJoinReadbackNotFound(attempt);
        if (!plan.release) {
          setJoinFlowFor(gameIdValue, plan.state);
          return;
        }
        let released: boolean;
        try {
          // Both rules are lock-checked; pick the one matching the stored marker so a manual status
          // check can also close a quiet attempt that provably never dispatched.
          released =
            attempt.dispatchStartedAt === undefined
              ? await releaseUndispatchedGameJoinAttempt(joinPrincipal, attempt, joinStorage)
              : await releaseNotFoundGameJoinAttempt(joinPrincipal, attempt, joinStorage);
        } catch {
          released = false;
        }
        if (!released) {
          // Another tab already wrote newer custody: never drop it from this tab.
          setJoinFlowFor(gameIdValue, gameJoinRecoveryState());
          return;
        }
        setJoinFlowFor(gameIdValue, plan.state);
        setReloadToken((current) => current + 1);
        return;
      }
      setJoinFlowFor(gameIdValue, gameJoinRecoveryState());
      if (options.remainingAttempts > 1) {
        void pollJoinOperation(gameIdValue, attempt, {
          remainingAttempts: options.remainingAttempts - 1,
          delayMs: 5000,
        });
      }
    } finally {
      if (generation === readbackGeneration.current) setJoinBusy(false);
    }
  }

  async function checkJoinStatus(): Promise<void> {
    const game = detail;
    if (
      !game ||
      !joinPrincipal ||
      !joinStorage ||
      joinInFlight.current ||
      joinConditionsInFlight.current
    ) {
      return;
    }
    let attempt: GameJoinAttempt | null;
    try {
      attempt = loadGameJoinAttempt(joinPrincipal, joinStorage, game.id);
    } catch {
      setJoinFlowFor(game.id, {
        kind: 'FAILED',
        code: 'ATTEMPT_MALFORMED',
        message: 'Сохранённая попытка записи повреждена. Проверьте статус перед новой записью.',
      });
      return;
    }
    if (!attempt) {
      setJoinFlow((current) => (current && current.gameId === game.id ? null : current));
      setError('Сохранённая попытка записи не найдена. Можно записаться заново.');
      return;
    }
    setJoinFlowFor(game.id, gameJoinRecoveryState());
    await pollJoinOperation(game.id, attempt, { remainingAttempts: 2, delayMs: 0 });
  }

  async function startPaidJoin(
    game: { readonly id: string; readonly revision: number },
    options: { readonly allowDuringDispatch?: boolean } = {},
  ): Promise<'handled' | 'legacy'> {
    if (joinConditionsInFlight.current || (joinInFlight.current && !options.allowDuringDispatch)) {
      return 'handled';
    }
    if (!options.allowDuringDispatch) {
      // User-triggered re-entry while the previous action owns the flow must not start another request.
      const blocking = joinFlowFor(game.id);
      if (blocking && (blocking.kind === 'NEEDS_CONSENT' || blocking.kind === 'DISPATCHING')) {
        return 'handled';
      }
      if (blocking && blocking.kind === 'WAIT_FOR_RECONCILIATION') {
        void checkJoinStatus();
        return 'handled';
      }
    }
    if (!joinPrincipal || !joinStorage || !gateway.getGameJoinConditions) return 'legacy';
    if (!selectedSubscriptionId) {
      setJoinFlowFor(game.id, {
        kind: 'NEEDS_SUBSCRIPTION',
        message: gameJoinSubscriptionRequiredMessage(),
      });
      return 'handled';
    }
    const subscriptionInstanceId = selectedSubscriptionId;
    setError(null);
    setNotice(null);
    setJoinFlowFor(game.id, { kind: 'CHECKING_CONDITIONS', reason: 'USER_REQUEST' });
    joinConditionsInFlight.current = true;
    setJoinBusy(true);
    try {
      const raw = await withJoinDeadline(
        gateway.getGameJoinConditions(game.id, {
          expectedRevision: game.revision,
          subscriptionInstanceId,
        }),
      );
      if (!joinPageActive.current) return 'handled';
      const conditions = readGameJoinConditions(raw);
      if (!conditions) {
        setJoinFlowFor(game.id, {
          kind: 'FAILED',
          code: 'GAME_JOIN_CONDITIONS_UNAVAILABLE',
          message: gameJoinConditionsUnavailableMessage(),
        });
        return 'handled';
      }
      if (conditions.reasonCode === 'SERVICE_BLOCKED') {
        setJoinFlowFor(game.id, {
          kind: 'SERVICE_BLOCKED',
          message: gameJoinServiceBlockedMessage(),
        });
        return 'handled';
      }
      const check = checkGameJoinConditions({
        conditions,
        gameId: game.id,
        revision: game.revision,
        subscriptionInstanceId,
        nowMs: Date.now(),
      });
      if (check.kind === 'CONSENT' && check.consent && check.subscriptionInstanceId) {
        setJoinFlowFor(
          game.id,
          reduceGameJoinFlow(
            { kind: 'IDLE' },
            {
              type: 'CONDITIONS_CONSENT_REQUIRED',
              expiresAt: conditions.expiresAt,
              revision: conditions.revision,
              consent: check.consent,
              subscriptionInstanceId: check.subscriptionInstanceId,
            },
          ),
        );
        return 'handled';
      }
      if (check.kind === 'FREE') {
        // This entry point belongs to a commercial card. Missing consent is not NO_PAYMENT.
        setJoinFlowFor(game.id, {
          kind: 'FAILED',
          code: 'GAME_JOIN_CONDITIONS_UNAVAILABLE',
          message: gameJoinConditionsUnavailableMessage(),
        });
        return 'handled';
      }
      setJoinFlowFor(game.id, {
        kind: 'FAILED',
        code: 'GAME_JOIN_CONDITIONS_UNAVAILABLE',
        message: check.message || gameJoinConditionsUnavailableMessage(),
      });
      return 'handled';
    } catch (cause) {
      setJoinFlowFor(game.id, {
        kind: 'FAILED',
        code: errorCode(cause) ?? 'GAME_JOIN_CONDITIONS_UNAVAILABLE',
        message: gameJoinConditionsUnavailableMessage(),
      });
      return 'handled';
    } finally {
      joinConditionsInFlight.current = false;
      setJoinBusy(false);
    }
  }

  async function reloadConsentForChangedPrice(game: {
    readonly id: string;
    readonly revision: number;
  }): Promise<void> {
    // The previous attempt was rejected without a side effect; the new server price must be shown and
    // explicitly confirmed again. Nothing is auto-accepted.
    await startPaidJoin(game, { allowDuringDispatch: true });
  }

  async function confirmJoinConsent(consent: {
    readonly amountMinor: number;
    readonly currency: 'RUB';
  }): Promise<void> {
    const game = detail;
    const flow = game ? joinFlowFor(game.id) : undefined;
    if (!game || !flow || flow.kind !== 'NEEDS_CONSENT') return;
    if (!joinPrincipal || !joinStorage || !gateway.joinPaidGame) return;
    if (
      !Number.isFinite(Date.parse(flow.expiresAt)) ||
      Date.parse(flow.expiresAt) <= Date.now() ||
      flow.revision !== game.revision ||
      flow.subscriptionInstanceId !== selectedSubscriptionId
    ) {
      setJoinFlow(null);
      await startPaidJoin(game, { allowDuringDispatch: true });
      return;
    }
    if (!ensureFreshGameJoinConsent(flow.consent, consent)) return;
    const dispatching = reduceGameJoinFlow(flow, { type: 'CONSENT_GIVEN', consent });
    if (dispatching.kind !== 'DISPATCHING') {
      setJoinFlowFor(game.id, dispatching);
      return;
    }
    if (joinInFlight.current) return;
    setJoinFlowFor(game.id, dispatching);
    joinInFlight.current = true;
    setJoinBusy(true);
    setError(null);
    setNotice(null);
    let attempt: GameJoinAttempt | null = null;
    try {
      const begun = await beginGameJoinAttempt(
        joinPrincipal,
        {
          gameId: game.id,
          expectedRevision: game.revision,
          subscriptionInstanceId: flow.subscriptionInstanceId,
          // Consent is bound to the checked revision; the equality guard above forbids rebinding.
          priceConsent: { amountMinor: flow.consent.amountMinor, currency: 'RUB' },
          ...(game.id === gameId && invitationId ? { invitationId } : {}),
        },
        joinStorage,
      );
      attempt = begun.attempt;
      if (!begun.created) {
        // Existing custody for the same frozen request: read the original operation, never re-POST.
        setJoinFlowFor(game.id, gameJoinRecoveryState());
        void pollJoinOperation(game.id, begun.attempt, { remainingAttempts: 3, delayMs: 0 });
        return;
      }
      const dispatchOutcome = await withGameJoinDispatchGuard(
        joinPrincipal,
        game.id,
        joinStorage,
        joinLockManager,
        async (dispatchAttempt) => {
          if (!joinPageActive.current) throw new GameJoinAttemptError('ATTEMPT_STATE_CHANGED');
          if (!gateway.joinPaidGame) throw new Error('PAID_JOIN_UNAVAILABLE');
          return withJoinDeadline(
            gateway.joinPaidGame(
              game.id,
              {
                expectedRevision: game.revision,
                subscriptionInstanceId: dispatchAttempt.subscriptionInstanceId,
                priceConsent: {
                  amountMinor: dispatchAttempt.priceConsent.amountMinor,
                  currency: 'RUB',
                },
                ...(game.id === gameId && invitationId ? { invitationId } : {}),
              },
              dispatchAttempt.idempotencyKey,
            ),
          );
        },
      );
      if (!joinPageActive.current) return;
      if (!dispatchOutcome.dispatched) {
        setJoinFlowFor(game.id, gameJoinRecoveryState());
        if (dispatchOutcome.attempt) {
          void pollJoinOperation(game.id, dispatchOutcome.attempt, {
            remainingAttempts: 3,
            delayMs: 0,
          });
        }
        return;
      }
      const result = readGameJoinCommandResult(dispatchOutcome.value);
      if (!result || result.operation.gameId !== game.id) {
        await markJoinUnresolved(attempt);
        setJoinFlowFor(game.id, gameJoinRecoveryState());
        if (attempt) {
          void pollJoinOperation(game.id, attempt, { remainingAttempts: 3, delayMs: 1000 });
        }
        return;
      }
      await applyJoinOperationResult(game.id, attempt, result);
    } catch (cause) {
      if (!joinPageActive.current) return;
      if (cause instanceof GameJoinAttemptError) {
        let existing: GameJoinAttempt | null = null;
        try {
          existing = loadGameJoinAttempt(joinPrincipal, joinStorage, game.id);
        } catch {
          /* Preserve unreadable storage; no command may replace it. */
        }
        if (existing) {
          setJoinFlowFor(game.id, gameJoinRecoveryState());
          void pollJoinOperation(game.id, existing, { remainingAttempts: 1, delayMs: 0 });
          return;
        }
        setJoinFlowFor(game.id, {
          kind: 'FAILED',
          code: cause.code,
          message:
            'Не удалось безопасно сохранить попытку записи. Операция не отправлялась — повторите.',
        });
        return;
      }
      if (readUncertainGameJoinError(cause)) {
        // Lost response / owner 5xx: the POST must not be repeated; recover by the same key.
        await markJoinUnresolved(attempt);
        setJoinFlowFor(game.id, gameJoinRecoveryState());
        if (attempt) {
          void pollJoinOperation(game.id, attempt, { remainingAttempts: 4, delayMs: 1000 });
        }
        return;
      }
      const plan = classifyGameJoinErrorCode(errorCode(cause), { paid: true });
      if (attempt) {
        if (plan.custody === 'KEEP') await markJoinUnresolved(attempt);
        else await discardJoinCustody(attempt);
      }
      if (plan.reloadConditions) {
        setJoinFlowFor(game.id, plan.state);
        await reloadConsentForChangedPrice(game);
        return;
      }
      setJoinFlowFor(game.id, plan.state);
      if (plan.state.kind === 'FAILED') setReloadToken((current) => current + 1);
    } finally {
      joinInFlight.current = false;
      setJoinBusy(false);
    }
  }

  function cancelJoinConsent(): void {
    setJoinFlow(null);
    setError(null);
  }

  function retryJoinAttempt(): void {
    const game = detail;
    if (!game) return;
    setJoinFlow(null);
    setError(null);
    setNotice(null);
    void handleAction('JOIN', game);
  }

  const cancelInFlight = useRef(false);
  const cancellationPage = useRef({ gateway, gameId });
  cancellationPage.current = { gateway, gameId };
  const [pendingCancellation, setPendingCancellation] = useState<{
    gameId: string;
    principal: string;
    gateway: AuthGateway;
    pageGameId: string | undefined;
  } | null>(null);
  const cancellationCurrent = (attempt: NonNullable<typeof pendingCancellation>): boolean =>
    joinPageActive.current &&
    cancellationPage.current.gateway === attempt.gateway &&
    cancellationPage.current.gameId === attempt.pageGameId &&
    attempt.gateway.gameCancelPrincipal?.() === attempt.principal;

  async function refreshPendingCancellation(): Promise<void> {
    const attempt = pendingCancellation;
    if (!attempt || cancelInFlight.current || !cancellationCurrent(attempt)) return;
    cancelInFlight.current = true;
    setBusyGameId(attempt.gameId);
    try {
      if (!cancellationCurrent(attempt)) return;
      const observed = await attempt.gateway.getGame(attempt.gameId);
      if (!cancellationCurrent(attempt) || observed.id !== attempt.gameId) return;
      setDetail((previous) => (previous?.id === observed.id ? observed : previous));
      setGames((previous) => previous.map((item) => (item.id === observed.id ? observed : item)));
      if (observed.displayState === 'CANCELLED') {
        setPendingCancellation(null);
        setNotice('Игра отменена. Статус и состав обновлены.');
      }
    } catch {
      // An unavailable read retains the original pending observation; it never reissues CANCEL.
    } finally {
      cancelInFlight.current = false;
      if (cancellationCurrent(attempt)) setBusyGameId(null);
    }
  }
  const cancellationRecoveryControl =
    pendingCancellation && cancellationCurrent(pendingCancellation) ? (
      <button
        type="button"
        disabled={busyGameId !== null}
        onClick={() => void refreshPendingCancellation()}
      >
        Обновить статус отмены
      </button>
    ) : null;
  async function handleAction(action: GameCardAction, game: GameCardModel): Promise<void> {
    if (action === 'CANCEL') {
      const principal = gateway.gameCancelPrincipal?.();
      if (
        !principal ||
        cancelInFlight.current ||
        !game.allowedActions.some((action: string) => action === 'CANCEL') ||
        game.viewerRelation !== 'ORGANIZER'
      )
        return;
      if (!window.confirm('Отменить игру для всех участников?')) return;
      const attempt = { gameId: game.id, principal, gateway, pageGameId: gameId };
      const current = () => cancellationCurrent(attempt);
      if (!current()) return;
      cancelInFlight.current = true;
      setBusyGameId(game.id);
      setError(null);
      try {
        const observed = await cancelGameAndRead({
          gameId: game.id,
          cancel: gateway.cancelGame,
          read: gateway.getGame,
          isCurrent: current,
        });
        if (!current()) return;
        if (observed) {
          setDetail((previous) => (previous?.id === observed.id ? observed : previous));
          setGames((previous) =>
            previous.map((item) => (item.id === observed.id ? observed : item)),
          );
        }
        setPendingCancellation(observed?.displayState === 'CANCELLED' ? null : attempt);
        setNotice(
          observed?.displayState === 'CANCELLED'
            ? 'Игра отменена. Статус и состав обновлены.'
            : 'Отмена пока не подтверждена. Обновите статус игры позже.',
        );
      } catch {
        // Principal/unmount changes discard both the ACK and the readback.
      } finally {
        cancelInFlight.current = false;
        if (current()) setBusyGameId(null);
      }
      return;
    }
    if (
      ['SUBMIT_RESULT', 'CONFIRM_RESULT', 'DISPUTE_RESULT', 'VIEW_RESULT', 'OPEN_DISPUTE'].includes(
        action,
      )
    ) {
      if (!gameId) {
        window.location.assign(`/games/${encodeURIComponent(game.id)}`);
        return;
      }
      if (['SUBMIT_RESULT', 'VIEW_RESULT', 'OPEN_DISPUTE'].includes(action)) {
        setDetailTab('RESULT');
        return;
      }
      if (busyGameId || !('resultSummary' in game)) return;
      const submissionId = game.resultSummary?.submissionId;
      if (!submissionId) {
        setError('Не удалось определить предложение результата. Обновите карточку.');
        return;
      }
      if (action === 'DISPUTE_RESULT' && !window.confirm('Оспорить этот результат?')) return;
      setBusyGameId(game.id);
      setError(null);
      setNotice('Операция выполняется…');
      try {
        const result =
          action === 'CONFIRM_RESULT'
            ? await gateway.confirmGameResult(game.id, submissionId)
            : await gateway.disputeGameResult(game.id, submissionId, { reasonCode: 'OTHER' });
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          const refreshed = await gateway.getGame(game.id);
          setDetail(refreshed);
          if (refreshed.revision >= (result.operation.aggregateRevision ?? 0)) break;
        }
        setNotice(
          action === 'CONFIRM_RESULT'
            ? 'Результат согласован и сохранён в истории игроков.'
            : 'Результат оспорен. Теперь можно отправить исправленный вариант.',
        );
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setBusyGameId(null);
      }
      return;
    }
    if (
      !['JOIN', 'JOIN_WAITLIST', 'LEAVE_WAITLIST', 'LEAVE', 'CANCEL'].includes(action) ||
      busyGameId
    )
      return;
    if (action === 'LEAVE' && gameJoinRequiresPaidFlow(game) && !leaveAttempts) {
      setError(
        'Для безопасного выхода требуется доступное хранилище исходного запроса. Обновите страницу.',
      );
      return;
    }
    if (action === 'JOIN' && leaveAttempts) {
      try {
        if (leaveAttempts.load(game.id)) {
          setPendingLeaveGameId(game.id);
          setNotice('Сначала подтвердите результат предыдущего выхода.');
          return;
        }
      } catch {
        setError('Не удалось прочитать исходный запрос выхода.');
        return;
      }
    }
    if (action === 'JOIN' && detail?.id === game.id && gameJoinRequiresPaidFlow(game)) {
      if (!canPaidJoin) {
        setJoinFlowFor(game.id, {
          kind: 'PAYMENT_UNAVAILABLE',
          message: gameJoinPaymentUnavailableMessage(),
        });
        return;
      }
      const decision = await startPaidJoin(game);
      if (decision === 'handled') return;
    }
    if (action === 'JOIN') {
      if (directJoinInFlight.current) return;
      directJoinInFlight.current = true;
    }
    setBusyGameId(game.id);
    setError(null);
    setNotice(null);
    try {
      const submitted =
        action === 'JOIN'
          ? await gateway.joinGame(
              game.id,
              game.revision,
              game.id === gameId ? invitationId : undefined,
            )
          : action === 'JOIN_WAITLIST'
            ? await gateway.joinGameWaitlist(game.id, game.id === gameId ? invitationId : undefined)
            : action === 'LEAVE_WAITLIST'
              ? await gateway.leaveGameWaitlist(game.id)
              : leaveAttempts
                ? await leaveAttempts.submit(game.id)
                : await gateway.leaveGame(game.id);
      if (!joinPageActive.current) return;
      let result = submitted;
      for (
        let attempt = 0;
        attempt < 8 && ['ACCEPTED', 'PROCESSING'].includes(result.operation.status);
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        result = await gateway.getGameOperation(result.operation.id);
        if (!joinPageActive.current) return;
      }
      if (
        action === 'LEAVE' &&
        leaveAttempts &&
        result.operation.noDispatch?.outcome === 'NOT_DISPATCHED'
      ) {
        setPendingLeaveGameId(null);
        setNotice('Исходный выход не отправлялся. Можно выбрать новое действие.');
        setReloadToken((n) => n + 1);
        return;
      }
      if (result.operation.status === 'FAILED') {
        throw Object.assign(new Error(result.operation.error?.message ?? 'Game command failed'), {
          code: result.operation.error?.code,
        });
      }
      if (['ACCEPTED', 'PROCESSING', 'UNKNOWN'].includes(result.operation.status)) {
        if (action === 'LEAVE') setPendingLeaveGameId(game.id);
        setNotice(
          action === 'LEAVE'
            ? 'Выход из игры ещё не подтверждён. Исходный запрос сохранён.'
            : 'Действие принято. Состав обновится после обработки.',
        );
        setReloadToken((current) => current + 1);
        return;
      }
      if (action === 'LEAVE') setPendingLeaveGameId(null);
      const minimumRevision = result.operation.aggregateRevision;
      const readbackGameId = result.operation.gameId ?? game.id;
      if (minimumRevision !== null) {
        setNotice('Операция выполнена, данные обновляются…');
        const readback = await waitForGameRevision({
          load: () => gateway.getGame(readbackGameId),
          minimumRevision,
        });
        if (readback.status === 'converged') {
          result = { ...result, game: readback.game } satisfies GameCommandResult;
        } else if (readback.status === 'updating') {
          if (readback.game) {
            result = { ...result, game: readback.game } satisfies GameCommandResult;
          }
          setNotice(
            'Операция выполнена, данные ещё обновляются. Можно безопасно обновить страницу.',
          );
        } else {
          setNotice(
            'Операция выполнена, но актуальные данные временно недоступны. Повторите обновление позже.',
          );
        }
      } else if (!result.game && result.operation.gameId) {
        result = {
          ...result,
          game: await gateway.getGame(result.operation.gameId),
        } satisfies GameCommandResult;
      }
      if (result.game) {
        const updatedGame = result.game;
        setDetail((current) => (current?.id === updatedGame.id ? updatedGame : current));
        setGames((current) =>
          current.map((item) => (item.id === updatedGame.id ? updatedGame : item)),
        );
      }
      if (result.operation.nextAction.type === 'OPEN_PAYMENT') {
        clearPendingLevelRecovery();
        pendingViewerGame.current = result.game;
        window.location.assign(result.operation.nextAction.url);
        return;
      }
      if (result.game && result.game.revision >= (minimumRevision ?? 0)) {
        setNotice(
          action === 'JOIN'
            ? 'Вы в игре. Состав и доступные действия обновлены.'
            : action === 'JOIN_WAITLIST'
              ? 'Вы добавлены в лист ожидания.'
              : 'Участие обновлено.',
        );
      }
      if (!gameId && (action === 'JOIN' || action === 'JOIN_WAITLIST')) {
        pendingViewerGame.current = result.game;
        setLoading(true);
        setTab('UPCOMING');
      } else {
        setReloadToken((current) => current + 1);
      }
      clearPendingLevelRecovery();
    } catch (cause) {
      if (!joinPageActive.current) return;
      if (action === 'LEAVE' && leaveAttempts) {
        setPendingLeaveGameId(game.id);
        const refusal = selfLeaveRefusal(cause);
        if (refusal) setError(refusal);
        setNotice(
          refusal
            ? 'Исходный ключ сохранён. Новая запись заблокирована до проверки результата.'
            : 'Выход пока не подтверждён. Исходный запрос сохранён.',
        );
        return;
      }
      if (
        errorCode(cause) === 'PLAYER_LEVEL_REQUIRED' &&
        (action === 'JOIN' || action === 'JOIN_WAITLIST')
      ) {
        await openLevelRecovery(action, game);
        return;
      }
      setError(errorMessage(cause));
      setReloadToken((current) => current + 1);
    } finally {
      if (action === 'JOIN') directJoinInFlight.current = false;
      if (joinPageActive.current) setBusyGameId(null);
    }
  }

  async function saveLevelAndContinue(): Promise<void> {
    if (!levelRecovery || !selectedLevelId || !gateway.setOwnPlayerLevel || levelRecoveryBusy)
      return;
    setLevelRecoveryBusy('saving');
    setLevelRecoveryError(null);
    try {
      await gateway.setOwnPlayerLevel(selectedLevelId, 'PADEL');
      setLevelRecovery(null);
      setLevelState(null);
      setSelectedLevelId('');
      clearPendingLevelRecovery();
    } catch (cause) {
      setLevelRecoveryError(errorMessage(cause));
    } finally {
      setLevelRecoveryBusy(null);
    }
  }

  async function startLevelAssessment(): Promise<void> {
    if (!gateway.getOwnLevelAssessment || !gateway.completeOwnLevelAssessment) {
      setLevelRecoveryError('Определение уровня временно недоступно.');
      return;
    }
    setLevelRecoveryBusy('loading');
    setLevelRecoveryError(null);
    try {
      const definition = await gateway.getOwnLevelAssessment();
      setAssessmentDefinition(definition);
      setAssessmentAnswers({});
      setAssessmentIndex(0);
      setLevelRecoveryMode('assessment');
    } catch {
      setLevelRecoveryError('Не удалось загрузить определение уровня. Повторите позже.');
    } finally {
      setLevelRecoveryBusy(null);
    }
  }

  function selectAssessmentOption(optionId: string): void {
    if (!assessmentDefinition || !currentAssessmentQuestion) return;
    const current = assessmentAnswers[currentAssessmentQuestion.id] ?? [];
    const selected =
      currentAssessmentQuestion.type === 'multi'
        ? current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId]
        : [optionId];
    setAssessmentAnswers((answers) =>
      currentAssessmentQuestion.id === assessmentDefinition.baseQuestionId
        ? { [currentAssessmentQuestion.id]: selected }
        : { ...answers, [currentAssessmentQuestion.id]: selected },
    );
    if (currentAssessmentQuestion.id === assessmentDefinition.baseQuestionId) {
      setAssessmentIndex(0);
    }
  }

  async function completeLevelAssessmentAndContinue(): Promise<void> {
    if (
      !levelRecovery ||
      !assessmentDefinition ||
      !gateway.completeOwnLevelAssessment ||
      levelRecoveryBusy
    ) {
      return;
    }
    setLevelRecoveryBusy('saving');
    setLevelRecoveryError(null);
    try {
      await gateway.completeOwnLevelAssessment(assessmentDefinition.version, assessmentAnswers);
      setLevelRecovery(null);
      setAssessmentDefinition(null);
      setAssessmentAnswers({});
      setAssessmentIndex(0);
      clearPendingLevelRecovery();
    } catch (cause) {
      setLevelRecoveryError(errorMessage(cause));
    } finally {
      setLevelRecoveryBusy(null);
    }
  }

  function closeLevelRecovery(): void {
    clearPendingLevelRecovery();
    setLevelRecovery(null);
    setLevelState(null);
    setSelectedLevelId('');
    setLevelRecoveryError(null);
    setLevelRecoveryBusy(null);
    setAssessmentDefinition(null);
    setAssessmentAnswers({});
    setAssessmentIndex(0);
  }

  function renderLevelRecoveryDialog(): React.JSX.Element | null {
    if (!levelRecovery) return null;
    return (
      <div className="games-level-recovery-backdrop">
        <section
          className="games-level-recovery"
          role="dialog"
          aria-modal="true"
          aria-labelledby="games-level-recovery-title"
        >
          <button
            className="games-level-recovery__close"
            type="button"
            aria-label="Закрыть выбор уровня"
            onClick={closeLevelRecovery}
          >
            ×
          </button>
          <span className="games-level-recovery__eyebrow">Уровень игрока</span>
          <h2 id="games-level-recovery-title">Укажите уровень, чтобы присоединиться</h2>
          <p>Мы сохраним исходную игру и продолжим запись после подтверждения уровня.</p>
          {levelRecoveryMode === 'choice' ? (
            <div className="games-level-recovery__actions">
              <button
                className="games-level-recovery__primary"
                type="button"
                onClick={() => setLevelRecoveryMode('manual')}
              >
                Знаю свой уровень
              </button>
              <button
                className="games-level-recovery__secondary"
                type="button"
                disabled={levelRecoveryBusy !== null}
                onClick={() => void startLevelAssessment()}
              >
                {levelRecoveryBusy === 'loading'
                  ? 'Загружаем определение…'
                  : 'Пройти определение уровня'}
              </button>
            </div>
          ) : levelRecoveryMode === 'manual' ? (
            <div className="games-level-recovery__manual">
              <label>
                Ваш уровень
                <select
                  value={selectedLevelId}
                  disabled={levelRecoveryBusy !== null}
                  onChange={(event) => setSelectedLevelId(event.target.value)}
                >
                  {levelState?.levels.map((level) => (
                    <option value={level.id} key={level.id}>
                      {level.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="games-level-recovery__primary"
                type="button"
                disabled={!selectedLevelId || levelRecoveryBusy !== null}
                onClick={() => void saveLevelAndContinue()}
              >
                {levelRecoveryBusy === 'saving' ? 'Сохраняем…' : 'Сохранить уровень'}
              </button>
              <button
                className="games-level-recovery__back"
                type="button"
                disabled={levelRecoveryBusy !== null}
                onClick={() => setLevelRecoveryMode('choice')}
              >
                Назад
              </button>
            </div>
          ) : currentAssessmentQuestion ? (
            <div className="games-level-assessment">
              <p className="games-level-assessment__progress">
                Вопрос {assessmentIndex + 1} из {assessmentQuestions.length}
              </p>
              <h3>{currentAssessmentQuestion.text}</h3>
              <div className="games-level-assessment__options">
                {currentAssessmentQuestion.options.map((option) => {
                  const selected = (assessmentAnswers[currentAssessmentQuestion.id] ?? []).includes(
                    option.id,
                  );
                  return (
                    <button
                      key={option.id}
                      type="button"
                      className={selected ? 'is-selected' : undefined}
                      aria-pressed={selected}
                      disabled={levelRecoveryBusy !== null}
                      onClick={() => selectAssessmentOption(option.id)}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              <div className="games-level-assessment__navigation">
                <button
                  className="games-level-recovery__back"
                  type="button"
                  disabled={levelRecoveryBusy !== null}
                  onClick={() => {
                    if (assessmentIndex === 0) setLevelRecoveryMode('choice');
                    else setAssessmentIndex((index) => Math.max(0, index - 1));
                  }}
                >
                  Назад
                </button>
                <button
                  className="games-level-recovery__primary"
                  type="button"
                  disabled={
                    (assessmentAnswers[currentAssessmentQuestion.id]?.length ?? 0) === 0 ||
                    levelRecoveryBusy !== null ||
                    assessmentQuestions.length === 1
                  }
                  onClick={() => {
                    if (assessmentIndex === assessmentQuestions.length - 1) {
                      void completeLevelAssessmentAndContinue();
                    } else {
                      setAssessmentIndex((index) => index + 1);
                    }
                  }}
                >
                  {assessmentIndex === assessmentQuestions.length - 1
                    ? levelRecoveryBusy === 'saving'
                      ? 'Сохраняем…'
                      : 'Сохранить результат'
                    : 'Далее'}
                </button>
              </div>
            </div>
          ) : (
            <p role="alert">Анкета недоступна. Вернитесь назад и повторите.</p>
          )}
          {levelRecoveryBusy === 'loading' ? <p role="status">Загружаем шкалу уровней…</p> : null}
          {levelRecoveryError ? (
            <p className="games-level-recovery__error" role="alert">
              {levelRecoveryError}
            </p>
          ) : null}
        </section>
      </div>
    );
  }

  async function submitResult(
    input: Parameters<AuthGateway['submitGameResult']>[1],
  ): Promise<void> {
    if (!detail || busyGameId) return;
    setBusyGameId(detail.id);
    setError(null);
    setNotice(null);
    try {
      const result = await gateway.submitGameResult(detail.id, input);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const refreshed = await gateway.getGame(detail.id);
        setDetail(refreshed);
        if (refreshed.revision >= (result.operation.aggregateRevision ?? 0)) break;
      }
      setNotice('Результат отправлен другим участникам на согласование.');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyGameId(null);
    }
  }

  /**
   * The detail screen's chat entry: a roster member can open the game conversation before anybody
   * created the thread, so the messaging command creates or reads it back, then the browser moves
   * to the returned conversation.
   */
  async function openGameChat(game: ViewerGameCard): Promise<void> {
    if (busyGameId) return;
    setBusyGameId(game.id);
    setError(null);
    setNotice(null);
    try {
      const result = await gateway.getOrCreateGameConversation(game.id);
      if (chatNavigationScope) {
        rememberGameChatNavigation(chatNavigationScope, result.conversation);
      }
      window.location.assign(`/chats/${encodeURIComponent(result.conversation.id)}`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyGameId(null);
    }
  }

  /**
   * A card already knows its authorized conversation, so it can leave the same one-shot hint the
   * create-and-open path leaves. Without it the chat screen shows a generic header while the game
   * thread is not yet among its newest conversations.
   */
  function rememberCardGameChat(game: GameCardModel, conversationId: string): void {
    if (!chatNavigationScope) return;
    rememberGameChatNavigation(chatNavigationScope, {
      id: conversationId,
      contextId: game.id,
      title: game.title,
      updatedAt: new Date().toISOString(),
    });
  }

  if (gameId) {
    return (
      <main className="games-page games-page--detail">
        <header className="games-header">
          <a className="games-back" href="/" aria-label="Назад" onClick={handleGameDetailBack}>
            <span aria-hidden="true">←</span>
            Назад
          </a>
          <div>
            <h1>Детали матча</h1>
          </div>
        </header>
        {loading ? (
          <div className="games-loading" role="status">
            Загружаем актуальный состав…
          </div>
        ) : null}
        {error ? (
          <div className="games-message is-error" role="alert">
            <p>{error}</p>
            {!detail ? (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  setError(null);
                  setReloadToken((current) => current + 1);
                }}
              >
                Повторить загрузку
              </button>
            ) : null}
          </div>
        ) : null}
        {leaveRecoveryControls}
        {cancellationRecoveryControl}
        {notice ? (
          <p className="games-message" role="status">
            {notice}
          </p>
        ) : null}
        {detail && recoveredCreate ? (
          <p className="games-message" role="status">
            Игра успешно восстановлена после незавершённой попытки. Повторная игра не создавалась.
          </p>
        ) : null}
        {detail ? (
          <>
            {detail.id === gameId &&
            detailTab === 'GAME' &&
            joinConditionsClient &&
            !joinCustodyActive ? (
              <GameJoinSubscriptionPicker
                key={`subscription:${joinSelectionScope}`}
                gateway={gateway}
                {...(selectedSubscriptionId ? { value: selectedSubscriptionId } : {})}
                onChange={(id) => {
                  setJoinSelection({
                    scope: joinSelectionScope,
                    gateway,
                    ...(id ? { id } : {}),
                  });
                  // A new explicit selection re-enables the JOIN button instead of leaving the
                  // "choose a subscription" state blocking the action forever.
                  if (
                    detail &&
                    joinFlow?.gameId === detail.id &&
                    joinFlow.flow.kind === 'NEEDS_SUBSCRIPTION' &&
                    id
                  ) {
                    setJoinFlow(null);
                  }
                }}
              />
            ) : null}
            <GameDetailView
              key={`conditions:${joinSelectionScope}`}
              {...(detail.id === gameId && joinConditionsClient ? { joinConditionsClient } : {})}
              {...(detail.id === gameId && selectedSubscriptionId
                ? { subscriptionInstanceId: selectedSubscriptionId }
                : {})}
              {...(detailJoinFlow ? { joinFlow: detailJoinFlow } : {})}
              joinFlowBusy={joinBusy}
              onJoinConsent={(consent) => void confirmJoinConsent(consent)}
              onJoinConsentCancel={cancelJoinConsent}
              onJoinStatusCheck={() => void checkJoinStatus()}
              onJoinRetry={retryJoinAttempt}
              activeTab={detailTab}
              busy={busyGameId === detail.id}
              game={detail}
              {...(chatNavigationScope?.userId ? { viewerUserId: chatNavigationScope.userId } : {})}
              onAction={(action) => void handleAction(action, detail)}
              onChatOpen={() => void openGameChat(detail)}
              onChatNavigate={(conversationId) => rememberCardGameChat(detail, conversationId)}
              onSubmit={submitResult}
              onTabChange={setDetailTab}
            />
          </>
        ) : null}
        <MainBottomNavigation active="games" gamesDestination="games" />
        {renderLevelRecoveryDialog()}
      </main>
    );
  }

  if (eventId) {
    return (
      <main className="games-page games-page--detail games-page--booking-detail">
        <header className="games-header">
          <a className="games-back" href="/" aria-label="Назад" onClick={handleGameDetailBack}>
            <span aria-hidden="true">←</span>
            Назад
          </a>
          <div>
            <h1>Детали матча</h1>
          </div>
        </header>
        {loading ? (
          <div className="games-loading" role="status">
            Загружаем карточку игры…
          </div>
        ) : null}
        {error ? (
          <p className="games-message is-error" role="alert">
            {error}
          </p>
        ) : null}
        {eventBooking ? <UpcomingGameDetailView item={eventBooking} /> : null}
        <MainBottomNavigation active="games" gamesDestination="games" />
        {renderLevelRecoveryDialog()}
      </main>
    );
  }

  return (
    <main className="games-page">
      <header className="games-header">
        <a className="games-back" href="/" aria-label="На Главную">
          ←
        </a>
        <div>
          <span>Найти партнёров и корт</span>
        </div>
        <span className="games-header__spacer" aria-hidden="true" />
      </header>

      {import.meta.env.DEV && !import.meta.env.PROD && onOpenGamePilot && (
        <button className="games-open-pilot" type="button" onClick={onOpenGamePilot}>
          Открытые игры · тестовый режим
        </button>
      )}
      <nav className="games-tabs" aria-label="Разделы игр">
        {(
          [
            ['DISCOVER', 'Найти игру'],
            ['UPCOMING', 'Для меня'],
          ] as const
        ).map(([value, label]) => (
          <button
            className={tab === value ? 'is-active' : undefined}
            type="button"
            key={value}
            aria-pressed={tab === value}
            onClick={() => {
              if (tab === value) return;
              setLoading(true);
              setError(null);
              restoringNavigation.current = null;
              setTab(value);
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === 'DISCOVER' ? (
        <>
          <a className="games-create-hero" href="/games/new?new=1" aria-label="Создать игру">
            <strong>Создать игру</strong>
            <span>Выберите станцию, время и собери свою игру</span>
          </a>
          <section className="games-filters" aria-label="Фильтры поиска игр">
            <div className="games-date-rail" aria-label="Выбор даты">
              <button
                className={selectedDate === null ? 'is-active' : undefined}
                type="button"
                aria-pressed={selectedDate === null}
                onClick={() => {
                  if (selectedDate === null) return;
                  beginFilterChange();
                  setSelectedDate(null);
                  setStartsAfter('ALL');
                }}
              >
                <strong>Все</strong>
                <span>{loadLegacyGameDiscovery ? 'даты' : '15 дней'}</span>
              </button>
              {days.map((day) => (
                <button
                  className={selectedDate === day.key ? 'is-active' : undefined}
                  type="button"
                  key={day.key}
                  aria-pressed={selectedDate === day.key}
                  onClick={() => {
                    if (selectedDate === day.key) return;
                    beginFilterChange();
                    setSelectedDate(day.key);
                  }}
                >
                  <strong>{day.day}</strong>
                  <span>{day.weekday}</span>
                </button>
              ))}
            </div>
            <div className="games-filter-panel">
              <div className="games-filter-primary">
                <MultiSelectFilter
                  ariaLabel="Тип события"
                  icon={<FilterTypeIcon />}
                  options={gameKindOptions}
                  selectedValues={selectedKinds}
                  summary={kindSummary}
                  onToggle={(value) => toggleKind(value as GameKindFilter)}
                />
                <MultiSelectFilter
                  ariaLabel="Станции"
                  icon={<FilterStationIcon />}
                  options={stations.map((station) => ({
                    value: station.id,
                    label: station.name,
                  }))}
                  selectedValues={selectedStationIds}
                  summary={stationSummary}
                  onToggle={toggleStation}
                />
                <label className="games-filter-availability">
                  <input
                    type="checkbox"
                    checked={!includeFull}
                    onChange={(event) => {
                      beginFilterChange();
                      setIncludeFull(!event.target.checked);
                    }}
                  />
                  <span>Не показывать набранные</span>
                </label>
              </div>

              <div className="games-filter-actions">
                {gateway.getOwnPlayerLevel ? (
                  <button
                    className="games-filter-more"
                    type="button"
                    aria-pressed={ownLevelFilter !== null}
                    disabled={ownLevelFilterLoading}
                    onClick={() => void toggleOwnLevelFilter()}
                  >
                    {ownLevelFilterLoading
                      ? 'Определяем уровень…'
                      : ownLevelFilter
                        ? `Мой уровень · ${ownLevelFilter}`
                        : 'Под мой уровень'}
                  </button>
                ) : null}
                <button
                  className="games-filter-more"
                  type="button"
                  aria-expanded={filtersOpen}
                  aria-controls="games-advanced-filters"
                  onClick={() => setFiltersOpen((current) => !current)}
                >
                  <FilterSlidersIcon />
                  Все фильтры · {activeFilterCount}
                </button>
                <button
                  className="games-filter-reset"
                  type="button"
                  disabled={activeFilterCount === 0}
                  onClick={resetFilters}
                >
                  Сбросить всё
                </button>
              </div>

              {filtersOpen ? (
                <div className="games-filter-advanced" id="games-advanced-filters">
                  <label className="games-filter-field">
                    <span className="games-filter-label">Время начала</span>
                    <span className="games-filter-select">
                      <select
                        aria-label="Время начала"
                        value={startsAfter}
                        disabled={selectedDate === null}
                        onChange={(event) => {
                          beginFilterChange();
                          setStartsAfter(event.target.value as GameStartAfterFilter);
                        }}
                      >
                        <option value="ALL">Любое время</option>
                        <option value="18:00">После 18:00</option>
                      </select>
                      <span className="games-filter-chevron" aria-hidden="true">
                        ⌄
                      </span>
                    </span>
                  </label>
                  <label className="games-filter-field">
                    <span className="games-filter-label">Уровень игроков</span>
                    <span className="games-filter-select">
                      <select
                        aria-label="Уровень игроков"
                        value={levelRange}
                        disabled={ownLevelFilter !== null}
                        onChange={(event) => {
                          beginFilterChange();
                          setLevelRange(event.target.value as GameLevelRangeFilter);
                        }}
                      >
                        {(Object.keys(levelRangeLabels) as GameLevelRangeFilter[]).map((value) => (
                          <option value={value} key={value}>
                            {levelRangeLabels[value]}
                          </option>
                        ))}
                      </select>
                      <span className="games-filter-chevron" aria-hidden="true">
                        ⌄
                      </span>
                    </span>
                  </label>
                </div>
              ) : null}

              {activeFilterCount > 0 ? (
                <div className="games-filter-chips" aria-label="Выбранные фильтры">
                  {selectedKinds.map((selectedKind) => {
                    const label =
                      gameKindOptions.find((option) => option.value === selectedKind)?.label ??
                      'Тип события';
                    return (
                      <button
                        type="button"
                        aria-label={`Убрать фильтр ${label}`}
                        key={selectedKind}
                        onClick={() => {
                          beginFilterChange();
                          setSelectedKinds((current) =>
                            current.filter((item) => item !== selectedKind),
                          );
                        }}
                      >
                        {label} <span>×</span>
                      </button>
                    );
                  })}
                  {selectedStations.map((station) => (
                    <button
                      type="button"
                      aria-label={`Убрать фильтр ${station.name}`}
                      key={station.id}
                      onClick={() => {
                        beginFilterChange();
                        setSelectedStationIds((current) =>
                          current.filter((item) => item !== station.id),
                        );
                      }}
                    >
                      {station.name} <span>×</span>
                    </button>
                  ))}
                  {includeFull ? (
                    <button
                      type="button"
                      aria-label="Убрать фильтр Показываются набранные"
                      onClick={() => {
                        beginFilterChange();
                        setIncludeFull(false);
                      }}
                    >
                      Набранные <span>×</span>
                    </button>
                  ) : null}
                  {startsAfter !== 'ALL' ? (
                    <button
                      type="button"
                      aria-label="Убрать фильтр После 18:00"
                      onClick={() => {
                        beginFilterChange();
                        setStartsAfter('ALL');
                      }}
                    >
                      После 18:00 <span>×</span>
                    </button>
                  ) : null}
                  {ownLevelFilter ? (
                    <button
                      type="button"
                      aria-label={`Убрать фильтр Мой уровень ${ownLevelFilter}`}
                      onClick={() => {
                        beginFilterChange();
                        setOwnLevelFilter(null);
                      }}
                    >
                      Мой уровень {ownLevelFilter} <span>×</span>
                    </button>
                  ) : levelRange !== 'ALL' ? (
                    <button
                      type="button"
                      aria-label={`Убрать фильтр Уровень ${levelRangeLabels[levelRange]}`}
                      onClick={() => {
                        beginFilterChange();
                        setLevelRange('ALL');
                      }}
                    >
                      Уровень {levelRangeLabels[levelRange]} <span>×</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>
        </>
      ) : null}

      {error ? (
        <p className="games-message is-error" role="alert">
          {error}
        </p>
      ) : null}
      {error && tab === 'UPCOMING' ? (
        <button
          className="games-load-more"
          type="button"
          onClick={() => {
            setError(null);
            if (nextCursor) void loadMore();
            else {
              setLoading(true);
              setReloadToken((current) => current + 1);
            }
          }}
        >
          Повторить загрузку
        </button>
      ) : null}
      {leaveRecoveryControls}
      {cancellationRecoveryControl}
      {notice ? (
        <p className="games-message" role="status">
          {notice}
        </p>
      ) : null}
      {tab === 'DISCOVER' && catalogError ? (
        <p className="games-message is-error" role="alert">
          {catalogErrorPhase === 'more'
            ? 'Не удалось загрузить следующую страницу. Уже загруженные события сохранены.'
            : 'События временно недоступны.'}{' '}
          <button type="button" onClick={() => void retryCatalog()}>
            Повторить
          </button>
        </p>
      ) : null}
      {tab === 'DISCOVER' && catalogMetadata && catalogExpired ? (
        <p className="games-message" role="status">
          Данные могли измениться. Обновите список, чтобы проверить свободные места.{' '}
          <button
            type="button"
            onClick={() => {
              restoringNavigation.current = null;
              void restartCatalog();
            }}
          >
            Обновить список
          </button>
        </p>
      ) : null}
      {tab === 'DISCOVER' && catalogMetadata?.state === 'PARTIAL' ? (
        <p className="games-message is-error" role="status">
          Показаны не все события: часть источников временно недоступна.
        </p>
      ) : null}

      {tab === 'DISCOVER' &&
      catalogMetadata &&
      (!loadLegacyGameDiscovery || catalogItems.length > 0) ? (
        <p className="games-message" role="status">
          Показано {catalogItems.length}
          {catalogMetadata.totalMatched !== null ? ` из ${catalogMetadata.totalMatched}` : ''}{' '}
          {loadLegacyGameDiscovery ? 'событий каталога.' : 'событий.'}
        </p>
      ) : null}
      <section
        className="games-list"
        aria-live="polite"
        aria-busy={tab === 'DISCOVER' ? catalogLoading : loading}
      >
        {(tab === 'DISCOVER' ? catalogLoading : loading) ? (
          <div className="games-loading" role="status">
            Ищем подходящие игры…
          </div>
        ) : null}
        <LegacyGameDiscovery
          key={navigationKey}
          load={loadLegacyGameDiscovery}
          localDate={selectedDate}
          stationIds={selectedStationIds}
          onStations={mergeLegacyStations}
          startsAfter={startsAfter === 'ALL' ? undefined : startsAfter}
          includeFull={includeFull}
          fallback={
            !(tab === 'DISCOVER' ? catalogLoading : loading) &&
            !(tab === 'DISCOVER' && catalogError) &&
            !(tab === 'UPCOMING' && error) &&
            visibleEvents.length === 0 ? (
              <div className="games-empty">
                <span aria-hidden="true">◌</span>
                <h2>{tab === 'DISCOVER' ? 'Подходящих событий пока нет' : 'Здесь пока пусто'}</h2>
                <p>
                  {tab === 'DISCOVER'
                    ? 'Смените дату, тип события, уровень или покажите события без свободных мест.'
                    : 'После записи игра появится в этом разделе.'}
                </p>
              </div>
            ) : null
          }
        />
        {visibleEvents.map((event) =>
          event.type === 'GAME' ? (
            <GameCard
              game={event.game}
              busy={busyGameId === event.game.id}
              key={`game-${event.game.id}`}
              onAction={(action, selectedGame) => void handleAction(action, selectedGame)}
              onChatOpen={(selectedGame, conversationId) =>
                rememberCardGameChat(selectedGame, conversationId)
              }
              onParticipantProfileRequest={(selectedGame, participant, participantIndex) =>
                void handleParticipantProfileRequest(selectedGame, participant, participantIndex)
              }
            />
          ) : event.type === 'TRAINING' ? (
            <BookingActivityCard activity={event.activity} key={`training-${event.activity.id}`} />
          ) : (
            <TournamentSummaryCard
              tournament={event.tournament}
              key={`tournament-${event.tournament.id}`}
            />
          ),
        )}
        {(tab === 'DISCOVER' ? catalogNextCursor : nextCursor) ? (
          <button
            className="games-load-more"
            type="button"
            disabled={tab === 'DISCOVER' ? catalogLoadingMore : loadingMore}
            onClick={() => void loadMore()}
          >
            {tab === 'DISCOVER' && catalogErrorPhase === 'more'
              ? 'Повторить загрузку'
              : (tab === 'DISCOVER' ? catalogLoadingMore : loadingMore)
                ? 'Загружаем…'
                : 'Показать ещё'}
          </button>
        ) : null}
      </section>
      <MainBottomNavigation active="games" gamesDestination="games" />
      {renderLevelRecoveryDialog()}
    </main>
  );
}
