import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type {
  ActivityHistoryItem,
  ActivityHistoryKind,
  ActivityHistoryPage,
  ActivityHistoryQuery,
  ActivityHistoryStatus,
} from './auth-gateway.js';
import { GameCard, GameCardHeader } from './GameCard.js';
import { GameScoreSummary } from './GameScoreSummary.js';
import { PlayerLevelAvatar } from './PlayerLevelAvatar.js';

export type ActivityHistoryLoader = (input?: ActivityHistoryQuery) => Promise<ActivityHistoryPage>;

export interface ProfileGameHistory {
  readonly page: ActivityHistoryPage | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly request: () => void;
}

interface ActivityHistoryPanelProps {
  readonly profileGames?: ProfileGameHistory;
  readonly initialKind?: ActivityHistoryKind | 'ALL';
  readonly active: boolean;
  readonly loadHistory: ActivityHistoryLoader;
}

interface ActivityHistoryModalProps {
  readonly open: boolean;
  readonly loadHistory: ActivityHistoryLoader;
  readonly onClose: () => void;
}

const kindFilters: readonly [ActivityHistoryKind | 'ALL', string][] = [
  ['ALL', 'Все'],
  ['GAME', 'Игры'],
  ['TRAINING', 'Тренировки'],
  ['TOURNAMENT', 'Турниры'],
];

const statusFilters: readonly [ActivityHistoryStatus, string][] = [
  ['COMPLETED', 'Посещённые'],
  ['CANCELLED', 'Отменённые'],
];

const kindLabels: Record<ActivityHistoryKind, string> = {
  GAME: 'Игра',
  TRAINING: 'Тренировка',
  TOURNAMENT: 'Турнир',
};

function eventDate(value: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    timeZone: 'Europe/Moscow',
  }).format(new Date(value));
}

function eventTime(startsAt: string, endsAt?: string | null): string {
  const formatter = new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Moscow',
  });
  const start = formatter.format(new Date(startsAt));
  return endsAt ? `${start}–${formatter.format(new Date(endsAt))}` : start;
}

function tournamentDate(value: string): { readonly day: string; readonly month: string } {
  const date = new Date(value);
  return {
    day: new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      timeZone: 'Europe/Moscow',
    }).format(date),
    month: new Intl.DateTimeFormat('ru-RU', {
      month: 'short',
      timeZone: 'Europe/Moscow',
    })
      .format(date)
      .replace('.', '')
      .toUpperCase(),
  };
}

function calendarDate(value: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'long',
    timeZone: 'Europe/Moscow',
  }).format(new Date(value));
}

function shortPlayerName(displayName: string): string {
  return displayName.trim().split(/\s+/u)[0] ?? displayName;
}

