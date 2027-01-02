import { useLayoutEffect, useRef, useState } from 'react';
import { rubles, saleTime } from '../game-sales/order-status.js';
import {
  command,
  ownSeat,
  uncertain,
  type Intent,
  type PersonalOrder,
  type OpenGame,
  type OpenGameCommand,
  type OpenGamePreview,
} from './open-game.js';
import { alreadySent, useOpenGames } from './useOpenGames.js';
import { CancelledDocuments, type Review } from './CancelledDocuments.js';
import './OpenGamesPage.css';

const labels: Record<Intent, string> = {
  create: 'Создать игру',
  apply: 'Занять место',
  queue: 'Встать в очередь',
  acceptInvite: 'Принять приглашение',
  pay: 'Оплатить место',
  leave: 'Выйти из игры',
  acceptTopUp: 'Доплатить остаток',
  declineTopUp: 'Отказаться от доплаты',
};
const states = {
  available: 'свободно',
  invited: 'приглашение',
  held: 'резерв',
  pending: 'проверка',
  paid: 'занято',
  covered: 'оплачено организатором',
};
const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  hour: '2-digit',
  minute: '2-digit',
});
const day = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
});
function remaining(ms: number) {
  const sec = Math.ceil(ms / 1000);
  return Math.floor(sec / 60) + ' мин ' + String(sec % 60).padStart(2, '0') + ' с';
}
function status(g: OpenGame, now: number) {
  const { myApplication: a, myOrder: o, organizer } = g.mine;
  if (g.status === 'cancelled') return 'Игра отменена';
  if (g.mine.closedInvitation === 'declined') return 'Оплата не прошла';
  if (g.mine.closedInvitation === 'refunded') return 'Деньги возвращены';
  if (
    !a &&
    g.mine.seatPending &&
    g.mine.myOrders?.some((q) => q.paymentStatus === 'declined' || q.paymentStatus === 'refunded')
  )
    return 'Проверяем заявку';
  if (g.status === 'reconciling' && a?.state === 'pending' && o?.paymentStatus === 'captured')
    return 'Проверяем возврат';
  if (!a && g.mine.myOrders?.length && g.mine.myOrders.every((q) => q.paymentStatus === 'refunded'))
    return 'Деньги возвращены';
  if (uncertain(g)) return 'Проверяем оплату';
  if (g.mine.myOrders?.some((q) => q.paymentStatus === 'partially_refunded'))
    return 'Частичный возврат';
  if (o?.refund === 'refunded') return 'Деньги возвращены';
  if (o && o.refund !== 'none') return 'Проверяем возврат';
  if (o?.paymentStatus === 'declined') return 'Оплата не прошла';
  if (a?.state === 'left') return 'Вы вышли из игры';
  if (a?.state === 'expired') return 'Срок истёк';
  if (g.status === 'converted') return 'Аренда всего корта';
  if (a?.state === 'queued' && now < saleTime(g.recruitmentClosesAt))
    return 'Вы в очереди · №' + String(a.queuePosition);
  if (g.status === 'confirmed') return 'Игра подтверждена';
  if (g.status === 'topup')
    return now < saleTime(g.topUpExpiresAt) ? 'Недобор игроков' : 'Проверяем итог набора';
  if (now >= saleTime(g.recruitmentClosesAt)) return 'Набор завершён';
  if (a?.state === 'invited' || a?.state === 'held') {
    if (!(now < saleTime(a.expiresAt))) return 'Срок истёк';
    if (ownSeat(g) !== a.state) return 'Место недоступно';
    return a.state === 'invited' ? 'Вас пригласили' : 'Место временно за вами';
  }
  if (g.status === 'draft') return 'Черновик';
  if (organizer) return 'Игра опубликована';
  if (a?.state === 'paid') return 'Вы в составе';
  return g.seats.some((s) => s.state === 'available') ? 'Идёт набор' : 'Свободных мест нет';
}

