import { isId, orderStatus, refundBreakdown, rubles } from './order-status.js';
import { useGameOrders, deadline, type GameOrders } from './useGameOrders.js';
import './ClosedGameCheckout.css';
import './GameOrderViews.css';
export type { GameOrders } from './useGameOrders.js';

type View = ReturnType<typeof useGameOrders>;
type Visible = Extract<View, { state: 'visible' }>;
type Entry = Visible['entries'][number];

function Notice({ view }: { view: View }) {
  if (view.state === 'hidden') return null;
  if (view.state === 'denied') return <p role="status">Запись недоступна</p>;
  if (view.state === 'visible' && !view.stale) return null;
  return (
    <div className="closed-game-checkout" role="status">
      <strong>
        {view.state === 'unavailable'
          ? 'Заказы игр временно недоступны'
          : 'Данные о заказах устарели'}
      </strong>
      <p>Проверьте статус перед поездкой. Не оплачивайте повторно.</p>
      <button
        type="button"
        onClick={view.state === 'unavailable' ? view.onRefresh : view.source.onRefresh}
      >
        Обновить статус
      </button>
    </div>
  );
}

function OrderCard({
  entry,
  view,
  detail = false,
}: {
  entry: Entry;
  view: Visible;
  detail?: boolean;
}) {
  const { order } = entry;
  const { source, stale } = view;
  const state = orderStatus(order);
  const amounts = refundBreakdown(entry);
  const missing = state.completed && entry.result === 'missing';
  return (
    <article
      className="closed-game-checkout game-order"
      aria-label={entry.station + ' · ' + entry.court}
    >
      <header>
        <h3>
          {entry.station} · {entry.court}
        </h3>
        <time dateTime={order.startsAt}>{entry.slotLabel}</time>
      </header>
      {stale ? (
        <p>{missing ? 'По последним данным результат игры не указан. ' : ''}Состояние уточняется</p>
      ) : (
        <>
          <strong role="status">
            {state.booking}
            {missing ? '. Результат пока не указан' : ''}
          </strong>
          <dl>
            <div>
              <dt>Сумма заказа</dt>
              <dd>{rubles(order.amountMinor)}</dd>
            </div>
            <div>
              <dt>Оплата</dt>
              <dd>{state.payment}</dd>
            </div>
            <div>
              <dt>Чек</dt>
              <dd>{state.receipt}</dd>
            </div>
            {detail && (
              <div>
                <dt>Услуга</dt>
                <dd>{state.service}</dd>
              </div>
            )}
            {(detail || order.refundStatus !== 'none' || state.cancelled) && (
              <div>
                <dt>Возврат</dt>
                <dd>{state.refund}</dd>
              </div>
            )}
            {detail && amounts && (
              <>
                <div>
                  <dt>Возвращено</dt>
                  <dd>{rubles(amounts.returned)}</dd>
                </div>
                {amounts.pending > 0 && (
                  <div>
                    <dt>В обработке</dt>
                    <dd>{rubles(amounts.pending)}</dd>
                  </div>
                )}
                <div>
                  <dt>Остаток после возврата</dt>
                  <dd>{rubles(order.amountMinor - amounts.returned)}</dd>
                </div>
              </>
            )}
          </dl>
          {detail ? (
            <>
              <button
                type="button"
                onClick={() => {
                  if (deadline(source) === 'fresh') source.onRefresh();
                }}
              >
                Обновить статус
              </button>
              <button
                type="button"
                onClick={() => {
                  if (deadline(source) === 'fresh')
                    source.onSupport({ stationId: order.stationId, orderId: order.orderId });
                }}
              >
                Написать в поддержку станции
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label={'Открыть заказ · ' + entry.station + ' · ' + entry.slotLabel}
              onFocus={({ currentTarget }) => {
                // The home tab bar stays fixed over the last 88 px of the viewport.
                const bounds = currentTarget.getBoundingClientRect();
                if (
                  currentTarget.matches(':focus-visible') &&
                  (bounds.bottom > window.innerHeight - 96 || bounds.top < 64)
                ) {
                  currentTarget.scrollIntoView?.({ block: 'center' });
                }
              }}
              onClick={() => {
                if (deadline(source) === 'fresh') source.onOpenOrder(order.orderId);
              }}
            >
              Открыть заказ
            </button>
          )}
        </>
      )}
    </article>
  );
}

export function UpcomingGameOrders({
  view,
  group = 'all',
}: {
  view: View;
  group?: 'active' | 'history' | 'all';
}) {
  if (view.state !== 'visible') return group === 'history' ? null : <Notice view={view} />;
  if (!view.entries.length) return null;
  const upcoming: Entry[] = [],
    history: Entry[] = [];
  for (const item of view.entries) {
    const status = orderStatus(item.order);
    if (status.completed || status.cancelled) {
      if (group !== 'active') history.push(item);
    } else if (group !== 'history') upcoming.push(item);
  }
  if (!upcoming.length && !history.length)
    return group === 'active' ? <Notice view={view} /> : null;
  const byTime = (a: Entry, b: Entry) =>
    Date.parse(a.order.startsAt) - Date.parse(b.order.startsAt);
  return (
    <section
      className="game-orders"
      aria-label={group === 'history' ? 'Прошедшие и отменённые игры' : 'Заказы игр'}
    >
      {group !== 'history' && <Notice view={view} />}
      {upcoming.length > 0 && <h2>Записи на игры</h2>}
      {upcoming.sort(byTime).map((item) => (
        <OrderCard key={item.order.orderId} view={view} entry={item} />
      ))}
      {history.length > 0 && <h2>Прошедшие и отменённые игры</h2>}
      {history
        .sort(byTime)
        .reverse()
        .map((item) => (
          <OrderCard key={item.order.orderId} view={view} entry={item} />
        ))}
    </section>
  );
}

// A return link selects a single order. Only the authenticated host can supply a new snapshot.
export function GameOrderPage({
  orderId,
  source,
  viewerId,
}: {
  orderId: string;
  source: GameOrders;
  viewerId: string | null;
}) {
  const view = useGameOrders(source, viewerId);
  if (!isId(orderId)) return <p role="status">Запись недоступна</p>;
  if (source.state === 'signed_out')
    return (
      <section className="closed-game-checkout">
        <h2>Войдите, чтобы проверить заказ</h2>
        <button type="button" onClick={() => source.onSignIn(orderId)}>
          Войти
        </button>
      </section>
    );
  if (view.state !== 'visible') return <Notice view={view} />;
  const entry = view.entries.find((item) => item.order.orderId === orderId);
  if (!entry) return <p role="status">Запись недоступна</p>;
  return (
    <section className="game-orders" aria-label="Заказ игры">
      <h2>Заказ игры</h2>
      <Notice view={view} />
      <OrderCard view={view} entry={entry} detail />
    </section>
  );
}
