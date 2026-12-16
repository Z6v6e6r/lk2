import { giftMailCampaign } from '../../../packages/gift-certificates/src/mailCampaign.js';
import { useEffect, useRef, useState } from 'react';
import {
  controlDenomination,
  normalizeSenderPhone,
  storefrontCatalog,
  storefrontOrder,
  storefrontStatus,
  type StorefrontCatalog,
  type StorefrontStatus,
} from '../../../packages/gift-certificates/src/storefront.js';
import { GiftCheckoutDialog } from './GiftCheckoutDialog.js';
import { GiftPopupNominalStep } from './GiftCardNominalStep.js';

const endpoint = '/giftcard/api/v1';
const rubles = (minor: number) =>
  new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(minor / 100) + '₽';
const safeId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

class NotCreated extends Error {}
const returnKey = 'gift-return';
function remembered() {
  try {
    const [id, amount] = (sessionStorage.getItem(returnKey) ?? '').split(':');
    if (id && safeId.test(id) && Number.isSafeInteger(Number(amount)))
      return { id, amount: Number(amount) };
  } catch {
    /* Storage unavailable. Use the original order URL. */
  }
}

async function request(path: string, options?: RequestInit) {
  const res = await fetch(endpoint + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(16000),
    ...options,
  });
  if (res.status === 422 && ((await res.json()) as { code?: string }).code === 'NOT_CREATED')
    throw new NotCreated();
  if (!res.ok) throw new Error('Unavailable');
  return res.json() as Promise<unknown>;
}

