import { useId, useLayoutEffect, type CSSProperties, type RefObject } from 'react';
import { Badge, Points, Chevron } from './LeagueIcons.js';
import {
  leagueMonth,
  type leagueSeries,
  type LeagueRow,
  word,
  eventWord,
} from './profile-leagues-model.js';

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', ...options });
const day = format({ day: 'numeric', month: 'long' }),
  short = format({ day: 'numeric', month: 'short' }),
  year = format({ year: 'numeric' }),
  clock = format({ hour: '2-digit', minute: '2-digit' });
const date = (r: LeagueRow, formatter = day) =>
  r.instant === null ? '—' : formatter.format(r.instant);
const fullDate = (r: LeagueRow) => date(r) + ' ' + date(r, year) + ' · ' + date(r, clock);
const signed = (n: number | null | undefined) =>
  n == null ? '—' : n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0';
const sign = (n: number | null) =>
  n === null || n === 0 ? 'neutral' : n > 0 ? 'positive' : 'negative';
const place = (r: LeagueRow) => (r.place === null ? 'Место —' : r.place + '-е место');
const groups = (r: LeagueRow) => r.communities.map((c) => c.name).join(' · ');
const label = (r: LeagueRow) =>
  [
    fullDate(r),
    groups(r),
    r.title,
    place(r),
    'игровая разница ' + signed(r.diff),
    'итог ' + (r.score?.total ?? '—'),
  ]
    .filter(Boolean)
    .join(', ');
