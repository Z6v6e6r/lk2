import { useEffect, useRef, useState } from 'react';
import type { components } from '@phub/api-contracts';
import { ClosedGameCheckout } from './ClosedGameCheckout.js';
import { GameOrderPage, type GameOrders } from './GameOrderViews.js';
import { isId, rubles, saleTime, validOrder } from './order-status.js';
import { freshPilotRead, type PilotGrant, type PilotRead } from './useWebSalePilot.js';

type Sale = components['schemas'];
type Order = Sale['GameSaleOrder'];
type Checkout = Sale['GameSaleCheckout'];
type Selection = NonNullable<PilotRead['checkout']>;
type Action = 'hold' | 'create' | 'attempt' | 'cancel';

// A tab retains a single bit per opaque command, never an identity, order,
// receipt contact, credential or payload. A lost response stays read-only.
// The server owns the stable key across tabs and devices.
function marker(action: Action, key: string) {
  if (!isId(key)) throw Error('SALE_KEY_INVALID');
  return 'lk2-test-sale-v1.' + action + '.' + key;
}
function locked(action: Action, key: string) {
  try {
    return sessionStorage.getItem(marker(action, key)) !== null;
  } catch {
    return true;
  }
}
function claim(action: Action, key: string) {
  if (locked(action, key)) throw Error('SALE_READ_ONLY');
  sessionStorage.setItem(marker(action, key), '1');
  return action + '.' + key;
}
function matches(a: Order, b: Order) {
  return (
    a.orderId === b.orderId &&
    a.gameId === b.gameId &&
    a.bookingId === b.bookingId &&
    a.version === b.version &&
    a.version <= 2147483647 &&
    a.amountMinor <= 10000000 &&
    saleTime(a.updatedAt) === saleTime(b.updatedAt) &&
    a.stationId === b.stationId &&
    a.courtId === b.courtId &&
    saleTime(a.startsAt) === saleTime(b.startsAt) &&
    saleTime(a.endsAt) === saleTime(b.endsAt) &&
    a.amountMinor === b.amountMinor &&
    a.paymentStatus === b.paymentStatus &&
    a.bookingStatus === b.bookingStatus &&
    a.serviceStatus === b.serviceStatus &&
    a.receiptStatus === b.receiptStatus &&
    a.refundStatus === b.refundStatus
  );
}
function owner(data: PilotRead, orderId: string) {
  if (data.gameOrders.state !== 'ready') return;
  const { active, entries } = data.gameOrders;
  const rows = entries.filter((item) => item?.order?.orderId === orderId);
  const e = rows[0];
  if (
    rows.length === 1 &&
    e &&
    e.access?.userId === active.userId &&
    e.access.tenantId === active.tenantId &&
    e.access.grantId === active.grantId &&
    validOrder(e)
  )
    return e;
}
function operation(data: PilotRead, value: Checkout, action: 'attempt' | 'cancel') {
  const o = value.order;
  if (
    !freshPilotRead(data) ||
    !validOrder(value) ||
    !Array.isArray(value.receipts) ||
    o.serviceStatus !== 'not_provided' ||
    o.refundStatus !== 'none' ||
    value.refunds.length ||
    saleTime(o.startsAt) <= Date.now()
  )
    return;
  const row = owner(data, o.orderId);
  if (!row || !matches(row.order, o) || row.refunds.length) return;
  if (action === 'cancel') {
    const permitted = data.cancellable.filter((c) => c?.orderId === o.orderId);
    if (
      o.bookingStatus !== 'confirmed' ||
      o.paymentStatus !== 'captured' ||
      o.receiptStatus !== 'issued' ||
      value.nextAction !== 'view_booking' ||
      permitted.length !== 1
    )
      return;
    const c = permitted[0];
    if (
      c?.version === o.version &&
      c.owner === 'LK2' &&
      c.grantId === row.access.grantId &&
      c.allowed === true &&
      c.previousDecision === 'none' &&
      isId(c.operationKey)
    )
      return c.operationKey;
  } else if (
    data.salesEnabled === true &&
    o.bookingStatus === 'pending' &&
    o.paymentStatus === 'not_started' &&
    o.receiptStatus === 'not_started' &&
    value.receipts.length === 0 &&
    value.nextAction === 'request_payment' &&
    data.recover?.orderId === o.orderId &&
    data.recover.version === o.version &&
    isId(data.recover.operationKey)
  )
    return data.recover.operationKey;
}
function Notice({ refresh, reserve = false }: { refresh: () => void; reserve?: boolean }) {
  return (
    <section className="closed-game-checkout">
      <p role="status">
        {reserve ? 'Уточняем статус резерва.' : 'Уточняем статус заказа.'} Не повторяйте операцию.
      </p>
      <button type="button" onClick={refresh}>
        {reserve ? 'Проверить резерв' : 'Проверить заказ'}
      </button>
    </section>
  );
}
function Details({ grant, orderId }: { grant: PilotGrant; orderId: string }) {
  const [snapshot, setSnapshot] = useState<Checkout | null>();
  const [confirm, setConfirm] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const busy = useRef(false);
  const entry = owner(grant.data, orderId);
  const { client, current } = grant;
  useEffect(() => {
    let live = true;
    if (entry && current()) {
      void client
        .resume(orderId)
        .then((value) => {
          if (live && current())
            setSnapshot(validOrder(value) && matches(entry.order, value.order) ? value : null);
        })
        .catch(() => {
          if (live && current()) setSnapshot(null);
        });
    }
    return () => {
      live = false;
    };
  }, [client, current, entry, orderId]);
  if (!entry) return <p role="status">Запись недоступна</p>;
  if (snapshot === undefined) return <p role="status">Загружаем заказ…</p>;
  if (!snapshot || waiting || !matches(entry.order, snapshot.order))
    return <Notice refresh={grant.source.onRefresh} />;
  const cancel = operation(grant.data, snapshot, 'cancel');
  const pay = operation(grant.data, snapshot, 'attempt');
  const confirmed = snapshot;
  const { order } = confirmed;
  async function send(action: 'attempt' | 'cancel', key: string) {
    if (busy.current || !grant.current()) return;
    busy.current = true;
    setWaiting(true);
    try {
      const data = await grant.check();
      if (!grant.current() || operation(data, confirmed, action) !== key) return;
      const last = await grant.client.resume(orderId);
      if (!grant.current() || operation(data, last, action) !== key || !matches(order, last.order))
        return;
      const once = claim(action, key);
      const expectedVersion = order.version;
      if (action === 'cancel')
        await grant.client.cancel(orderId, { expectedVersion, reason: 'customer_request' }, once);
      else await grant.client.attempt(orderId, { expectedVersion }, once);
    } catch {
      // The confirmation may have been lost. Only L12 and resume can clear uncertainty.
    } finally {
      if (grant.current()) grant.source.onRefresh();
    }
  }
  const blocked = (cancel && locked('cancel', cancel)) || (pay && locked('attempt', pay));
  return (
    <>
      <GameOrderPage
        source={grant.source}
        orderId={orderId}
        viewerId={grant.source.active.userId}
      />
      {blocked && <p role="status">Уточняем статус заказа. Не повторяйте операцию.</p>}
      {!blocked && pay && (
        <section className="closed-game-checkout">
          <button type="button" onClick={() => void send('attempt', pay)}>
            Оплатить весь корт · {rubles(order.amountMinor)}
          </button>
        </section>
      )}
      {!blocked && cancel && (
        <section className="closed-game-checkout">
          {confirm ? (
            <>
              <h2>Отменить игру?</h2>
              <p>Отмену проверят по условиям заказа. Статус возврата появится отдельно.</p>
              <button type="button" onClick={() => setConfirm(false)}>
                Сохранить игру
              </button>
              <button type="button" onClick={() => void send('cancel', cancel)}>
                Подтвердить отмену
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirm(true)}>
              Отменить игру
            </button>
          )}
        </section>
      )}
    </>
  );
}