function Status({ id }: { id: string }) {
  const saved = remembered();
  const expected =
    saved?.id === id ? saved.amount : (window.history.state as { amount?: number } | null)?.amount;
  const [result, setResult] = useState<StorefrontStatus>();
  const [stopped, setStopped] = useState(false);
  const [round, refresh] = useState(0);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  async function download() {
    setDownloadBusy(true);
    setDownloadError(false);
    try {
      const response = await fetch(endpoint + '/orders/' + id + '/pdf', {
        cache: 'no-store',
        redirect: 'error',
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/pdf')
        throw Error('Unavailable');
      const blob = await response.blob();
      if (blob.size < 4096 || blob.size > 2000000 || (await blob.slice(0, 5).text()) !== '%PDF-')
        throw Error('Invalid PDF');
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.download = 'PadlHub.pdf';
      anchor.href = url;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      setDownloadError(true);
      refresh((v) => v + 1);
    } finally {
      setDownloadBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let count = 0;
    async function read() {
      count++;
      try {
        const data = storefrontStatus.parse(await request('/orders/' + id));
        if (!active) return;
        if (data.id !== id || (expected !== undefined && data.amountMinor !== expected))
          throw new Error('Different order');
        setResult(data);
        if (
          data.status === 'READY'
            ? data.delivery !== 'PENDING'
            : data.status !== 'PENDING' && data.status !== 'PAID'
        )
          return;
      } catch {
        if (!active) return;
        setResult(undefined);
        if (count >= 4) {
          setStopped(true);
          return;
        }
      }
      if (count < 60) timer = setTimeout(() => void read(), count < 10 ? 2000 : 5000);
      else setStopped(true);
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        active = false;
        setResult(undefined);
        setStopped(false);
        refresh((v) => v + 1);
      }
    }
    window.addEventListener('pageshow', restore);
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('pageshow', restore);
    };
  }, [id, round, expected]);
  const status = result?.status;
  return (
    <main className="gift-sale-shell gift-sale-state">
      <h1>Ваш сертификат</h1>
      <section className="gift-sale-ready gift-sale-fulfillment" role="status">
        <div>
          {result && <small>Номинал {rubles(result.amountMinor)}</small>}
          <strong>
            {status === 'READY'
              ? 'Оплата подтверждена. Сертификат готов'
              : status === 'PAID'
                ? 'Оплата подтверждена'
                : status === 'CANCELLED'
                  ? 'Оплата отменена'
                  : status === 'FAILED'
                    ? 'Оплата отклонена'
                    : status === 'HELD'
                      ? 'Выдача приостановлена'
                      : status === 'PENDING'
                        ? 'Ожидаем подтверждение оплаты'
                        : stopped
                          ? 'Статус пока недоступен'
                          : 'Проверяем статус заказа…'}
          </strong>
          {result?.status === 'PAID' && (
            <span>
              {result.receipt === 'VERIFIED'
                ? 'Чек сформирован. Готовим PDF.'
                : 'Ждём подтверждения чека. Повторно платить не нужно.'}
            </span>
          )}
          {result?.status === 'READY' && (
            <span>
              Чек сформирован.{' '}
              {result.delivery === 'SENT'
                ? 'Сертификат отправлен на почту покупателя.'
                : result.delivery === 'PENDING'
                  ? 'Отправляем сертификат на почту покупателя.'
                  : 'Отправка письма не подтверждена. Скачайте PDF здесь.'}
            </span>
          )}
          {status === 'HELD' && (
            <span>Обратитесь в поддержку PadlHub. Не оплачивайте заказ повторно.</span>
          )}
          {downloadError && (
            <span role="alert">
              Файл пока недоступен. Проверьте статус и повторите скачивание. Платить заново не
              нужно.
            </span>
          )}
          {stopped && (
            <span>
              Откройте ссылку в браузере, где оформляли заказ. Если вы уже оплатили, не платите
              повторно. Проверьте почту покупателя.
            </span>
          )}
        </div>
        {status === 'READY' && (
          <button type="button" disabled={downloadBusy} onClick={() => void download()}>
            {downloadBusy ? 'Готовим файл…' : 'Скачать PDF'}
          </button>
        )}
        {result?.status === 'PENDING' && !stopped && result.form && (
          <a
            onClick={() => {
              try {
                sessionStorage.setItem(returnKey, id + ':' + result.amountMinor);
              } catch {
                /* Original URL remains available. */
              }
            }}
            href={result.form.formUrl}
            rel="noreferrer"
          >
            Продолжить оплату
          </a>
        )}
        {(status === 'CANCELLED' || status === 'FAILED') && (
          <span>Если банк списал деньги, не платите повторно. Проверьте статус позже.</span>
        )}
        {stopped && (
          <button
            type="button"
            onClick={() => {
              setStopped(false);
              refresh((v) => v + 1);
            }}
          >
            Обновить статус
          </button>
        )}
      </section>
    </main>
  );
}

