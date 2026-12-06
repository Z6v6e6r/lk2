import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  ApiClientError,
  LEGACY_GAME_DISCOVERY_MAX_AGE_MS,
  type LegacyGameDiscoveryPage,
} from '@phub/api-sdk';

import { GameTypeBadge } from './GameTypeBadge.js';
import { recommendationLocalDateKey } from './useHomeDateRecommendations.js';

const refreshIntervalMs = 30_000;
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
});
const timeFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const unavailable: LegacyGameDiscoveryPage = {
  state: 'UNAVAILABLE',
  observedAt: null,
  items: [],
};

const disabled: LegacyGameDiscoveryPage = {
  state: 'DISABLED',
  observedAt: null,
  items: [],
};

interface LegacyGameDiscoveryProps {
  readonly load?: (() => Promise<LegacyGameDiscoveryPage>) | undefined;
  readonly localDate?: string | null;
  readonly startsAfter?: string | undefined;
  readonly includeFull?: boolean;
  readonly upcomingOnly?: boolean;
  readonly limit?: number;
  readonly fallback?: ReactNode;
}

export function LegacyGameDiscovery(props: LegacyGameDiscoveryProps): ReactNode {
  return props.load ? <LegacyGameDiscoveryFeed {...props} load={props.load} /> : props.fallback;
}

function LegacyGameDiscoveryFeed({
  load,
  localDate,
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

    function expire() {
      if (active) setSnapshot({ load, page: unavailable, readAt: Date.now() });
    }

    async function refresh() {
      let response: LegacyGameDiscoveryPage;
      try {
        response = await load();
      } catch (error) {
        response =
          error instanceof ApiClientError && [401, 403, 404].includes(error.status)
            ? disabled
            : unavailable;
      }
      if (!active) return;

      window.clearTimeout(expiryTimer);
      const readAt = Date.now();
      const age = readAt - Date.parse(response.observedAt ?? '');
      if (
        response.state === 'READY' &&
        (!Number.isFinite(age) || age >= LEGACY_GAME_DISCOVERY_MAX_AGE_MS)
      ) {
        expire();
      } else {
        setSnapshot({ load, page: response, readAt });
        if (response.state === 'READY') {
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
  }, [load]);

  if (!snapshot || snapshot.load !== load || snapshot.page.state === 'DISABLED') return fallback;
  const { page, readAt } = snapshot;
  if (page.state !== 'READY') {
    return (
      <p className="legacy-game-discovery__status" role="status">
        {page.state === 'SYNCING' ? 'Загружаем игры из ЛК1…' : 'Игры из ЛК1 временно недоступны.'}
      </p>
    );
  }

  const items = page.items
    .filter((game) => {
      const startsAt = new Date(game.startsAt);
      const endsAt = Date.parse(game.endsAt);
      if (!Number.isFinite(+startsAt) || !Number.isFinite(endsAt)) return false;
      if (upcomingOnly && (game.status !== 'SCHEDULED' || endsAt <= readAt)) return false;
      if (localDate && recommendationLocalDateKey(startsAt) !== localDate) return false;
      if (startsAfter && timeFormat.format(startsAt) < startsAfter) return false;
      return includeFull || game.status === 'FINISHED' || game.participants.length < game.capacity;
    })
    .slice(0, limit);
  if (!items.length) return fallback;

  return (
    <section className="legacy-game-discovery" aria-labelledby={titleId}>
      <h2 id={titleId}>Игры из ЛК1</h2>
      {items.map((game) => (
        <article className="game-card legacy-game-discovery__card" key={game.id}>
          <div className="game-card__heading">
            <GameTypeBadge type={game.kind === 'RATING' ? 'rating' : 'friendly'} />
            <h3>{game.title}</h3>
          </div>
          <div>
            <time dateTime={game.startsAt}>
              {dateFormat.format(new Date(game.startsAt))},{' '}
              {timeFormat.format(new Date(game.startsAt))}–
              {timeFormat.format(new Date(game.endsAt))} МСК
            </time>
            <p>{game.court ? `${game.station} · ${game.court}` : game.station}</p>
          </div>
          {game.participants.length > 0 ? <p>Состав · {game.participants.join(', ')}</p> : null}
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
            <p>
              Игроков {game.participants.length} из {game.capacity}
            </p>
          )}
        </article>
      ))}
    </section>
  );
}
