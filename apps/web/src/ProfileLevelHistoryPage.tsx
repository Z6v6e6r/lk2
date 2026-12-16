import { useEffect, useRef, useState } from 'react';
import { ApiClientError, type ProfileLevelChanges } from '@phub/api-sdk';
import './ProfileLevelHistoryPage.css';

type Change = ProfileLevelChanges['items'][number];
type Props = { userId: string; load: (cursor?: string) => Promise<ProfileLevelChanges> };
const names = {
  GAME: 'Рейтинговая игра',
  TOURNAMENT: 'Турнир',
  CORRECTION: 'Корректировка уровня',
  INITIAL: 'Первичное определение уровня',
  OTHER: 'Изменение уровня',
};
const grades = ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'];
const bounds = [1, 2, 3, 3.5, 4, 4.7, 5.5, 7];
const number = (n: number, d = 5) => n.toFixed(d).replace('.', ',');
const date = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/Moscow',
});
const short = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Europe/Moscow',
});
function delta(row: Change) {
  return row.previousValue === null
    ? null
    : Math.round(row.levelValue * 1e5) - Math.round(row.previousValue * 1e5);
}
function Delta({ value, arrow = false }: { value: number | null; arrow?: boolean }) {
  if (value === null) return null;
  return (
    <span className={value > 0 ? 'up' : value < 0 ? 'down' : ''}>
      {arrow && value !== 0 ? (value > 0 ? '↗ ' : '↘ ') : ''}
      {value > 0 ? '+' : value < 0 ? '−' : ''}
      {number(Math.abs(value) / 1e5)}
    </span>
  );
}

function Summary({ items }: { items: Change[] }) {
  const latest = items[0]!;
  const i = grades.indexOf(latest.levelLabel),
    next = grades[i + 1],
    floor = bounds[i]!,
    ceil = bounds[i + 1]!;
  const percent = Math.min(99.9, ((latest.levelValue - floor) / (ceil - floor)) * 100);
  const recent = items.slice(0, 10).filter((item) => item.previousValue !== null);
  const total = recent.reduce((sum, row) => sum + (delta(row) ?? 0), 0);
  const noun =
    recent.length === 1
      ? 'последнее изменение'
      : recent.length < 5
        ? 'последние ' + recent.length + ' изменения'
        : 'последние ' + recent.length + ' изменений';
  return (
    <section className="card hero" aria-label="Текущий уровень">
      <div className="headline">
        <div className="grade">{latest.levelLabel}</div>
        <div>
          <div className="score">{number(latest.levelValue)}</div>
          {recent.length > 0 ? (
            <>
              <div className="gain">
                <Delta value={total} arrow />
              </div>
              <p className="sub">за {noun}</p>
            </>
          ) : (
            <p className="sub">Начальный уровень</p>
          )}
        </div>
      </div>
      {next ? (
        <>
          <div className="scale">
            <div className="bound">
              <b>{latest.levelLabel}</b>
              <span>{number(floor, 2)}</span>
            </div>
            <div
              className="track"
              role="progressbar"
              aria-label={'Прогресс до ' + next}
              aria-valuenow={Number(percent.toFixed(1))}
            >
              <div className="fill" style={{ width: percent + '%' }} />
              <div className="thumb" style={{ left: percent + '%' }}>
                <b>{number(percent, 1)}%</b>
              </div>
            </div>
            <div className="bound">
              <b>{next}</b>
              <span>{number(ceil, 2)}</span>
            </div>
          </div>
          <p className="remaining">
            До уровня {next} осталось {number(ceil - latest.levelValue)}
          </p>
        </>
      ) : (
        <p className="remaining">Высшая категория</p>
      )}
    </section>
  );
}

