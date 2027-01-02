import {
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type { ActivityHistoryLoader } from './ActivityHistory.js';
import { RallyPage } from './RallyLoader.js';
import { Medal, Points } from './LeagueMedal.js';
import {
  leagueMonth,
  leagueSeries,
  leagueSnapshot,
  leagueSummary,
  type LeaguePage,
  type LeagueRow,
} from './profile-leagues-model.js';
import './ProfileLeaguesPage.css';

type Props = { userId: string; loadHistory: ActivityHistoryLoader };
type Period = 5 | 10 | 'all';
type Panel =
  'about' | 'filter' | 'rules' | 'share' | { medal: number } | { row: LeagueRow; back?: number };
const colors = ['Золото', 'Серебро', 'Бронза'];
const plural = new Intl.PluralRules('ru');
const date = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
});
const brief = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'short',
});
const full = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
function stamp(row: LeagueRow, format = date) {
  return row.instant === null ? '—' : format.format(row.instant);
}
function count(n: number, one = 'турнир', few = 'турнира', many = 'турниров') {
  const form = plural.select(n);
  return form === 'one' ? one : form === 'few' ? few : many;
}
function signed(n: number | null) {
  return n === null ? '—' : n === 0 ? '0' : n > 0 ? '+' + n : '−' + Math.abs(n);
}
function tone(n: number | null) {
  return !n ? 'pl-neutral' : n > 0 ? 'pl-positive' : 'pl-negative';
}
function rank(row: LeagueRow) {
  return row.place === null ? 'Место —' : row.place + '-е место';
}
function label(row: LeagueRow) {
  return row.communities.map((c) => c.name).join(' · ');
}
function spoken(row: LeagueRow) {
  return [
    stamp(row, full),
    row.title,
    label(row),
    rank(row),
    'игровая разница ' + signed(row.diff),
    'итог ' + (row.score?.total ?? '—'),
  ]
    .filter(Boolean)
    .join(', ');
}
function Arrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </svg>
  );
}
function Difference({ row }: { row: LeagueRow }) {
  return <span className={tone(row.diff)}>{signed(row.diff)}</span>;
}

