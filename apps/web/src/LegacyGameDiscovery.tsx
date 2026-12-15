import { useEffect, useId, useState, type MouseEvent, type ReactNode } from 'react';
import {
  ApiClientError,
  LEGACY_GAME_DISCOVERY_MAX_AGE_MS,
  type LegacyGameDiscoveryPage,
} from '@phub/api-sdk';

import { GameTypeBadge } from './GameTypeBadge.js';
type DiscoveryCard = LegacyGameDiscoveryPage['items'][number];

const refreshIntervalMs = 30_000;
const refreshTimeFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'short',
  timeStyle: 'short',
});
const priceFormat = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
});
function dateKey(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' }).format(instant);
}

function localTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
}

function gameTime(game: DiscoveryCard): string {
  const startsAt = new Date(game.startsAt);
  const endsAt = new Date(game.endsAt);
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone: game.timeZone,
    day: 'numeric',
    month: 'long',
  });
  const endsDate =
    dateKey(startsAt, game.timeZone) === dateKey(endsAt, game.timeZone)
      ? ''
      : `${date.format(endsAt)}, `;
  const zone = game.timeZone === 'Europe/Moscow' ? 'МСК' : game.timeZone;
  return `${date.format(startsAt)}, ${localTime(startsAt, game.timeZone)}–${endsDate}${localTime(endsAt, game.timeZone)} ${zone}`;
}

const unavailable: LegacyGameDiscoveryPage = {
  state: 'UNAVAILABLE',
  observedAt: null,
  lastSuccessfulAt: null,
  errorCode: null,
  canonicalProjectionGaps: 0,
  items: [],
};

const disabled: LegacyGameDiscoveryPage = {
  state: 'DISABLED',
  observedAt: null,
  lastSuccessfulAt: null,
  errorCode: null,
  canonicalProjectionGaps: 0,
  items: [],
};

interface LegacyGameDiscoveryProps {
  readonly load?: (() => Promise<LegacyGameDiscoveryPage>) | undefined;
  readonly localDate?: string | null;
  readonly stationIds?: readonly string[];
  readonly onStations?: (
    stations: readonly { readonly id: string; readonly name: string }[],
  ) => void;
  readonly detailId?: string;
  readonly startsAfter?: string | undefined;
  readonly includeFull?: boolean;
  readonly upcomingOnly?: boolean;
  readonly limit?: number;
  readonly fallback?: ReactNode;
}

// Keep the signed-in shell mounted while opening an already loaded discovery route.
function followDiscoveryLink(event: MouseEvent<HTMLAnchorElement>): void {
  const link = event.currentTarget;
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    link.target ||
    link.hasAttribute('download') ||
    link.origin !== window.location.origin
  )
    return;
  const previous = window.history.state as { fromGamesList?: boolean } | null;
  if (link.pathname === '/games' && previous?.fromGamesList === true) {
    event.preventDefault();
    window.history.back();
    return;
  }
  try {
    window.history.pushState(
      { fromGamesList: window.location.pathname === '/games' },
      '',
      link.href,
    );
  } catch {
    // When the History API is unavailable the original href still works.
    return;
  }
  event.preventDefault();
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function LegacyGameDiscovery(props: LegacyGameDiscoveryProps): ReactNode {
  return props.load ? <LegacyGameDiscoveryFeed {...props} load={props.load} /> : props.fallback;
}