export function GiftStorefront() {
  const [campaign] = useState(() => giftMailCampaign(new URL(location.href)));
  const [query] = useState(() => new URLSearchParams(location.search));
  const [id, setId] = useState(() =>
    location.pathname === '/giftcard/return' ? (remembered()?.id ?? '') : query.get('orderId'),
  );
  const [catalog, setCatalog] = useState<StorefrontCatalog>();
  const [designId, selectDesign] = useState('');
  const [preset, selectPreset] = useState('');
  const [custom, setCustom] = useState<number>();
  const [error, setError] = useState('');
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  useEffect(() => {
    if (id !== null) {
      const current = remembered();
      if (location.pathname === '/giftcard/return' && current?.id === id) {
        window.history.replaceState({ amount: current.amount }, '', '/giftcard/?orderId=' + id);
      }
      return;
    }
    let active = true;
    void request('/catalog')
      .then((raw) => {
        if (!active) return;
        const data = storefrontCatalog.parse(raw);
        const design = query.has('design')
          ? data.designs.find((d) => d.key === query.get('design'))
          : data.designs[0];
        if (!design) {
          setError('Этот дизайн больше недоступен.');
          return;
        }
        selectDesign(design.id);
        selectPreset(
          (
            data.denominations.find((d) => d.amountMinor === controlDenomination) ??
            data.denominations.find((d) => d.amountMinor === 500000)!
          ).id,
        );
        setCatalog(data);
      })
      .catch(() => {
        if (active)
          setError(
            'Новые продажи временно недоступны. Если заказ уже оплачен, откройте ссылку на заказ или проверьте почту.',
          );
      });
    return () => {
      active = false;
    };
  }, [id, query]);
  if (id !== null)
    return safeId.test(id) ? (
      <Status id={id} />
    ) : (
      <p role="alert">
        Вернитесь в браузер, где оформляли заказ, или проверьте почту покупателя. Не платите
        повторно.
      </p>
    );
  const design = catalog?.designs.find((d) => d.id === designId);
  if (!catalog || !design)
    return (
      <main className="gift-sale-shell gift-sale-state">
        <p role={error ? 'alert' : 'status'}>{error || 'Загружаем сертификаты…'}</p>
        {error && <a href="/giftcard/">Вернуться к витрине</a>}
      </main>
    );
  const minor = custom ?? catalog.denominations.find((d) => d.id === preset)?.amountMinor;
  const amount = minor ? rubles(minor) : '—';
  const docs = catalog.documents;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || !catalog || !minor) return;
    const values = new FormData(event.currentTarget);
    const phone = values.get('senderPhone');
    const input = storefrontOrder.safeParse({
      catalogId: catalog.id,
      designId,
      ...(custom ? { customAmountMinor: custom } : { denominationId: preset }),
      senderName: values.get('senderName'),
      senderPhone: normalizeSenderPhone(typeof phone === 'string' ? phone : ''),
      buyerEmail: values.get('buyerEmail'),
      recipientName: values.get('recipientName'),
      recipientEmail: values.get('recipientEmail'),
      message: values.get('message'),
      publicOfferAccepted: offer,
      personalDataPolicyAccepted: privacy,
      documents: docs,
    });
    if (!input.success) {
      const field = String(input.error.issues[0]?.path[0]);
      const target = event.currentTarget.elements.namedItem(field);
      const hint =
        field === 'senderPhone'
          ? 'Введите телефон в формате +7 и десять цифр.'
          : 'Проверьте имена и адреса электронной почты.';
      if (target instanceof HTMLInputElement) {
        target.setCustomValidity(hint);
        target.reportValidity();
      }
      setError(hint);
      return;
    }
    locked.current = true;
    setBusy(true);
    const orderId = crypto.randomUUID();
    // Recover by read, even if the registration response is lost or the buyer reloads.
    const previous = location.href;
    window.history.replaceState({ amount: minor }, '', '?orderId=' + orderId);
    try {
      sessionStorage.setItem(returnKey, orderId + ':' + minor);
    } catch {
      /* Original URL remains available. */
    }
    try {
      const data = storefrontStatus.parse(
        await request('/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({ orderId, order: input.data, campaign }),
        }),
      );
      if (
        data.id === orderId &&
        data.amountMinor === minor &&
        data.status === 'PENDING' &&
        data.form
      ) {
        window.location.assign(data.form.formUrl);
      }
    } catch (err) {
      if (err instanceof NotCreated) {
        window.history.replaceState(null, '', previous);
        if (remembered()?.id === orderId) sessionStorage.removeItem(returnKey);
        locked.current = false;
        setBusy(false);
        setError('Заказ не создан. Обновите витрину и проверьте условия и данные.');
        return;
      }
      // An unknown outcome is recovered exclusively by reading the original order.
    }
    setId(orderId);
  }
  return (
    <main className="gift-sale-shell" data-popup="true">
      <GiftCheckoutDialog>
        <form
          onInput={(e) => {
            if (e.target instanceof HTMLInputElement) e.target.setCustomValidity('');
            setError('');
          }}
          className="gift-sale-form"
          data-v4="true"
          onSubmit={(e) => void submit(e)}
        >
          <div className="gift-sale-popup-scroll" inert={busy}>
            <section className="gift-sale-popup-preview" aria-label="Выбранный дизайн">
              <div className="gift-sale-popup-card">
                <img src={'/giftcard/artwork/' + design.id} alt={design.alt} />
                <span
                  className="gift-sale-popup-card-amount"
                  style={{
                    left: Math.min(design.amountXPercent, 84.5) + '%',
                    top: Math.min(design.amountYPercent, 92.5) + '%',
                    fontSize: Math.min(3.2, 20 / amount.length) + 'cqw',
                  }}
                >
                  {amount}
                </span>
              </div>
              {!query.has('design') && catalog.designs.length > 1 && (
                <label className="gift-sale-popup-design">
                  Дизайн сертификата
                  <select value={designId} onChange={(e) => selectDesign(e.currentTarget.value)}>
                    {catalog.designs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>
            <GiftPopupNominalStep
              denominations={catalog.denominations}
              value={preset || null}
              disabled={busy}
              customAmount={custom}
              onCustom={(n) => {
                selectPreset('');
                setCustom(n);
              }}
              onChange={(v) => {
                selectPreset(v);
                setCustom(undefined);
              }}
            />
            <section className="gift-sale-checkout">
              <div className="gift-sale-section-title">
                <span>04</span>
                <div>
                  <small>Финальный шаг</small>
                  <h2>Оформление карты</h2>
                  <p>
                    PDF и чек придут на почту покупателя. Вы сможете сами передать подарок
                    получателю.
                  </p>
                </div>
              </div>
              <div className="gift-sale-fields">
                <label>
                  Ваше имя
                  <input required name="senderName" autoComplete="name" maxLength={120} />
                </label>
                <label>
                  Ваш телефон
                  <input
                    required
                    type="tel"
                    name="senderPhone"
                    autoComplete="tel"
                    maxLength={25}
                    placeholder="+7 (___) ___-__-__"
                  />
                </label>
                <label className="gift-sale-wide">
                  Ваша почта
                  <input
                    type="email"
                    name="buyerEmail"
                    required
                    autoComplete="email"
                    maxLength={254}
                  />
                </label>
                <label>
                  Имя получателя
                  <input required name="recipientName" autoComplete="off" maxLength={120} />
                </label>
                <label>
                  Почта получателя
                  <input
                    required
                    name="recipientEmail"
                    type="email"
                    autoComplete="off"
                    maxLength={254}
                  />
                </label>
                <label className="gift-sale-wide">
                  Поздравление
                  <textarea name="message" maxLength={500} />
                </label>
              </div>
            </section>
            <label className="gift-sale-terms">
              <input
                type="checkbox"
                required
                checked={offer}
                onChange={(e) => setOffer(e.target.checked)}
              />
              <span>
                Принимаю{' '}
                <a href={docs.offerUrl} target="_blank" rel="noreferrer">
                  публичную оферту
                </a>{' '}
                продавца {docs.seller}
              </span>
            </label>
            <label className="gift-sale-terms">
              <input
                type="checkbox"
                required
                checked={privacy}
                onChange={(e) => setPrivacy(e.target.checked)}
              />
              <span>
                Даю согласие на обработку данных согласно{' '}
                <a href={docs.privacyUrl} target="_blank" rel="noreferrer">
                  политике конфиденциальности
                </a>
              </span>
            </label>
            {error && (
              <p role="alert" className="gift-sale-error">
                {error}
              </p>
            )}
          </div>
          <footer className="gift-sale-popup-footer">
            <div className="gift-sale-popup-total" aria-live="polite">
              <small>К оплате</small>
              <strong>{amount}</strong>
            </div>
            <button type="submit" disabled={!minor || !offer || !privacy || busy}>
              {busy ? 'Готовим оплату…' : 'Перейти к оплате'}
            </button>
          </footer>
        </form>
      </GiftCheckoutDialog>
    </main>
  );
}