function message(g: OpenGame) {
  const { myApplication: a, myOrder: o } = g.mine;
  if (g.mine.closedInvitation) return null;
  if (g.status === 'cancelled') {
    if (g.mine.myOrders?.length) {
      if (g.mine.myOrders.every((q) => q.paymentStatus === 'refunded'))
        return 'Все ваши платежи возвращены.';
      return 'Состояние каждого заказа указано ниже. Позднее списание не возобновит игру.';
    }
    if (!o) return null;
    if (o.refund === 'refunded') return 'Ваша оплата возвращена.';
    return 'Проверяем возврат по условиям заказа. Позднее списание не возобновит игру.';
  }
  if (g.status === 'reconciling' && a?.state === 'pending' && o?.paymentStatus === 'captured')
    return 'Заявка на выход принята. Дождитесь подтверждения возврата по исходному заказу.';
  if (uncertain(g))
    return 'Ждём подтверждения. Не оплачивайте повторно. После ответа банка обновите статус.';
  if (o?.paymentStatus === 'declined')
    return 'Банк отклонил платёж. Перед новой попыткой обновите статус.';
  if ((a?.state === 'held' || a?.state === 'invited') && ownSeat(g) !== a.state)
    return 'Обновите список, чтобы проверить свободные места или встать в очередь.';
  if (a?.state === 'queued')
    return 'Если освободится место, приглашение появится здесь. Сейчас платить не нужно.';
  if (g.status === 'draft')
    return 'Оплатите только своё место. Игра появится в списке после подтверждения оплаты организатора.';
  if (g.status === 'topup' && g.mine.myOrders?.some((o) => o.kind === 'topup'))
    return 'Предложение уже обработано. Проверьте доплату в заказах.';
  if (g.status === 'topup')
    return g.mine.organizer
      ? 'Доплата добровольная. Если отказаться или пропустить срок, игра отменится. Возвраты зависят от условий заказа.'
      : 'Организатору предложена доплата. С вас дополнительно ничего не спишут.';
  if (g.status === 'converted') return 'Весь корт за вами. Дополнительных мест для продажи нет.';
  return null;
}

type Send = (action: OpenGameCommand) => Promise<void>;
function Actions({ g, now, send }: { g: OpenGame; now: number; send: Send }) {
  const [accepted, setAccepted] = useState<OpenGameCommand>();
  const [conversion, setConversion] = useState(false);
  const review = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (accepted) review.current?.focus();
  }, [accepted]);
  const items = (Object.keys(labels) as Intent[]).flatMap(
    (intent) => command(g, intent, now) ?? [],
  );
  const pending = items.some((c) => alreadySent(c.operationKey));
  const offer = items.find((c) => c.intent !== 'declineTopUp')?.offer;
  const active = accepted && items.find((c) => JSON.stringify(c) === JSON.stringify(accepted));
  const queueExit = g.mine.myApplication?.state === 'queued';
  const label = (intent: Intent) =>
    intent === 'leave' && queueExit ? 'Покинуть очередь' : labels[intent];
  if (g.mine.seatPending)
    return <p role="status">Сверяем заявку. Не отправляйте её повторно. Обновите статус игры.</p>;
  if (pending) return <p role="status">Действие уже отправлено или недоступно. Обновите статус.</p>;
  if (accepted && !active) return <p role="status">Условия изменились. Обновите статус игры.</p>;
  if (!items.length) {
    const app = g.mine.myApplication;
    const available = !app && g.mine.keys.apply && g.seats.some((s) => s.state === 'available');
    const invited =
      app?.state === 'invited' &&
      g.mine.keys.acceptInvite &&
      ownSeat(g) === 'invited' &&
      now < saleTime(app.expiresAt);
    if (
      (available || invited) &&
      !g.mine.organizer &&
      !g.mine.myOrders?.length &&
      !g.mine.myOrder &&
      g.status === 'recruiting' &&
      now < saleTime(g.recruitmentClosesAt)
    ) {
      return <p role="status">Не удалось подтвердить цену места. Обновите статус игры.</p>;
    }
    return null;
  }
  return (
    <>
      {offer && (
        <div className="og-price">
          <span>
            {g.status === 'topup'
              ? 'Доплата за места ' + offer.seats.join(', ')
              : 'Место №' + offer.seats[0]}
          </span>
          <strong>{rubles(offer.acceptedAmountMinor)}</strong>
        </div>
      )}
      {offer && g.status === 'recruiting' && g.mine.seatOffer && (
        <p>Цена действует ещё {remaining(saleTime(g.mine.seatOffer.expiresAt) - now)}</p>
      )}
      {active ? (
        <div
          className="og-review"
          role="group"
          aria-label="Подтверждение действия"
          ref={review}
          tabIndex={-1}
        >
          <strong>{label(active.intent)}</strong>
          {active.offer && active.intent !== 'declineTopUp' && (
            <p>
              Получатель — {g.mine.seller}. {g.mine.terms}
            </p>
          )}
          {active.intent === 'leave' && !queueExit && (
            <p>
              Вы освободите только своё место. Возврат зависит от условий заказа. {g.mine.terms}
            </p>
          )}
          {active.intent === 'declineTopUp' && (
            <p>Игра будет отменена. Проверим возвраты по каждому заказу.</p>
          )}
          {active.intent === 'queue' && <p>Запись в очередь бесплатна и не гарантирует место.</p>}
          {active.confirmConversion && (
            <label>
              <input
                type="checkbox"
                checked={conversion}
                onChange={(e) => setConversion(e.currentTarget.checked)}
              />
              Я остаюсь один и согласен арендовать корт целиком.
            </label>
          )}
          <button
            type="button"
            disabled={active.confirmConversion && !conversion}
            onClick={() => void send(accepted)}
          >
            {active.intent === 'pay' || active.intent === 'acceptTopUp'
              ? (active.intent === 'pay' ? 'Оплатить ' : 'Доплатить ') +
                rubles(active.offer!.acceptedAmountMinor)
              : 'Подтвердить'}
          </button>
          <button
            type="button"
            className="og-alt"
            onClick={() => {
              setAccepted(undefined);
              setConversion(false);
            }}
          >
            Назад
          </button>
        </div>
      ) : (
        items.map((c) => (
          <button
            type="button"
            key={c.intent}
            className={c.intent === 'declineTopUp' || c.intent === 'leave' ? 'og-alt' : ''}
            onClick={() => setAccepted(c)}
          >
            {label(c.intent)}
          </button>
        ))
      )}
    </>
  );
}

