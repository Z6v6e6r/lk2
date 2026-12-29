import type { components } from '@phub/api-contracts';
import { useEffect, useId, useRef, useState } from 'react';
import './ClosedGameCheckout.css';

type Sale = components['schemas'];
type Offer = Sale['GameSaleOffer'];
type Checkout = Sale['GameSaleCheckout'];
type Handoff = Extract<Sale['GameSalePayment'], { nextAction: 'open_payment' }>;

type OfferStep = {
  step: 'offer';
  offer: Offer;
  hold: Sale['GameSaleHold'];
  stationName: string;
  courtName: string;
  terms: { version: number; text: string };
  receiptContact: { verified: boolean; id: string } | null;
  // The host allocates and preserves the operation key before checkout, including on restart.
  operationKey: string;
  onConfirm: (request: Sale['GameSaleCreate'], operationKey: string) => Promise<void>;
  onRecover: (operationKey: string) => Promise<void>;
  onRefreshOffer: () => void;
};

type OrderStep = {
  step: 'order';
  orderId: string;
  checkout: Checkout;
  payment?: { version: number; action: Sale['GameSalePayment'] };
  onResume: (orderId: string) => Promise<void>;
  onOpenPayment: (action: Handoff) => Promise<void>;
};

export type ClosedGameCheckoutProps =
  | OfferStep
  | OrderStep
  | { step: 'unavailable' | 'unsupported_right'; onChooseAlternative: () => void };

function price(amount: number) {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: amount % 100 ? 2 : 0,
  }).format(amount / 100);
}

function stationTime(zone: string) {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: zone,
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return null;
  }
}

function useDeadline(deadline: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(deadline) || deadline <= now) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, Math.min(60_000, deadline - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [deadline, now]);
  return deadline > now;
}

// A dispatch failure may hide a successful operation. Only the original read path remains.
function useOnce() {
  const locked = useRef(false);
  const [state, setState] = useState<'idle' | 'sending' | 'recover'>('idle');
  async function send(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setState('sending');
    try {
      await action();
    } catch {
      // Do not surface raw provider errors or assume that a lost response means failure.
    } finally {
      setState('recover');
    }
  }
  return { state, send };
}