export function LegacyGameDiscoveryDetail(
  props: Pick<LegacyGameDiscoveryProps, 'load'> & {
    readonly id: string;
  },
): ReactNode {
  useEffect(() => {
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [props.id]);
  return (
    <main className="games-page games-page--detail legacy-game-discovery-detail">
      <a className="legacy-game-discovery-detail__back" href="/games" onClick={followDiscoveryLink}>
        К событиям
      </a>
      <LegacyGameDiscovery
        load={props.load}
        detailId={props.id}
        fallback={<p role="status">Игра больше недоступна.</p>}
      />
    </main>
  );
}

function LegacyGameDiscoveryFeed({
  load,
  localDate,
  stationIds,
  onStations,
  detailId,
  startsAfter,
  includeFull = true,
  upcomingOnly = false,
  limit,
  fallback,
}: LegacyGameDiscoveryProps & {
  readonly load: NonNullable<LegacyGameDiscoveryProps['load']>;
}): ReactNode {
  const titleId = useId();
  const [snapshot, setSnapshot] = useState<{
    load: NonNullable<LegacyGameDiscoveryProps['load']>;
    page: LegacyGameDiscoveryPage;
    readAt: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    let refreshTimer: number | undefined;
    let expiryTimer: number | undefined;
    let lastSuccessfulAt: string | null = null;

    function expire() {
      if (active) {
        setSnapshot({
          load,
          page: { ...unavailable, lastSuccessfulAt, errorCode: 'STALE' },
          readAt: Date.now(),
        });
      }
    }

    async function refresh() {
      let response: LegacyGameDiscoveryPage;
      try {
        response = await load();
      } catch (error) {
        response =
          error instanceof ApiClientError && [401, 403, 404].includes(error.status)
            ? disabled
            : { ...unavailable, lastSuccessfulAt, errorCode: 'SOURCE_UNAVAILABLE' };
      }
      if (!active) return;

      window.clearTimeout(expiryTimer);
      lastSuccessfulAt = response.lastSuccessfulAt;
      const readAt = Date.now();
      const age = readAt - Date.parse(response.observedAt ?? '');
      const hasSnapshot = response.state === 'READY' || response.state === 'PARTIAL';
      if (hasSnapshot && (!Number.isFinite(age) || age >= LEGACY_GAME_DISCOVERY_MAX_AGE_MS)) {
        expire();
      } else {
        setSnapshot({ load, page: response, readAt });
        if (hasSnapshot) {
          onStations?.(response.items.map((game) => ({ id: game.stationId, name: game.station })));
          expiryTimer = window.setTimeout(
            expire,
            LEGACY_GAME_DISCOVERY_MAX_AGE_MS - Math.max(0, age),
          );
        }
      }

      if (response.state !== 'DISABLED') {
        refreshTimer = window.setTimeout(() => {
          void refresh();
        }, refreshIntervalMs);
      }
    }

    void refresh();
    return () => {
      active = false;
      window.clearTimeout(refreshTimer);
      window.clearTimeout(expiryTimer);
    };
  }, [load, onStations]);

  if (!snapshot || snapshot.load !== load)
    return detailId ? <p role="status">Загружаем игру…</p> : null;
  if (snapshot.page.state === 'DISABLED') return fallback;
  const { page, readAt } = snapshot;
  if (page.state !== 'READY' && page.state !== 'PARTIAL') {
    const incomplete = [
      'SOURCE_LIMIT',
      'SOURCE_INVALID',
      'STATION_UNMAPPED',
      'CANONICAL_LOOKUP',
    ].some((code) => code === page.errorCode);
    const lastSuccess = Date.parse(page.lastSuccessfulAt ?? '');
    return (
      <p className="legacy-game-discovery__status" role="status">
        {page.state === 'SYNCING'
          ? 'Загружаем игры из ЛК1…'
          : incomplete
            ? 'Не удалось получить полный список игр из ЛК1.'
            : 'Игры из ЛК1 временно недоступны.'}
        {Number.isFinite(lastSuccess)
          ? ` Последнее обновление ${refreshTimeFormat.format(lastSuccess)} МСК.`
          : ''}
      </p>
    );
  }

  const items = page.items
    .filter((game) => {
      if (detailId) return game.id === detailId;
      const startsAt = new Date(game.startsAt);
      const endsAt = Date.parse(game.endsAt);
      if (!Number.isFinite(+startsAt) || !Number.isFinite(endsAt)) return false;
      if (upcomingOnly && (game.status !== 'SCHEDULED' || +startsAt < readAt)) return false;
      if (localDate && dateKey(startsAt, game.timeZone) !== localDate) return false;
      if (stationIds?.length && !stationIds.includes(game.stationId)) return false;
      if (startsAfter && localTime(startsAt, game.timeZone) < startsAfter) return false;
      return includeFull || game.status === 'FINISHED' || game.freePlaces !== 0;
    })
    .slice(0, limit);
  const partial =
    page.state === 'PARTIAL' ? (
      <p className="legacy-game-discovery__status" role="status">
        Часть игр ещё обновляется.
      </p>
    ) : null;
  if (!items.length) return partial ?? fallback;

  return (
    <section
      className="legacy-game-discovery"
      aria-labelledby={detailId ? undefined : titleId}
      aria-label={detailId ? 'Карточка игры' : undefined}
    >
      {detailId ? null : <h2 id={titleId}>Игры из ЛК1</h2>}
      {partial}
      {items.map((game) => (
        <article className="game-card legacy-game-discovery__card" key={game.id}>
          {game.cardImageUrl ? (
            <img
              key={game.cardImageUrl}
              className="legacy-game-discovery__photo"
              src={game.cardImageUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
            />
          ) : null}
          <div className="game-card__heading">
            <GameTypeBadge type={game.kind === 'RATING' ? 'rating' : 'friendly'} />
            {detailId ? <h1>{game.title}</h1> : <h3>{game.title}</h3>}
          </div>
          <div>
            <time dateTime={game.startsAt}>{gameTime(game)}</time>
            <p>{game.court ? `${game.station} · ${game.court}` : game.station}</p>
          </div>
          {game.status === 'FINISHED' ? (
            <p>
              {game.result
                ? `Итоговый счёт ${game.result.teamA}:${game.result.teamB}`
                : 'Игра завершена'}
              {game.result && game.result.sets.length > 0
                ? ` · сеты ${game.result.sets.map(({ left, right }) => `${left}:${right}`).join(', ')}`
                : ''}
            </p>
          ) : (
            <>
              <p>
                {game.freePlaces === 0 && game.participants.length === game.capacity
                  ? 'Состав набран'
                  : 'Запланирована'}
              </p>
              {game.levelRange ? <p>Уровень · {game.levelRange}</p> : null}
              <p title={game.price ? 'Сохранённый тариф ЛК1' : undefined}>
                {game.price
                  ? `${priceFormat.format(game.price.amountMinor / 100)} за участника`
                  : game.estimatedJoinRub
                    ? `Ориентировочно ${priceFormat.format(game.estimatedJoinRub)} за участника`
                    : 'Цена не подтверждена'}
              </p>
              <p>
                {game.freePlaces === null
                  ? 'Свободные места не подтверждены'
                  : `Свободных мест ${game.freePlaces} из ${game.capacity}`}
              </p>
            </>
          )}
          {game.participants.length > 0 ? <p>Состав · {game.participants.join(', ')}</p> : null}
          {!detailId ? (
            <a
              href={`/games/discovery/${encodeURIComponent(game.id)}`}
              onClick={followDiscoveryLink}
              aria-label={`Подробнее об игре «${game.title}»`}
            >
              Подробнее
            </a>
          ) : null}
        </article>
      ))}
    </section>
  );
}