const paymentLabel = {
  pending: 'Ожидаем подтверждение',
  unknown: 'Уточняем результат',
  declined: 'Платёж отклонён',
  captured: 'Оплачено',
  partially_refunded: 'Частичный возврат',
  refunded: 'Возвращено полностью',
} satisfies Record<PersonalOrder['paymentStatus'], string>;

function Order({
  order: o,
  expanded,
  review,
}: {
  order: PersonalOrder;
  expanded?: boolean;
  review?: Review | undefined;
}) {
  const name =
    o.kind === 'topup'
      ? 'Ваша доплата'
      : o.paymentStatus === 'declined' || o.paymentStatus === 'refunded'
        ? 'Заказ за место №' + o.seats[0]
        : 'Ваше место';
  return (
    <section className="og-order" aria-label={name}>
      <div className="og-price">
        <strong>{name}</strong>
        <strong>{rubles(o.amountMinor)}</strong>
      </div>
      <p>{paymentLabel[o.paymentStatus]}</p>
      {o.returnedMinor !== undefined ? (
        <p>Возвращено {rubles(o.returnedMinor)}</p>
      ) : (
        o.paymentStatus === 'partially_refunded' && <p>Уточняем сумму возврата.</p>
      )}
      {review ? (
        <CancelledDocuments review={review} order={o} />
      ) : (
        <details open={expanded}>
          <summary>Заказ и чеки · {o.documentIds.length}</summary>
          <p>Заказ № {o.orderId}</p>
          <p>Места · {o.seats.join(', ')}</p>
          {o.documentIds.length === 0 ? (
            <p>Документов пока нет.</p>
          ) : (
            o.documentIds.map((id) => <p key={id}>Документ № {id}</p>)
          )}
        </details>
      )}
    </section>
  );
}