function TournamentHistoryCard({
  item,
}: {
  readonly item: ActivityHistoryItem;
}): React.JSX.Element {
  const date = tournamentDate(item.startsAt);
  const result = item.tournamentResult;
  const showViewerResult = result ? result.viewer.place > 3 : false;
  const title = item.route ? <a href={item.route}>{item.title}</a> : item.title;

  return (
    <article
      className={`activity-history-card activity-history-card--tournament${result ? ' has-result' : ''}`}
      data-history-kind="TOURNAMENT"
    >
      <div className="tournament-history-card__summary">
        <div className="tournament-history-card__copy">
          <header>
            <span>Турнир</span>
            {item.status === 'CANCELLED' ? <small>Отменено</small> : null}
          </header>
          <h3>{title}</h3>
          <p>
            {item.venue} <i aria-hidden="true">•</i> {calendarDate(item.startsAt)}{' '}
            <i aria-hidden="true">•</i> {eventTime(item.startsAt, item.endsAt)}
          </p>
        </div>
        <time dateTime={item.startsAt} aria-label={eventDate(item.startsAt)}>
          <strong>{date.day}</strong>
          <span>{date.month}</span>
        </time>
      </div>

      {result ? (
        <div className="tournament-history-card__result">
          <ol className="tournament-history-card__podium" aria-label="Призовые места">
            {result.podium.map((player) => (
              <li
                key={`${player.place}:${player.profileId ?? player.displayName}`}
                className={`is-place-${player.place}`}
              >
                <div className="tournament-history-card__winner">
                  <PlayerLevelAvatar
                    src={player.avatarUrl}
                    alt={player.displayName}
                    size={player.place === 1 ? 58 : 50}
                    className="tournament-history-card__avatar"
                    showLevelRing={false}
                    fallbackSeed={player.profileId ?? player.displayName}
                  />
                  <span className="tournament-history-card__place" aria-hidden="true">
                    {player.place}
                  </span>
                </div>
                <strong>{shortPlayerName(player.displayName)}</strong>
              </li>
            ))}
          </ol>

          {showViewerResult ? (
            <div className="tournament-history-card__viewer" data-viewer-tournament-result="">
              <PlayerLevelAvatar
                src={result.viewer.avatarUrl}
                alt={result.viewer.displayName}
                size={50}
                showLevelRing={false}
                fallbackSeed={result.viewer.profileId ?? result.viewer.displayName}
              />
              <p>
                <strong>
                  {shortPlayerName(result.viewer.displayName)} — {result.viewer.place} место
                </strong>
                <span>Ваш результат</span>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function GenericHistoryCard({ item }: { readonly item: ActivityHistoryItem }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const localDetails = item.kind === 'GAME' && !item.route;
  const title = localDetails ? (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={() => {
        setExpanded(true);
        dialog.current?.showModal();
      }}
    >
      {item.title}
    </button>
  ) : item.route ? (
    <a href={item.route}>{item.title}</a>
  ) : (
    <strong>{item.title}</strong>
  );
  return (
    <article
      className={`activity-history-card activity-history-card--${item.kind.toLowerCase()}`}
      data-history-kind={item.kind}
    >
      <header>
        <span>{kindLabels[item.kind]}</span>
        {item.status === 'CANCELLED' ? <small>Отменено</small> : null}
      </header>
      <h3>{title}</h3>
      {item.kind === 'TRAINING' && item.subtitle ? <p>{item.subtitle}</p> : null}
      <dl>
        <div>
          <dt>Дата</dt>
          <dd>
            {eventDate(item.startsAt)}, {eventTime(item.startsAt, item.endsAt)}
          </dd>
        </div>
        <div>
          <dt>Место</dt>
          <dd>{item.venue}</dd>
        </div>
        {item.kind === 'TRAINING' && item.trainerName ? (
          <div>
            <dt>Тренер</dt>
            <dd>{item.trainerName}</dd>
          </div>
        ) : null}
      </dl>
      {localDetails ? (
        <dialog
          ref={dialog}
          className="game-history-detail"
          aria-labelledby={titleId}
          onClose={(event) => {
            if (!event.currentTarget.open) setExpanded(false);
          }}
        >
          <form method="dialog">
            <button type="submit" aria-label="Закрыть игру">
              ×
            </button>
          </form>
          {expanded ? (
            <>
              <h2 id={titleId}>{item.title}</h2>
              <p>
                {eventDate(item.startsAt)}, {eventTime(item.startsAt, item.endsAt)}
              </p>
              <p>{item.venue}</p>
              {item.subtitle ? <p>{item.subtitle}</p> : null}
              {item.status === 'CANCELLED' ? <p>Отменено</p> : <p>Счёт пока недоступен.</p>}
            </>
          ) : null}
        </dialog>
      ) : null}
    </article>
  );
}

function HistoryScorecard({
  card,
}: {
  readonly card: NonNullable<ActivityHistoryItem['gameScorecard']>;
}) {
  // These keys identify positions on one score sheet. They are never used as profile IDs.
  const participants = card.players.map((player, index) => ({ ...player, userId: String(index) }));
  const sets = card.sets.map(({ teamA, teamB, slots }) => ({
    teamA,
    teamB,
    teamAUserIds: slots.slice(0, 2).map(String),
    teamBUserIds: slots.slice(2).map(String),
  }));
  return <GameScoreSummary participants={participants} sets={sets} />;
}

function ArchivedGameCard({
  item,
  profileHistory,
}: {
  readonly item: ActivityHistoryItem;
  readonly profileHistory: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const pending = item.gameResultStatus === 'PENDING_REVIEW';
  const status = pending
    ? 'На подтверждении'
    : !profileHistory && item.gameResultStatus === 'CONFIRMED'
      ? 'Результат внесён'
      : null;
  const state = pending ? 'RESULT_PENDING' : 'COMPLETED';
  const result = item.gameScorecard ? (
    <HistoryScorecard card={item.gameScorecard} />
  ) : (
    <div className="game-score" aria-label="Счёт по сетам">
      {item.result?.split(', ').map((score, index) => (
        <span key={index}>{score}</span>
      ))}
    </div>
  );
  return (
    <article
      className={`game-card game-card--${state.toLowerCase()} is-compact game-card--archive`}
      data-display-state={state}
      data-history-kind="GAME"
    >
      <GameCardHeader
        game={{
          startsAt: item.startsAt,
          endsAt: item.endsAt ?? item.startsAt,
          timezone: 'Europe/Moscow',
          station: { name: item.venue },
          kind: item.gameScorecard?.kind,
        }}
        compact
        profileHistory={profileHistory}
        title={
          profileHistory && item.route ? (
            <a className="activity-card-title" href={item.route}>
              {item.title}
            </a>
          ) : (
            <button
              type="button"
              className="activity-card-title"
              aria-haspopup="dialog"
              onClick={() => {
                setExpanded(true);
                dialog.current?.showModal();
              }}
            >
              {item.title}
            </button>
          )
        }
      />
      {result}
      {status ? (
        <div className={`game-card__footer${item.gameScorecard ? ' has-structured-result' : ''}`}>
          <div className="game-card__actions">
            <span className={`game-state game-state--${state.toLowerCase()}`}>{status}</span>
          </div>
        </div>
      ) : null}
      <dialog
        ref={dialog}
        className="game-history-detail"
        aria-labelledby={titleId}
        onClose={(event) => {
          if (!event.currentTarget.open) setExpanded(false);
        }}
      >
        <form method="dialog">
          <button type="submit" aria-label="Закрыть игру">
            ×
          </button>
        </form>
        {expanded ? (
          <>
            <h2 id={titleId}>{item.title}</h2>
            <p>
              {eventDate(item.startsAt)}, {eventTime(item.startsAt, item.endsAt)}
            </p>
            <p>{item.venue}</p>
            {item.subtitle ? <p>{item.subtitle}</p> : null}
            <section aria-label="Результат матча">
              <strong>Счёт по сетам</strong>
              {result}
              {status ? <p>{status}</p> : null}
            </section>
            {item.route ? <a href={item.route}>Перейти к игре в ЛК2</a> : null}
          </>
        ) : null}
      </dialog>
    </article>
  );
}

export function HistoryItem({
  item,
  profileHistory = false,
}: {
  readonly item: ActivityHistoryItem;
  readonly profileHistory?: boolean;
}): React.JSX.Element {
  if (item.kind === 'GAME' && item.game) {
    return <GameCard game={item.game} compact profileHistory={profileHistory} />;
  }
  if (item.kind === 'GAME' && item.status === 'COMPLETED' && item.result)
    return <ArchivedGameCard item={item} profileHistory={profileHistory} />;
  if (item.kind === 'TOURNAMENT') {
    return <TournamentHistoryCard item={item} />;
  }
  return <GenericHistoryCard item={item} />;
}

export function ActivityHistoryPanel({
  active,
  loadHistory,
  initialKind = 'ALL',
  profileGames,
}: ActivityHistoryPanelProps): React.JSX.Element {
  const [kind, setKind] = useState<ActivityHistoryKind | 'ALL'>(initialKind);
  const [status, setStatus] = useState<ActivityHistoryStatus>('COMPLETED');
  const shared = kind === 'GAME' && status === 'COMPLETED' ? profileGames : undefined;
  const [localPage, setPage] = useState<ActivityHistoryPage | null>(null);
  const [localLoading, setLoading] = useState(false);
  const [localMore, setLoadingMore] = useState(false);
  const [localError, setError] = useState<string | null>(null);
  const page = shared ? shared.page : localPage;
  const loading = shared ? shared.loading && !page : localLoading;
  const loadingMore = shared ? shared.loading && !!page : localMore;
  const error = shared ? shared.error : localError;
  const requestSequence = useRef(0);

  function query(cursor?: string): ActivityHistoryQuery {
    return {
      ...(kind === 'ALL' ? {} : { kind }),
      status,
      ...(cursor ? { cursor } : {}),
      limit: 20,
    };
  }

  const loadFirstPage = useCallback(() => {
    const requestId = ++requestSequence.current;
    setLoading(true);
    setError(null);
    const input: ActivityHistoryQuery = { ...(kind === 'ALL' ? {} : { kind }), status, limit: 20 };
    // A provider page mixes activities. Look one page further for a filtered match.
    const firstMatches = async () => {
      const first = await loadHistory(input);
      if (
        !input.kind ||
        first.items.length ||
        !first.nextCursor ||
        first.coverage !== 'PARTIAL' ||
        requestSequence.current !== requestId
      )
        return first;
      return loadHistory({ ...input, cursor: first.nextCursor }).catch(() => first);
    };
    void firstMatches().then(
      (nextPage) => {
        if (requestSequence.current !== requestId) return;
        setPage(nextPage);
        setLoading(false);
      },
      () => {
        if (requestSequence.current !== requestId) return;
        setError('Не удалось загрузить историю.');
        setLoading(false);
      },
    );
  }, [kind, status, loadHistory]);

  useEffect(() => {
    if (!active || shared) return;
    const timer = window.setTimeout(loadFirstPage, 0);
    return () => {
      window.clearTimeout(timer);
      requestSequence.current += 1;
    };
  }, [active, loadFirstPage, shared]);

  function selectKind(nextKind: ActivityHistoryKind | 'ALL'): void {
    if (nextKind === kind) return;
    requestSequence.current += 1;
    setKind(nextKind);
    setPage(null);
    setError(null);
    setLoading(false);
    setLoadingMore(false);
  }

  function selectStatus(nextStatus: ActivityHistoryStatus): void {
    if (nextStatus === status) return;
    requestSequence.current += 1;
    setStatus(nextStatus);
    setPage(null);
    setError(null);
    setLoading(false);
    setLoadingMore(false);
  }

  function loadMore(): void {
    const cursor = page?.nextCursor;
    if (!cursor || loadingMore) return;
    const requestId = ++requestSequence.current;
    setLoadingMore(true);
    setError(null);
    void loadHistory(query(cursor)).then(
      (nextPage) => {
        if (requestSequence.current !== requestId) return;
        setPage({
          ...nextPage,
          items: [...(page?.items ?? []), ...nextPage.items],
        });
        setLoadingMore(false);
      },
      () => {
        if (requestSequence.current !== requestId) return;
        setError('Не удалось загрузить следующую страницу.');
        setLoadingMore(false);
      },
    );
  }

  return (
    <div className="activity-history-panel">
      <div className="activity-history-kind-filters" aria-label="Тип записи">
        {kindFilters.map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={kind === value}
            onClick={() => selectKind(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="activity-history-status-filters" role="tablist" aria-label="Статус записи">
        {statusFilters.map(([value, label]) => (
          <button
            type="button"
            role="tab"
            key={value}
            aria-selected={status === value}
            onClick={() => selectStatus(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && !page ? (
        <p className="activity-history-state" role="status">
          Загружаем историю…
        </p>
      ) : null}
      {error ? (
        <div className="activity-history-error" role="alert">
          <p>{error}</p>
          <button type="button" onClick={shared?.request ?? (page ? loadMore : loadFirstPage)}>
            Повторить
          </button>
        </div>
      ) : null}
      {!loading && page?.items.length === 0 ? (
        <div className="activity-history-empty" role="status">
          {page.nextCursor ? (
            <strong>В загруженной части истории таких записей нет</strong>
          ) : page.freshness === 'STALE' || page.coverage === 'PARTIAL' ? (
            <strong>История загружена не полностью</strong>
          ) : (
            <>
              <strong>История пока пуста</strong>
              <p>Записи с выбранными фильтрами здесь не найдены.</p>
            </>
          )}
        </div>
      ) : null}
      {page?.items.length ? (
        <div className="activity-history-list">
          {page.items.map((item) => (
            <HistoryItem item={item} key={item.id} profileHistory={!!profileGames} />
          ))}
        </div>
      ) : null}
      {page?.nextCursor && !(shared && error) ? (
        <button
          className="activity-history-more"
          type="button"
          disabled={loadingMore}
          onClick={shared?.request ?? loadMore}
        >
          {loadingMore ? 'Загружаем…' : 'Показать ещё'}
        </button>
      ) : null}
    </div>
  );
}

export function ActivityHistoryModal({
  open,
  loadHistory,
  onClose,
}: ActivityHistoryModalProps): React.JSX.Element | null {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent): void {
      if (dialogRef.current?.querySelector('dialog[open]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const visible = Array.from(focusable ?? []).filter(
        (element) => !element.closest('dialog:not([open])'),
      );
      if (!visible.length) return;
      const first = visible[0];
      const last = visible[visible.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      openerRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="activity-history-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="activity-history-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="activity-history-modal__header">
          <div>
            <span>Мои записи</span>
            <h2 id={titleId}>История</h2>
          </div>
          <button ref={closeButtonRef} type="button" aria-label="Закрыть историю" onClick={onClose}>
            ×
          </button>
        </header>
        <ActivityHistoryPanel active={open} loadHistory={loadHistory} />
      </section>
    </div>,
    document.body,
  );
}