function isSelection(x: Selection | undefined): x is Selection {
  return (
    !!x &&
    isId(x.quoteId) &&
    isId(x.stationId) &&
    isId(x.courtId) &&
    isId(x.serviceId) &&
    isId(x.operationKey) &&
    typeof x.stationName === 'string' &&
    !!x.stationName.trim() &&
    typeof x.courtName === 'string' &&
    !!x.courtName.trim() &&
    typeof x.terms?.text === 'string' &&
    !!x.terms.text.trim() &&
    Number.isSafeInteger(x.terms.version) &&
    x.terms.version > 0 &&
    Number.isFinite(saleTime(x.day + 'T00:00:00Z')) &&
    (!x.receiptContact || isId(x.receiptContact.id))
  );
}
function NewOrder({ grant, back }: { grant: PilotGrant; back: () => void }) {
  const [ready, setReady] = useState<{
    offer: Sale['GameSaleOffer'];
    hold: Sale['GameSaleHold'];
  }>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const { checkout: choice, recover } = grant.data;
  if (recover) {
    const row = owner(grant.data, recover.orderId);
    return row && row.order.version === recover.version ? (
      <Details grant={grant} orderId={recover.orderId} />
    ) : (
      <Notice refresh={grant.source.onRefresh} />
    );
  }
  if (!grant.data.salesEnabled || !isSelection(choice))
    return <ClosedGameCheckout step="unavailable" onChooseAlternative={back} />;
  const selected = choice;
  const { operationKey, stationName, courtName, terms, receiptContact } = selected;
  async function check() {
    const next = await grant.check();
    const c = next.checkout;
    if (
      !next.salesEnabled ||
      next.recover ||
      !isSelection(c) ||
      c.quoteId !== selected.quoteId ||
      c.day !== selected.day ||
      c.courtId !== selected.courtId ||
      c.stationId !== selected.stationId ||
      c.serviceId !== selected.serviceId ||
      c.operationKey !== operationKey ||
      c.stationName !== stationName ||
      c.courtName !== courtName ||
      c.terms.version !== terms.version ||
      c.terms.text !== terms.text ||
      c.receiptContact?.verified !== receiptContact?.verified ||
      c.receiptContact?.id !== receiptContact?.id
    )
      throw Error('SALE_CHANGED');
    return next;
  }
  async function reserve() {
    if (lock.current || !grant.current()) return;
    lock.current = true;
    setPending(true);
    try {
      await check();
      const { stationId, serviceId, day } = selected;
      const { offers } = await grant.client.offers({ stationId, serviceId, day });
      const offer = offers[0];
      if (
        !grant.current() ||
        offers.length !== 1 ||
        !offer ||
        offer.quoteId !== selected.quoteId ||
        offer.stationId !== stationId ||
        offer.serviceId !== serviceId ||
        offer.termsVersion !== terms.version ||
        offer.saleScope !== 'NEW_SALE_PREBLOCKED' ||
        offer.currency !== 'RUB' ||
        offer.courtId !== selected.courtId ||
        ![offer.priceVersion, offer.serviceVersion].every(
          (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647,
        ) ||
        new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(
          saleTime(offer.startsAt),
        ) !== day ||
        offer.timeZone !== 'Europe/Moscow' ||
        typeof offer.sellerDisplayName !== 'string' ||
        !offer.sellerDisplayName.trim() ||
        !Number.isSafeInteger(offer.amountMinor) ||
        offer.amountMinor < 1 ||
        offer.amountMinor > 10000000 ||
        !(
          saleTime(offer.expiresAt) > Date.now() &&
          saleTime(offer.startsAt) > Date.now() &&
          saleTime(offer.endsAt) > saleTime(offer.startsAt)
        )
      )
        throw Error('SALE_INVALID');
      const latest = await check();
      if (
        !grant.current() ||
        !freshPilotRead(latest) ||
        Date.now() >= Math.min(saleTime(offer.expiresAt), saleTime(offer.startsAt))
      )
        throw Error('SALE_EXPIRED');
      const hold = await grant.client.hold({ quoteId: offer.quoteId }, claim('hold', operationKey));
      if (
        !grant.current() ||
        hold.quoteId !== offer.quoteId ||
        !isId(hold.holdId) ||
        !Number.isSafeInteger(hold.version) ||
        hold.version < 1 ||
        !(
          saleTime(hold.expiresAt) > Date.now() &&
          saleTime(hold.expiresAt) <= saleTime(offer.startsAt)
        )
      )
        throw Error('SALE_EXPIRED');
      setReady({ offer, hold });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  if (ready)
    return (
      <ClosedGameCheckout
        step="offer"
        {...ready}
        {...{ operationKey, stationName, courtName, terms, receiptContact }}
        onRefreshOffer={grant.source.onRefresh}
        onConfirm={async (request, key) => {
          try {
            const latest = await check();
            if (
              !grant.current() ||
              !freshPilotRead(latest) ||
              key !== operationKey ||
              receiptContact?.verified !== true ||
              Date.now() >=
                Math.min(
                  saleTime(ready.offer.expiresAt),
                  saleTime(ready.hold.expiresAt),
                  saleTime(ready.offer.startsAt),
                )
            )
              return;
            await grant.client.create(request, claim('create', key));
          } finally {
            if (grant.current()) grant.source.onRefresh();
          }
        }}
        onRecover={() => Promise.resolve(grant.source.onRefresh())}
      />
    );
  if (pending) return <p role="status">Проверяем свободное время…</p>;
  if (locked('create', operationKey)) return <Notice refresh={grant.source.onRefresh} />;
  if (failed || locked('hold', operationKey))
    return <Notice refresh={grant.source.onRefresh} reserve />;
  return (
    <section className="closed-game-checkout">
      <h2>Закрытая игра</h2>
      <p>
        {stationName} · {courtName}
      </p>
      <button type="button" onClick={() => void reserve()}>
        Проверить цену и зарезервировать
      </button>
    </section>
  );
}
export function WebSalePilotPage({
  grant,
  source,
  path,
  back,
  loading,
}: {
  grant: PilotGrant | null;
  source: GameOrders;
  path: string;
  back: () => void;
  loading: boolean;
}) {
  return (
    <main className="game-orders" aria-label="Закрытая игра">
      <section className="closed-game-checkout">
        <button type="button" onClick={back}>
          К моим записям
        </button>
      </section>
      {loading ? (
        <p role="status">Проверяем доступ…</p>
      ) : !grant ? (
        source.state === 'unavailable' || source.state === 'ready' ? (
          <Notice refresh={source.onRefresh} />
        ) : (
          <p role="status">Запись недоступна</p>
        )
      ) : path === 'new' ? (
        <NewOrder grant={grant} back={back} />
      ) : (
        <Details grant={grant} orderId={path} />
      )}
    </main>
  );
}