function Chart({
  items,
  selected,
  select,
}: {
  items: Change[];
  selected: number;
  select: (index: number) => void;
}) {
  const count = items.length;
  const lo = items.reduce((min, item) => Math.min(min, item.levelValue), 7);
  const hi = items.reduce((max, item) => Math.max(max, item.levelValue), 1);
  const step = Math.max(0.01, Math.ceil((Math.ceil(hi * 100) - Math.floor(lo * 100)) / 4) / 100);
  const top = Math.max(1 + step * 4, Math.min(7, Math.ceil(hi * 100) / 100));
  const points = items
    .map((item, i) => ({
      x: count === 1 ? 200 : 348 - (296 * i) / (count - 1),
      y: 49 + (150 * (top - item.levelValue)) / (step * 4),
      i,
    }))
    .reverse();
  const ticks = Array.from(
    { length: Math.min(count, 5) },
    (_, i) => points[Math.round((i * (count - 1)) / Math.max(1, Math.min(count - 1, 4)))]!,
  );
  const path = points
    .map(({ x, y }, i) => {
      const prev = points[i - 1];
      if (!prev) return 'M' + x + ' ' + y;
      const offset = (x - prev.x) * 0.35;
      return ' C' + [prev.x + offset, prev.y, x - offset, y, x, y].join(' ');
    })
    .join('');
  const current = items[selected]!,
    point = points[count - selected - 1]!;
  return (
    <section className="card chart" aria-label="График уровня">
      <svg
        className="plot"
        viewBox="0 0 368 246"
        role="img"
        aria-label="График изменения уровня: дата по горизонтали, уровень по вертикали"
      >
        <defs>
          <linearGradient id="level-wash" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="#8855fb" stopOpacity=".26" />
            <stop offset="1" stopColor="#8855fb" stopOpacity=".045" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((k) => (
          <g key={k}>
            <path className="grid" d={'M48 ' + (49 + k * 37.5) + 'H350'} />
            <text x={38} y={53 + k * 37.5} textAnchor="end">
              {number(top - step * k, 2)}
            </text>
          </g>
        ))}
        {ticks.map(({ x, i }) => (
          <g key={i}>
            <path className="grid" d={'M' + x + ' 49V204'} />
            <text x={Math.min(337, x)} y="227" textAnchor="middle">
              {short.format(new Date(items[i]!.changedAt))}
            </text>
          </g>
        ))}
        <path d="M48 49V204H350" stroke="#d6d5de" fill="none" />
        {count > 1 && (
          <>
            <path d={path + ' V204 H52Z'} fill="url(#level-wash)" />
            <path d={path} stroke="#7847f5" strokeWidth="2.1" fill="none" />
          </>
        )}
        {count <= 30 &&
          points.map(({ x, y, i }) => (
            <circle key={i} cx={x} cy={y} r={count <= 10 ? 3.8 : 2.5} className="dot" />
          ))}
        <circle cx={point.x} cy={point.y} r="7" className="dot" />
        <circle cx={point.x} cy={point.y} r="3.3" fill="#7847f5" />
      </svg>
      {count > 1 && (
        <input
          type="range"
          min={0}
          max={count - 1}
          value={count - 1 - selected}
          aria-label="Выбрать изменение уровня"
          aria-valuetext={
            date.format(new Date(current.changedAt)) +
            ', ' +
            names[current.kind] +
            ', ' +
            number(current.levelValue)
          }
          onChange={(event) => select(count - 1 - Number(event.target.value))}
        />
      )}
      <div
        className="tip"
        style={{
          left: Math.min(98, Math.max(2, (point.x / 368) * 100)) + '%',
          transform: 'translate(-' + (point.x > 240 ? 100 : point.x < 135 ? 0 : 50) + '%, -100%)',
          top: ((point.y - 9) / 246) * 100 + '%',
        }}
      >
        <b>{date.format(new Date(current.changedAt))}</b>
        {current.kind === 'INITIAL' ? 'Начальный уровень' : names[current.kind]}
        <div>
          <strong>{number(current.levelValue)}</strong>
          <Delta value={delta(current)} arrow />
        </div>
      </div>
    </section>
  );
}

function Icon({ kind }: { kind: Change['kind'] }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'TOURNAMENT' ? (
        <path d="M6 3h12v5a6 6 0 0 1-12 0zm6 11v6m-5 1h10M6 5H1.5c0 5 1.8 7 6 7M18 5h4.5c0 5-1.8 7-6 7" />
      ) : kind === 'GAME' ? (
        <g transform="rotate(43 12 12)">
          <path d="M12 16c-2.6-2.1-6-4.9-6-9a6 6 0 0 1 12 0c0 4.1-3.4 6.9-6 9zM11 15.5v7h2v-7M9 12h6" />
          <path
            strokeWidth="1.25"
            d="M10 5h.1M14 5h.1M8.5 7h.1M12 7h.1M15.5 7h.1M10 9h.1M14 9h.1"
          />
        </g>
      ) : kind === 'CORRECTION' ? (
        <>
          <path d="M2 5h4m4 0h12M2 12h12m4 0h4M2 19h6m4 0h10" />
          <circle cx="8" cy="5" r="2" />
          <circle cx="16" cy="12" r="2" />
          <circle cx="10" cy="19" r="2" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="4" />
        </>
      )}
    </svg>
  );
}

