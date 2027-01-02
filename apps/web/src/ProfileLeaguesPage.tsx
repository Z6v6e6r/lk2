import { useEffect, useMemo, useRef, useState } from 'react';
import { AppearanceSettings } from './AppearanceSettings.js';
import { RallyPage } from './RallyLoader.js';
import { HistorySheet, SummaryText, type Sheet } from './ProfileHistorySheet.js';
import { Badge, Chevron } from './LeagueIcons.js';
import { Dynamics, LeagueArchive, LeagueDetail, MedalList, type Period } from './LeagueResults.js';
import {
  medalNames,
  word,
  eventWord,
  leagueSeries,
  leagueSnapshot,
  leagueSummary,
  type LeaguePage,
  type LeagueRow,
} from './profile-leagues-model.js';
import type { ActivityHistoryLoader } from './ActivityHistory.js';
import './ProfileLevelHistoryPage.css';
import './ProfileGamesPage.css';
import './ProfileLeaguesPage.css';

type Props = { userId: string; loadHistory: ActivityHistoryLoader };
type Panel =
  | 'help'
  | 'rules'
  | 'appearance'
  | 'filter'
  | 'share'
  | { medal: number }
  | { key: string; from?: number };
function useLeagues({ loadHistory, userId }: Props) {
  const [pages, setPages] = useState<LeaguePage[]>([]);
  const [revision, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const saved = useRef<LeaguePage[]>([]);
  useEffect(() => {
    let active = true;
    async function fetchPages() {
      try {
        let batch = saved.current;
        for (let i = 0; i < 3 && active; i++) {
          const cursor = batch.at(-1)?.nextCursor;
          const next = await loadHistory({
            kind: 'TOURNAMENT',
            status: 'COMPLETED',
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          if (!active) return;
          const repeated = batch.some((page) => page.nextCursor === next.nextCursor);
          batch = [...batch, next];
          saved.current = batch;
          setPages(batch);
          if (!next.nextCursor || repeated) break;
        }
      } catch {
        if (active) setError(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => void fetchPages(), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadHistory, revision]);
  function request(reset: boolean) {
    if (reset) {
      saved.current = [];
      setPages([]);
    }
    setLoading(true);
    setError(false);
    retry((i) => i + 1);
  }
  const snapshot = useMemo(() => leagueSnapshot(pages, userId), [pages, userId]);
  return { ...snapshot, loading, error, request, initial: !pages.length };
}
export function ProfileLeaguesPage(props: Props) {
  return <Leagues key={props.userId} {...props} />;
}
function Leagues(props: Props) {
  const { rows, complete, loading, initial, error, stale, stalled, nextCursor, request } =
    useLeagues(props);
  const [community, filter] = useState('');
  const [period, change] = useState<Period>(10);
  const [key, choose] = useState<string>();
  const [panel, show] = useState<Panel | null>(null);
  const graph = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    for (const r of rows)
      for (const c of r.communities)
        map.set(c.id, { name: c.name, count: (map.get(c.id)?.count ?? 0) + 1 });
    return map;
  }, [rows]);
  const group = groups.get(community);
  const { count, medals, podium, missingPlaces, archive } = useMemo(
    () => leagueSummary(rows, group ? community : undefined),
    [rows, group, community],
  );
  const series = useMemo(() => leagueSeries(rows, period), [rows, period]);
  const selected =
    series.columns.find((c) => c.row.key === key)?.row.key ?? series.columns.at(-1)?.row.key;
  if (initial && loading)
    return <RallyPage id="leagues-loading" label="Загружаем турниры" variant="profile" />;
  const known = count - missingPlaces;
  const prizes = known
    ? podium + ' ' + word(podium, 'призовое место', 'призовых места', 'призовых мест')
    : 'Места пока не подтверждены';
  const coverage = missingPlaces
    ? 'Места подтверждены для ' + known + ' из ' + count + ' турниров.'
    : '';
  const summary = [
    'ПадлХАБ · Мои лиги',
    (complete ? 'За всё время · ' : 'Загружено ') +
      count +
      ' ' +
      eventWord(count) +
      ', ' +
      prizes +
      '.',
    coverage,
    stale ? 'Данные могли устареть.' : '',
    known ? medals.map((bucket, i) => medalNames[i] + ' — ' + bucket.length).join(', ') + '.' : '',
  ]
    .filter(Boolean)
    .join('\n');
  function highlight(r: LeagueRow) {
    if (!series.columns.some((c) => c.row.key === r.key)) change('all');
    choose(r.key);
  }
  function detail(r: LeagueRow, from?: number) {
    highlight(r);
    show({ key: r.key, ...(from !== undefined ? { from } : {}) });
  }
  function sheetFor(view: Panel): Sheet | null {
    if (view === 'appearance') return { title: 'Оформление ЛК', content: <AppearanceSettings /> };
    if (view === 'share')
      return { title: 'Поделиться статистикой', content: <SummaryText text={summary} /> };
    if (view === 'rules')
      return {
        title: 'Как считаются очки',
        content: (
          <>
            <p>
              С января 2027 года в лигах с новыми правилами за участие начисляют 150 очков. К ним
              прибавляют игровую разницу и бонус за место. В постоянной паре каждый получает полный
              бонус.
            </p>
            <div className="bonus-list">
              {[300, 200, 100].map((bonus, i) => (
                <div key={bonus}>
                  <Badge place={i + 1} />
                  <span>{i + 1}-е место</span>
                  <b>+{bonus}</b>
                </div>
              ))}
            </div>
            <p>
              В месячный зачёт идут шесть лучших результатов. По 150 очков за четвёртое и восьмое
              участия начисляют отдельно. В итог турнира они не входят.
            </p>
            <p>
              Для предыдущих сезонов действовали другие правила. Прочерк означает, что
              подтверждённых данных нет.
            </p>
          </>
        ),
      };
    if (view === 'help')
      return {
        title: 'Лиги в профиле',
        content: (
          <>
            <p>
              Здесь собраны все завершённые турниры, включая те, что не вошли в месячный зачёт.
              Медаль открывает список соответствующих турниров.
            </p>
            <p>
              Последнее участие справа. Чем выше точка, тем лучше место. Столбцы показывают разницу
              выигранных и проигранных очков за весь турнир.
            </p>
            <button className="action" type="button" onClick={() => show('rules')}>
              Как считаются очки
            </button>
          </>
        ),
      };
    if (view === 'filter')
      return {
        title: 'Сообщества',
        content: (
          <div className="choices">
            {[['', { name: 'Все сообщества', count }] as const, ...groups.entries()].map(
              ([id, c]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={id === (group ? community : '')}
                  onClick={() => {
                    filter(id);
                    show(null);
                  }}
                >
                  {c.name}
                  <span>{c.count}</span>
                  <i />
                </button>
              ),
            )}
          </div>
        ),
      };
    if ('medal' in view) {
      const items = medals[view.medal]!;
      return {
        title: medalNames[view.medal] + ' · ' + items.length,
        content: <MedalList items={items} open={(r) => detail(r, view.medal)} />,
      };
    }
    const row = rows.find((r) => r.key === view.key);
    if (!row) return null;
    return {
      title: 'Результат турнира',
      content: (
        <LeagueDetail
          row={row}
          back={view.from === undefined ? undefined : () => show({ medal: view.from! })}
          locate={() => {
            show(null);
            highlight(row);
            window.requestAnimationFrame(() => {
              graph.current?.scrollIntoView?.({
                behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
                  ? 'instant'
                  : 'smooth',
                block: 'center',
              });
              graph.current
                ?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
                ?.focus({ preventScroll: true });
            });
          }}
        />
      ),
    };
  }
  const sheet = panel && sheetFor(panel);
  return (
    <main className="level-history leagues">
      <nav className="lh-nav">
        <a href="/profile" aria-label="Назад в профиль">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12H4M11 5l-7 7 7 7" />
          </svg>
        </a>
        <h1>Лиги</h1>
        <button
          type="button"
          className="lh-icon league-appearance"
          aria-label="Оформление ЛК"
          aria-haspopup="dialog"
          onClick={() => show('appearance')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2.5a9.5 9.5 0 0 0 0 19c2.25 0 2.85-1.6 1.8-3.1-1.1-1.55-.05-3.4 1.95-3.4h1.54c2.86 0 4.21-1.85 4.21-4.12 0-4.65-4.15-8.38-9.5-8.38Z" />
            <g stroke="none" fill="currentColor">
              <circle cx="7" cy="12.6" r="1.25" />
              <circle cx="8.7" cy="8" r="1.25" />
              <circle cx="13.2" cy="6.9" r="1.25" />
              <circle cx="17.1" cy="9.9" r="1.25" />
            </g>
          </svg>
        </button>
        {count > 0 && (
          <button
            type="button"
            className="lh-icon lh-share"
            aria-label="Поделиться статистикой"
            aria-haspopup="dialog"
            onClick={() => show('share')}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 15V2.8M7.5 7.3 12 2.8l4.5 4.5M7 10H5a1.7 1.7 0 0 0-1.7 1.7v7.5A1.8 1.8 0 0 0 5 21h14a1.8 1.8 0 0 0 1.7-1.8v-7.5A1.7 1.7 0 0 0 19 10h-2" />
            </svg>
            <span className="lh-desktop">Поделиться</span>
          </button>
        )}
      </nav>
      {count > 0 ? (
        <div className="lh-layout">
          <section className="stats" aria-label="Статистика турниров">
            <button
              className="league-hero"
              type="button"
              aria-haspopup="dialog"
              onClick={() => show('help')}
            >
              <span className="pg-court" aria-hidden="true">
                <span />
              </span>
              <span className="caption">
                {complete ? 'За всё время' : 'Загружено'} <span className="info">i</span>
              </span>
              <span className="headline">
                <b>{count}</b>
                <strong>{eventWord(count)}</strong>
              </span>
              <span className="best">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6.5 3.5h11v5a5.5 5.5 0 0 1-11 0zM6.5 5H2.8v1.5C2.8 10 5 12 8 12m9.5-7h3.7v1.5C21.2 10 19 12 16 12m-4 2v3c0 2-1 3-3 3m3-3c0 2 1 3 3 3M7 20.5h10" />
                </svg>
                {prizes}
              </span>
            </button>
            {coverage && <p className="league-note">{coverage}</p>}
            <div
              className="league-medals"
              role="group"
              aria-label="Медали по подтверждённым результатам"
            >
              {medals.map((items, i) => (
                <button
                  type="button"
                  key={i}
                  aria-haspopup="dialog"
                  aria-label={
                    medalNames[i] +
                    ', ' +
                    (known ? items.length + ' ' + eventWord(items.length) : 'нет данных')
                  }
                  onClick={() => show({ medal: i })}
                >
                  <Badge place={i + 1} />
                  <span>
                    <b>{known ? items.length : '—'}</b>
                    <small>{medalNames[i]}</small>
                  </span>
                </button>
              ))}
            </div>
            <Dynamics
              series={series}
              graph={graph}
              period={period}
              change={(p) => {
                change(p);
                if (p !== 'all' && !rows.slice(0, p).some((r) => r.key === selected))
                  choose(undefined);
              }}
              selected={selected}
              select={(r) => choose(r.key)}
              open={detail}
            />
          </section>
          <section className="archive" aria-label="История всех участий">
            <div className="row results-head">
              <h2>Результаты лиг</h2>
              <button
                type="button"
                className={'league-filter' + (group ? ' filtered' : '')}
                aria-haspopup="dialog"
                aria-label={'Фильтр истории. ' + (group?.name ?? 'Все сообщества')}
                onClick={() => show('filter')}
              >
                <span>{group?.name ?? 'Все сообщества'}</span>
                <Chevron />
              </button>
            </div>
            <LeagueArchive rows={archive} selected={selected} open={detail} />
            <button
              type="button"
              className="league-rules"
              aria-haspopup="dialog"
              onClick={() => show('rules')}
            >
              Как считаются очки
              <Chevron />
            </button>
          </section>
        </div>
      ) : complete ? (
        <p className="league-status">Завершённых турниров пока нет.</p>
      ) : null}
      {!complete && (
        <div className="league-status" role="status">
          {loading
            ? 'Загружаем турниры…'
            : error
              ? initial
                ? 'Не удалось загрузить турниры.'
                : 'Не удалось загрузить следующие турниры.'
              : stalled
                ? 'Загрузка остановлена. Обновите историю.'
                : stale
                  ? 'Данные могли устареть.'
                  : 'История загружена частично.'}
          {!loading && (
            <div>
              <button
                type="button"
                className="league-load"
                onClick={() => {
                  if (!nextCursor) {
                    filter('');
                    choose(undefined);
                    change(10);
                  }
                  request(!nextCursor);
                }}
              >
                {nextCursor ? 'Загрузить ещё' : 'Обновить историю'}
              </button>
            </div>
          )}
        </div>
      )}
      {sheet && <HistorySheet sheet={sheet} close={() => show(null)} />}
    </main>
  );
}
