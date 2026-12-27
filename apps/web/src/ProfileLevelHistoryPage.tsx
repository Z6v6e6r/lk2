import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiClientError, type ProfileLevelChanges } from '@phub/api-sdk';
import { LevelHistoryChart, Delta, RatingMove } from './LevelHistoryChart.js';
import { LevelHistoryShare } from './LevelHistoryShare.js';
import {
  change,
  compact,
  contributions,
  countLabel,
  date,
  format,
  goal,
  labels,
  names,
  period,
  recovery,
  signed,
  stamp,
  transition,
  units,
  type Change,
  type Kind,
} from './level-history-model.js';
import './ProfileLevelHistoryPage.css';

type Props = { userId: string; load: (cursor?: string) => Promise<ProfileLevelChanges> };
type Sheet = { title: string; content: ReactNode };
function SheetDialog({ sheet, close }: { sheet: Sheet; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
      if (previous instanceof HTMLElement && previous.isConnected && !dialog.contains(previous))
        previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="lh-dialog"
      aria-label={sheet.title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="lh-sheet">
        <div className="lh-row">
          <h2>{sheet.title}</h2>
          <button type="button" className="lh-step" aria-label="Закрыть" onClick={close}>
            ×
          </button>
        </div>
        {sheet.content}
      </div>
    </dialog>
  );
}
function Current({ row, show }: { row: Change; show: (sheet: Sheet) => void }) {
  const target = goal(row);
  const score = units(row.levelValue);
  const open = () =>
    show({
      title: 'Текущий уровень',
      content: (
        <>
          <p>{date(row)}</p>
          <strong className="lh-precise">
            {row.levelLabel} · {format(score)}
          </strong>
          {target ? (
            <dl>
              <div>
                <dt>Граница уровня {target.label}</dt>
                <dd>{format(target.value)}</dd>
              </div>
              <div>
                <dt>До уровня {target.label}</dt>
                <dd>{format(target.gap)}</dd>
              </div>
            </dl>
          ) : (
            <p>Высшая категория</p>
          )}
          <p>
            На основном экране рейтинг округлён. Для определения уровня используется полное
            значение.
          </p>
        </>
      ),
    });
  return (
    <button type="button" className="lh-hero" onClick={open} aria-haspopup="dialog">
      <span>
        Текущий уровень{' '}
        <span aria-hidden="true" className="lh-small-info">
          i
        </span>
      </span>
      <span className={'lh-score' + (compact(score, 2).length > 4 ? ' lh-compact' : '')}>
        <b>{row.levelLabel}</b>
        <i />
        <b>{compact(score, 2)}</b>
      </span>
      <span>
        {target ? (
          <>
            До уровня <b>{target.label}</b> — <b>{compact(target.gap, 2)}</b>
          </>
        ) : (
          'Высшая категория'
        )}
      </span>
    </button>
  );
}
function Detail({
  row,
  prior,
  locate,
}: {
  row: Change;
  prior: Change | undefined;
  locate: () => void;
}) {
  const recap = recovery(row, prior);
  const previous = row.previousValue,
    value = change(row),
    target = goal(row);
  return (
    <>
      <p>{date(row)}</p>
      {value !== null && (
        <div className="lh-precise">
          <Delta value={value} exact />
        </div>
      )}
      <dl>
        {previous !== null && (
          <div>
            <dt>До изменения</dt>
            <dd>{format(units(previous))}</dd>
          </div>
        )}
        <div>
          <dt>После изменения</dt>
          <dd>{format(units(row.levelValue))}</dd>
        </div>
        <div>
          <dt>Уровень</dt>
          <dd>{transition(row) ?? row.levelLabel}</dd>
        </div>
      </dl>
      {recap && <p>{recap}</p>}
      <p>
        {target
          ? 'До уровня ' + target.label + ' на эту дату оставалось ' + format(target.gap) + '.'
          : 'Высшая категория'}
      </p>
      <button type="button" className="lh-action" onClick={locate}>
        Показать на графике
      </button>
    </>
  );
}
function Impact({ rows, show }: { rows: Change[]; show: (sheet: Sheet) => void }) {
  const { groups, total } = contributions(rows);
  if (total === null) return null;
  const title = 'Вклад в рейтинг';
  return (
    <section className="lh-panel lh-impact">
      <div className="lh-row">
        <h2>{title}</h2>
        <button
          type="button"
          className="lh-icon"
          aria-label="Точный вклад в рейтинг"
          onClick={() =>
            show({
              title,
              content: (
                <>
                  <p>{period(rows)}</p>
                  <dl>
                    {groups.map(([key, n]) => (
                      <div key={key}>
                        <dt>{labels[key]}</dt>
                        <dd>
                          <Delta value={n} exact />
                        </dd>
                      </div>
                    ))}
                    <div>
                      <dt>Итого</dt>
                      <dd>{signed(total, true)}</dd>
                    </div>
                  </dl>
                  <p>
                    Суммируются изменения за выбранные события. Записи без предыдущего значения в
                    сумму не входят.
                  </p>
                </>
              ),
            })
          }
        >
          <span className="lh-small-info">i</span>
        </button>
      </div>
      <p>{period(rows)}</p>
      <dl className="lh-groups">
        {groups.map(([key, n]) => (
          <div key={key}>
            <dt>{labels[key]}</dt>
            <dd>
              <Delta value={n} />
            </dd>
          </div>
        ))}
        <div>
          <dt>Итого</dt>
          <dd>{signed(total)}</dd>
        </div>
      </dl>
    </section>
  );
}
function Navigation({ show, rows }: { show: (s: Sheet) => void; rows: Change[] }) {
  const latest = rows[0];
  return (
    <nav className="lh-nav">
      <a href="/profile" aria-label="Назад в профиль">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 12H3m7-7-7 7 7 7" />
        </svg>
      </a>
      <h1>История уровня</h1>
      {latest && (
        <>
          <button
            type="button"
            className="lh-icon"
            aria-label="Об уровне"
            onClick={() =>
              show({
                title: 'Об уровне',
                content: (
                  <>
                    <p>Шкала падела начинается с D. Следующие уровни — D+, C, C+, B, B+ и A.</p>
                    <p>
                      Один шаг по горизонтали соответствует одному событию. «Старт» — рейтинг перед
                      первым событием. Пунктир показывает ближайший порог, если он попадает в
                      область графика.
                    </p>
                    <p>
                      Выберите событие, чтобы посмотреть точные значения. Фильтр списка не меняет
                      общий рейтинг или график.
                    </p>
                  </>
                ),
              })
            }
          >
            <span className="lh-small-info">i</span>
            <span className="lh-desktop">Об уровне</span>
          </button>
          <button
            type="button"
            aria-label="Поделиться уровнем"
            className="lh-icon lh-share"
            onClick={() =>
              show({
                title: 'Поделиться уровнем',
                content: <LevelHistoryShare latest={latest} rows={rows} />,
              })
            }
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 9H5.5A1.5 1.5 0 0 0 4 10.5v9A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 18.5 9H16M12 14V2.5m-4.1 4L12 2.4l4.1 4.1" />
            </svg>
            <span className="lh-desktop">Поделиться</span>
          </button>
        </>
      )}
    </nav>
  );
}

function History({ items, footer }: { items: Change[]; footer: ReactNode }) {
  const [sheet, show] = useState<Sheet>();
  const [filter, setFilter] = useState('ALL');
  const [expanded, expand] = useState(false);
  const [selection, select] = useState(0);
  const selected = selection < items.length ? selection : 0;
  const [size, resize] = useState(4);
  const chart = useRef<HTMLDivElement>(null);
  const offset = Math.floor(selected / size) * size;
  const rows = items.slice(offset, offset + size);
  const { total } = contributions(rows);
  const types = Array.from(new Set(items.map((item) => item.kind)));
  const latestYear = stamp(items[0]!).year;
  const matching = items
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => filter === 'ALL' || row.kind === filter);
  const visible = expanded || filter !== 'ALL' ? matching : matching.slice(0, 4);
  const hidden = matching.slice(visible.length);
  const hiddenTotal = contributions(hidden.map((x) => x.row)).total;
  function pick(index: number) {
    select(index);
    if (index >= 4) expand(true);
  }
  function openDetail(row: Change) {
    const index = items.indexOf(row);
    show({
      title: names[row.kind],
      content: (
        <Detail
          row={row}
          prior={items[index + 1]}
          locate={() => {
            show(undefined);
            pick(index);
            if (filter !== 'ALL' && filter !== row.kind) setFilter('ALL');
            requestAnimationFrame(() => {
              chart.current?.focus({ preventScroll: true });
              chart.current?.scrollIntoView?.({ block: 'center' });
            });
          }}
        />
      ),
    });
  }
  return (
    <>
      <Navigation show={show} rows={items.slice(0, size)} />
      <div className="lh-layout">
        <section aria-label="Текущий уровень" className="lh-panel lh-main">
          <Current row={items[0]!} show={show} />
          <div className="lh-plot" ref={chart} tabIndex={-1}>
            <div className="lh-row">
              <h2>Динамика</h2>
              {offset > 0 ? (
                <button type="button" className="lh-link" onClick={() => pick(0)}>
                  К последним
                </button>
              ) : (
                items.length > 4 && (
                  <div className="lh-switch" role="group" aria-label="Последние события на графике">
                    {[4, 10].map((n) => (
                      <button
                        type="button"
                        key={n}
                        aria-pressed={size === n}
                        onClick={() => {
                          resize(n);
                          pick(0);
                        }}
                      >
                        {countLabel(Math.min(n, items.length))}
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
            <p className="lh-summary">
              <Delta value={total} />
              <span>{period(rows)}</span>
            </p>
            <LevelHistoryChart
              rows={rows}
              index={selected - offset}
              choose={(i) => pick(offset + i)}
              show={openDetail}
            />
          </div>
        </section>
        <div className="lh-side">
          <section className="lh-panel lh-events">
            <div className="lh-row">
              <h2>События</h2>
              {types.length > 1 && (
                <select
                  aria-label="Тип события"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                >
                  <option value="ALL">Все</option>
                  {types.map((kind: Kind) => (
                    <option value={kind} key={kind}>
                      {labels[kind]}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <ol>
              {visible.map(({ row, i }) => {
                const when = stamp(row),
                  diff = change(row),
                  move = transition(row);
                return (
                  <li key={i}>
                    <button
                      className="lh-event"
                      type="button"
                      aria-haspopup="dialog"
                      aria-current={selected === i ? 'true' : undefined}
                      aria-label={
                        date(row) +
                        ', ' +
                        names[row.kind] +
                        ', ' +
                        format(units(row.levelValue)) +
                        (diff === null ? '' : ', ' + signed(diff, true)) +
                        (move ? ', ' + move : '')
                      }
                      onClick={() => {
                        pick(i);
                        openDetail(row);
                      }}
                    >
                      <time dateTime={row.changedAt}>
                        <b>{when.day}</b>
                        {when.month}
                        {when.year !== latestYear && <small>{when.year}</small>}
                      </time>
                      <span className="lh-what">
                        <b>{names[row.kind]}</b>
                        <RatingMove row={row} />
                      </span>
                      <span className="lh-value">
                        <Delta value={diff} />
                        {move && <small>{move}</small>}
                      </span>
                      <span className="lh-chevron" aria-hidden="true">
                        ›
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {hidden.length > 0 ? (
              <button type="button" className="lh-earlier" onClick={() => expand(true)}>
                <span>Ранее · {countLabel(hidden.length)}</span>
                <Delta value={hiddenTotal} />
                <span className="lh-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            ) : (
              footer
            )}
          </section>
          <Impact rows={rows} show={show} />
        </div>
      </div>
      {sheet && <SheetDialog sheet={sheet} close={() => show(undefined)} />}
    </>
  );
}
// Reset all local state when the authenticated viewer changes, even outside the app shell.
export function ProfileLevelHistoryPage(props: Props) {
  return <ViewerHistory key={props.userId} {...props} />;
}
function ViewerHistory({ load, userId }: Props) {
  const [page, setPage] = useState<ProfileLevelChanges>();
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<'retry' | 'refresh'>();
  useEffect(() => {
    let active = true;
    const cursor = request.cursor;
    async function read() {
      try {
        const data = await load(cursor);
        if (!active) return;
        if (data.userId !== userId) throw new Error('Unexpected viewer');
        if (cursor && data.status === 'READY' && data.nextCursor === cursor) {
          setError('refresh');
          return;
        }
        setPage((prev) => {
          if (data.status !== 'READY') return { ...data, items: [], nextCursor: null };
          if (!cursor || !prev) return data;
          return { ...data, items: [...prev.items, ...data.items] };
        });
      } catch (reason) {
        if (active)
          setError(
            cursor && reason instanceof ApiClientError && reason.status === 400
              ? 'refresh'
              : 'retry',
          );
      } finally {
        if (active) setBusy(false);
      }
    }
    void read();
    return () => {
      active = false;
    };
  }, [load, userId, request]);

  function more() {
    if (busy) return;
    const cursor = error !== 'refresh' && page?.nextCursor;
    if (!cursor) setPage(undefined);
    setError(undefined);
    setBusy(true);
    setRequest(cursor ? { cursor } : {});
  }
  const items = page?.items;
  const footer = (
    <>
      {busy && (
        <p className="lh-message" role="status">
          Загружаем историю…
        </p>
      )}
      {error && (
        <p className="lh-message" role="alert">
          {error === 'refresh'
            ? 'Обновите историю, чтобы продолжить.'
            : 'Не удалось загрузить историю уровня.'}
        </p>
      )}
      {(page?.nextCursor || page?.status === 'UNLINKED' || error) && (
        <button type="button" className="lh-more" disabled={busy} onClick={more}>
          {error === 'refresh' || page?.status === 'UNLINKED'
            ? 'Обновить историю'
            : error
              ? 'Повторить загрузку'
              : 'Показать ещё 10 изменений'}
        </button>
      )}
    </>
  );
  return (
    <main className="level-history">
      {items?.length ? (
        <History items={items} footer={footer} />
      ) : (
        <>
          <Navigation rows={[]} show={() => undefined} />
          {page && (
            <p className="lh-message" role="status">
              {page.status === 'UNLINKED'
                ? 'История уровня пока недоступна.'
                : 'Изменений уровня пока нет.'}
            </p>
          )}
          {footer}
        </>
      )}
    </main>
  );
}
