import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ActivityHistoryPanel,
  HistoryItem,
  type ActivityHistoryLoader,
  type ProfileGameHistory,
} from './ActivityHistory.js';
import type { ActivityHistoryPage } from './auth-gateway.js';
import {
  appendGames,
  gameStats,
  matchDate,
  resultWord,
  runDates,
  runLabel,
  type Streak,
} from './profile-games-model.js';
import './ProfileLevelHistoryPage.css';
import './ProfileGamesPage.css';

type Props = { userId: string; loadHistory: ActivityHistoryLoader };
type Sheet = { title: string; content: ReactNode };

function useGames(load: ActivityHistoryLoader): ProfileGameHistory {
  const [page, setPage] = useState<ActivityHistoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, retry] = useState(0);
  const snapshot = useRef<ActivityHistoryPage | null>(null);
  useEffect(() => {
    let active = true;
    async function fetchBatch() {
      setLoading(true);
      setError(null);
      try {
        // Use the same history for the chart and the cards. Bound automatic paging,
        // especially when the provider needs to grow an incomplete projection.
        for (let i = 0; i < 3 && active; i++) {
          const cursor = snapshot.current?.nextCursor;
          const next = await load({
            kind: 'GAME',
            status: 'COMPLETED',
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          if (!active) return;
          const merged: ActivityHistoryPage = appendGames(snapshot.current, next);
          snapshot.current = merged;
          setPage(merged);
          if (!merged.nextCursor || merged.coverage === 'PARTIAL' || merged.freshness === 'STALE')
            break;
        }
      } catch {
        if (active)
          setError(
            snapshot.current
              ? 'Не удалось загрузить следующие игры.'
              : 'Не удалось загрузить игры.',
          );
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => {
      void fetchBatch();
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [load, revision]);
  const request = useCallback(() => retry((x) => x + 1), []);
  return { page, loading, error, request };
}

function GamesSheet({ sheet, close }: { sheet: Sheet; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) dialog.close?.();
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
          <button type="button" className="lh-step" onClick={close} aria-label="Закрыть">
            ×
          </button>
        </div>
        {sheet.content}
      </div>
    </dialog>
  );
}

function SummaryText({ text }: { text: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Скопировано');
    } catch {
      setStatus('Выделите и скопируйте текст выше.');
    }
  }
  return (
    <>
      <p>{text}</p>
      <button
        className="lh-action"
        type="button"
        onClick={() => {
          void copy();
        }}
      >
        Скопировать текст
      </button>
      <p role="status">{status}</p>
    </>
  );
}

function Bars({ runs, open }: { runs: Streak[]; open: (r: Streak) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  const index = Math.min(selected ?? runs.length - 1, runs.length - 1);
  const run = runs[index]!;
  const peak = (win: boolean) =>
    Math.max(1, ...runs.filter((g) => g.win === win).map((g) => g.items.length));
  const scale = 65 / (peak(true) + peak(false));
  const base = 17.5 + peak(true) * scale;
  return (
    <>
      <div
        className="pg-chart"
        role="group"
        aria-label="Серии от ранних игр к последней"
        style={{ '--base': base + '%' } as CSSProperties}
      >
        {runs.map((g, i) => (
          <button
            type="button"
            className={g.win ? 'pg-win' : 'pg-loss'}
            key={g.items[0]!.id}
            style={{ flexGrow: g.items.length }}
            aria-pressed={i === index}
            aria-label={runDates(g) + ', ' + runLabel(g)}
            onClick={() => setSelected(i)}
          >
            {g.items.map((item, j) => (
              <span key={item.id} style={{ '--h': scale * (j + 1) + '%' } as CSSProperties}>
                <i />
                {j === g.items.length - 1 && <b>{g.items.length}</b>}
              </span>
            ))}
          </button>
        ))}
      </div>
      <div className="pg-dates">
        <span>{matchDate(runs[0]!.items[0]!)}</span>
        <span>{matchDate(runs.at(-1)!.items.at(-1)!)}</span>
      </div>
      <div className="lh-readout">
        <button
          type="button"
          className="lh-step"
          disabled={!index}
          aria-label="Предыдущая серия"
          onClick={() => setSelected(index - 1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="lh-selected"
          aria-live="polite"
          aria-haspopup="dialog"
          onClick={() => open(run)}
        >
          <span>{runDates(run)}</span>
          <strong className={run.win ? 'lh-gain' : 'lh-loss'}>{runLabel(run)}</strong>
        </button>
        <button
          type="button"
          className="lh-step"
          disabled={index === runs.length - 1}
          aria-label="Следующая серия"
          onClick={() => setSelected(index + 1)}
        >
          ›
        </button>
      </div>
    </>
  );
}

export function ProfileGamesPage({ userId, loadHistory }: Props) {
  const history = useGames(loadHistory);
  const { page, loading, error } = history;
  const [limit, setLimit] = useState(20);
  const [sheet, show] = useState<Sheet | null>(null);
  const stats = useMemo(() => gameStats(page?.items ?? [], userId, limit), [page, userId, limit]);
  const { current, wins, losses, record, runs, unknown } = stats;
  const n = wins + losses;
  const complete =
    page?.coverage === 'COMPLETE' && page.freshness === 'FRESH' && !page.nextCursor && !unknown;
  const percent = n ? Math.round((wins * 100) / n) : 0;
  const shareText = current
    ? 'ПадлХАБ · ' +
      runLabel(current) +
      '. ' +
      wins +
      ' ' +
      resultWord(true, wins) +
      ' из ' +
      n +
      ' (' +
      percent +
      '%).'
    : '';
  function open(run: Streak) {
    show({
      title: runLabel(run),
      content: (
        <div className="activity-history-list pg-list">
          {[...run.items].reverse().map((item) => (
            <HistoryItem key={item.id} item={item} profileHistory />
          ))}
        </div>
      ),
    });
  }
  return (
    <main
      className="level-history pg-page"
      onClick={(event) => {
        const target = event.target;
        if (
          !(target instanceof Element) ||
          target.closest('a,button,input,select,dialog.game-history-detail')
        )
          return;
        const card = target.closest('.pg-list .game-card, .pg-list .activity-history-card--game');
        card?.querySelector<HTMLElement>('.activity-card-title, h3 a, h3 button')?.click();
      }}
    >
      <nav className="lh-nav">
        <a href="/profile" aria-label="Назад в профиль">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21 12H3m7-7-7 7 7 7" />
          </svg>
        </a>
        <h1>Игры</h1>
        {current && (
          <button
            type="button"
            className="lh-icon lh-share"
            aria-label="Поделиться статистикой"
            onClick={() =>
              show({ title: 'Поделиться статистикой', content: <SummaryText text={shareText} /> })
            }
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 15V3m-5 5 5-5 5 5M7 11H4v10h16V11h-3" />
            </svg>
            <span className="lh-desktop">Поделиться</span>
          </button>
        )}
      </nav>
      <div className="lh-layout">
        <section className="lh-panel lh-main pg-stats" aria-label="Статистика игр">
          <button
            type="button"
            className="lh-hero"
            aria-haspopup="dialog"
            onClick={() =>
              show({
                title: 'Как читать график',
                content: (
                  <>
                    <p>
                      Один столбец — одна игра. Последняя игра справа. Победы растут вверх,
                      поражения — вниз. Выберите серию и нажмите на её даты, чтобы открыть матчи.
                    </p>
                    <p>
                      В каждом сете учитываем, за какую пару вы играли. Больше выигранных сетов —
                      победа, больше проигранных — поражение. При равном счёте по сетам игра
                      остаётся только в списке.
                    </p>
                    <p>
                      В расчёт входят только подтверждённые игры с известным составом. Отмены,
                      тренировки и турниры не влияют на серии. Фильтры под графиком меняют только
                      список.
                    </p>
                  </>
                ),
              })
            }
          >
            <span className="pg-court" aria-hidden="true">
              <span />
            </span>
            <span>
              {current ? 'Текущая серия' : 'Статистика игр'}{' '}
              <span className="lh-small-info">i</span>
            </span>
            {current ? (
              <>
                <span className="pg-head">
                  <b>{current.items.length}</b>
                  <strong>
                    {resultWord(current.win, current.items.length)}
                    {current.items.length > 1 && (
                      <>
                        <br />
                        подряд
                      </>
                    )}
                  </strong>
                </span>
                <span className="pg-best">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6.5 3.5h11v5a5.5 5.5 0 0 1-11 0zM6.5 5H3v2q0 5 5 5m9.5-7H21v2q0 5-5 5m-4 2v6m-5 0h10" />
                  </svg>
                  {complete ? 'Рекорд' : 'В выборке'} —{' '}
                  <b>
                    {record} {resultWord(true, record)}
                  </b>
                </span>
              </>
            ) : (
              <strong className="pg-empty" role="status">
                {loading
                  ? 'Загружаем игры…'
                  : error
                    ? 'Статистика недоступна'
                    : 'Нет игр для расчёта'}
              </strong>
            )}
          </button>
          <div className="lh-plot">
            {current && (
              <>
                <div className="lh-row">
                  <h2>Серии</h2>
                  <div className="lh-switch" aria-label="Последние игры">
                    {[10, 20, 30].map((v) => (
                      <button
                        type="button"
                        key={v}
                        aria-pressed={limit === v}
                        onClick={() => setLimit(v)}
                      >
                        {v} игр
                      </button>
                    ))}
                  </div>
                </div>
                <div className="lh-summary" aria-live="polite">
                  <span>
                    <b className="lh-gain">{wins}</b> {resultWord(true, wins)}
                  </span>
                  <span>
                    <b className="lh-loss">{losses}</b> {resultWord(false, losses)}
                  </span>
                  <b aria-label={'Доля побед ' + percent + '%'}>{percent}%</b>
                </div>
                <Bars key={limit + ':' + stats.total} runs={runs} open={open} />
              </>
            )}
            {!current && !loading && !error && (
              <p className="pg-note">
                Здесь появятся серии после игр с подтверждённым счётом и составом пар.
              </p>
            )}
            {page && !complete && (
              <p className="pg-note">
                {page.freshness === 'STALE' ? 'Данные могут быть устаревшими. ' : ''}
                {page.nextCursor || page.coverage === 'PARTIAL'
                  ? 'Показана статистика по загруженной части истории. '
                  : ''}
                {unknown > 0 ? 'Игр без однозначного результата — ' + unknown + '.' : ''}
              </p>
            )}
            {page?.nextCursor && !loading && !error && (
              <button type="button" className="lh-link" onClick={history.request}>
                Загрузить ещё игры
              </button>
            )}
          </div>
        </section>
        <section className="pg-list lh-panel bookings-history" aria-label="Архив">
          <ActivityHistoryPanel
            active
            initialKind="GAME"
            loadHistory={loadHistory}
            profileGames={history}
          />
        </section>
      </div>
      {sheet && <GamesSheet sheet={sheet} close={() => show(null)} />}
    </main>
  );
}