function Difference({ row }: { row: LeagueRow }) {
  return <span className={sign(row.diff)}>{signed(row.diff)}</span>;
}
type Select = (row: LeagueRow) => void;
export type Period = 5 | 10 | 'all';
export function Dynamics({
  series,
  period,
  change,
  selected,
  select,
  open,
  graph,
}: {
  series: ReturnType<typeof leagueSeries>;
  period: Period;
  change: (p: Period) => void;
  selected: string | undefined;
  select: Select;
  open: Select;
  graph: RefObject<HTMLDivElement | null>;
}) {
  const tint = useId();
  const { columns, path, base } = series;
  const index = columns.findIndex((c) => c.row.key === selected);
  const row = columns[index]?.row;
  useLayoutEffect(() => {
    const scroller = graph.current?.parentElement;
    if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return;
    const step = scroller.scrollWidth / columns.length;
    const x = (index + 0.5) * step;
    if (
      x - step / 2 < scroller.scrollLeft ||
      x + step / 2 > scroller.scrollLeft + scroller.clientWidth
    )
      scroller.scrollTo({ left: x - scroller.clientWidth / 2, behavior: 'instant' });
  }, [graph, index, columns.length]);
  if (!row) return null;
  const first = columns[0]!,
    last = columns.at(-1)!;
  const choose = (i: number, focus = false) => {
    const col = columns[i];
    if (!col) return;
    select(col.row);
    if (focus)
      graph.current
        ?.querySelectorAll<HTMLButtonElement>('.column')
        .item(i)
        ?.focus({ preventScroll: true });
  };
  return (
    <div className="plot">
      <div className="row">
        <h2>Динамика</h2>
        <div
          className="switch league-period"
          role="group"
          aria-label="Сколько турниров показать на графике"
        >
          {([5, 10, 'all'] as const).map((n) => (
            <button
              type="button"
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
      <div className="legend">
        <span>
          <svg viewBox="0 0 24 16" aria-hidden="true">
            <path d="M1 8h22" />
            <circle cx="12" cy="8" r="4" />
          </svg>
          Место
        </span>
        <span>
          <i aria-hidden="true" />
          Игровая разница
        </span>
      </div>
      <div className={columns.length > 24 ? 'league-scroll' : undefined}>
        <div
          ref={graph}
          className={'league-graph' + (columns.length > 10 ? ' dense' : '')}
          role="group"
          aria-label="Места и разница очков по турнирам, от ранних к последнему"
          style={
            {
              '--base': base + '%',
              minWidth: columns.length > 24 ? columns.length * 32 : undefined,
            } as CSSProperties
          }
        >
          <div className="league-series" aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
              <defs>
                <linearGradient id={tint} x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor="var(--accent)" stopOpacity=".105" />
                  <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
                </linearGradient>
              </defs>
              {columns.every((c) => c.y !== null) && (
                <path
                  d={path + ' L' + last.x + ' 100 L' + first.x + ' 100Z'}
                  fill={'url(#' + tint + ')'}
                  stroke="none"
                />
              )}
              <path
                d={path}
                stroke="var(--accent)"
                strokeWidth="2.1"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <div className="zero" />
          </div>
          <div className="league-columns">
            {columns.map(({ row: r, y, height }, i) => (
              <button
                type="button"
                className={'column ' + sign(r.diff)}
                key={r.key}
                aria-label={label(r)}
                aria-pressed={i === index}
                tabIndex={i === index ? 0 : -1}
                style={{ '--pos': y + '%', '--h': height + '%' } as CSSProperties}
                onClick={() => choose(i)}
                onKeyDown={(e) => {
                  const to = (
                    {
                      ArrowLeft: i - 1,
                      ArrowRight: i + 1,
                      Home: 0,
                      End: columns.length - 1,
                    } as Record<string, number>
                  )[e.key];
                  if (to !== undefined) {
                    e.preventDefault();
                    choose(to, true);
                  }
                }}
              >
                {y !== null && (
                  <span className="place-layer">
                    <span className={'marker rank' + r.place}>{r.place}</span>
                  </span>
                )}
                {height !== null && (
                  <span className="bar-layer">
                    <i />
                    <b>{signed(r.diff)}</b>
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="dates" aria-hidden="true">
        <span>{date(first.row)}</span>
        {first !== last && <span>{date(last.row)}</span>}
      </div>
      {columns.every((c) => c.row.diff === null) && (
        <p className="league-note">Игровая разница за эти турниры пока недоступна.</p>
      )}
      <div className="readout">
        <button
          type="button"
          className="step"
          disabled={index === 0}
          aria-label="Предыдущий турнир"
          onClick={() => choose(index - 1)}
        >
          <Chevron />
        </button>
        <button
          type="button"
          className="league-pick"
          aria-live="polite"
          aria-haspopup="dialog"
          aria-label={label(row) + '. Открыть результат'}
          onClick={() => open(row)}
        >
          <span>
            {date(row)} · {groups(row) || row.title}
          </span>
          <strong>
            {place(row)} <em>·</em> <Difference row={row} /> <em>·</em>{' '}
            <Points value={row.score?.total} />
          </strong>
        </button>
        <button
          type="button"
          className="step league-next"
          disabled={index === columns.length - 1}
          aria-label="Следующий турнир"
          onClick={() => choose(index + 1)}
        >
          <Chevron />
        </button>
      </div>
    </div>
  );
}

export function LeagueArchive({
  rows,
  selected,
  open,
}: {
  rows: readonly LeagueRow[];
  selected: string | undefined;
  open: Select;
}) {
  const months = new Map<string, LeagueRow[]>();
  for (const row of rows) {
    const key = leagueMonth(row);
    const list = months.get(key) ?? [];
    list.push(row);
    months.set(key, list);
  }
  return (
    <>
      {[...months].map(([month, items]) => (
        <div key={month} className="month-block">
          <div className="month-head">
            <h3>{month}</h3>
            <span>
              {items.length} {eventWord(items.length)}
            </span>
          </div>
          <div role="table" aria-label={'Результаты за ' + month}>
            <div className="columns table-head" role="row">
              <span role="columnheader">Дата</span>
              <span role="columnheader">Место</span>
              <span role="columnheader" aria-label="Очки за участие">
                <span className="wide">
                  Очки за
                  <br />
                  участие
                </span>
                <span className="small">Участие</span>
              </span>
              <span role="columnheader" aria-label="Разница очков">
                Разница
                <span className="wide">
                  <br />
                  очков
                </span>
              </span>
              <span role="columnheader" aria-label="Бонус за место">
                Бонус
                <span className="wide">
                  <br />
                  за место
                </span>
              </span>
              <span role="columnheader">Итог</span>
            </div>
            {items.map((r) => (
              <div
                key={r.key}
                role="row"
                className={'result columns' + (r.key === selected ? ' selected' : '')}
              >
                <div role="cell">
                  <button
                    type="button"
                    className="hit"
                    aria-current={r.key === selected}
                    aria-haspopup="dialog"
                    aria-label={label(r)}
                    onClick={() => open(r)}
                  >
                    <time dateTime={r.startsAt}>{date(r, short)}</time>
                  </button>
                </div>
                <div role="cell" className="rank-cell">
                  <Badge place={r.place} />
                </div>
                <div role="cell">{r.score?.participation ?? '—'}</div>
                <div role="cell">
                  <Difference row={r} />
                </div>
                <div role="cell">{r.score?.placeBonus ?? '—'}</div>
                <div
                  role="cell"
                  className={String(r.score?.total ?? '').length > 3 ? 'large-score' : ''}
                >
                  <Points value={r.score?.total} />
                </div>
                {r.communities.length > 0 && (
                  <div aria-hidden="true" className="community">
                    <svg className="people" viewBox="0 0 20 20" aria-hidden="true">
                      <circle cx="7.5" cy="6.1" r="3" />
                      <path d="M1.5 16.8v-1.3A3.6 3.6 0 0 1 5 12h5a3.6 3.6 0 0 1 3.5 3.5v1.3m.1-13.6a3 3 0 0 1 0 5.7m2 3.2a3.5 3.5 0 0 1 2.9 3.5v1.2" />
                    </svg>
                    {groups(r)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
export function MedalList({ items, open }: { items: LeagueRow[]; open: Select }) {
  return items.length ? (
    <div className="medal-list">
      {items.map((r) => (
        <button type="button" className="entry" key={r.key} onClick={() => open(r)}>
          <Badge place={r.place} />
          <span>
            {groups(r) || r.title}
            <small>
              {fullDate(r)} {r.venue && ' · ' + r.venue}
            </small>
          </span>
          <b>
            <Points value={r.score?.total} />
          </b>
        </button>
      ))}
    </div>
  ) : (
    <p>В загруженных результатах таких мест пока нет.</p>
  );
}
const formats = {
  AMERICANO: 'Американо',
  MEXICANO: 'Мексикано',
  PAIRED_AMERICANO: 'Парный Американо',
  PAIRED_MEXICANO: 'Парный Мексикано',
};
export function LeagueDetail({
  row: r,
  back,
  locate,
}: {
  row: LeagueRow;
  back: (() => void) | undefined;
  locate: () => void;
}) {
  const count = r.fieldSize;
  const unit =
    count &&
    (r.format?.startsWith('PAIRED_')
      ? word(count, 'пара', 'пары', 'пар')
      : word(count, 'игрок', 'игрока', 'игроков'));
  return (
    <>
      <div className="detail-heading">
        <div>
          <Badge place={r.place} />
        </div>
        <div>
          <h3>
            {place(r)}
            {count && r.place ? ' из ' + count : ''}
          </h3>
          {groups(r) && <span>{groups(r)}</span>}
        </div>
      </div>
      <div className="meta">
        <strong>
          {[r.format ? formats[r.format] : r.title, r.venue].filter(Boolean).join(' · ')}
        </strong>
        <div>
          {fullDate(r)}
          {count ? ' · ' + count + ' ' + unit : ''}
        </div>
      </div>
      <dl className="breakdown">
        <div>
          <dt>Очки за участие</dt>
          <dd>{r.score?.participation ?? '—'}</dd>
        </div>
        <div>
          <dt>Игровая разница</dt>
          <dd>
            <Difference row={r} />
          </dd>
        </div>
        <div>
          <dt>Бонус за место</dt>
          <dd>{signed(r.score?.placeBonus)}</dd>
        </div>
        <div>
          <dt>Итог за турнир</dt>
          <dd>
            <Points value={r.score?.total} />
          </dd>
        </div>
      </dl>
      {!r.score && <p className="note">Начисления за этот турнир пока не подтверждены.</p>}
      {r.instant !== null && (
        <button type="button" className="action" onClick={locate}>
          Показать на графике
        </button>
      )}
      {back && (
        <button type="button" className="league-medalBack" onClick={back}>
          К списку медалей
        </button>
      )}
    </>
  );
}