function Card({
  game: g,
  now,
  send,
  preview,
}: {
  game: OpenGame;
  now: number;
  send: Send;
  preview: OpenGamePreview;
}) {
  const m = g.mine,
    app = m.myApplication,
    o = m.myOrder;
  const start = saleTime(g.startsAt);
  const expires =
    g.status === 'topup'
      ? saleTime(g.topUpExpiresAt)
      : (app?.state === 'held' || app?.state === 'invited') && ownSeat(g) === app.state
        ? Math.min(
            saleTime(app.expiresAt),
            saleTime(g.recruitmentClosesAt),
            app.state === 'invited' ? Infinity : saleTime(m.seatOffer?.expiresAt),
          )
        : 0;
  const help = message(g);
  return (
    <article aria-label={g.station + ' ' + g.court + ' ' + clock.format(start)}>
      <div className="og-head">
        <span>
          {day.format(start)} · {clock.format(start)}–{clock.format(saleTime(g.endsAt))} МСК
        </span>
        <span aria-live="polite" className="og-state">
          {status(g, now)}
        </span>
      </div>
      <div>
        <h2>{g.station}</h2>
        <p>{g.court} · Падел 2×2</p>
      </div>
      {g.status !== 'cancelled' && (
        <ol aria-label="Состав">
          {g.seats.map((s) => (
            <li
              key={s.seat}
              data-seat={
                s.state === 'covered' && g.status !== 'confirmed' && g.status !== 'converted'
                  ? 'pending'
                  : s.state
              }
            >
              <strong>
                {app?.seat === s.seat &&
                ['held', 'invited', 'paid', 'pending'].includes(app.state) &&
                app.state === s.state
                  ? 'Вы'
                  : '№' + s.seat}
              </strong>
              <span>
                {s.state === 'covered' && g.status !== 'confirmed' && g.status !== 'converted'
                  ? 'на сверке'
                  : states[s.state]}
              </span>
            </li>
          ))}
        </ol>
      )}
      {help && <p>{help}</p>}
      {!m.closedInvitation && expires > now && !uncertain(g) && g.status !== 'cancelled' && (
        <p className="og-timer" role="timer">
          {g.status === 'topup'
            ? 'До конца предложения'
            : app?.state === 'invited'
              ? 'До конца приглашения'
              : 'На оплату'}{' '}
          · {remaining(expires - now)}
        </p>
      )}
      {m.seatRecorded && (
        <p role="status">
          {m.closedInvitation
            ? 'Приглашение закрыто. Вы не участвуете в игре.'
            : 'Нашли исходный заказ по вашей заявке.'}
        </p>
      )}
      {m.myOrders?.map((q) => (
        <Order
          key={q.orderId}
          order={q}
          review={g.status === 'cancelled' ? { game: g, preview } : undefined}
        />
      ))}
      {!m.myOrders && o && o.paymentStatus !== 'not_started' && (
        <div className="og-price">
          <span>{o.kind === 'seat' ? 'Ваш заказ' : 'Ваша доплата'}</span>
          <strong>{rubles(o.amountMinor)}</strong>
        </div>
      )}
      {g.status !== 'cancelled' && (
        <>
          <details>
            <summary>Условия участия и возврата</summary>
            <p>
              Набор до {clock.format(saleTime(g.recruitmentClosesAt))} МСК, за 2 часа до игры. Если
              состав неполный, у организатора будет 15 минут на добровольную доплату. Иначе игра
              отменится.
            </p>
            <p>{m.terms}</p>
          </details>
          <Actions g={g} now={now} send={send} />
        </>
      )}
    </article>
  );
}

interface OpenGamesProps {
  preview: OpenGamePreview;
  returning?: boolean;
  back?: () => void;
}