function RefreshOrder({ read }: { read: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  async function refresh() {
    setState('loading');
    try {
      await read();
      setState('idle');
    } catch {
      setState('error');
    }
  }
  return (
    <>
      {state === 'error' && <p role="alert">Статус пока недоступен. Не оплачивайте повторно.</p>}
      <button type="button" disabled={state === 'loading'} onClick={() => void refresh()}>
        {state === 'loading' ? 'Проверяем заказ…' : 'Обновить статус'}
      </button>
    </>
  );
}

function ReviewOffer(props: OfferStep & { dispatch: ReturnType<typeof useOnce> }) {
  const { offer, hold, receiptContact, terms } = props;
  const [consent, setConsent] = useState(false);
  const { state, send } = props.dispatch;
  const time = stationTime(offer.timeZone);
  const deadline = Math.min(
    Date.parse(offer.expiresAt),
    Date.parse(hold.expiresAt),
    Date.parse(offer.startsAt),
  );
  const active = useDeadline(deadline);
  if (state !== 'idle') {
    return (
      <>
        <p role="status">
          {state === 'sending' ? 'Оформляем заказ…' : 'Проверяем заказ. Не оплачивайте повторно.'}
        </p>
        {state === 'recover' && <RefreshOrder read={() => props.onRecover(props.operationKey)} />}
      </>
    );
  }
  if (
    !active ||
    !time ||
    offer.quoteId !== hold.quoteId ||
    terms.version !== offer.termsVersion ||
    !terms.text.trim() ||
    !props.operationKey.trim() ||
    !offer.sellerDisplayName.trim() ||
    !Number.isSafeInteger(offer.amountMinor) ||
    offer.amountMinor < 1 ||
    offer.currency !== 'RUB' ||
    !(Date.parse(offer.endsAt) > Date.parse(offer.startsAt))
  ) {
    return (
      <>
        <p role="status">Проверьте доступность корта и актуальную цену.</p>
        <button type="button" onClick={props.onRefreshOffer}>
          Обновить предложение
        </button>
      </>
    );
  }
  const verified = receiptContact?.verified === true && Boolean(receiptContact.id.trim());
  function confirm() {
    if (!consent || !verified || !receiptContact || Date.now() >= deadline) return;
    void send(() =>
      props.onConfirm(
        {
          quoteId: offer.quoteId,
          holdId: hold.holdId,
          termsVersion: offer.termsVersion,
          acceptedAmountMinor: offer.amountMinor,
          receiptContactId: receiptContact.id,
        },
        props.operationKey,
      ),
    );
  }
  return (
    <>
      <div>
        <strong>
          {props.stationName} · {props.courtName}
        </strong>
        <p>{time.formatRange(new Date(offer.startsAt), new Date(offer.endsAt))}</p>
        <small>Местное время станции</small>
      </div>
      <dl>
        <div>
          <dt>Продавец</dt>
          <dd>{offer.sellerDisplayName}</dd>
        </div>
        <div>
          <dt>Весь корт</dt>
          <dd>{price(offer.amountMinor)}</dd>
        </div>
      </dl>
      <p>Цена и резерв действуют до {time.format(deadline)}.</p>
      <details>
        <summary>Условия оплаты и отмены</summary>
        <p>{terms.text}</p>
      </details>
      {verified ? (
        <>
          <p>Чек отправим на подтверждённый контакт из профиля.</p>
          <label>
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Я принимаю условия и оплачиваю весь корт за {price(offer.amountMinor)}
          </label>
          <button type="button" disabled={!consent} onClick={confirm}>
            Оформить за {price(offer.amountMinor)}
          </button>
        </>
      ) : (
        <p role="status">Подтвердите контакт для чека в профиле.</p>
      )}
    </>
  );
}

function OfferOperation(props: OfferStep) {
  const dispatch = useOnce();
  // Price/terms changes reset consent without releasing an in-flight operation.
  const revision = JSON.stringify([props.offer, props.hold, props.terms, props.receiptContact]);
  return <ReviewOffer key={revision} {...props} dispatch={dispatch} />;
}

function orderMessage({ order }: Checkout) {
  if (order.bookingStatus === 'cancelled') {
    if (order.refundStatus === 'refunded') return 'Игра отменена. Возврат подтверждён.';
    if (order.refundStatus !== 'none') return 'Игра отменена. Уточняем статус возврата.';
    return 'Игра отменена.';
  }
  if (order.paymentStatus === 'captured') {
    if (order.bookingStatus !== 'confirmed') return 'Платёж получен. Уточняем бронирование.';
    return order.receiptStatus === 'issued'
      ? 'Корт забронирован. Чек сформирован.'
      : 'Корт забронирован. Проверяем готовность чека.';
  }
  if (order.paymentStatus === 'declined') return 'Оплата не прошла. Проверьте статус заказа.';
  return 'Проверяем платёж. Не оплачивайте повторно.';
}

function ExistingOrder({ checkout, payment, onResume, onOpenPayment, orderId }: OrderStep) {
  const { order } = checkout;
  const { state, send } = useOnce();
  const action =
    payment?.version === order.version && payment.action.nextAction === 'open_payment'
      ? payment.action
      : null;
  const deadline = action ? Math.min(Date.parse(action.expiresAt), Date.parse(order.startsAt)) : 0;
  const active = useDeadline(deadline);
  const canOpen =
    state === 'idle' &&
    action &&
    active &&
    Boolean(action.attemptId) &&
    Boolean(action.handoffId) &&
    action.orderId === orderId &&
    order.paymentStatus === 'registered' &&
    order.bookingStatus === 'pending' &&
    order.refundStatus === 'none' &&
    order.serviceStatus === 'not_provided' &&
    order.currency === 'RUB' &&
    Number.isSafeInteger(order.amountMinor) &&
    order.amountMinor > 0 &&
    checkout.nextAction === 'request_payment';
  return (
    <>
      <p role="status">{canOpen ? 'Корт временно зарезервирован.' : orderMessage(checkout)}</p>
      {canOpen && (
        <button
          type="button"
          onClick={() => {
            if (Date.now() >= deadline) return;
            const { orderId, attemptId, nextAction, handoffId, expiresAt } = action;
            void send(() =>
              onOpenPayment({ orderId, attemptId, nextAction, handoffId, expiresAt }),
            );
          }}
        >
          Перейти к оплате · {price(order.amountMinor)}
        </button>
      )}
      {state !== 'sending' && <RefreshOrder read={() => onResume(orderId)} />}
    </>
  );
}

/** Standalone L01 presentation. No routing, persistence, SDK calls or bank URLs. */
export function ClosedGameCheckout(props: ClosedGameCheckoutProps) {
  const heading = useId();
  if (props.step === 'offer' && props.offer.saleScope !== 'NEW_SALE_PREBLOCKED') return null;
  if (
    props.step === 'order' &&
    (props.checkout.order.saleScope !== 'NEW_SALE_PREBLOCKED' ||
      props.checkout.order.orderId !== props.orderId)
  )
    return null;
  return (
    <section className="closed-game-checkout" aria-labelledby={heading}>
      <h2 id={heading}>Закрытая игра</h2>
      {props.step === 'offer' ? (
        <OfferOperation key={props.operationKey} {...props} />
      ) : props.step === 'order' ? (
        <ExistingOrder key={props.orderId} {...props} />
      ) : (
        <>
          <p role="status">
            {props.step === 'unsupported_right'
              ? 'Для этого времени нельзя применить вашу льготу. Выберите другой вариант.'
              : 'На это время нет доступных кортов.'}
          </p>
          <button type="button" onClick={props.onChooseAlternative}>
            Выбрать другое время
          </button>
        </>
      )}
    </section>
  );
}
