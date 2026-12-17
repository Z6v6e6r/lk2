import { useEffect, useRef, useState } from 'react';
import {
  normalizeSenderPhone,
  previewMediaType,
  storefrontCatalog,
  storefrontOrder,
  storefrontStatus,
  type StorefrontCatalog,
  type StorefrontStatus,
} from '../../../packages/gift-certificates/src/storefront.js';
import logo from './assets/padlhub-logo.svg?inline';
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
const downloadRoute = '#download/';
function currentOrder(query: URLSearchParams) {
  // Bank parameters never choose an order or prove payment.
  if (location.pathname === '/giftcard/return') return remembered()?.id ?? '';
  if (location.hash.startsWith(downloadRoute)) return location.hash.slice(downloadRoute.length);
  return query.get('orderId');
}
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

type Preview = NonNullable<Extract<StorefrontStatus, { status: 'READY' }>['preview']>;
function GiftCard({
  design,
  amount,
  preview,
}: {
  design: Pick<Preview, 'id' | 'amountXPercent' | 'amountYPercent'> & { alt?: string };
  amount: string;
  preview?: Preview | undefined;
}) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <p role="status">
        {preview ? 'Код сертификата ' + preview.code : 'Изображение временно недоступно'}
      </p>
    );
  return (
    <div className="gift-sale-popup-card">
      <img
        src={'/giftcard/artwork/' + design.id}
        alt={design.alt ?? 'Подарочный сертификат PadlHub'}
        onError={() => setFailed(true)}
      />
      {preview && (
        <span className="gift-order-code" style={{ left: preview.x + '%', top: preview.y + '%' }}>
          {preview.code}
        </span>
      )}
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
  );
}

function orderText(result: StorefrontStatus | undefined, stopped: boolean) {
  switch (result?.status) {
    case 'READY':
      return {
        title: 'Сертификат готов',
        text:
          result.delivery === 'SENT'
            ? result.bothAddresses
              ? 'Сертификат отправлен на указанные адреса электронной почты.'
              : 'Сертификат отправлен на вашу почту.'
            : result.delivery === 'PENDING'
              ? 'Отправляем сертификат по электронной почте. PDF уже можно скачать.'
              : 'Отправку по почте не удалось подтвердить. Скачайте сертификат здесь.',
      };
    case 'PAID':
      return {
        title: 'Готовим сертификат',
        text: stopped
          ? 'Оплата подтверждена. Повторно платить не нужно.'
          : 'Оплата подтверждена. Сертификат появится здесь автоматически.',
      };
    case 'PENDING':
      return {
        title: 'Проверяем оплату',
        text: 'Ждём подтверждения от банка. Если вы уже оплатили заказ, повторно платить не нужно.',
      };
    case 'HELD':
      return {
        title: 'Выдача приостановлена',
        text: 'Обратитесь в поддержку PadlHub. Не оплачивайте заказ повторно.',
      };
    case 'FAILED':
    case 'CANCELLED':
      return {
        title: result.status === 'FAILED' ? 'Оплата отклонена' : 'Оплата отменена',
        text: 'Если банк списал деньги, не платите повторно. Проверьте статус позже.',
      };
    default:
      return stopped
        ? {
            title: 'Статус недоступен',
            text: 'Откройте заказ в браузере, где оформляли сертификат. Если вы уже заплатили, проверьте почту.',
          }
        : { title: 'Проверяем заказ', text: 'Получаем информацию об оплате.' };
  }
}