function useLeagues({ userId, loadHistory }: Props) {
  const [pages, setPages] = useState<LeaguePage[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<LeaguePage[]>([]);
  useEffect(() => {
    let active = true;
    async function fetchBatch() {
      try {
        for (let i = 0; i < 3 && active; i++) {
          const previous = current.current;
          const cursor = previous.at(-1)?.nextCursor;
          const page = await loadHistory({
            kind: 'TOURNAMENT',
            status: 'COMPLETED',
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          if (!active) return;
          current.current = [...previous, page];
          setPages(current.current);
          if (
            !page.nextCursor ||
            previous.some((p) => p.nextCursor === page.nextCursor) ||
            page.freshness === 'STALE' ||
            page.coverage === 'PARTIAL'
          )
            break;
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => void fetchBatch(), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [attempt, loadHistory]);
  const snapshot = useMemo(() => leagueSnapshot(pages, userId), [pages, userId]);
  function request(reset: boolean) {
    if (reset) current.current = [];
    setLoading(true);
    setFailed(false);
    setAttempt((n) => n + 1);
  }
  return { ...snapshot, loading, failed, request };
}

function Sheet({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) dialog.close?.();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="pl-modal"
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="pl-sheet">
        <div className="pl-row">
          <h2>{title}</h2>
          <button className="pl-icon" aria-label="Закрыть" onClick={close}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="pl-body">{children}</div>
      </div>
    </dialog>
  );
}

function Share({ text }: { text: string }) {
  const [message, setMessage] = useState('');
  async function share() {
    try {
      if (navigator.share) {
        await navigator.share({ text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setMessage('Скопировано');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError'))
        setMessage('Выделите и скопируйте текст выше.');
    }
  }
  return (
    <>
      <p className="pl-text">{text}</p>
      <button className="pl-action" onClick={() => void share()}>
        {typeof navigator.share === 'function' ? 'Поделиться' : 'Скопировать'}
      </button>
      <p role="status">{message}</p>
    </>
  );
}

function Chart({
  series,
  index,
  period,
  change,
  select,
  open,
  focus,
}: {
  series: ReturnType<typeof leagueSeries>;
  index: number;
  period: Period;
  change: (n: Period) => void;
  select: (key: string) => void;
  open: (row: LeagueRow) => void;
  focus: number;
}) {
  const { columns, path, base } = series;
  const item = columns[index]?.row;
  const tint = useId();
  const continuous = columns.length > 1 && columns.every((c) => c.y !== null);
  const chosen = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef(0);
  useEffect(() => {
    const target = chosen.current;
    if (!target) return;
    const scroll = target.closest('.pl-scroll');
    if (scroll && scroll.scrollWidth > scroll.clientWidth)
      scroll.scrollLeft = target.offsetLeft - scroll.clientWidth / 2 + target.clientWidth / 2;
    if (lastFocus.current !== focus) {
      lastFocus.current = focus;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'center', inline: 'center' });
    }
  }, [focus, index, columns.length]);
  function move(i: number) {
    const next = columns[i];
    if (next) select(next.row.key);
  }
  const hasDiff = columns.some((c) => c.row.diff !== null);
  return (
    <div className="pl-plot">
      <div className="pl-row">
        <h2>Динамика</h2>
        <div
          className="pl-switch pl-period"
          role="group"
          aria-label="Сколько турниров показать на графике"
        >
          {([5, 10, 'all'] as const).map((n) => (
            <button
              key={n}
              aria-label={n === 'all' ? 'Все турниры' : 'Последние ' + n + ' турниров'}
              aria-pressed={period === n}
              onClick={() => change(n)}
            >
              {n === 'all' ? 'Все' : n}
            </button>
          ))}
        </div>
      </div>
      {!item || !columns.some((c) => c.y !== null || c.height !== null) ? (
        <p className="pl-note">Пока нет подтверждённых результатов для графика.</p>
      ) : (
        <>
          <div className="pl-legend">
            <span>
              <svg viewBox="0 0 24 16" aria-hidden="true">
                <path d="M1 8h22" />
                <circle cx="12" cy="8" r="4" />
              </svg>
              Место
            </span>
            {hasDiff && (
              <span>
                <i aria-hidden="true" />
                Игровая разница
              </span>
            )}
          </div>
          <div className="pl-scroll">
            <div
              role="group"
              aria-label="Места и разница очков по турнирам"
              className={
                'pl-graph' +
                (columns.length > 10 ? ' pl-dense' : '') +
                (hasDiff ? '' : ' pl-places-only')
              }
              style={{ '--base': base + '%', '--n': columns.length } as CSSProperties}
            >
              <div className="pl-series" aria-hidden="true">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                  {continuous && (
                    <>
                      <defs>
                        <linearGradient id={tint} x1="0" x2="0" y1="0" y2="1">
                          <stop stopColor="var(--accent)" stopOpacity=".105" />
                          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
                        </linearGradient>
                      </defs>
                      <path
                        d={path + ' L' + columns.at(-1)!.x + ' 100 L' + columns[0]!.x + ' 100Z'}
                        fill={'url(#' + tint + ')'}
                        stroke="none"
                      />
                    </>
                  )}
                  <path
                    d={path}
                    vectorEffect="non-scaling-stroke"
                    stroke="var(--accent)"
                    strokeWidth="2.1"
                  />
                </svg>
                {hasDiff && <div className="pl-zero" />}
              </div>
              <div className="pl-bars">
                {columns.map(({ row, y, height }, i) => (
                  <button
                    key={row.key}
                    className={'pl-column ' + tone(row.diff)}
                    ref={i === index ? chosen : null}
                    aria-label={spoken(row)}
                    aria-pressed={i === index}
                    tabIndex={i === index ? 0 : -1}
                    onClick={() => move(i)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      const step = e.key === 'ArrowLeft' ? -1 : 1;
                      move(i + step);
                      (step < 0
                        ? e.currentTarget.previousElementSibling
                        : e.currentTarget.nextElementSibling
                      )
                        ?.closest('button')
                        ?.focus();
                    }}
                    style={{ '--pos': y + '%', '--h': height + '%' } as CSSProperties}
                  >
                    {y !== null && (
                      <span className="pl-place-layer">
                        <span className={'pl-marker pl-rank' + row.place}>{row.place}</span>
                      </span>
                    )}
                    {height !== null && (
                      <span className="pl-bar-layer">
                        <i />
                        <b>{signed(row.diff)}</b>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="pl-dates" aria-hidden="true">
            <span>{stamp(columns[0]!.row, brief)}</span>
            {columns.length > 1 && <span>{stamp(columns.at(-1)!.row, brief)}</span>}
          </div>
          <div className="pl-readout">
            <button
              className="pl-step"
              disabled={index === 0}
              aria-label="Предыдущий турнир"
              onClick={() => move(index - 1)}
            >
              <Arrow />
            </button>
            <button
              className="pl-pick"
              aria-live="polite"
              aria-haspopup="dialog"
              aria-label={spoken(item) + '. Открыть результат'}
              onClick={() => open(item)}
            >
              <span>
                {stamp(item)} · {label(item) || item.title}
              </span>
              <strong>
                {rank(item)} <em>·</em> <Difference row={item} /> <em>·</em>{' '}
                <Points value={item.score?.total} />
              </strong>
            </button>
            <button
              className="pl-step pl-next"
              disabled={index === columns.length - 1}
              aria-label="Следующий турнир"
              onClick={() => move(index + 1)}
            >
              <Arrow />
            </button>
          </div>
          {!hasDiff && <p className="pl-note">В протоколах нет игровой разницы.</p>}
        </>
      )}
    </div>
  );
}

function Archive({
  rows,
  selected,
  open,
}: {
  rows: readonly LeagueRow[];
  selected: string | undefined;
  open: (row: LeagueRow) => void;
}) {
  const months = new Map<string, LeagueRow[]>();
  for (const row of rows) {
    const key = leagueMonth(row);
    const group = months.get(key) ?? [];
    group.push(row);
    months.set(key, group);
  }
  return (
    <div>
      {[...months].map(([month, events]) => (
        <section className="pl-month-block" key={month}>
          <div className="pl-month-head">
            <h3>{month}</h3>
            <span>
              {events.length} {count(events.length)}
            </span>
          </div>
          <div role="table" aria-label={month}>
            <div className="pl-columns pl-table-head" role="row">
              <span role="columnheader">Дата</span>
              <span role="columnheader">Место</span>
              <span role="columnheader" aria-label="Очки за участие">
                <span className="pl-wide">
                  Очки за
                  <br />
                  участие
                </span>
                <span className="pl-small">Участие</span>
              </span>
              <span role="columnheader" aria-label="Разница очков">
                Разница
                <span className="pl-wide">
                  <br />
                  очков
                </span>
              </span>
              <span role="columnheader" aria-label="Бонус за место">
                Бонус
                <span className="pl-wide">
                  <br />
                  за место
                </span>
              </span>
              <span role="columnheader">Итог</span>
            </div>
            {events.map((row) => (
              <div
                role="row"
                key={row.key}
                className={'pl-result pl-columns' + (selected === row.key ? ' pl-selected' : '')}
              >
                <div role="cell">
                  <button
                    className="pl-hit"
                    aria-label={spoken(row) + '. Подробнее'}
                    aria-haspopup="dialog"
                    onClick={() => open(row)}
                  >
                    {stamp(row, brief)}
                  </button>
                </div>
                <div role="cell" className="pl-rank-cell" aria-label={rank(row)}>
                  <Medal place={row.place} />
                </div>
                <div role="cell">{row.score?.participation ?? '—'}</div>
                <div role="cell">
                  <Difference row={row} />
                </div>
                <div role="cell">{row.score?.placeBonus ?? '—'}</div>
                <div role="cell">
                  <Points value={row.score?.total} />
                </div>
                {row.communities.length > 0 && (
                  <div role="cell" aria-colspan={6} className="pl-community">
                    <svg className="pl-people" viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="9" cy="8" r="3.5" />
                      <path d="M2 20v-1a7 5 0 0 1 14 0v1M16 5a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 5v1" />
                    </svg>
                    {label(row)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Detail({ row, show }: { row: LeagueRow; show: () => void }) {
  return (
    <>
      <div className="pl-detail-heading">
        <Medal place={row.place} />
        <div>
          <h3>
            {rank(row)}
            {row.fieldSize ? ' из ' + row.fieldSize : ''}
          </h3>
          <span>
            {stamp(row, full)}
            {row.paired ? ' · Пары' : ''}
          </span>
        </div>
      </div>
      <div className="pl-meta">
        <h3>{row.title}</h3>
        {label(row) && <div>{label(row)}</div>}
        <div>{row.venue}</div>
      </div>
      <dl className="pl-breakdown">
        <div>
          <dt>Очки за участие</dt>
          <dd>{row.score?.participation ?? '—'}</dd>
        </div>
        <div>
          <dt>Игровая разница</dt>
          <dd>
            <Difference row={row} />
          </dd>
        </div>
        <div>
          <dt>Бонус за место</dt>
          <dd>{row.score?.placeBonus ?? '—'}</dd>
        </div>
        <div>
          <dt>Итог за турнир</dt>
          <dd>
            <Points value={row.score?.total} />
          </dd>
        </div>
      </dl>
      {!row.score && (
        <p className="pl-note">Для этого турнира нет подтверждённого расчёта очков.</p>
      )}
      {row.instant !== null && (row.place !== null || row.diff !== null) && (
        <button className="pl-action" onClick={show}>
          Показать на графике
        </button>
      )}
    </>
  );
}

export function ProfileLeaguesPage(props: Props) {
  const { rows, loading, failed, complete, nextCursor, stalled, stale, request } =
    useLeagues(props);
  const [period, setPeriod] = useState<Period>(10);
  const [selected, setSelected] = useState<string>();
  const [filter, setFilter] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  const [focus, setFocus] = useState(0);
  const communities = new Map(
    rows.flatMap((r) => r.communities.map((c) => [c.id, c.name] as const)),
  );
  const active = filter && communities.has(filter) ? filter : undefined;
  const { medals, podium, archive, missingPlaces } = leagueSummary(rows, active);
  const series = leagueSeries(rows, period);
  const found = series.columns.findIndex((c) => c.row.key === selected);
  const index = found < 0 ? series.columns.length - 1 : found;
  const current = series.columns[index]?.row;
  const unranked = missingPlaces === rows.length;
  const prizes = unranked
    ? 'Места пока не подтверждены'
    : podium + ' ' + count(podium, 'призовое место', 'призовых места', 'призовых мест');
  const coverage = complete ? 'За всё время' : 'По загруженным турнирам';
  const notice = failed
    ? 'Не удалось загрузить историю турниров.'
    : stalled
      ? 'Загрузка остановлена. Обновите историю с начала.'
      : stale
        ? 'Данные могли устареть.'
        : loading
          ? 'Загружаем турниры…'
          : !complete
            ? 'Показана часть истории.'
            : '';
  function highlight(row: LeagueRow) {
    if (!series.columns.some((c) => c.row.key === row.key)) setPeriod('all');
    setSelected(row.key);
  }
  function open(row: LeagueRow) {
    highlight(row);
    setPanel({ row });
  }
  function close() {
    setPanel(undefined);
  }
  function sheet() {
    if (!panel) return null;
    let title: string, body: ReactNode;
    if (panel === 'share') {
      title = 'Поделиться статистикой';
      body = (
        <Share
          text={[
            'Лиги · ПадлХАБ',
            coverage,
            'Участий в турнирах — ' + rows.length,
            prizes,
            unranked
              ? ''
              : medals.map((bucket, i) => colors[i] + ' — ' + bucket.length).join(' · '),
            !unranked && missingPlaces ? 'Часть мест пока не подтверждена.' : '',
          ]
            .filter(Boolean)
            .join('\n')}
        />
      );
    } else if (panel === 'about') {
      title = 'Статистика турниров';
      body = (
        <>
          <p>
            Здесь собраны все завершённые турниры из вашего профиля. Участие в одном турнире
            учитывается один раз, даже если его опубликовали несколько сообществ.
          </p>
          <p>
            За первые три места выдаются медали. Турниры без подтверждённого места входят в число
            участий.
          </p>
          {!complete && <p>{notice}</p>}
        </>
      );
    } else if (panel === 'rules') {
      title = 'Как считаются очки';
      body = (
        <>
          <p>Игровая разница — набранные очки минус пропущенные.</p>
          <p>
            С 1 января 2027 года за участие в зачётном турнире начисляется 150 очков. К ним
            прибавляются игровая разница и бонус за место.
          </p>
          <div className="pl-bonus-list">
            {[1, 2, 3].map((p) => (
              <div key={p}>
                <Medal place={p} />
                <span>{p}-е место</span>
                <b>+{400 - p * 100}</b>
              </div>
            ))}
          </div>
          <p>
            Показан результат каждого турнира. Отбор шести лучших результатов и месячные бонусы
            действуют только в рейтинге сообщества.
          </p>
          <p className="pl-note">
            Прочерк означает, что подтверждённых данных нет. Нулевой результат показан цифрой 0.
          </p>
        </>
      );
    } else if (panel === 'filter') {
      title = 'Сообщества';
      body = (
        <>
          <p>Фильтр меняет только таблицу результатов.</p>
          <div className="pl-choices">
            {[['', 'Все сообщества'] as const, ...communities].map(([id, name]) => (
              <button
                key={id}
                aria-pressed={(active ?? '') === id}
                onClick={() => {
                  setFilter(id || undefined);
                  close();
                }}
              >
                {name}
                <span>
                  {id
                    ? rows.filter((r) => r.communities.some((c) => c.id === id)).length
                    : rows.length}
                </span>
                <i aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      );
    } else if ('medal' in panel) {
      title = colors[panel.medal]!;
      const events = medals[panel.medal]!;
      body = events.length ? (
        events.map((row) => (
          <button
            key={row.key}
            className="pl-entry"
            onClick={() => {
              highlight(row);
              setPanel({ row, back: panel.medal });
            }}
          >
            <Medal place={row.place} />
            <span>
              {stamp(row, full)}
              <small>{label(row) || row.title}</small>
            </span>
            <Points value={row.score?.total} />
          </button>
        ))
      ) : (
        <p>Пока нет турниров с таким местом.</p>
      );
    } else {
      const { row, back } = panel;
      title = 'Результат турнира';
      body = (
        <>
          <Detail
            row={row}
            show={() => {
              highlight(row);
              close();
              setFocus((n) => n + 1);
            }}
          />
          {back !== undefined && (
            <button className="pl-medalBack" onClick={() => setPanel({ medal: back })}>
              К списку медалей
            </button>
          )}
        </>
      );
    }
    return (
      <Sheet key={title} title={title} close={close}>
        {body}
      </Sheet>
    );
  }
  if (loading && !rows.length)
    return <RallyPage id="leagues-loading" label="Загружаем турниры" variant="profile" />;
  return (
    <div className="pl-page">
      <header>
        <a className="pl-icon" aria-label="В профиль" href="/profile">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12H4M11 5l-7 7 7 7" />
          </svg>
        </a>
        <h1>Лиги</h1>
        {rows.length > 0 && (
          <button
            className="pl-icon pl-share"
            aria-label="Поделиться статистикой"
            onClick={() => setPanel('share')}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 15V2.8M7.5 7.3 12 2.8l4.5 4.5M7 10H5a1.7 1.7 0 0 0-1.7 1.7v7.5A1.8 1.8 0 0 0 5 21h14a1.8 1.8 0 0 0 1.7-1.8v-7.5A1.7 1.7 0 0 0 19 10h-2" />
            </svg>
            <span>Поделиться</span>
          </button>
        )}
      </header>
      {notice && (
        <div className="pl-state" role="status">
          {notice}
          {!loading && nextCursor && (
            <button onClick={() => request(false)}>
              {failed ? 'Повторить загрузку' : 'Загрузить ещё'}
            </button>
          )}
          {!loading && (!nextCursor || stale) && (
            <button onClick={() => request(true)}>Обновить историю</button>
          )}
        </div>
      )}
      {!rows.length ? (
        complete && <p className="pl-state">У вас пока нет завершённых турниров.</p>
      ) : (
        <main>
          <section className="pl-stats" aria-label="Статистика турниров">
            <button className="pl-hero" onClick={() => setPanel('about')} aria-haspopup="dialog">
              <span className="pl-court" aria-hidden="true">
                <span className="pl-surface" />
              </span>
              <span className="pl-caption">
                {coverage}
                <span className="pl-info" aria-hidden="true">
                  i
                </span>
              </span>
              <span className="pl-headline">
                <b>{rows.length}</b>
                <strong>{count(rows.length)}</strong>
              </span>
              <span className="pl-best">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6.5 3.5h11v5a5.5 5.5 0 0 1-11 0zM6.5 5H2.8v1.5C2.8 10 5 12 8 12m9.5-7h3.7v1.5C21.2 10 19 12 16 12m-4 2v3c0 2-1 3-3 3m3-3c0 2 1 3 3 3M7 20.5h10" />
                </svg>
                {prizes}
              </span>
            </button>
            <div className="pl-medals" role="group" aria-label="Медали">
              {medals.map((set, i) => (
                <button
                  key={i}
                  aria-haspopup="dialog"
                  disabled={unranked}
                  aria-label={
                    unranked
                      ? colors[i] + ' — нет данных'
                      : colors[i] + ', ' + set.length + ' ' + count(set.length)
                  }
                  onClick={() => setPanel({ medal: i })}
                >
                  <Medal place={i + 1} />
                  <span>
                    <b>{unranked ? '—' : set.length}</b>
                    <small>{colors[i]}</small>
                  </span>
                </button>
              ))}
            </div>
            {missingPlaces > 0 && (
              <p className="pl-note">
                Без подтверждённого места — {missingPlaces}.{' '}
                {unranked
                  ? 'Эти турниры включены в историю.'
                  : 'Медали по результатам ' +
                    (rows.length - missingPlaces) +
                    ' из ' +
                    rows.length +
                    ' турниров.'}
              </p>
            )}
            <Chart
              series={series}
              period={period}
              change={(n) => {
                setPeriod(n);
                setSelected(undefined);
              }}
              index={index}
              focus={focus}
              select={setSelected}
              open={open}
            />
          </section>
          <section className="pl-archive" aria-label="История всех участий">
            <div className="pl-row pl-results-head">
              <h2>Результаты лиг</h2>
              {!!communities.size && (
                <button
                  className={'pl-filter' + (active ? ' pl-filtered' : '')}
                  aria-haspopup="dialog"
                  onClick={() => setPanel('filter')}
                >
                  <span>{active ? communities.get(active) : 'Все сообщества'}</span>
                  <Arrow />
                </button>
              )}
            </div>
            <Archive rows={archive} selected={current?.key} open={open} />
            {nextCursor && !loading && (
              <button className="pl-action" onClick={() => request(false)}>
                Загрузить ещё турниры
              </button>
            )}
            <button className="pl-rules" aria-haspopup="dialog" onClick={() => setPanel('rules')}>
              Как считаются очки
              <Arrow />
            </button>
          </section>
        </main>
      )}
      {sheet()}
    </div>
  );
}