function Listing({ preview, returning, back }: OpenGamesProps) {
  const { view, refresh, send, openOrder, dismiss } = useOpenGames(preview);
  const [filter, setFilter] = useState<'Игры' | 'Мои' | 'Создать'>(returning ? 'Мои' : 'Игры');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (view.state === 'order' || view.state === 'unverifiedOrder') heading.current?.focus();
  }, [view.state]);
  if (
    view.state === 'checkingOrder' ||
    view.state === 'order' ||
    view.state === 'unverifiedOrder'
  ) {
    return (
      <section className="open-games" aria-label="Исходный заказ">
        <header>
          <h1 ref={heading} tabIndex={-1}>
            {view.state !== 'order'
              ? 'Проверка заказа'
              : view.result.cancelledGame
                ? 'Заказ отменённой игры'
                : 'Заказ по приглашению'}
          </h1>
          <button type="button" className="og-alt" onClick={() => void refresh()}>
            К списку игр
          </button>
        </header>
        {view.state === 'order' ? (
          <>
            <p role="status">
              {view.result.cancelledGame
                ? 'Игра отменена. Ниже указан статус выбранного заказа.'
                : 'Приглашение закрыто. Вы не участвуете в игре.'}
            </p>
            <Order order={view.result.order} expanded />
          </>
        ) : (
          <p role="status">
            {view.state === 'checkingOrder'
              ? 'Проверяем заказ…'
              : 'Не удалось подтвердить исходный заказ. Не оплачивайте его повторно.'}
          </p>
        )}
      </section>
    );
  }
  const games =
    view.state === 'ready'
      ? view.feed.entries.filter((g) =>
          filter === 'Создать'
            ? g.status === 'draft'
            : filter === 'Мои'
              ? g.mine.organizer ||
                g.mine.seatPending ||
                !!g.mine.myApplication ||
                !!g.mine.myOrders?.length
              : g.status !== 'draft' || !!g.mine.myApplication,
        )
      : [];
  return (
    <section className="open-games" aria-label="Открытые игры">
      {back && (
        <div className="og-head">
          <button type="button" className="og-alt" onClick={back}>
            ← К играм
          </button>
          <span>Тестовый режим</span>
        </div>
      )}
      <header>
        <h1>Открытые игры</h1>
        <button
          type="button"
          className="og-alt"
          onClick={() => void refresh()}
          disabled={view.state === 'sending'}
        >
          Обновить статус
        </button>
      </header>
      {openOrder && (
        <aside aria-label="Уведомление о состоянии заказа" className="og-order">
          <p role="status">Есть обновление по вашему заказу.</p>
          <div className="og-head">
            <button type="button" onClick={() => void openOrder()}>
              Открыть заказ
            </button>
            <button type="button" className="og-alt" onClick={dismiss}>
              Закрыть уведомление
            </button>
          </div>
        </aside>
      )}
      {view.state === 'ready' && view.feed.creationPending && (
        <p role="status">
          Проверяем создание игры. Не отправляйте заявку повторно. Обновите статус позже.
        </p>
      )}
      {returning && view.state === 'ready' && (
        <p role="status">
          Статусы получены из ваших заказов. Возвращение из банка само по себе не подтверждает
          оплату.
        </p>
      )}
      <div role="group" aria-label="Фильтр игр">
        {(['Игры', 'Мои', 'Создать'] as const).map((f) => (
          <button type="button" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      {view.state === 'ready' ? (
        games.length ? (
          <div className="og-list">
            {games.map((game) => (
              <Card
                key={view.revision + '-' + game.gameId}
                game={game}
                preview={preview}
                now={view.now}
                send={(c) => {
                  if (filter === 'Создать') setFilter('Мои');
                  return send(c);
                }}
              />
            ))}
          </div>
        ) : view.feed.creationPending ? null : (
          <p role="status">
            {filter === 'Создать'
              ? 'Нет доступных окон для новой игры.'
              : filter === 'Мои'
                ? 'Вы ещё не записались на игру.'
                : 'Сейчас нет открытых игр.'}
          </p>
        )
      ) : (
        <p role="status">
          {
            {
              loading: 'Загружаем игры…',
              sending: 'Проверяем результат…',
              expired: 'Данные устарели. Обновите статус.',
              unavailable: 'Не удалось проверить доступ. Обновите статус.',
            }[view.state]
          }
        </p>
      )}
    </section>
  );
}

export function OpenGamesPage(props: OpenGamesProps) {
  const { preview } = props;
  if (
    import.meta.env.PROD ||
    !import.meta.env.DEV ||
    import.meta.env.VITE_LK2_LOCAL_PREVIEW !== '1' ||
    import.meta.env.VITE_LK2_REAL_ACCOUNT === '1' ||
    preview?.environment !== 'test'
  )
    return null;
  return <Listing {...props} />;
}