function Status({ id }: { id: string }) {
  const returned =
    location.pathname === '/giftcard/return' ||
    location.hash.startsWith(downloadRoute) ||
    (window.history.state as { returned?: boolean } | null)?.returned;
  const [expected] = useState(() => {
    const saved = remembered();
    return saved?.id === id
      ? saved.amount
      : (window.history.state as { amount?: number } | null)?.amount;
  });
  const [result, setResult] = useState<StorefrontStatus>();
  const [stopped, setStopped] = useState(false);
  const [round, refresh] = useState(0);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const downloadRequest = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      downloadRequest.current?.abort();
      downloadRequest.current = null;
    },
    [],
  );
  async function download() {
    const controller = new AbortController();
    downloadRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20000);
    setDownloadBusy(true);
    setDownloadError(false);
    try {
      const response = await fetch(endpoint + '/orders/' + id + '/pdf', {
        cache: 'no-store',
        redirect: 'error',
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/pdf')
        throw Error('Unavailable');
      const blob = await response.blob();
      if (blob.size < 4096 || blob.size > 2000000 || (await blob.slice(0, 5).text()) !== '%PDF-')
        throw Error('Invalid PDF');
      if (controller.signal.aborted) throw Error('Download cancelled');
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.download = 'PadlHub.pdf';
      anchor.href = url;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      if (downloadRequest.current !== controller) return;
      setResult(undefined);
      setDownloadError(true);
      refresh((v) => v + 1);
    } finally {
      clearTimeout(timeout);
      if (downloadRequest.current === controller) {
        downloadRequest.current = null;
        setDownloadBusy(false);
      }
    }
  }
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let count = 0;
    async function read() {
      count++;
      try {
        const data = storefrontStatus.parse(
          await request('/orders/' + id, { headers: { Accept: previewMediaType } }),
        );
        if (!active) return;
        if (data.id !== id || (expected !== undefined && data.amountMinor !== expected))
          throw new Error('Different order');
        if (data.status === 'PAID' || data.status === 'READY') {
          const destination = '/giftcard/' + downloadRoute + id;
          if (location.pathname === '/giftcard/return') {
            location.replace(destination);
            return;
          }
          // An order already open in this tab can finish without a trip through the bank.
          if (location.hash !== downloadRoute + id)
            window.history.replaceState(
              { amount: data.amountMinor, returned: true },
              '',
              destination,
            );
        }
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
      if (count < 60) timer = setTimeout(() => void read(), count < 10 ? 1000 : 5000);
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
  const { title, text } = orderText(result, stopped);
  const ready = result?.status === 'READY';
  const pending = result?.status === 'PENDING';
  const waiting = !stopped && (!result || pending || result.status === 'PAID');
  const preview = ready ? result.preview : undefined;
  const design = pending || result?.status === 'PAID' ? result.design : preview;
  const amount = result && rubles(result.amountMinor);
  return (
    <main className="gift-sale-shell gift-download">
      <article aria-labelledby="gift-order-title">
        <header className="gift-download-brand">
          <img src={logo} width="100" height="38" alt="ПадлхАБ" />
          <span>Подарочный сертификат</span>
        </header>
        <div className="gift-download-body">
          <div className="gift-download-status" role="status" aria-atomic="true">
            {(ready || result?.status === 'PAID') && (
              <span className="gift-download-paid">
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none">
                  <path
                    d="m4 10 4 4 8-8"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                  />
                </svg>
                Оплата подтверждена
              </span>
            )}
            <h1 id="gift-order-title">{title}</h1>
            {waiting && <div className="gift-order-progress" aria-hidden="true" />}
          </div>
          {design && amount && (
            <section aria-label="Ваш сертификат">
              <GiftCard key={design.id} design={design} amount={amount} preview={preview} />
            </section>
          )}
          {amount && (
            <div className="gift-download-amount">
              <span>Номинал</span>
              <strong>{amount}</strong>
            </div>
          )}
          {ready && (
            <button
              type="button"
              className="gift-download-action"
              disabled={downloadBusy}
              onClick={() => void download()}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {downloadBusy ? 'Скачиваем…' : 'Скачать PDF'}
            </button>
          )}
          <p aria-live="polite">{text}</p>
          {downloadError && (
            <p className="gift-sale-error" role="alert">
              Не удалось скачать файл. Проверьте статус и повторите скачивание. Платить заново не
              нужно.
            </p>
          )}
          {pending && !returned && !stopped && result.form && (
            <a
              className="gift-download-action"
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
          {stopped && (
            <>
              {result && <p>Автоматическое обновление остановлено. Проверьте статус ещё раз.</p>}
              <button
                className="gift-download-action"
                type="button"
                onClick={() => {
                  setStopped(false);
                  refresh((v) => v + 1);
                }}
              >
                Обновить статус
              </button>
            </>
          )}
        </div>
      </article>
    </main>
  );
}

export function GiftStorefront() {
  const [revision, reset] = useState(0);
  useEffect(() => {
    function clearBankParameters() {
      if (location.pathname === '/giftcard/return' && (location.search || location.hash))
        window.history.replaceState(null, '', '/giftcard/return');
    }
    function navigate(event: HashChangeEvent) {
      clearBankParameters();
      if (location.hash.startsWith(downloadRoute) || event.oldURL.includes(downloadRoute))
        reset((value) => value + 1);
    }
    clearBankParameters();
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  return <StorefrontScreen key={revision} />;
}

function StorefrontScreen() {
  const [query] = useState(() => new URLSearchParams(location.search));
  const [id, setId] = useState(() => currentOrder(query));
  const [catalog, setCatalog] = useState<StorefrontCatalog>();
  const [designId, selectDesign] = useState('');
  const [preset, selectPreset] = useState('');
  const [custom, setCustom] = useState<number>();
  const [error, setError] = useState('');
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const openingId = useRef<string | null>(null);
  const acceptedOpening = useRef<string | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!open || id !== null || !catalog || !designId) return;
    const catalogId = catalog.id;
    function record() {
      if (
        document.visibilityState !== 'visible' ||
        !form.current?.closest('dialog')?.open ||
        openingId.current ||
        typeof globalThis.crypto?.randomUUID !== 'function'
      )
        return;
      const event = crypto.randomUUID();
      openingId.current = event;
      const send = async () =>
        fetch(endpoint + '/catalog', {
          method: 'POST',
          credentials: 'same-origin',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
          keepalive: true,
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': event },
          body: JSON.stringify({ catalogId, designId }),
        });
      // One transport retry under the same event ID. Checkout never waits for analytics.
      void send()
        .catch(send)
        .then((response) => {
          // Older strict /orders servers do not support openingId.
          if (response.status === 204 && openingId.current === event)
            acceptedOpening.current = event;
        })
        .catch(() => undefined);
    }
    record();
    document.addEventListener('visibilitychange', record);
    return () => document.removeEventListener('visibilitychange', record);
  }, [open, id, catalog, designId]);
  useEffect(() => {
    if (id !== null) return;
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
          (data.denominations.find((d) => d.amountMinor === 500000) ?? data.denominations[0]!).id,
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
      <main className="gift-sale-shell gift-download">
        <article className="gift-download-body" role="alert">
          <h1>Не удалось найти заказ</h1>
          <p>
            Откройте вкладку, где оформляли сертификат, или проверьте почту покупателя. Не платите
            повторно.
          </p>
        </article>
      </main>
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
      sendToRecipient: true,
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
          body: JSON.stringify({
            orderId,
            order: input.data,
            ...(acceptedOpening.current ? { openingId: acceptedOpening.current } : {}),
          }),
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
      <GiftCheckoutDialog
        title={catalog.title}
        onOpenChange={(visible) => {
          if (!visible) openingId.current = acceptedOpening.current = null;
          setOpen(visible);
        }}
      >
        <form
          ref={form}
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
              <GiftCard key={design.id} design={design} amount={amount} />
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
                    После оплаты отправим сертификат вам и получателю. Чек придёт отдельно на вашу
                    почту.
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
                продавца {docs.seller.replace(/\s*\(приём оплаты — [^()]+\)$/u, '')}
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