export function ProfileLevelHistoryPage({ load, userId }: Props) {
  const [page, setPage] = useState<ProfileLevelChanges>();
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<'retry' | 'refresh'>();
  const [selected, select] = useState(0);
  const [opened, open] = useState<Change>();
  const chart = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void load(request.cursor)
      .then((data) => {
        if (!active) return;
        if (data.userId !== userId) throw new Error('Unexpected viewer');
        if (request.cursor && data.status !== 'READY') {
          setPage(data);
          open(undefined);
          select(0);
          return;
        }
        if (!request.cursor) {
          select(0);
          open(undefined);
        }
        setPage((prev) =>
          request.cursor && prev ? { ...data, items: [...prev.items, ...data.items] } : data,
        );
      })
      .catch((reason: unknown) => {
        if (active)
          setError(reason instanceof ApiClientError && reason.status === 400 ? 'refresh' : 'retry');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [load, userId, request]);
  function more() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setRequest(error !== 'refresh' && page?.nextCursor ? { cursor: page.nextCursor } : {});
  }
  const items = page?.items;
  return (
    <div className="level-history">
      <main className="screen">
        <nav>
          <a href="/profile" aria-label="Назад в профиль">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.55"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 12H4m6.5-6.5L4 12l6.5 6.5" />
            </svg>
          </a>
          <h1>История уровня</h1>
        </nav>
        {items && items.length > 0 ? (
          <>
            <Summary items={items} />
            <div ref={chart} tabIndex={-1}>
              <h2>Динамика уровня</h2>
              <Chart items={items} selected={selected} select={select} />
            </div>
            <h2>История изменений</h2>
            <ol className="card">
              {items.map((row, i) => (
                <li key={i}>
                  <button
                    className="event"
                    type="button"
                    aria-expanded={opened === row}
                    onClick={() => open(opened === row ? undefined : row)}
                  >
                    <Icon kind={row.kind} />
                    <span>
                      <b>{names[row.kind]}</b>
                      <span className="date">{date.format(new Date(row.changedAt))}</span>
                    </span>
                    <span className="numbers">
                      <b>{number(row.levelValue)}</b>
                      <span className="change">
                        <Delta value={delta(row)} />
                      </span>
                    </span>
                    <svg
                      className="chevron"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden="true"
                    >
                      <path d="m8 4 8 8-8 8" />
                    </svg>
                  </button>
                  {opened === row && (
                    <div className="expanded">
                      {' '}
                      <dl>
                        {opened.previousValue !== null && (
                          <>
                            <div>
                              <dt>До изменения</dt>
                              <dd>{number(opened.previousValue)}</dd>
                            </div>
                            <div>
                              <dt>Изменение</dt>
                              <dd>
                                <Delta value={delta(opened)} />
                              </dd>
                            </div>
                          </>
                        )}
                        <div>
                          <dt>Уровень</dt>
                          <dd>
                            {opened.levelLabel} · {number(opened.levelValue)}
                          </dd>
                        </div>
                      </dl>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          open(undefined);
                          select(i);
                          chart.current?.focus();
                          chart.current?.scrollIntoView?.({ block: 'center' });
                        }}
                      >
                        Показать на графике
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </>
        ) : page ? (
          <p className="message" role="status">
            {page.status === 'UNLINKED'
              ? 'История уровня пока недоступна.'
              : 'Изменений уровня пока нет.'}
          </p>
        ) : null}
        {busy && (
          <p className="message" role="status">
            Загружаем историю…
          </p>
        )}
        {error && (
          <p className="message" role="alert">
            {error === 'refresh'
              ? 'Обновите историю, чтобы продолжить.'
              : 'Не удалось загрузить историю уровня.'}
          </p>
        )}
        {(page?.nextCursor || page?.status === 'UNLINKED' || error) && (
          <button type="button" className="primary" disabled={busy} onClick={more}>
            {error === 'refresh' || page?.status === 'UNLINKED'
              ? 'Обновить историю'
              : error
                ? 'Повторить загрузку'
                : 'Показать ещё 10 изменений ↓'}
          </button>
        )}
      </main>
    </div>
  );
}
